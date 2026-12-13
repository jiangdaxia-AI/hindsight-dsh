import { MAX_BACKGROUND_FLIGHTS } from "./background-recall";

type Run = (query: string, signal: AbortSignal) => Promise<string[]>;
interface Candidate {
  turn: number;
  step: number;
  query: string;
  run: Run;
  live(): boolean;
  /** B has priority: while the prompt channel holds this session's flight, C must wait. */
  blocked?(): boolean;
}
interface Ready {
  turn: number;
  step: number;
  texts: string[];
}
interface Entry {
  flight?: AbortController;
  pending?: Candidate;
  ready: Ready[];
  /** The last result this session's assistant channel did not deliver, as a category. */
  last?: "injected" | "duplicate";
  /** The host's session id, when it supplied one: the cross-channel slot check is keyed by it. */
  sessionId?: string;
}

/** One LIVE physical transport, captured so settlement always publishes to the asking entry. */
interface Flight {
  session: object;
  entry: Entry;
  controller: AbortController;
}

// Leave room for one more speculative result without replacing the oldest unread one.
const MAX_READY = 2;

/**
 * Read a committed normal tool-bearing continuation, never a delta or a final prose reply.
 *
 * This is channel C's query: the text the model itself just wrote BEFORE calling a tool. It is in
 * the transcript already, so it describes what the turn is actually doing — a far better retrieval
 * query than the user's opening prompt once several tool calls have happened.
 */
export function intermediateText(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return;
  const data = value as { interrupted?: unknown; message?: { role?: unknown; content?: unknown }; stream?: unknown };
  if ((data.interrupted !== undefined && data.interrupted !== false) || data.message?.role !== "assistant" ||
      !Array.isArray(data.message.content) || !Array.isArray(data.stream)) return;
  let finish: unknown;
  for (const record of data.stream) {
    if (record?.type === "chunk" && record.chunk?.type === "finish") finish = record.chunk.reason?.kind;
  }
  if (finish !== "tool-calls" ||
      !data.message.content.some((block) => block?.type === "tool-call")) return;
  return data.message.content.filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string).join("\n").trim() || undefined;
}

/**
 * Channel C: one physical flight per durable session id (or per session object when the host
 * supplies no id), even if an old turn's transport is slow to abort and the host reopens the
 * session as a NEW object.
 *
 * The scheduling invariants live here rather than in the host:
 *  - ONE flight per session id (`activeById`), so C never doubles B or itself — `busyFor` reads the
 *    same lease and keeps B's cross-channel check honest;
 *  - the live lease is released only when the transport actually SETTLES; `stop()` aborts and drops
 *    status, never ownership;
 *  - a candidate that arrives while the id's lease (or its own B) holds the session is that id's ONE
 *    latest waiter, but ONLY if the shared pool had room when it arrived; a candidate that arrives
 *    at the bound is refused on the spot, and that refusal also invalidates the id's older waiter;
 *  - a candidate admitted below the bound is started by the settling flight's `finally` even if the
 *    pool has filled meanwhile, so B-first handoff is not mistaken for an arrival at the bound;
 *  - `onSettled` runs BEFORE the waiter, so a prompt request coalesced behind C gets the slot first;
 *  - coalescing: `offer` REPLACES the pending candidate with the newest text, because an answer to
 *    text the model has already moved past is worth less than the latest one;
 *  - at most {@link MAX_READY} unread results, and every one is bound to its asking turn — a later
 *    turn cannot take it (`take` checks `turn` AND `step`).
 */
export class AssistantRecall {
  private entries = new Map<object, Entry>();
  private active = new Set<object>();
  /** Durable session id -> the ONE live transport, from start until settlement. */
  private readonly activeById = new Map<string, Flight>();
  /**
   * Durable id -> the newest candidate waiting for that live lease. One entry per id, not a queue:
   * `offer` replaces it, `stop`/turn end drops it when it still refers to that object's entry.
   */
  private readonly waiterById = new Map<string, { session: object; entry: Entry }>();

  get inFlight(): number { return this.active.size; }

  /**
   * @param promptFlights - live transports of the prompt channel (the shared pool bound).
   * @param onSettled - called with the session id when a flight settles, so a prompt request that
   *   was coalesced behind it can finally start. Without it a cancelled C would leave B queued
   *   forever, which trades one broken invariant for another.
   */
  constructor(
    private readonly promptFlights: () => number,
    private readonly onSettled?: (sessionId: string) => void
  ) {}

  /** Whether this session id currently owns a physical assistant transport. */
  busyFor(sessionId: string): boolean {
    return this.activeById.has(sessionId);
  }

  offer(
    session: object,
    turn: number,
    step: number,
    query: string,
    run: Run,
    live: () => boolean,
    blocked?: () => boolean,
    sessionId?: string
  ): void {
    let entry = this.entries.get(session);
    if (!entry) this.entries.set(session, entry = { ready: [] });
    if (sessionId !== undefined) entry.sessionId = sessionId;
    if (!this.hasRoom()) {
      // Arrival policy: a candidate that arrives at the bound is refused HERE, not parked behind the
      // id's own C or B flight. The refusal is terminal, and it also drops the id's older waiter, so
      // neither the older body nor this newest text can start later from a settlement or a pump.
      entry.pending = undefined;
      if (sessionId !== undefined) this.refuseWaiter(sessionId);
      return;
    }
    entry.pending = { turn, step, query, run, live, blocked };
    this.start(session, entry);
  }

  /**
   * Start a candidate that was waiting for the shared flight. The host calls this when B settles:
   * without it a candidate that arrived while B was in flight would sit until the next assistant
   * message, which may never come in the same turn.
   */
  pump(session: object): void {
    const entry = this.entries.get(session);
    if (entry) this.start(session, entry);
  }

  /**
   * Take this turn's ready result, if this step may carry it.
   *
   * A result is eligible only in its asking turn and on a LATER step. `accept` is the caller's
   * cross-channel dedup: returning `"duplicate"` consumes the result (so the next one can start)
   * without handing anything to the model, which is the honest report for "the model already read
   * this fact from another channel".
   */
  take(
    session: object,
    turn: number,
    step: number,
    accept?: (texts: string[]) => "take" | "duplicate"
  ): string[] | undefined {
    const entry = this.entries.get(session);
    if (!entry) return;
    const ready = entry.ready[0];
    if (!ready || ready.turn !== turn || ready.step >= step) return;
    entry.ready.shift();
    const verdict = accept?.(ready.texts) ?? "take";
    if (verdict === "duplicate") {
      entry.last = "duplicate";
      this.start(session, entry);
      return;
    }
    entry.last = "injected";
    this.start(session, entry);
    return ready.texts;
  }

  /** What the last assistant-channel result did — for the status tool. Never carries text. */
  status(session: object): { unread: number; last?: "injected" | "duplicate" } {
    const entry = this.entries.get(session);
    return { unread: entry?.ready.length ?? 0, ...(entry?.last ? { last: entry.last } : {}) };
  }

  stop(session: object): void {
    const entry = this.entries.get(session);
    this.entries.delete(session);
    if (!entry) return; // a late second stop of the object this run already dropped is a no-op
    entry.flight?.abort();
    // Drop a waiter only when it STILL refers to this object's entry. A reopened session's newer
    // waiter must survive a late stop of the object it replaced.
    const id = entry.sessionId;
    if (id !== undefined && this.waiterById.get(id)?.entry === entry) this.waiterById.delete(id);
  }

  detach(): void {
    // Configuration retires candidates, not physical ownership. Late completion still releases
    // its lease, but cannot pump a candidate from the retired generation.
    this.entries.clear(); this.waiterById.clear();
  }
  clear(): void {
    for (const session of [...this.entries.keys()]) this.stop(session);
    // A stopped object's entry is gone, but its transport (and any waiter left by a host that
    // never re-requested) is not: abort what settlement still owns and forget the waiters.
    for (const flight of this.activeById.values()) flight.controller.abort();
    this.waiterById.clear();
  }

  private start(session: object, entry: Entry): void {
    const candidate = entry.pending;
    if (entry.ready.length >= MAX_READY || !candidate) return;
    const id = entry.sessionId;
    // Durable-id ownership: another object with the same id may hold the live lease. Keep this
    // candidate as that id's ONE latest waiter rather than opening a second transport over it.
    if (id !== undefined && this.activeById.has(id)) {
      this.waiterById.set(id, { session, entry });
      return;
    }
    if (this.active.has(session)) return;
    // B priority: a session with the prompt channel in flight does not also run C. The waiter is
    // started by whichever flight settles first; both re-check the block here.
    if (candidate.blocked?.()) {
      if (id !== undefined) this.waiterById.set(id, { session, entry });
      return;
    }
    if (!candidate.live()) {
      entry.pending = undefined;
      this.dropWaiter(id, session, entry);
      return;
    }
    // Admission was decided when this candidate ARRIVED (see `offer`). The pool filling while it
    // waited — typically B taking the slot C just released — must not turn a below-bound admission
    // into a terminal refusal, so keep it for the next settle/pump instead of dropping it.
    if (!this.hasRoom()) {
      if (id !== undefined) this.waiterById.set(id, { session, entry });
      return;
    }
    entry.pending = undefined;
    const controller = new AbortController();
    entry.flight = controller;
    this.active.add(session);
    const flight: Flight = { session, entry, controller };
    if (id !== undefined) {
      this.activeById.set(id, flight);
      this.dropWaiter(id, session, entry);
    }
    void (async () => {
      try {
        const texts = await candidate.run(candidate.query, controller.signal);
        // Publish to the entry that ASKED, never a reopened object's entry, and only while this
        // flight is still the one in hand: abort is not settlement, but an aborted result is dead.
        if (!controller.signal.aborted && candidate.live() && texts.length) {
          entry.ready.push({ turn: candidate.turn, step: candidate.step, texts });
        }
      } catch {
        // A failed speculative recall must not affect the model's natural steps.
      } finally {
        this.active.delete(session);
        if (id !== undefined && this.activeById.get(id) === flight) this.activeById.delete(id);
        entry.flight = undefined;
        if (id !== undefined) {
          // The physical slot is free: a prompt request coalesced behind this one starts FIRST, so
          // a fresh C candidate cannot keep taking the slot B has been waiting for.
          this.onSettled?.(id);
          this.startWaiter(id);
        } else {
          const current = this.entries.get(session);
          if (current) this.start(session, current);
        }
      }
    })();
  }

  /** Whether the shared host pool has room for one more physical transport. */
  private hasRoom(): boolean {
    return this.active.size + this.promptFlights() < MAX_BACKGROUND_FLIGHTS;
  }

  /** Forget a waiter that still refers to this object's entry; a newer one stays. */
  private dropWaiter(id: string | undefined, session: object, entry: Entry): void {
    if (id === undefined) return;
    const waiter = this.waiterById.get(id);
    if (waiter && waiter.session === session && waiter.entry === entry) this.waiterById.delete(id);
  }

  /**
   * A same-id request refused at arrival also invalidates that id's older waiter: the host has
   * already refused the newest request, so an older admitted body must not start in its place.
   */
  private refuseWaiter(id: string): void {
    const older = this.waiterById.get(id);
    if (!older) return;
    this.waiterById.delete(id);
    older.entry.pending = undefined;
  }

  /** Start the current waiter for an id, if it is still that id's newest pending candidate. */
  private startWaiter(id: string): void {
    const waiter = this.waiterById.get(id);
    if (!waiter) return;
    if (this.entries.get(waiter.session) !== waiter.entry || !waiter.entry.pending) {
      this.waiterById.delete(id);
      return;
    }
    this.start(waiter.session, waiter.entry);
  }
}
