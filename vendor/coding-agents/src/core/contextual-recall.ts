import { buildContextualQuery, type ContextualQueryBounds } from "./contextual-query.js";
import { ContextualJournal } from "./contextual-journal.js";
import { log } from "./log.js";
import type { ContextualEntry, ContextualFact, ContextualNamespace, ContextualQuery, ContextualSource } from "./contextual-types.js";
export interface ContextualConfig {
  readonly windowSize: number; readonly allowed: readonly ContextualSource[];
  readonly bounds: ContextualQueryBounds; readonly namespace: ContextualNamespace;
  readonly budget: "low" | "mid" | "high";
  /** Reserve space before dispatch; retain only whole facts within this UTF-8 JSON bound. */
  readonly maxResultBytes: number; readonly maxStagedEntries: number;
}
export type ContextualTransport = (request: Readonly<{ query: ContextualQuery; namespace: ContextualNamespace; budget: ContextualConfig["budget"]; maxResultBytes: number }>) => Promise<readonly ContextualFact[]>;
// Diagnostics intentionally exclude queries, facts, IDs, namespaces and arbitrary error messages.
function diagnostic(event: string, metadata: Record<string, unknown>): void {
  try { log.warn("contextual", event, metadata); } catch { /* diagnostics cannot affect recall */ }
}
function failureCode(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" ? "timeout" : name === "AbortError" ? "aborted" : "failed";
}
/** Session lifetime, dormant until owner explicitly adds an allowed entry. No turn hooks/timers/wake. */
export class ContextualRecall {
  private flight?: Promise<void>;
  private dirty = false;
  private stopped = false;
  private paused = false;
  private suspended = false;
  suspend(value: boolean): void { this.suspended = value; if (value) this.dirty = false; }
  private serial = 0;
  private staged = 0;
  private intake: Promise<unknown> = Promise.resolve();
  failure?: unknown;
  constructor(readonly journal: ContextualJournal, private config: ContextualConfig, private transport: ContextualTransport) { this.configure(config); }
  private validate(c: ContextualConfig): void {
    if (!Number.isSafeInteger(c.windowSize) || c.windowSize < 1 || !Number.isSafeInteger(c.maxStagedEntries) || c.maxStagedEntries < 1 || !Number.isSafeInteger(c.maxResultBytes) || c.maxResultBytes < 2) throw new Error("Invalid contextual config");
  }
  configure(c: ContextualConfig, transport?: ContextualTransport): void {
    if (transport) this.transport = transport;
    this.validate(c);
    this.config = Object.freeze({ ...c, allowed: Object.freeze([...c.allowed]), namespace: Object.freeze({ ...c.namespace }), bounds: Object.freeze({ ...c.bounds, ...(c.bounds.compatibility ? { compatibility: Object.freeze({ ...c.bounds.compatibility }) } : {}) }) });
  } // never itself triggers retrieval
  window(): ContextualEntry[] {
    return this.journal.state.entries.filter(e => this.config.allowed.includes(e.kind) && !!e.text.trim()).slice(-this.config.windowSize);
  }
  add(entry: ContextualEntry): Promise<void> {
    if (this.stopped || this.paused) return Promise.reject(new Error("Contextual scheduler stopped/paused"));
    if (!this.config.allowed.includes(entry.kind) || !entry.text.trim()) return Promise.resolve();
    if (this.staged >= this.config.maxStagedEntries) { this.paused = true; this.failure = new Error("Contextual staging quota; capture gap"); return Promise.reject(this.failure); }
    if (Buffer.byteLength(JSON.stringify(entry)) > this.journal.maxBytes / this.config.maxStagedEntries) {
      this.paused = true; this.failure = new Error("Contextual staged byte quota; capture gap"); return Promise.reject(this.failure);
    }
    this.staged++;
    const captured = structuredClone(entry);
    const job = this.intake.then(async () => {
      await this.journal.append({ type: "entry", entry: captured });
      if (this.flight) this.dirty = true;
      else this.check();
    });
    this.intake = job.catch(e => { this.failure = e; this.paused = true; }).finally(() => { this.staged--; });
    return job;
  }
  private check(): void {
    if (this.stopped || this.paused || this.suspended || this.flight) return;
    try {
      const W = this.window();
      const previous = [...this.journal.state.searches.values()].filter(s => this.journal.state.successes.has(s.searchId)).at(-1);
      const P = previous && previous.namespace.backendContextIdentity === this.config.namespace.backendContextIdentity && previous.namespace.bankId === this.config.namespace.bankId ? this.journal.state.P : [];
      if (!W.length || W.some(e => P.includes(e.entryId))) return;
      const query = buildContextualQuery(W, this.config.bounds);
      if (!query.I.length) return;
      // Freeze capture before the first await. Functions in verified bounds are consumed only above.
      const namespace = Object.freeze({ ...this.config.namespace });
      const budget = this.config.budget, max = this.config.maxResultBytes, transport = this.transport;
      const searchId = `search-${this.journal.state.searches.size}-${++this.serial}`;
      // Each JSON fact costs at least 21 bytes; reserve worst-case bounded control per
      // possible fact plus escaped IDs. Conservative, explicit, no unbounded bypass.
      const release = this.journal.reserve(7 * max + Math.ceil(max / 21) * 8192 + Buffer.byteLength(JSON.stringify(query)) + 2048);
      this.dirty = false;
      this.flight = (async () => {
        try {
          await this.journal.append({ type: "started", searchId, namespace, query: { wireQuery: query.wireQuery, I: [...query.I], provenanceSpans: query.provenanceSpans.map(s => ({ ...s })) } });
          if (this.stopped) { this.flight = undefined; return; }
          const facts = await transport(Object.freeze({ query, namespace, budget, maxResultBytes: max }));
          if (this.stopped) { this.flight = undefined; return; } // a disposed generation cannot commit late response
          // max_tokens is an upstream estimate, not a byte guarantee (Unicode, escaping and
          // IDs all vary). Never slice fact text or mark an omitted ID as pending/delivered.
          const selected: ContextualFact[] = [];
          let bytes = 2; // JSON array brackets
          for (const fact of facts) {
            const cost = Buffer.byteLength(JSON.stringify(fact)) + (selected.length ? 1 : 0);
            if (bytes + cost <= max) { selected.push(fact); bytes += cost; }
          }
          if (selected.length !== facts.length) {
            diagnostic("result bounded", { received: facts.length, selected: selected.length, dropped: facts.length - selected.length, bytes, maxResultBytes: max });
            // An empty server result is success; a nonempty result we cannot store is not.
            if (!selected.length) throw new Error("Contextual result quota");
          }
          await this.journal.append({ type: "success", searchId, facts: selected }, release);
          this.failure = undefined;
          const recheck = this.dirty;
          this.dirty = false; this.flight = undefined;
          if (recheck) this.check();
        } catch (error) {
          this.failure = error;
          diagnostic("search failed", { code: failureCode(error), maxResultBytes: max });
          this.dirty = false; this.flight = undefined; // no retry/recheck until NEXT allowed addition
        } finally { release(); }
      })();
    } catch (error) {
      this.failure = error; this.dirty = false;
      diagnostic("search failed", { code: failureCode(error) });
    }
  }
  /** Test/teardown barrier, never a trigger or model wake. Includes coalesced recheck flights. */
  async settle(): Promise<void> { await this.intake; while (this.flight) await this.flight; }
  stop(): void { this.stopped = true; this.dirty = false; } // no physical abort, no turn-end alias
  get inFlight(): boolean { return !!this.flight; }
}
