import { randomUUID } from "node:crypto";
import { buildContextualQuery } from "../vendor/coding-agents/src/core/contextual-query";
import type { ContextWindowSnapshot } from "./contextual-inspector";
import { ContextualStorage, ContextualCleanupError } from "./contextual-storage";
import { ContextualRecall, type ContextualConfig, type ContextualTransport } from "../vendor/coding-agents/src/core/contextual-recall";
import { factKey } from "../vendor/coding-agents/src/core/contextual-journal";
export interface ContextualMessage { id?: string; role: "user"; content: { type: string; text?: string }[]; source: { kind: string } }
export interface ContextualSession {
  header: { id: string }; snapshotEvents?(): readonly ContextualEvent[]; events?: readonly ContextualEvent[];
}
export interface ContextualEvent { seq?: number; type?: string; data?: unknown }
export interface ContextualComposition {
  /** Explicit host-composition attestation, not inferred from flush=true/listener count. */
  readonly verifiedWriter: true;
  /** Must checkpoint this exact live session prefix. false is never a successful ACK. */
  flush(session: ContextualSession): Promise<boolean>;
  /** Read the durable prefix via the composition's public session persistence reader. */
  durableEvents(session: ContextualSession): Promise<readonly ContextualEvent[]>;
}
export interface ContextualOptions {
  storage: ContextualStorage; config: ContextualConfig; transport: ContextualTransport;
  composition: ContextualComposition; sessionBytes: number; maxCaptureBytes: number;
}
/** Supported production supplier: public live sessions.flush plus read-only sessionPersistence.
 * Merely constructing this supplier does NOT attest an active writer: every delivery must
 * still pass positive flush AND read back the exact durable message before adapter dispatch. */
export function contextualCompositionFromServices(services: {
  sessions: { flush(session: ContextualSession): Promise<boolean> };
  sessionPersistence: { open(id: string, access: "read"): Promise<{ read(): Promise<{ events: readonly ContextualEvent[] }>; close(): Promise<void> }> };
}): ContextualComposition {
  if (!services.sessions?.flush || !services.sessionPersistence?.open) throw new Error("Contextual persistence capability unavailable");
  return {
    verifiedWriter: true,
    flush: session => services.sessions.flush(session),
    async durableEvents(session) {
      const reader = await services.sessionPersistence.open(session.header.id, "read");
      try { return (await reader.read()).events; } finally { await reader.close(); }
    },
  };
}
const eventsOf = (s: ContextualSession) => s.snapshotEvents?.() ?? s.events ?? [];
// Match the engine's immutable configure capture, including callable compatibility policy.
const inspectionPolicy = (config: ContextualConfig): ContextualConfig => ({ ...config, allowed: [...config.allowed], triggers: { ...config.triggers }, namespace: { ...config.namespace },
  bounds: { ...config.bounds, ...(config.bounds.compatibility ? { compatibility: { ...config.bounds.compatibility } } : {}) } });
function messageOf(e: ContextualEvent): ContextualMessage | undefined {
  return (e.type === "user/message" ? e.data : e.type === "assistant/message" ? (e.data as { message?: unknown })?.message : undefined) as ContextualMessage | undefined;
}
function contains(events: readonly ContextualEvent[], id: string, text?: string): boolean {
  return events.some(e => {
    const message = messageOf(e);
    return e.type === "user/message" && message?.id === id && message.source.kind === "plugin:hindsight" &&
      (text === undefined || message.content.filter(b => b.type === "text").map(b => b.text ?? "").join("\n") === text);
  });
}
/** Internal opt-in only. Does not install a writer, checkpoint policy, timer, inbox or model wake. */
export class ContextualDsh {
  private owners = new Map<string, Promise<{ engine: ContextualRecall; session: ContextualSession }>>();
  private appliedPolicies = new WeakMap<ContextualRecall, ContextualConfig>();
  readonly failures = new Map<string, unknown>();
  private closed = new WeakSet<ContextualSession>();
  private closingSessions = new WeakSet<ContextualSession>();
  private closingIds = new Set<string>();
  private openedByUs = new Set<string>();
  private cleanup = new Map<string, () => Promise<void>>();
  private initErrors = new WeakSet<object>();
  private active = new Map<string, Set<Promise<void>>>();
  private recovering = new Map<string, Promise<void>>();
  private busy = new Set<string>();
  private suspended = false;
  private disposing = false;
  private reconcileQueues = new Map<string, { tail: Promise<void> }>();
  private reconcileTasks = new Map<string, Set<Promise<void>>>();
  private queues = new Map<string, { tail: Promise<void>; count: number }>();
  /** Observe only an already-created live engine; never initialize/replay/settle it. */
  async inspect(sessionId: string): Promise<ContextWindowSnapshot | undefined> {
    const pending = this.owners.get(sessionId);
    if (!pending || this.disposing) return undefined;
    const { engine, session } = await pending;
    if (this.closed.has(session) || this.closingSessions.has(session) || this.closingIds.has(sessionId)) return undefined;
    const config = this.appliedPolicies.get(engine);
    if (!config) return undefined;
    const window = engine.window(), state = engine.journal.state;
    const remaining = new Set(window.map(entry => entry.entryId));
    const completed = new Map<string, "low" | "mid" | "high">();
    // Searches are serialized. Newest successful source provenance wins, independent
    // of fact delivery/ACK (including an empty successful transport response).
    for (const search of [...state.searches.values()].reverse()) {
      if (!state.successes.has(search.searchId) || search.namespace.backendContextIdentity !== config.namespace.backendContextIdentity || search.namespace.bankId !== config.namespace.bankId) continue;
      for (const id of search.query.I) {
        if (!remaining.delete(id)) continue;
        if (search.budget) completed.set(id, search.budget);
      }
      if (!remaining.size) break;
    }
    const entries = window.map(entry => {
      const match = /^event-(\d+)$/.exec(entry.entryId), completedRecallBudget = completed.get(entry.entryId);
      return { ...entry, ...(match ? { seq: Number(match[1]) } : {}), ...(completedRecallBudget ? { completedRecallBudget } : {}) };
    });
    return {
      entries, query: buildContextualQuery(entries, config.bounds), recall: engine.inspectRecall(),
      policy: { enabled: config.enabled, windowSize: 12, allowed: [...config.allowed], maxCodePoints: config.bounds.maxCodePoints,
        maxResultBytes: config.maxResultBytes, attention: { enabled: true, focusEntries: config.attention.focusEntries,
          selectedEntries: config.attention.selectedEntries, maxEntries: config.attention.maxEntries },
        ...(config.bounds.compatibility ? { compatibilityMaxCost: config.bounds.compatibility.maxCost } : {}) },
    };
  }
  /** Project only permitted prose before admitting any storage owner or staging work. */
  private project(event: ContextualEvent) {
    const kind = event.type === "user/message" ? "user_text" as const : event.type === "assistant/message" ? "assistant_text" as const : undefined;
    if (!this.options.config.enabled || !kind || !this.options.config.allowed.includes(kind)) return;
    const message = messageOf(event);
    if (!message || (kind === "user_text" && message.source?.kind !== "user")) return;
    const text = message.content.filter(b => b.type === "text").map(b => b.text ?? "").join("\n");
    if (!text.trim()) return;
    return { seq: event.seq, kind, text };
  }
  private gap(session: ContextualSession, message: string): Error {
    const error = new Error(message), id = session.header.id;
    this.recordFailure(id, error);
    void this.owners.get(id)?.then(o => o.engine.stop()).catch(() => {});
    return error;
  }
  private recordFailure(id: string, error: unknown) {
    if (!this.failures.has(id)) this.failures.set(id, error);
  }
  private markInit(error: unknown) {
    if (typeof error === "object" && error !== null) this.initErrors.add(error);
  }
  private isInit(error: unknown): boolean {
    return typeof error === "object" && error !== null && this.initErrors.has(error);
  }
  /** Remember intrinsic replay gaps even when owner initialization fails alongside them. */
  private recordIntrinsicGaps(session: ContextualSession, events: readonly ContextualEvent[]) {
    if (this.failures.has(session.header.id)) return;
    for (const event of events) {
      const entry = this.project(event);
      if (!entry) continue;
      if (Buffer.byteLength(entry.text) > this.options.maxCaptureBytes) { this.gap(session, "Contextual capture gap: byte quota"); return; }
      if (!Number.isSafeInteger(entry.seq)) { this.gap(session, "Contextual event identity absent"); return; }
    }
  }
  private recordGapsBesideInitFailure(session: ContextualSession) {
    try { this.recordIntrinsicGaps(session, eventsOf(session)); }
    catch (error) { this.recordFailure(session.header.id, error); }
  }
  /** Track an admitted operation until its work settles so close can drain it without holding locks over next(). */
  private withActive<T>(id: string, work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const marker = new Promise<void>(resolve => { release = resolve; });
    let set = this.active.get(id);
    if (!set) { set = new Set(); this.active.set(id, set); }
    set.add(marker);
    let result: Promise<T>;
    try { result = work(); }
    catch (error) { result = Promise.reject(error); }
    return result.finally(() => { set!.delete(marker); release(); if (!set!.size) this.active.delete(id); });
  }
  private async captureProjected(session: ContextualSession, entry: NonNullable<ReturnType<ContextualDsh["project"]>>, trigger = true) {
    const id = session.header.id;
    if (Buffer.byteLength(entry.text) > this.options.maxCaptureBytes) throw this.gap(session, "Contextual capture gap: byte quota");
    if (!Number.isSafeInteger(entry.seq)) throw this.gap(session, "Contextual event identity absent");
    const { engine } = await this.owner(session), entryId = `event-${entry.seq}`;
    try {
      if (!engine.journal.state.entries.some(e => e.entryId === entryId)) await engine.add({ entryId, kind: entry.kind, text: entry.text }, trigger);
    } catch (error) {
      if (!this.isInit(error)) this.recordFailure(id, error);
      throw error;
    }
  }
  constructor(private readonly options: ContextualOptions) {
    if (options.composition?.verifiedWriter !== true || !options.composition.flush || !options.composition.durableEvents) throw new Error("Contextual writer composition unverified");
  }
  private eventsBefore(session: ContextualSession, current: ContextualEvent): readonly ContextualEvent[] {
    const events = eventsOf(session);
    const index = events.indexOf(current);
    if (index >= 0) return events.slice(0, index);
    if (Number.isSafeInteger(current.seq)) return events.filter(event => Number.isSafeInteger(event.seq) && (event.seq as number) < (current.seq as number));
    return events.filter(event => event !== current);
  }
  /** Restore missed prior events in journal order before admitting the current fresh event. */
  private async captureWithRecovery(session: ContextualSession, event: ContextualEvent) {
    const entry = this.project(event);
    if (!entry) return;
    const prior = this.eventsBefore(session, event);
    try {
      for (const priorEvent of prior) {
        const projected = this.project(priorEvent);
        if (!projected || projected.seq === entry.seq) continue;
        await this.captureProjected(session, projected, false);
      }
      await this.captureProjected(session, entry, true);
    } catch (error) {
      if (this.isInit(error)) this.recordIntrinsicGaps(session, [...prior, event]);
      throw error;
    }
  }
  private async replayEvents(session: ContextualSession, events: readonly ContextualEvent[]) {
    for (const event of events) {
      const entry = this.project(event);
      if (entry) await this.captureProjected(session, entry, false);
    }
  }
  private async replayAll(session: ContextualSession) {
    await this.replayEvents(session, eventsOf(session));
  }
  private owner(session: ContextualSession) {
    if (this.closed.has(session)) throw new Error("Contextual generation disposed");
    const id = session.header.id;
    let pending = this.owners.get(id);
    if (!pending) {
      pending = (async () => {
        let journal: Awaited<ReturnType<ContextualStorage["open"]>>;
        try {
          journal = await this.options.storage.open(id, this.options.sessionBytes);
        } catch (error) {
          this.markInit(error);
          // Open phase: only storage's explicit cleanup signal owns a retained failed handle.
          if (error instanceof ContextualCleanupError) this.cleanup.set(id, error.cleanup);
          throw error;
        }
        this.openedByUs.add(id);
        this.cleanup.delete(id);
        try {
          const engine = new ContextualRecall(journal, this.options.config, this.options.transport);
          this.appliedPolicies.set(engine, inspectionPolicy(this.options.config));
          engine.suspend(this.suspended || this.closingSessions.has(session) || this.closingIds.has(id));
          // Admitted work is drained by close before the generation is marked closed; only a
          // generation already closed after its drain must refuse to initialize.
          if (this.closed.has(session)) { engine.stop(); throw new Error("Contextual generation disposed"); }
          return { engine, session };
        } catch (error) {
          this.markInit(error);
          try { await this.options.storage.close(id); this.openedByUs.delete(id); }
          catch (closeError) {
            const aggregate = new AggregateError([error, closeError], "Contextual owner initialization and disposal failed");
            this.markInit(aggregate);
            throw aggregate;
          }
          throw error;
        }
      })();
      this.owners.set(id, pending);
      const current = pending;
      // Delete only this exact rejected initialization so a later permitted entry can retry.
      pending.catch(() => { if (this.owners.get(id) === current) this.owners.delete(id); });
    }
    return pending.then(owner => { if (owner.session !== session) throw new Error("Contextual session owner conflict"); return owner; });
  }
  async suspend(value: boolean): Promise<void> {
    // Set before the first await: owners still opening inherit this state before any add/check.
    this.suspended = value;
    const errors: unknown[] = [];
    for (const owner of [...this.owners.values()]) {
      try { (await owner).engine.suspend(this.suspended); }
      catch (error) { errors.push(error); }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Contextual owner suspension failed");
  }
  async settle(): Promise<void> {
    // Queue objects are mutable; snapshot their actual tails. Recheck after every await phase
    // so work enqueued while storage opens or a physical request settles cannot escape drain.
    for (;;) {
      const queueTails = [...this.queues.values()].map(queue => queue.tail);
      const reconcileTails = [...this.reconcileQueues.values()].map(queue => queue.tail);
      const active = [...this.active.values()].flatMap(set => [...set]);
      const tasks = [...this.reconcileTasks.values()].flatMap(set => [...set]);
      const owners = [...this.owners.entries()];
      await Promise.allSettled([...queueTails, ...reconcileTails, ...active, ...tasks]);
      const settled = await Promise.allSettled(owners.map(async ([, pending]) => { const owner = await pending; await owner.engine.settle(); }));
      const errors = settled.flatMap(result => result.status === "rejected" && !this.isInit(result.reason) ? [result.reason] : []);
      if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, "Contextual settle failed");
      const currentQueueTails = [...this.queues.values()].map(queue => queue.tail);
      const currentReconcileTails = [...this.reconcileQueues.values()].map(queue => queue.tail);
      const currentActive = [...this.active.values()].flatMap(set => [...set]);
      const currentTasks = [...this.reconcileTasks.values()].flatMap(set => [...set]);
      const currentOwners = [...this.owners.entries()];
      const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, index) => value === b[index]);
      if (same(queueTails, currentQueueTails) && same(reconcileTails, currentReconcileTails) && same(active, currentActive) &&
          same(tasks, currentTasks) && same(owners.map(entry => entry[1]), currentOwners.map(entry => entry[1]))) return;
    }
  }
  async configure(config: ContextualConfig, transport?: ContextualTransport): Promise<void> {
    // Engine captures config and namespace at physical dispatch; configuring never starts a search.
    this.options.config = config;
    if (transport) this.options.transport = transport;
    const errors: unknown[] = [];
    for (const owner of [...this.owners.values()]) {
      try {
        const { engine } = await owner;
        engine.configure(config, transport);
        this.appliedPolicies.set(engine, inspectionPolicy(config));
      } catch (error) { errors.push(error); }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Contextual owner configuration failed");
  }
  async closeAll(): Promise<void> {
    this.disposing = true;
    this.suspended = true;
    await Promise.allSettled([...this.owners.values()].map(async pending => (await pending).engine.suspend(true)));
    const ids = new Set<string>([...this.owners.keys(), ...this.openedByUs, ...this.cleanup.keys(), ...this.queues.keys(), ...this.reconcileQueues.keys(), ...this.active.keys()]);
    const results = await Promise.allSettled([...ids].map(id => this.closeId(id)));
    const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "Contextual owners disposal failed");
  }
  private reconcile(session: ContextualSession, closedAttempt: boolean): Promise<void> {
    // One FIFO reconcile queue per session. Each request keeps its own closedAttempt flag and
    // reads prepared state only when its turn starts; different flags are never merged.
    const id = session.header.id;
    const queue = this.reconcileQueues.get(id) ?? { tail: Promise.resolve() };
    const run = queue.tail.then(() => this.reconcileOwned(session, closedAttempt));
    queue.tail = run.then(() => {}, () => {});
    this.reconcileQueues.set(id, queue);
    const tasks = this.reconcileTasks.get(id) ?? new Set<Promise<void>>();
    tasks.add(run); this.reconcileTasks.set(id, tasks);
    const done = () => { tasks.delete(run); if (!tasks.size) this.reconcileTasks.delete(id); };
    run.then(done, done);
    return run;
  }
  private async reconcileOwned(session: ContextualSession, closedAttempt: boolean) {
    const id = session.header.id;
    try {
      if (this.failures.has(id)) throw this.failures.get(id);
      const { engine } = await this.owner(session), journal = engine.journal;
      for (const prep of journal.state.prepared.values()) {
        const result = journal.state.pending.find(p => p.searchId === prep.searchId);
        if (!result) throw new Error("Contextual prepared result missing");
        const text = prep.ids.map(factId => result.facts.find(f => f.id === factId)?.text ?? "").join("\n\n");
        if (contains(eventsOf(session), prep.messageId, text)) {
          const positive = await this.options.composition.flush(session);
          if (!positive) throw new Error("Contextual checkpoint has no writer");
          if (!contains(await this.options.composition.durableEvents(session), prep.messageId, text)) throw new Error("Contextual checkpoint prefix unconfirmed");
          await journal.append({ type: "admitted", deliveryId: prep.deliveryId });
        } else if (contains(await this.options.composition.durableEvents(session), prep.messageId, text)) {
          await journal.append({ type: "admitted", deliveryId: prep.deliveryId });
        } else if (closedAttempt) await journal.append({ type: "released", deliveryId: prep.deliveryId });
      }
    } catch (error) {
      if (!this.isInit(error)) this.recordFailure(id, error);
      throw error;
    }
  }
  async capture(session: ContextualSession, event: ContextualEvent): Promise<void> {
    const id = session.header.id;
    if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) throw new Error("Contextual generation disposed");
    const entry = this.project(event);
    if (!entry) return;
    await this.withActive(id, async () => {
      if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) throw new Error("Contextual generation disposed");
      try { await this.captureWithRecovery(session, event); }
      catch (error) {
        if (this.isInit(error)) this.recordGapsBesideInitFailure(session);
        else this.recordFailure(id, error);
        throw error;
      }
    });
  }
  async tool(session: ContextualSession, callId: string, summary: string | undefined): Promise<void> {
    const id = session.header.id;
    if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) throw new Error("Contextual generation disposed");
    if (!this.options.config.enabled || !this.options.config.allowed.includes("tool_title") || !summary?.trim()) return;
    await this.withActive(id, async () => {
      if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) throw new Error("Contextual generation disposed");
      const { engine } = await this.owner(session), entryId = `tool-${callId}`;
      if (!callId || Buffer.byteLength(summary) > this.options.maxCaptureBytes) { engine.stop(); throw new Error("Contextual tool capture gap"); }
      if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) throw new Error("Contextual generation disposed");
      if (!engine.journal.state.entries.some(e => e.entryId === entryId)) await engine.add({ entryId, kind: "tool_title", text: summary });
    });
  }
  async preStep(session: ContextualSession, signal: AbortSignal, next: () => Promise<{ kind: string; messages?: ContextualMessage[] }>) {
    const id = session.header.id;
    if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) throw new Error("Contextual generation disposed");
    if (!this.options.config.enabled || this.suspended) return next();
    if (this.busy.has(id)) throw new Error("Concurrent contextual pre-step");
    this.busy.add(id);
    try {
      let engine: ContextualRecall;
      try {
        const recovery = this.withActive(id, () => this.recoverForStep(session));
        const settled = recovery.then(() => {}, () => {});
        this.recovering.set(id, settled);
        try { engine = await recovery; }
        finally { if (this.recovering.get(id) === settled) this.recovering.delete(id); }
      } catch (error) {
        if (this.isInit(error)) this.recordGapsBesideInitFailure(session);
        else this.recordFailure(id, error);
        throw error;
      }
      // Do not hold any lock or active token across arbitrary downstream next(), which may tear down.
      const decision = await next();
      if (decision.kind !== "enter" || signal.aborted || this.disposing || this.closingSessions.has(session) || this.closed.has(session) || this.closingIds.has(id)) return decision;
      try {
        return await this.withActive(id, async () => {
          if (signal.aborted || this.disposing || this.closingSessions.has(session) || this.closed.has(session) || this.closingIds.has(id)) return decision;
          const state = engine.journal.state;
          const reserved = new Set([...state.prepared.values()].flatMap(p => {
            const result = state.pending.find(r => r.searchId === p.searchId);
            return result ? p.ids.map(factId => factKey(result.namespace, factId)) : [];
          }));
          for (const result of state.pending) {
            if (result.namespace.backendContextIdentity !== this.options.config.namespace.backendContextIdentity || result.namespace.bankId !== this.options.config.namespace.bankId) continue;
            const facts = result.facts.filter(f => !state.delivered.has(factKey(result.namespace, f.id)) && !reserved.has(factKey(result.namespace, f.id)));
            if (!facts.length) continue;
            const deliveryId = randomUUID(), messageId = randomUUID();
            await engine.journal.append({ type: "prepared", deliveryId, messageId, searchId: result.searchId, ids: facts.map(f => f.id) });
            if (signal.aborted || this.disposing || this.closingSessions.has(session) || this.closed.has(session) || this.closingIds.has(id)) {
              await engine.journal.append({ type: "released", deliveryId });
              return decision;
            }
            return { ...decision, messages: [...(decision.messages ?? []), { id: messageId, role: "user" as const, source: { kind: "plugin:hindsight" }, content: [{ type: "text", text: facts.map(f => f.text).join("\n\n") }] }] };
          }
          return decision;
        });
      } catch (error) {
        if (!this.isInit(error)) this.recordFailure(id, error);
        throw error;
      }
    }
    finally { this.busy.delete(id); }
  }
  private async recoverForStep(session: ContextualSession): Promise<ContextualRecall> {
    const id = session.header.id;
    await this.queues.get(id)?.tail;
    if (this.failures.has(id)) throw this.failures.get(id);
    const { engine } = await this.owner(session);
    // A new serial driver attempt closes the previous reservation. Restore starts here too.
    await this.reconcile(session, true);
    await this.replayAll(session);
    return engine;
  }
  /** Awaited llm/stream wrapper: both ordinary and prepared calls pass here. */
  async beforeModel(sessionId: string): Promise<void> {
    if (this.disposing || this.closingIds.has(sessionId)) throw new Error("Contextual generation disposed");
    const recovery = this.recovering.get(sessionId);
    if (recovery) await recovery;
    await this.queues.get(sessionId)?.tail;
    if (this.disposing || this.closingIds.has(sessionId)) throw new Error("Contextual generation disposed");
    const pending = this.owners.get(sessionId);
    if (!pending) throw new Error("Contextual model session owner unavailable");
    await this.withActive(sessionId, async () => {
      if (this.disposing || this.closingIds.has(sessionId)) throw new Error("Contextual generation disposed");
      try {
        const { session } = await pending;
        if (this.failures.has(sessionId)) throw this.failures.get(sessionId);
        await this.reconcile(session, false);
      } catch (error) {
        if (!this.isInit(error)) this.recordFailure(sessionId, error);
        throw error;
      }
    });
  }
  /** Called on a natural closed driver boundary, never on a bare AbortSignal. */
  async boundary(session: ContextualSession): Promise<void> {
    const id = session.header.id;
    if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) throw new Error("Contextual generation disposed");
    await this.withActive(id, async () => {
      if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) throw new Error("Contextual generation disposed");
      try {
        await this.queues.get(id)?.tail;
        if (this.failures.has(id)) throw this.failures.get(id);
        await this.replayAll(session);
        if (this.failures.has(id)) throw this.failures.get(id);
        await this.reconcile(session, true);
      } catch (error) {
        if (this.isInit(error)) this.recordGapsBesideInitFailure(session);
        else this.recordFailure(id, error);
        throw error;
      }
    });
  }
  committed(session: ContextualSession, event: ContextualEvent): Promise<void> {
    const id = session.header.id;
    if (this.disposing || this.closingSessions.has(session) || this.closingIds.has(id) || this.closed.has(session)) return Promise.resolve();
    if (!this.options.config.enabled) return Promise.resolve();
    const entry = this.project(event);
    const boundary = event.type === "step/end" || event.type === "turn/end";
    if (!entry && !boundary) return Promise.resolve();
    // Boundaries are a coalesced control signal, not permitted text or capture quota.
    if (!entry) {
      if (!this.owners.has(id) && !this.queues.has(id)) return Promise.resolve();
      const queue = this.queues.get(id) ?? { tail: Promise.resolve(), count: 0 };
      if (queue.count >= this.options.config.maxStagedEntries) { this.gap(session, "Contextual boundary staging quota"); return Promise.resolve(); }
      return this.enqueue(id, async () => {
        if (this.failures.has(id)) return;
        try {
          // Restore only events that precede this boundary; a later fresh event keeps its trigger.
          await this.replayEvents(session, this.eventsBefore(session, event));
          if (this.failures.has(id)) throw this.failures.get(id);
          await this.reconcile(session, true);
          await (await this.owner(session)).engine.boundary(event.type === "step/end" ? "stepEnd" : "turnEnd");
        } catch (error) {
          if (this.isInit(error)) { this.recordGapsBesideInitFailure(session); throw error; }
          this.recordFailure(id, error);
        }
      });
    }
    if (Buffer.byteLength(entry.text) > this.options.maxCaptureBytes) {
      this.gap(session, "Contextual capture gap: byte quota"); return Promise.resolve();
    }
    const queue = this.queues.get(id) ?? { tail: Promise.resolve(), count: 0 };
    if (queue.count >= this.options.config.maxStagedEntries) {
      this.gap(session, "Contextual capture gap: staging quota"); return Promise.resolve();
    }
    return this.enqueue(id, async () => {
      if (this.failures.has(id)) return;
      try { await this.captureWithRecovery(session, event); }
      catch (error) {
        if (this.isInit(error)) throw error;
        this.recordFailure(id, error);
      }
    });
  }
  private enqueue(id: string, job: () => Promise<void>): Promise<void> {
    const queue = this.queues.get(id) ?? { tail: Promise.resolve(), count: 0 };
    queue.count++;
    const run = queue.tail.then(job);
    queue.tail = run.then(() => {}, () => {}); // a failed admission must not poison later queued work
    const done = () => { queue.count--; };
    run.then(done, done);
    this.queues.set(id, queue);
    return run;
  }
  async close(session: ContextualSession): Promise<void> {
    const id = session.header.id;
    this.closingSessions.add(session);
    this.closingIds.add(id);
    await this.owners.get(id)?.then(owner => owner.engine.suspend(true), () => {});
    await this.closeId(id);
  }
  /** Drain admitted queue/reconcile/active work to quiescence; never waits on its own tail. */
  private async drainSession(id: string): Promise<unknown[]> {
    const errors: unknown[] = [];
    const seen = new Set<Promise<void>>();
    for (;;) {
      const queueTail = this.queues.get(id)?.tail;
      const reconcileTail = this.reconcileQueues.get(id)?.tail;
      const active = [...(this.active.get(id) ?? [])];
      const tasks = [...(this.reconcileTasks.get(id) ?? [])].filter(task => !seen.has(task));
      for (const task of tasks) seen.add(task);
      const waits: Promise<unknown>[] = [...active];
      if (queueTail) waits.push(queueTail);
      if (reconcileTail) waits.push(reconcileTail);
      await Promise.allSettled(waits);
      for (const task of tasks) {
        try { await task; } catch (error) { if (!this.isInit(error)) errors.push(error); }
      }
      const nextQueueTail = this.queues.get(id)?.tail;
      const nextReconcileTail = this.reconcileQueues.get(id)?.tail;
      const nextActive = [...(this.active.get(id) ?? [])];
      const nextTasks = [...(this.reconcileTasks.get(id) ?? [])].filter(task => !seen.has(task));
      const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, index) => value === b[index]);
      if (nextQueueTail === queueTail && nextReconcileTail === reconcileTail && same(active, nextActive) && !nextTasks.length) return errors;
    }
  }
  private async closeId(id: string): Promise<void> {
    this.closingIds.add(id);
    const errors: unknown[] = await this.drainSession(id);
    this.queues.delete(id);
    this.reconcileQueues.delete(id);
    const pending = this.owners.get(id);
    if (pending) {
      try {
        const owner = await pending;
        this.closed.add(owner.session);
        owner.engine.stop();
        await owner.engine.settle();
      } catch (error) { if (!this.isInit(error)) errors.push(error); }
    }
    // Release only a domain this adapter opened, or the exact failed record storage handed us.
    // A plain duplicate-open rejection never closes another adapter's live handle.
    const cleanup = this.cleanup.get(id);
    if (this.openedByUs.has(id)) {
      try {
        await this.options.storage.close(id);
        this.openedByUs.delete(id);
        this.cleanup.delete(id);
        this.owners.delete(id);
      } catch (error) { errors.push(error); }
    } else if (cleanup) {
      try {
        await cleanup();
        if (this.cleanup.get(id) === cleanup) this.cleanup.delete(id);
        this.owners.delete(id);
      } catch (error) { errors.push(error); }
    }
    if (errors.length) {
      const error = new AggregateError(errors, "Contextual session disposal failed");
      this.recordFailure(id, error);
      throw error;
    }
  }
}
/** Extract only known short summary surfaces; never stringify arguments or fallback to name. */
export function contextualToolSummary(name: string, args: unknown, view?: { card?: string; type?: string; title?: string; description?: string }): string | undefined {
  if (name === "bash" || name === "functions.bash") {
    return typeof args === "object" && args !== null && "description" in args && typeof args.description === "string" ? args.description : undefined;
  }
  return (view?.card ?? view?.type) === "terminal" ? view?.description : ["generic", "diff"].includes(view?.card ?? "") ? view?.title : undefined;
}
