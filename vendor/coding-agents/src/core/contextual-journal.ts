import { z } from "zod";

const namespace = z.object({ backendContextIdentity: z.string().min(1), bankId: z.string().min(1) }).strict();
const entry = z.object({ entryId: z.string().min(1), kind: z.enum(["user_text", "assistant_text", "tool_title"]), text: z.string() }).strict();
const fact = z.object({ id: z.string().refine(s => !!s.trim()), text: z.string() }).strict();
const query = z.object({ wireQuery: z.string(), I: z.array(z.string()), provenanceSpans: z.array(z.object({ entryId: z.string(), start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }).strict()) }).strict().refine(q => {
  const points = [...q.wireQuery];
  return new Set(q.I).size === q.I.length && q.I.length === q.provenanceSpans.length && q.provenanceSpans.every((s, i) => s.entryId === q.I[i] && s.start < s.end && s.end <= points.length && (i === 0 || q.provenanceSpans[i - 1].end < s.start));
}, "Invalid final query provenance");
export const contextualRecordSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("entry"), entry }).strict(),
  z.object({ type: z.literal("started"), searchId: z.string(), namespace, query }).strict(),
  z.object({ type: z.literal("success"), searchId: z.string(), facts: z.array(fact) }).strict(),
  z.object({ type: z.literal("prepared"), deliveryId: z.string(), searchId: z.string(), messageId: z.string(), ids: z.array(z.string()) }).strict(),
  z.object({ type: z.literal("admitted"), deliveryId: z.string() }).strict(),
  z.object({ type: z.literal("released"), deliveryId: z.string() }).strict(),
]);
export type ContextualRecord = z.infer<typeof contextualRecordSchema>;
export interface JournalStore {
  load(): Promise<readonly unknown[]>;
  append(sequence: number, record: ContextualRecord): Promise<void>;
  close(): Promise<void>;
}
export interface PendingResult {
  searchId: string; namespace: z.infer<typeof namespace>; facts: z.infer<typeof fact>[];
}
export interface JournalState {
  entries: z.infer<typeof entry>[];
  P: string[];
  searches: Map<string, Extract<ContextualRecord, { type: "started" }>>;
  successes: Set<string>;
  pending: PendingResult[];
  prepared: Map<string, Extract<ContextualRecord, { type: "prepared" }>>;
  delivered: Set<string>;
}
export const factKey = (ns: z.infer<typeof namespace>, id: string) => JSON.stringify([ns.backendContextIdentity, ns.bankId, id]);
function initial(): JournalState { return { entries: [], P: [], searches: new Map(), successes: new Set(), pending: [], prepared: new Map(), delivered: new Set() }; }
function fold(s: JournalState, r: ContextualRecord): void {
  switch (r.type) {
    case "entry":
      if (s.entries.some(e => e.entryId === r.entry.entryId)) throw new Error("Duplicate journal entry");
      s.entries.push(r.entry); break;
    case "started":
      if (s.searches.has(r.searchId) || !r.query.wireQuery.trim() || !r.query.I.length || r.query.I.some(id => !s.entries.some(e => e.entryId === id))) throw new Error("Invalid journal search");
      s.searches.set(r.searchId, r); break;
    case "success": {
      const start = s.searches.get(r.searchId);
      if (!start || s.successes.has(r.searchId)) throw new Error("Invalid journal success");
      s.successes.add(r.searchId); s.P = [...start.query.I];
      if (r.facts.length) s.pending.push({ searchId: r.searchId, namespace: start.namespace, facts: r.facts }); break;
    }
    case "prepared": {
      const result = s.pending.find(p => p.searchId === r.searchId);
      if (s.prepared.has(r.deliveryId) || !result || !r.ids.length || new Set(r.ids).size !== r.ids.length || [...s.prepared.values()].some(p => p.searchId === r.searchId && p.ids.some(id => r.ids.includes(id))) || r.ids.some(id => !result.facts.some(f => f.id === id))) throw new Error("Invalid delivery preparation");
      s.prepared.set(r.deliveryId, r); break;
    }
    case "admitted": {
      const prep = s.prepared.get(r.deliveryId);
      if (!prep) throw new Error("Unknown delivery admission");
      const result = s.pending.find(p => p.searchId === prep.searchId)!;
      for (const id of prep.ids) s.delivered.add(factKey(result.namespace, id));
      result.facts = result.facts.filter(f => !prep.ids.includes(f.id));
      if (!result.facts.length) s.pending = s.pending.filter(p => p !== result);
      s.prepared.delete(r.deliveryId); break;
    }
    case "released":
      if (!s.prepared.delete(r.deliveryId)) throw new Error("Unknown delivery release"); break;
  }
}
function snapshot(records: readonly ContextualRecord[]): JournalState { const s = initial(); for (const r of records) fold(s, r); return s; }
/** One owner, one write queue. Memory only changes after durable append. No silent corrupt skip. */
export class ContextualJournal {
  private records: ContextualRecord[] = [];
  private tail: Promise<unknown> = Promise.resolve();
  private poisoned: unknown;
  private closed = false;
  private reserved = 0;
  private constructor(private readonly store: JournalStore, readonly maxBytes: number) {}
  static async open(store: JournalStore, maxBytes: number): Promise<ContextualJournal> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Invalid journal quota");
    const j = new ContextualJournal(store, maxBytes);
    j.records = (await store.load()).map(r => contextualRecordSchema.parse(r));
    snapshot(j.records);
    if (j.bytes > maxBytes) throw new Error("Journal quota exceeded on restore");
    return j;
  }
  get state(): JournalState { if (this.poisoned) throw this.poisoned; return snapshot(structuredClone(this.records)); }
  get bytes(): number { return Buffer.byteLength(JSON.stringify(this.records)); }
  reserve(bytes: number): () => void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this.bytes + this.reserved + bytes > this.maxBytes) throw new Error("Contextual resource quota");
    this.reserved += bytes; let active = true;
    return () => { if (active) { active = false; this.reserved -= bytes; } };
  }
  append(record: ContextualRecord): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Journal closed"));
    // Clone at admission, not when this queued job eventually runs.
    const parsed = contextualRecordSchema.parse(structuredClone(record));
    const job = this.tail.then(async () => {
      if (this.poisoned) throw this.poisoned;
      const next = [...this.records, parsed]; snapshot(next);
      if (Buffer.byteLength(JSON.stringify(next)) + this.reserved > this.maxBytes) throw new Error("Contextual resource quota");
      try { await this.store.append(this.records.length, parsed); }
      catch (error) { this.poisoned = error; throw error; } // unknown durable outcome: reopen/reconcile, never continue blindly
      this.records = next;
    });
    this.tail = job.catch(() => {}); return job;
  }
  async close(): Promise<void> { this.closed = true; await this.tail; await this.store.close(); }
}
