/**
 * Opt-in background raw recall — one bounded, cancellable request per turn, delivered to a later
 * step of the SAME turn.
 *
 * WHY THIS EXISTS. Automatic recall is synchronous: `agent/pre-step` waits up to `injectTimeoutMs`
 * for the bank, and on a populated bank that wait is the memory. A persistent host can do better —
 * ask the bank WITHOUT holding the first step, and hand the answer to a tool continuation of the
 * same turn. That is the whole feature, and it is off by default.
 *
 * WHAT IT IS NOT. It is not reflect's late synthesis (an LLM call, cached per session), and it is
 * not a per-turn cache: this is raw recall against the turn's own prompt, one request, discarded at
 * the turn boundary. Nothing survives the turn in which it was asked, on purpose — an answer to an
 * older question injected into a newer one reads exactly like memory and is worse than silence.
 *
 * THE STATE MACHINE, in one place:
 *
 *   idle → pending → ready → injected
 *              │        └──→ skipped   (turn ended, empty answer, superseded, saturated)
 *              ├──→ cancelled           (turn ended or disposed while in flight)
 *              └──→ failed              (transport / timeout)
 *
 * Every terminal state is recorded WITH a reason, because "no memory arrived" and "memory arrived
 * after the turn was over" are different facts and the status must not blur them.
 *
 * CONCURRENCY. The host-wide number of live transports is bounded (`maxActive`, default 4). Past
 * that a session is SKIPPED, not queued: a queue would deliver a body nobody is waiting for, long
 * after its turn. A slot is released when the transport settles, so a transport that ignores its
 * abort cannot pin the pool.
 */
import { log } from "./log";

/** What the status reports. `ready` means "in hand, not yet seen by the model". */
export type BackgroundRecallState =
  | "idle"
  | "pending"
  | "ready"
  | "injected"
  | "skipped"
  | "cancelled"
  | "failed";

/** Why a non-delivery happened. A category, never a server body or a prompt. */
export type BackgroundRecallReason =
  | "turn-ended"
  | "superseded"
  | "empty"
  | "saturated"
  | "aborted"
  | "timeout"
  | "transport"
  | "duplicate"
  /** The turn was a cold-bank deferral, so the answer is no longer wanted. */
  | "deferred";

/** What a caller may read about one session. No content, no prompt, no credential. */
export interface BackgroundRecallStatus {
  state: BackgroundRecallState;
  /** Monotonic per-session generation: a claim can only take the generation it was started for. */
  generation: number;
  /** The turn that asked. `claim` refuses any other. */
  turn: number;
  /** The step that asked — a claim must be a LATER step of the same turn. */
  step: number;
  reason?: BackgroundRecallReason;
  /** When the state last changed, on this process's clock. */
  at: number;
  /** How many facts the answer carried, once it is known. Never their text. */
  facts?: number;
}

export interface BackgroundRecallStart {
  sessionId: string;
  turn: number;
  step: number;
  query: string;
  /** Re-ask on every prompt (the session's autoInjectEveryTurn), instead of resolving once. */
  everyTurn?: boolean;
  /**
   * The host's signal for the step that asked. Aborting it means nobody will read this answer, so
   * the transport is cancelled rather than left to occupy the pool until its deadline.
   */
  signal?: AbortSignal;
  /** Runs the request. Must honour `signal`; must not throw synchronously. */
  execute(query: string, signal: AbortSignal): Promise<string[]>;
  /**
   * Called once the flight has settled and the host-wide slot is released. The host uses it to
   * start a channel-C candidate that was waiting for this session's single flight.
   */
  onSettled?: () => void;
}

interface Entry extends BackgroundRecallStatus {
  controller: AbortController;
  texts?: string[];
  /** Same attempt budgets the synchronous retrieval path uses. */
  emptyAttempts: number;
  failedAttempts: number;
}

/**
 * One LIVE physical transport.
 *
 * It is deliberately NOT the session's status entry. Status is overwritten all the time — a
 * superseded request, a saturated skip, a settled `ready` answer — while the socket it describes may
 * still be open. Keeping ownership here means `dispose` (or any later request that replaces the
 * status) cannot make the pool believe the transport is gone: aborting is a request, settlement is
 * the fact, and only settlement frees the slot.
 */
interface Flight {
  sessionId: string;
  controller: AbortController;
  /** The status record this flight writes to, if it is still the current one. */
  entry: Entry;
  /** Detaches the host-signal listener; called on settle. */
  detach?: () => void;
  /** The host's slot-released callback for THIS start, if it supplied one. */
  onSettled?: () => void;
}

/** Empty answers are cheap and a greeting matches nothing, so they get the larger budget. */
const EMPTY_ATTEMPTS = 5;
/** Failures may be transient; two turns is the synchronous path's budget. */
const FAILED_ATTEMPTS = 2;

export const MAX_BACKGROUND_FLIGHTS = 4;

export class BackgroundRecall {
  /** The last status per session. Overwritten freely — it carries no ownership. */
  private readonly sessions = new Map<string, Entry>();
  /** The LIVE transport per session: the one-flight-per-session rule lives HERE. */
  private readonly flights = new Map<string, Flight>();
  /** The newest request waiting for its session's physical slot (latest wins). */
  private readonly queued = new Map<string, BackgroundRecallStart>();
  private active = 0;
  private readonly maxActive: number;
  private readonly now: () => number;

  private readonly otherFlights: () => number;
  private readonly sessionBusy: (sessionId: string) => boolean;

  constructor(
    opts: {
      maxActive?: number;
      now?: () => number;
      otherFlights?: () => number;
      /** Whether ANOTHER transport (channel C) currently owns this session's physical slot. */
      sessionBusy?: (sessionId: string) => boolean;
    } = {}
  ) {
    this.maxActive = Math.max(1, opts.maxActive ?? MAX_BACKGROUND_FLIGHTS);
    this.otherFlights = opts.otherFlights ?? (() => 0);
    this.sessionBusy = opts.sessionBusy ?? (() => false);
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * Ask the bank for THIS turn's prompt, without holding the step.
   *
   * A second prompt in the same turn is genuine steering: the older question is no longer the one
   * being answered, so its request is aborted and its answer can never be delivered. The new
   * request does NOT open a second socket while the old one is still landing — it is coalesced
   * (latest wins) and started when the physical slot frees, so one session never holds two
   * transports at once. That also covers a cancelled channel C that has not settled yet.
   */
  start(request: BackgroundRecallStart): void {
    const existing = this.sessions.get(request.sessionId);
    // Once a session's answer was delivered (or its attempt budget is spent), a non-per-turn
    // session does not ask again — the same rule the synchronous path enforces through its cache.
    if (!request.everyTurn) {
      const spent =
        existing?.state === "injected" ||
        (existing?.state === "skipped" && existing.reason === "duplicate") ||
        (existing?.state === "skipped" &&
          existing.reason === "empty" &&
          existing.emptyAttempts >= EMPTY_ATTEMPTS) ||
        (existing?.state === "failed" && existing.failedAttempts >= FAILED_ATTEMPTS);
      if (spent) return;
    }
    if (existing && (existing.state === "pending" || existing.state === "ready")) {
      existing.controller.abort("superseded");
      existing.texts = undefined;
      existing.state = "skipped";
      existing.reason = "superseded";
      existing.at = this.now();
    }
    // A pool that is ALREADY at its bound is checked BEFORE the per-session coalescing queue: the
    // contract is "at the bound, skip — never queue", and it has to hold for every requester,
    // including one whose own session is mid-flight. Queueing it here meant a second-at-limit
    // started automatically when the first settled, i.e. a transport nobody waited for was created
    // on a host that had already answered "no". The live flight (if any) keeps its own record and
    // slot: this skip describes the request that was refused, not the one that is running.
    if (this.saturated()) {
      // A newer request that the pool refuses STILL supersedes this id's older queued request: the
      // host has already said "no" to the session's latest steering, so a body it queued earlier
      // must not start later and overwrite that terminal `skipped/saturated` record.
      this.queued.delete(request.sessionId);
      this.sessions.set(request.sessionId, this.refusedEntry(request, existing, "saturated"));
      log.info("hindsight", "background recall skipped: transport pool saturated");
      return;
    }
    // One physical flight per session, and that includes a flight somebody else owns (C) and one
    // that was aborted or disposed but has not settled. Coalesce the newest request instead of
    // racing it; `drain` starts it the moment the physical slot really frees.
    if (this.flights.has(request.sessionId) || this.sessionBusy(request.sessionId)) {
      this.queued.set(request.sessionId, request);
      return;
    }
    this.begin(request, existing);
  }

  /** True when no transport may be opened right now. B and C share the one host-wide bound. */
  private saturated(): boolean {
    return this.active + this.otherFlights() >= this.maxActive;
  }

  /** A refused/cancelled request's record — no transport, no queue, no ownership. */
  private refusedEntry(
    request: BackgroundRecallStart,
    existing: Entry | undefined,
    reason: "saturated" | "aborted"
  ): Entry {
    return {
      state: reason === "saturated" ? "skipped" : "cancelled",
      generation: (existing?.generation ?? 0) + 1,
      turn: request.turn,
      step: request.step,
      reason,
      at: this.now(),
      controller: new AbortController(),
      emptyAttempts: existing?.emptyAttempts ?? 0,
      failedAttempts: existing?.failedAttempts ?? 0,
    };
  }

  /**
   * Start a request that was waiting for this session's physical slot. The host calls it when C
   * settles; `settle` calls it for its own session. Safe to call at any time.
   */
  drain(sessionId: string): void {
    if (this.flights.has(sessionId)) return;
    const queued = this.queued.get(sessionId);
    if (!queued) return;
    this.queued.delete(sessionId);
    if (queued.signal?.aborted) return;
    this.begin(queued, this.sessions.get(sessionId));
  }

  private begin(request: BackgroundRecallStart, existing: Entry | undefined): void {
    const generation = (existing?.generation ?? 0) + 1;
    const emptyAttempts = existing?.emptyAttempts ?? 0;
    const failedAttempts = existing?.failedAttempts ?? 0;
    if (this.saturated()) {
      // Skip, never queue: a queued body would arrive after the turn it belongs to.
      this.sessions.set(request.sessionId, {
        state: "skipped",
        generation,
        turn: request.turn,
        step: request.step,
        reason: "saturated",
        at: this.now(),
        controller: new AbortController(),
        emptyAttempts,
        failedAttempts,
      });
      log.info("hindsight", "background recall skipped: transport pool saturated");
      return;
    }
    const controller = new AbortController();
    // A step that was already cancelled never gets a transport: skip, never queue, and never make
    // a request whose answer nobody can receive.
    if (request.signal?.aborted === true) {
      this.sessions.set(request.sessionId, {
        state: "cancelled",
        generation,
        turn: request.turn,
        step: request.step,
        reason: "aborted",
        at: this.now(),
        controller,
        emptyAttempts,
        failedAttempts,
      });
      return;
    }
    const entry: Entry = {
      state: "pending",
      generation,
      turn: request.turn,
      step: request.step,
      at: this.now(),
      controller,
      emptyAttempts,
      failedAttempts,
    };
    this.sessions.set(request.sessionId, entry);
    const flight: Flight = {
      sessionId: request.sessionId,
      controller,
      entry,
      onSettled: request.onSettled,
    };
    this.flights.set(request.sessionId, flight);
    this.active += 1;
    if (request.signal) {
      const onAbort = () => this.skip(request.sessionId, request.turn, "aborted");
      request.signal.addEventListener("abort", onAbort, { once: true });
      flight.detach = () => request.signal?.removeEventListener("abort", onAbort);
    }
    // The transport starts AT the step (not on a later microtask): the request is the point of the
    // feature, and a synchronous throw is an ordinary failure, not a crash.
    let promise: Promise<string[]>;
    try {
      promise = request.execute(request.query, controller.signal);
    } catch (error) {
      promise = Promise.reject(error);
    }
    void promise
      .then(
        (texts) => this.settle(flight, { texts }),
        (error: unknown) => this.settle(flight, { error })
      )
      .finally(() => {
        this.active = Math.max(0, this.active - 1);
        // Ownership is released only HERE, on the real settlement of the promise. `dispose` and
        // `skip` abort the controller and leave this map alone, so a reopened session id cannot
        // open a second transport over a socket that is still landing.
        if (this.flights.get(request.sessionId) === flight) this.flights.delete(request.sessionId);
        flight.detach?.();
        flight.detach = undefined;
        // The physical slot is free: the coalesced replacement (if any) finally starts.
        this.drain(request.sessionId);
        flight.onSettled?.();
      });
  }

  /**
   * Take this turn's answer, if it is in hand and this step may carry it.
   *
   * `turn` must match the asking turn, the step must be later than the asking step, and the host's
   * step signal must still be live — the last check happens here rather than at the caller because
   * a step that was cancelled between assembly and emission must not receive memory.
   */
  claim(args: {
    sessionId: string;
    turn: number;
    step: number;
    signal: AbortSignal;
    /** Append synchronously, or say the context is already covered. */
    append?: (texts: string[]) => "appended" | "duplicate";
  }): { texts: string[]; generation: number } | undefined {
    const entry = this.sessions.get(args.sessionId);
    if (!entry || entry.state !== "ready") return undefined;
    if (entry.turn !== args.turn || args.step <= entry.step) return undefined;
    if (args.signal.aborted) return undefined;
    const texts = entry.texts ?? [];
    if (texts.length === 0) return undefined;
    const result = args.append?.(texts) ?? "appended";
    entry.state = result === "duplicate" ? "skipped" : "injected";
    if (result === "duplicate") entry.reason = "duplicate";
    entry.at = this.now();
    entry.texts = undefined;
    return { texts, generation: entry.generation };
  }

  /**
   * The turn is over: nothing may be delivered any more.
   *
   * A ready answer becomes `skipped` — it WAS produced, and saying so is the honest report; a
   * pending transport is aborted and becomes `cancelled`. An end for a DIFFERENT turn is ignored:
   * steps of the next turn can arrive before the previous turn's stop event.
   */
  endTurn(sessionId: string, turn: number): void {
    // A coalesced replacement belongs to the turn that asked for it, which can be a NEWER turn
    // than this entry's own: the old turn's stop event must not cancel the new turn's request.
    const queued = this.queued.get(sessionId);
    if (queued && queued.turn === turn) this.queued.delete(sessionId);
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    if (entry.turn !== turn) return;
    if (entry.state === "ready") {
      entry.state = "skipped";
      entry.reason = "turn-ended";
      entry.at = this.now();
      entry.texts = undefined;
      return;
    }
    if (entry.state === "pending") {
      entry.state = "cancelled";
      entry.reason = "turn-ended";
      entry.at = this.now();
      entry.controller.abort("turn-ended");
    }
  }

  /**
   * The turn cannot receive this answer any more, for a reason other than its end.
   *
   * Used for the cold-bank deferral, which is only discovered AFTER B was fired (that is the price
   * of not waiting for A). A pending transport is aborted — nobody will read it — and a ready
   * answer is dropped, so `claim` cannot hand it to a later step. A skip aimed at another turn is
   * ignored for the same reason `endTurn` ignores one: the next turn's step can arrive first.
   */
  skip(sessionId: string, turn: number, reason: "deferred" | "superseded" | "aborted"): void {
    const queued = this.queued.get(sessionId);
    if (queued && queued.turn === turn) this.queued.delete(sessionId);
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    if (entry.turn !== turn) return;
    if (entry.state === "pending") {
      entry.controller.abort(reason);
      entry.state = "cancelled";
      entry.reason = reason;
      entry.at = this.now();
      return;
    }
    if (entry.state === "ready") {
      entry.state = "skipped";
      entry.reason = reason;
      entry.at = this.now();
      entry.texts = undefined;
    }
  }

  /** Whether this session is holding the physical flight right now (channel C defers to it). */
  pending(sessionId: string): boolean {
    return this.flights.has(sessionId) || this.queued.has(sessionId);
  }

  /**
   * The host disposed the session: cancel anything in flight and forget its status.
   *
   * The PHYSICAL ownership is deliberately NOT forgotten. An abort is a request, not a settlement,
   * and the host can reopen the same persistent session id before the socket lands — dropping the
   * marker here let that reopened session open a SECOND transport over the first one. The flight is
   * released by its own `.finally`; until then it keeps the slot and a new request for this id is
   * coalesced behind it.
   */
  dispose(sessionId: string): void {
    const flight = this.flights.get(sessionId);
    if (flight && flight.entry.state === "pending") {
      flight.controller.abort("disposed");
      flight.entry.state = "cancelled";
      flight.entry.reason = "aborted";
      flight.entry.at = this.now();
      flight.entry.texts = undefined;
    }
    flight?.detach?.();
    this.queued.delete(sessionId);
    this.sessions.delete(sessionId);
  }

  /** What the session's last background recall did — for the status tool and diag. */
  status(sessionId: string): BackgroundRecallStatus | undefined {
    const entry = this.sessions.get(sessionId);
    if (!entry) return undefined;
    const { controller: _controller, texts: _texts, ...status } = entry;
    return status;
  }

  /** Live transports, bounded by `maxActive`. Exposed for the status tool. */
  get inFlight(): number {
    return this.active;
  }

  /**
   * Fold one settled transport in. Only a STILL-CURRENT generation may change its session's state:
   * a superseded or cancelled request that settles late is a no-op, which is what makes an
   * abort-ignoring transport harmless.
   */
  private settle(
    flight: Flight,
    outcome: { texts: string[] } | { error: unknown }
  ): void {
    // A late settlement of a flight that is no longer the live one for this id is a no-op: that is
    // what makes an abort-ignoring transport harmless.
    if (this.flights.get(flight.sessionId) !== flight) return;
    const entry = flight.entry;
    if (entry.state !== "pending") return; // superseded, cancelled or disposed meanwhile
    if ("texts" in outcome) {
      if (outcome.texts.length === 0) {
        entry.state = "skipped";
        entry.reason = "empty";
        entry.emptyAttempts += 1;
      } else {
        entry.state = "ready";
        entry.texts = outcome.texts;
        entry.facts = outcome.texts.length;
      }
    } else {
      const error = outcome.error as { name?: string } | undefined;
      entry.state = "failed";
      entry.failedAttempts += 1;
      // A deadline and a cancellation are both AbortErrors; the NAME is the only thing that tells
      // them apart, and the difference is the whole diagnosis ("too slow" vs "we gave up").
      entry.reason = error?.name === "TimeoutError" ? "timeout" : "transport";
      log.warn("hindsight", "background recall failed", {
        name: error?.name,
        turn: entry.turn,
      });
    }
    entry.at = this.now();
  }
}
