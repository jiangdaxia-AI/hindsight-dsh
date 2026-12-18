import { randomUUID } from "node:crypto";
import { buildContextualQuery } from "../vendor/coding-agents/src/core/contextual-query";
import type { ContextWindowSnapshot } from "./contextual-inspector";
import { ContextualStorage } from "./contextual-storage";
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
  /** Observe only an already-created live engine; never initialize/replay/settle it. */
  async inspect(sessionId: string): Promise<ContextWindowSnapshot | undefined> {
    const pending = this.owners.get(sessionId);
    if (!pending || this.disposing) return undefined;
    const { engine, session } = await pending;
    if (this.closed.has(session) || this.closingSessions.has(session)) return undefined;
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
      policy: { enabled: config.enabled, windowSize: config.windowSize, allowed: [...config.allowed], maxCodePoints: config.bounds.maxCodePoints,
        maxResultBytes: config.maxResultBytes, attention: config.attention ? { enabled: true, focusEntries: config.attention.focusEntries,
          selectedEntries: config.attention.selectedEntries, maxEntries: config.attention.maxEntries } : { enabled: false },
        ...(config.bounds.compatibility ? { compatibilityMaxCost: config.bounds.compatibility.maxCost } : {}) },
    };
  }
  private closed = new WeakSet<ContextualSession>();
  private closingSessions = new WeakSet<ContextualSession>();
  private busy = new Set<string>();
  private suspended = false;
  private disposing = false;
  private reconciliations = new Map<string, Set<Promise<void>>>();
  private queues = new Map<string, { tail: Promise<void>; count: number; control?: boolean }>();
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
    this.failures.set(id, error);
    void this.owners.get(id)?.then(o => o.engine.stop()).catch(() => {});
    return error;
  }
  private async captureProjected(session: ContextualSession, entry: NonNullable<ReturnType<ContextualDsh["project"]>>, trigger = true) {
    if (Buffer.byteLength(entry.text) > this.options.maxCaptureBytes) throw this.gap(session, "Contextual capture gap: byte quota");
    if (!Number.isSafeInteger(entry.seq)) throw this.gap(session, "Contextual event identity absent");
    const { engine } = await this.owner(session), id = `event-${entry.seq}`;
    if (!engine.journal.state.entries.some(e => e.entryId === id)) await engine.add({ entryId: id, kind: entry.kind, text: entry.text }, trigger);
  }
  readonly failures = new Map<string, unknown>();
  constructor(private readonly options: ContextualOptions) {
    if (options.composition?.verifiedWriter !== true || !options.composition.flush || !options.composition.durableEvents) throw new Error("Contextual writer composition unverified");
  }
  private owner(session: ContextualSession) {
    if (this.closed.has(session)) throw new Error("Contextual generation disposed");
    const id = session.header.id;
    let pending = this.owners.get(id);
    if (!pending) {
      pending = (async () => {
        const journal = await this.options.storage.open(id, this.options.sessionBytes);
        try {
          const engine = new ContextualRecall(journal, this.options.config, this.options.transport);
          this.appliedPolicies.set(engine, inspectionPolicy(this.options.config));
          engine.suspend(this.suspended || this.closingSessions.has(session));
          if (this.closed.has(session)) { engine.stop(); throw new Error("Contextual generation disposed"); }
          return { engine, session };
        } catch (error) {
          try { await this.options.storage.close(id); }
          catch (closeError) { throw new AggregateError([error, closeError], "Contextual owner initialization and disposal failed"); }
          throw error;
        }
      })();
      this.owners.set(id, pending);
    }
    return pending.then(owner => { if (owner.session !== session) throw new Error("Contextual session owner conflict"); return owner; });
  }
  async suspend(value: boolean): Promise<void> {
    // Set before the first await: owners still opening inherit this state before any add/check.
    this.suspended = value;
    for (const owner of this.owners.values()) (await owner).engine.suspend(this.suspended);
  }
  async settle(): Promise<void> {
    // Queue objects are mutable; snapshot their actual tails. Recheck after every await phase
    // so work enqueued while storage opens or a physical request settles cannot escape drain.
    for (;;) {
      const tails = [...this.queues.values()].map(queue => queue.tail);
      const owners = [...this.owners.values()];
      await Promise.all(tails);
      await Promise.all(owners.map(async owner => (await owner).engine.settle()));
      const currentTails = [...this.queues.values()].map(queue => queue.tail);
      const currentOwners = [...this.owners.values()];
      if (tails.length === currentTails.length && tails.every((tail, i) => tail === currentTails[i]) &&
          owners.length === currentOwners.length && owners.every((owner, i) => owner === currentOwners[i])) return;
    }
  }
  async configure(config: ContextualConfig, transport?: ContextualTransport): Promise<void> {
    // Engine captures config and namespace at physical dispatch; configuring never starts a search.
    this.options.config = config;
    if (transport) this.options.transport = transport;
    for (const owner of this.owners.values()) {
      const { engine } = await owner;
      engine.configure(config, transport);
      this.appliedPolicies.set(engine, inspectionPolicy(config));
    }
  }
  async closeAll(): Promise<void> {
    this.disposing = true;
    this.suspended = true;
    await Promise.allSettled([...this.owners.values()].map(async pending => (await pending).engine.suspend(true)));
    const queued = await Promise.allSettled([...this.queues.values()].map(queue => queue.tail));
    const results = await Promise.allSettled([...this.owners.keys()].map(id => this.closeId(id)));
    const errors = [...queued, ...results].flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "Contextual owners disposal failed");
  }
  private reconcile(session: ContextualSession, closedAttempt: boolean): Promise<void> {
    const id = session.header.id, active = this.reconciliations.get(id) ?? new Set<Promise<void>>();
    const task = this.reconcileOwned(session, closedAttempt);
    active.add(task); this.reconciliations.set(id, active);
    void task.then(() => active.delete(task), () => active.delete(task));
    return task;
  }
  private async reconcileOwned(session: ContextualSession, closedAttempt: boolean) {
    const { engine } = await this.owner(session), journal = engine.journal;
    for (const prep of journal.state.prepared.values()) {
      const result = journal.state.pending.find(p => p.searchId === prep.searchId);
      if (!result) throw new Error("Contextual prepared result missing");
      const text = prep.ids.map(id => result.facts.find(f => f.id === id)?.text ?? "").join("\n\n");
      if (contains(eventsOf(session), prep.messageId, text)) {
        const positive = await this.options.composition.flush(session);
        if (!positive) throw new Error("Contextual checkpoint has no writer");
        if (!contains(await this.options.composition.durableEvents(session), prep.messageId, text)) throw new Error("Contextual checkpoint prefix unconfirmed");
        await journal.append({ type: "admitted", deliveryId: prep.deliveryId });
      } else if (contains(await this.options.composition.durableEvents(session), prep.messageId, text)) {
        await journal.append({ type: "admitted", deliveryId: prep.deliveryId });
      } else if (closedAttempt) await journal.append({ type: "released", deliveryId: prep.deliveryId });
    }
  }
  async capture(session: ContextualSession, event: ContextualEvent): Promise<void> {
    if (this.disposing || this.closingSessions.has(session)) throw new Error("Contextual generation disposed");
    const entry = this.project(event);
    if (entry) await this.captureProjected(session, entry);
  }
  private async replay(session: ContextualSession, event: ContextualEvent): Promise<void> {
    const entry = this.project(event);
    if (entry) await this.captureProjected(session, entry, false);
  }
  async tool(session: ContextualSession, callId: string, summary: string | undefined): Promise<void> {
    if (this.disposing || this.closingSessions.has(session)) throw new Error("Contextual generation disposed");
    if (!this.options.config.enabled || !this.options.config.allowed.includes("tool_title") || !summary?.trim()) return;
    const { engine } = await this.owner(session), id = `tool-${callId}`;
    if (!callId || Buffer.byteLength(summary) > this.options.maxCaptureBytes) { engine.stop(); throw new Error("Contextual tool capture gap"); }
    if (!engine.journal.state.entries.some(e => e.entryId === id)) await engine.add({ entryId: id, kind: "tool_title", text: summary });
  }
  async preStep(session: ContextualSession, signal: AbortSignal, next: () => Promise<{ kind: string; messages?: ContextualMessage[] }>) {
    if (this.disposing || this.closingSessions.has(session)) throw new Error("Contextual generation disposed");
    if (!this.options.config.enabled || this.suspended) return next();
    const id = session.header.id;
    if (this.busy.has(id)) throw new Error("Concurrent contextual pre-step");
    this.busy.add(id);
    try {
      await this.queues.get(id)?.tail;
      if (this.failures.has(id)) throw this.failures.get(id);
      const { engine } = await this.owner(session);
      // A new serial driver attempt closes the previous reservation. Restore starts here too.
      await this.reconcile(session, true);
      for (const event of eventsOf(session)) await this.replay(session, event);
      const decision = await next();
      if (decision.kind !== "enter" || signal.aborted || this.disposing || this.closingSessions.has(session) || this.closed.has(session)) return decision;
      const state = engine.journal.state;
      const reserved = new Set([...state.prepared.values()].flatMap(p => {
        const result = state.pending.find(r => r.searchId === p.searchId);
        return result ? p.ids.map(id => factKey(result.namespace, id)) : [];
      }));
      for (const result of state.pending) {
        if (result.namespace.backendContextIdentity !== this.options.config.namespace.backendContextIdentity || result.namespace.bankId !== this.options.config.namespace.bankId) continue;
        const facts = result.facts.filter(f => !state.delivered.has(factKey(result.namespace, f.id)) && !reserved.has(factKey(result.namespace, f.id)));
        if (!facts.length) continue;
        const deliveryId = randomUUID(), messageId = randomUUID();
        await engine.journal.append({ type: "prepared", deliveryId, messageId, searchId: result.searchId, ids: facts.map(f => f.id) });
        if (signal.aborted || this.closed.has(session)) { await engine.journal.append({ type: "released", deliveryId }); return decision; }
        return { ...decision, messages: [...(decision.messages ?? []), { id: messageId, role: "user" as const, source: { kind: "plugin:hindsight" }, content: [{ type: "text", text: facts.map(f => f.text).join("\n\n") }] }] };
      }
      return decision;
    } catch (error) { this.failures.set(id, error); throw error; }
    finally { this.busy.delete(id); }
  }
  /** Awaited llm/stream wrapper: both ordinary and prepared calls pass here. */
  async beforeModel(sessionId: string): Promise<void> {
    if (this.disposing) throw new Error("Contextual generation disposed");
    await this.queues.get(sessionId)?.tail;
    const pending = this.owners.get(sessionId);
    if (!pending) throw new Error("Contextual model session owner unavailable");
    const { session } = await pending;
    if (this.failures.has(sessionId)) throw this.failures.get(sessionId);
    await this.reconcile(session, false);
  }
  /** Called on a natural closed driver boundary, never on a bare AbortSignal. */
  async boundary(session: ContextualSession): Promise<void> {
    if (this.disposing || this.closingSessions.has(session)) throw new Error("Contextual generation disposed");
    await this.reconcile(session, true);
  }
  committed(session: ContextualSession, event: ContextualEvent): Promise<void> {
    const id = session.header.id;
    if (this.disposing || this.closingSessions.has(session) || this.closed.has(session)) return Promise.resolve();
    if (!this.options.config.enabled) return Promise.resolve();
    const entry = this.project(event);
    const boundary = event.type === "step/end" || event.type === "turn/end";
    if (!entry && !boundary) return Promise.resolve();
    // Boundaries are a coalesced control signal, not permitted text or capture quota.
    if (!entry) {
      if (!this.owners.has(id) && !this.queues.has(id)) return Promise.resolve();
      const queue = this.queues.get(id) ?? { tail: Promise.resolve(), count: 0, control: false };
      if (queue.count >= this.options.config.maxStagedEntries) return Promise.reject(this.gap(session, "Contextual boundary staging quota"));
      queue.count++;
      queue.tail = queue.tail.then(async () => {
        if (!this.failures.has(id)) {
          await this.reconcile(session, true);
          await (await this.owner(session)).engine.boundary(event.type === "step/end" ? "stepEnd" : "turnEnd");
        }
      }).catch(error => { this.failures.set(id, error); }).finally(() => { queue.count--; });
      this.queues.set(id, queue); return queue.tail;
    }
    if (Buffer.byteLength(entry.text) > this.options.maxCaptureBytes) {
      this.gap(session, "Contextual capture gap: byte quota"); return Promise.resolve();
    }
    const queue = this.queues.get(id) ?? { tail: Promise.resolve(), count: 0 };
    if (queue.count >= this.options.config.maxStagedEntries) {
      this.gap(session, "Contextual capture gap: staging quota"); return Promise.resolve();
    }
    queue.count++;
    queue.tail = queue.tail.then(async () => {
      if (!this.failures.has(id)) await this.captureProjected(session, entry);
    }).catch(error => { this.failures.set(id, error); }).finally(() => { queue.count--; });
    this.queues.set(id, queue); return queue.tail;
  }
  async close(session: ContextualSession): Promise<void> {
    this.closingSessions.add(session);
    await this.owners.get(session.header.id)?.then(owner => owner.engine.suspend(true), () => {});
    await this.closeId(session.header.id);
  }
  private async closeId(id: string): Promise<void> {
    const errors: unknown[] = [];
    try { await this.queues.get(id)?.tail; } catch (error) { errors.push(error); }
    this.queues.delete(id);
    const active = await Promise.allSettled([...(this.reconciliations.get(id) ?? [])]);
    errors.push(...active.flatMap(result => result.status === "rejected" ? [result.reason] : []));
    this.reconciliations.delete(id);
    const pending = this.owners.get(id);
    if (pending) {
      try {
        const owner = await pending;
        this.closed.add(owner.session);
        owner.engine.stop();
        await owner.engine.settle();
      } catch (error) { errors.push(error); }
      // A rejected owner/settle must never prevent release of an already-open journal.
      try { await this.options.storage.close(id); this.owners.delete(id); }
      catch (error) { errors.push(error); }
    }
    if (errors.length) {
      const error = new AggregateError(errors, "Contextual session disposal failed");
      this.failures.set(id, error);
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
