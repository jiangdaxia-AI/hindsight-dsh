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
  | "duplicate";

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
  /** Runs the request. Must honour `signal`; must not throw synchronously. */
  execute(query: string, signal: AbortSignal): Promise<string[]>;
}

interface Entry extends BackgroundRecallStatus {
  controller: AbortController;
  texts?: string[];
  /** Same attempt budgets the synchronous retrieval path uses. */
  emptyAttempts: number;
  failedAttempts: number;
}

/** Empty answers are cheap and a greeting matches nothing, so they get the larger budget. */
const EMPTY_ATTEMPTS = 5;
/** Failures may be transient; two turns is the synchronous path's budget. */
const FAILED_ATTEMPTS = 2;

export const MAX_BACKGROUND_FLIGHTS = 4;

export class BackgroundRecall {
  private readonly sessions = new Map<string, Entry>();
  private active = 0;
  private readonly maxActive: number;
  private readonly now: () => number;

  private readonly otherFlights: () => number;

  constructor(opts: { maxActive?: number; now?: () => number; otherFlights?: () => number } = {}) {
    this.maxActive = Math.max(1, opts.maxActive ?? MAX_BACKGROUND_FLIGHTS);
    this.otherFlights = opts.otherFlights ?? (() => 0);
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * Ask the bank for THIS turn's prompt, without holding the step.
   *
   * A second prompt in the same turn is genuine steering: the older question is no longer the one
   * being answered, so its request is aborted and its answer can never be delivered.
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
    const generation = (existing?.generation ?? 0) + 1;
    const emptyAttempts = existing?.emptyAttempts ?? 0;
    const failedAttempts = existing?.failedAttempts ?? 0;
    if (this.active + this.otherFlights() >= this.maxActive) {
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
    this.active += 1;
    // The transport starts AT the step (not on a later microtask): the request is the point of the
    // feature, and a synchronous throw is an ordinary failure, not a crash.
    let flight: Promise<string[]>;
    try {
      flight = request.execute(request.query, controller.signal);
    } catch (error) {
      flight = Promise.reject(error);
    }
    void flight
      .then(
        (texts) => this.settle(request.sessionId, entry, { texts }),
        (error: unknown) => this.settle(request.sessionId, entry, { error })
      )
      .finally(() => {
        this.active = Math.max(0, this.active - 1);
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
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.turn !== turn) return;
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

  /** The host disposed the session: cancel anything in flight and forget the entry. */
  dispose(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (entry && entry.state === "pending") entry.controller.abort("disposed");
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
    sessionId: string,
    entry: Entry,
    outcome: { texts: string[] } | { error: unknown }
  ): void {
    const current = this.sessions.get(sessionId);
    if (current !== entry) return;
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
