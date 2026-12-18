import { buildContextualQuery, buildAttentionQuery, type ContextualQueryBounds } from "./contextual-query.js";
import { ContextualJournal } from "./contextual-journal.js";
import { log } from "./log.js";
import { SessionAttention, type SessionAttentionConfig } from "./session-attention.js";
import type { ContextualEntry, ContextualFact, ContextualNamespace, ContextualQuery, ContextualSource } from "./contextual-types.js";
export type ContextualDepth = "off" | "low" | "mid" | "high";
export const CONTEXTUAL_TRIGGERS = ["newUser", "newAssistant", "toolTitle", "firstNonempty", "windowRenewal", "newEntries", "stepEnd", "turnEnd"] as const;
export type ContextualTrigger = (typeof CONTEXTUAL_TRIGGERS)[number];
export interface ContextualConfig {
  readonly enabled: boolean;
  readonly triggers: Readonly<Record<ContextualTrigger, ContextualDepth>>;
  readonly renewalPercent: number; readonly newEntries: number;
  readonly windowSize: number; readonly allowed: readonly ContextualSource[];
  readonly bounds: ContextualQueryBounds; readonly namespace: ContextualNamespace;
  readonly budget: "low" | "mid" | "high";
  /** Opt-in selection over the retained session journal; failure falls back to last-N. */
  readonly attention?: SessionAttentionConfig;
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
  private reasons = new Set<ContextualTrigger>();
  private attention?: SessionAttention;
  private revision = 0;
  private stopped = false;
  private paused = false;
  private suspended = false;
  suspend(value: boolean): void { this.suspended = value; if (value) { this.revision++; this.reasons.clear(); } }
  private serial = 0;
  private staged = 0;
  private intake: Promise<unknown> = Promise.resolve();
  failure?: unknown;
  constructor(readonly journal: ContextualJournal, private config: ContextualConfig, private transport: ContextualTransport) { this.configure(config); }
  private validate(c: ContextualConfig): void {
    if (!Number.isFinite(c.renewalPercent) || c.renewalPercent < 1 || c.renewalPercent > 100 || !Number.isSafeInteger(c.newEntries) || c.newEntries < 1 || c.newEntries > 1000) throw new Error("Invalid contextual thresholds");
    if (!Number.isSafeInteger(c.windowSize) || c.windowSize < 1 || !Number.isSafeInteger(c.maxStagedEntries) || c.maxStagedEntries < 1 || !Number.isSafeInteger(c.maxResultBytes) || c.maxResultBytes < 2) throw new Error("Invalid contextual config");
  }
  configure(c: ContextualConfig, transport?: ContextualTransport): void {
    if (transport) this.transport = transport;
    this.validate(c);
    if ((!this.attention && c.attention) || JSON.stringify(this.config?.attention) !== JSON.stringify(c.attention)) {
      this.attention = c.attention ? new SessionAttention(c.attention) : undefined;
    }
    // Host resolution republishes equivalent policy before every event. Only a real
    // policy change invalidates pending embedding preparation.
    if (JSON.stringify(this.config) !== JSON.stringify(c) || this.config?.bounds.compatibility?.cost !== c.bounds.compatibility?.cost) this.revision++;
    this.config = Object.freeze({ ...c, triggers: Object.freeze({ ...c.triggers }), allowed: Object.freeze([...c.allowed]), namespace: Object.freeze({ ...c.namespace }), bounds: Object.freeze({ ...c.bounds, ...(c.bounds.compatibility ? { compatibility: Object.freeze({ ...c.bounds.compatibility }) } : {}) }) });
  } // never itself triggers retrieval
  window(): ContextualEntry[] {
    return this.journal.state.entries.filter(e => this.config.allowed.includes(e.kind) && !!e.text.trim()).slice(-this.config.windowSize);
  }
  add(entry: ContextualEntry, trigger = true): Promise<void> {
    if (this.stopped || this.paused) return Promise.reject(new Error("Contextual scheduler stopped/paused"));
    if (!this.config.enabled || !this.config.allowed.includes(entry.kind) || !entry.text.trim()) return Promise.resolve();
    if (this.staged >= this.config.maxStagedEntries) { this.paused = true; this.failure = new Error("Contextual staging quota; capture gap"); return Promise.reject(this.failure); }
    if (Buffer.byteLength(JSON.stringify(entry)) > this.journal.maxBytes / this.config.maxStagedEntries) {
      this.paused = true; this.failure = new Error("Contextual staged byte quota; capture gap"); return Promise.reject(this.failure);
    }
    this.staged++;
    const captured = structuredClone(entry);
    const job = this.intake.then(async () => {
      if (this.journal.state.entries.some(e => e.entryId === captured.entryId)) return;
      await this.journal.append({ type: "entry", entry: captured });
      if (trigger) this.evaluate([captured.kind === "user_text" ? "newUser" : captured.kind === "assistant_text" ? "newAssistant" : "toolTitle", "firstNonempty", "windowRenewal", "newEntries"]);
    });
    this.intake = job.catch(e => { this.failure = e; this.paused = true; }).finally(() => { this.staged--; });
    return job;
  }
  /** Genuine committed boundaries only; settle/configure/reconciliation never call this. */
  boundary(kind: "stepEnd" | "turnEnd"): Promise<void> {
    const job = this.intake.then(() => this.evaluate([kind]));
    this.intake = job.catch(error => { this.failure = error; });
    return job;
  }
  private evaluate(reasons: readonly ContextualTrigger[]): void {
    if (!this.config.enabled || this.suspended || this.stopped || this.paused) return;
    for (const reason of reasons) if (this.config.triggers[reason] !== "off") this.reasons.add(reason);
    this.check();
  }
  private check(prepared?: { entries: ContextualEntry[]; reasons: ContextualTrigger[]; semantic: boolean }): void {
    if (this.stopped || this.paused || this.suspended || !this.config.enabled || this.flight) return;
    try {
      const W = this.window();
      const reasons = prepared?.reasons ?? [...this.reasons];
      if (!prepared) this.reasons.clear();
      if (!reasons.length) return;
      if (this.attention && !prepared) {
        const revision = this.revision, attention = this.attention;
        const candidates = this.journal.state.entries.filter(e => this.config.allowed.includes(e.kind) && !!e.text.trim());
        const preparation = (async () => {
          let entries = W, semantic = false;
          try { entries = await attention.select(candidates); semantic = true; }
          catch { diagnostic("attention fallback", { code: "embedding_failed" }); }
          // Configuration changes invalidate preparation, not physical work. A queued natural
          // event can recheck under the new policy; configure/resume never triggers itself.
          if (revision !== this.revision || this.stopped || this.suspended || !this.config.enabled) return;
          this.flight = undefined;
          this.check({ entries, reasons, semantic });
          // If this snapshot produced no fresh query, queued natural events still own a recheck.
          if (!this.flight && this.reasons.size) this.check();
        })().finally(() => {
          if (this.flight === preparation) {
            this.flight = undefined;
            if (this.reasons.size) this.check();
          }
        });
        this.flight = preparation;
        return;
      }
      const successes = [...this.journal.state.searches.values()].filter(s => this.journal.state.successes.has(s.searchId) && s.namespace.backendContextIdentity === this.config.namespace.backendContextIdentity && s.namespace.bankId === this.config.namespace.bankId);
      const P = successes.at(-1)?.query.I ?? [];
      const searched = new Set(successes.flatMap(s => s.query.I));
      const query = prepared?.semantic ? buildAttentionQuery(prepared.entries, this.config.bounds) : buildContextualQuery(W, this.config.bounds);
      const fresh = query.I.filter(id => !searched.has(id));
      if (!query.I.length || !fresh.length) return;
      const qualifying = reasons.filter(reason => {
        if (this.config.triggers[reason] === "off") return false;
        if (reason === "firstNonempty") return successes.length === 0;
        if (reason === "windowRenewal") return P.length > 0 && 100 * P.filter(id => !query.I.includes(id)).length / P.length >= this.config.renewalPercent;
        if (reason === "newEntries") return fresh.length >= this.config.newEntries;
        return true;
      });
      const budgets = qualifying.map(reason => this.config.triggers[reason]);
      if (!budgets.length) return;
      const budget = budgets.includes("high") ? "high" : budgets.includes("mid") ? "mid" : "low";
      // Freeze capture before the first await. Functions in verified bounds are consumed only above.
      const namespace = Object.freeze({ ...this.config.namespace });
      const max = this.config.maxResultBytes, transport = this.transport;
      const searchId = `search-${this.journal.state.searches.size}-${++this.serial}`;
      // Each JSON fact costs at least 21 bytes; reserve worst-case bounded control per
      // possible fact plus escaped IDs. Conservative, explicit, no unbounded bypass.
      const release = this.journal.reserve(7 * max + Math.ceil(max / 21) * 8192 + Buffer.byteLength(JSON.stringify(query)) + 2048);

      this.flight = (async () => {
        try {
          await this.journal.append({ type: "started", searchId, namespace, budget, query: { wireQuery: query.wireQuery, I: [...query.I], provenanceSpans: query.provenanceSpans.map(s => ({ ...s })) } });
          if (this.stopped || this.suspended || !this.config.enabled) { this.flight = undefined; return; }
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
          this.flight = undefined;
          if (this.reasons.size) this.check();
        } catch (error) {
          this.failure = error;
          diagnostic("search failed", { code: failureCode(error), maxResultBytes: max });
          this.flight = undefined;
          // Only previously queued natural events may re-evaluate; never self-retry.
          if (this.reasons.size) this.check();
        } finally { release(); }
      })();
    } catch (error) {
      this.failure = error; this.reasons.clear();
      diagnostic("search failed", { code: failureCode(error) });
    }
  }
  /** Test/teardown barrier, never a trigger or model wake. Includes coalesced recheck flights. */
  async settle(): Promise<void> { await this.intake; while (this.flight) await this.flight; }
  stop(): void { this.stopped = true; this.reasons.clear(); } // no physical abort, no turn-end alias
  get inFlight(): boolean { return !!this.flight; }
}
