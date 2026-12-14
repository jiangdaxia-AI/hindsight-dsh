import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z } from "zod";
interface DomainHandle {
  table(name: "records"): { entries(): IterableIterator<[string, unknown]>; put(key: string, value: unknown): Promise<void> };
  close(): Promise<void>;
}
export interface ContextualDomainFacility { open(spec: unknown): Promise<DomainHandle> }
import { createHash } from "node:crypto";
import { contextualRecordSchema, ContextualJournal } from "../vendor/coding-agents/src/core/contextual-journal.js";
/** Public service injection only; never opens a second session writer or imports a backend privately. */
export class ContextualStorage {
  private handles = new Map<string, { journal: ContextualJournal; quota: number }>();
  private opening = new Set<string>();
  private closing = new Map<string, Promise<void>>();
  private failedHandles = new Map<string, { close(): Promise<void> }>();

  constructor(private readonly facility: ContextualDomainFacility, private readonly maxOpenBytes: number) {}
  async open(sessionId: string, maxBytes: number): Promise<ContextualJournal> {
    if (!sessionId || !this.facility?.open) throw new Error("Contextual storageDomain unsupported");
    if (this.handles.has(sessionId) || this.failedHandles.has(sessionId) || this.opening.has(sessionId)) throw new Error("Contextual session already open");
    if ([...this.handles.values()].reduce((n, h) => n + h.quota, 0) + maxBytes > this.maxOpenBytes || this.opening.size) throw new Error("Contextual open-unit quota");
    this.opening.add(sessionId);
    const spec = defineDomain({ name: `contextual_${createHash("sha256").update(sessionId).digest("hex")}`, version: 1, layout: "single", tables: { records: domainTable(z.unknown().transform(value => contextualRecordSchema.parse(value))) } });
    let domain: { close(): Promise<void> } | undefined;
    try {
      const handle = await this.facility.open(spec);
      domain = handle;
      const table = handle.table("records");
      const journal = await ContextualJournal.open({
        async load() {
          const rows = [...table.entries()].sort(([a], [b]) => Number(a) - Number(b));
          if (rows.some(([key], i) => key !== String(i))) throw new Error("Contextual journal sequence gap");
          return rows.map(([, value]) => value);
        },
        async append(seq, record) { await table.put(String(seq), record); },
        async close() { await handle.close(); },
      }, maxBytes);
      this.handles.set(sessionId, { journal, quota: maxBytes }); return journal;
    } catch (error) {
      try { await domain?.close(); }
      catch (closeError) {
        if (domain) this.failedHandles.set(sessionId, domain);
        throw new AggregateError([error, closeError], "Contextual open and disposal failed");
      }
      throw error;
    }
    finally { this.opening.delete(sessionId); }
  }
  async close(sessionId: string): Promise<void> {
    const existing = this.closing.get(sessionId);
    if (existing) return existing;
    const h = this.handles.get(sessionId), failed = this.failedHandles.get(sessionId);
    if (!h && !failed) return;
    const task = (h ? h.journal.close() : failed!.close()).then(() => {
      this.handles.delete(sessionId); this.failedHandles.delete(sessionId);
    });
    this.closing.set(sessionId, task);
    try { await task; } finally { this.closing.delete(sessionId); }
  }
}
