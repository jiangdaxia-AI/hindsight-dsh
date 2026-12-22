import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { z } from "zod";
interface DomainHandle {
  table(name: "records"): { entries(): IterableIterator<[string, unknown]>; put(key: string, value: unknown): Promise<void> };
  close(): Promise<void>;
}
export interface ContextualDomainFacility { open(spec: unknown): Promise<DomainHandle> }
interface FailedHandle { close(): Promise<void>; quota: number }
/** Internal cleanup signal: the retained failed-handle record and its exact release callback. */
export class ContextualCleanupError extends AggregateError {
  readonly reasons: readonly unknown[];
  constructor(readonly cleanup: () => Promise<void>, errors: readonly unknown[], message: string) {
    super(errors, message);
    this.name = "ContextualCleanupError";
    this.reasons = this.errors;
  }
}
import { createHash } from "node:crypto";
import { contextualRecordSchema, ContextualJournal } from "../vendor/coding-agents/src/core/contextual-journal.js";
/** Public service injection only; never opens a second session writer or imports a backend privately. */
export class ContextualStorage {
  private handles = new Map<string, { journal: ContextualJournal; quota: number }>();
  private opening = new Map<string, Promise<ContextualJournal>>();
  private openingQuota = new Map<string, number>();
  private closing = new Map<string, Promise<void>>();
  private failedHandles = new Map<string, FailedHandle>();
  private failedClosing = new WeakMap<FailedHandle, Promise<void>>();
  private facilityTail: Promise<void> = Promise.resolve();

  constructor(private readonly facility: ContextualDomainFacility, private readonly maxOpenBytes: number) {
    if (!Number.isSafeInteger(maxOpenBytes) || maxOpenBytes < 0) throw new Error("Invalid contextual open-unit quota");
  }
  private usedBytes(): number {
    let total = 0;
    const ids = new Set<string>([...this.handles.keys(), ...this.failedHandles.keys(), ...this.openingQuota.keys()]);
    for (const id of ids) {
      total += Math.max(
        this.handles.get(id)?.quota ?? 0,
        this.failedHandles.get(id)?.quota ?? 0,
        this.openingQuota.get(id) ?? 0,
      );
    }
    return total;
  }
  private async serializeFacilityOpen(spec: unknown): Promise<DomainHandle> {
    const prior = this.facilityTail;
    let release!: () => void;
    this.facilityTail = new Promise<void>(resolve => { release = resolve; });
    await prior;
    try { return await this.facility.open(spec); }
    finally { release(); }
  }
  private cleanupFor(sessionId: string, record: FailedHandle): () => Promise<void> {
    return () => this.cleanupFailed(sessionId, record);
  }
  private cleanupFailure(error: unknown): string {
    return `Contextual failed handle disposal failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  private async cleanupFailed(sessionId: string, record: FailedHandle): Promise<void> {
    const opening = this.opening.get(sessionId);
    if (opening) { try { await opening; } catch { /* the open caller receives its error; re-check record identity */ } }
    if (this.failedHandles.get(sessionId) !== record) return;
    await this.closeFailedRecord(sessionId, record);
  }
  private async closeFailedRecord(sessionId: string, record: FailedHandle): Promise<void> {
    const existing = this.failedClosing.get(record);
    if (existing) return existing;
    if (this.failedHandles.get(sessionId) !== record) return;
    const task = (async () => {
      await record.close();
      if (this.failedHandles.get(sessionId) === record) this.failedHandles.delete(sessionId);
    })();
    this.failedClosing.set(record, task);
    try { await task; }
    finally { if (this.failedClosing.get(record) === task) this.failedClosing.delete(record); }
  }
  async open(sessionId: string, maxBytes: number): Promise<ContextualJournal> {
    if (!sessionId || !this.facility?.open) throw new Error("Contextual storageDomain unsupported");
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Invalid journal quota");
    if (this.handles.has(sessionId) || this.opening.has(sessionId) || this.closing.has(sessionId)) throw new Error("Contextual session already open");
    const failed = this.failedHandles.get(sessionId);
    const retained = failed?.quota ?? 0;
    if (this.usedBytes() - retained + Math.max(retained, maxBytes) > this.maxOpenBytes) throw new Error("Contextual open-unit quota");
    this.openingQuota.set(sessionId, maxBytes);
    const raw = this.openUnit(sessionId, maxBytes, failed);
    const tracked = raw.then(
      journal => { this.opening.delete(sessionId); return journal; },
      error => { this.opening.delete(sessionId); throw error; },
    );
    this.opening.set(sessionId, tracked);
    return tracked;
  }
  private async openUnit(sessionId: string, maxBytes: number, failed: FailedHandle | undefined): Promise<ContextualJournal> {
    try {
      if (failed) {
        try { await this.closeFailedRecord(sessionId, failed); }
        catch (error) { throw new ContextualCleanupError(this.cleanupFor(sessionId, failed), [error], this.cleanupFailure(error)); }
      }
      const spec = defineDomain({ name: `contextual_${createHash("sha256").update(sessionId).digest("hex")}`, version: 1, layout: "single", tables: { records: domainTable(z.unknown().transform(value => contextualRecordSchema.parse(value))) } });
      let domain: { close(): Promise<void> } | undefined;
      try {
        const handle = await this.serializeFacilityOpen(spec);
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
          if (domain) {
            const record: FailedHandle = { close: () => domain!.close(), quota: maxBytes };
            this.failedHandles.set(sessionId, record);
            throw new ContextualCleanupError(this.cleanupFor(sessionId, record), [error, closeError], "Contextual open and disposal failed");
          }
          throw new AggregateError([error, closeError], "Contextual open and disposal failed");
        }
        throw error;
      }
    }
    finally { this.openingQuota.delete(sessionId); }
  }
  async close(sessionId: string): Promise<void> {
    const existing = this.closing.get(sessionId);
    if (existing) return existing;
    const opening = this.opening.get(sessionId);
    if (!opening && !this.handles.has(sessionId) && !this.failedHandles.has(sessionId)) return;
    const raw = (async () => {
      if (opening) {
        try { await opening; }
        catch { /* the open caller receives this error; release any failed handle retained by it below */ }
      }
      const live = this.handles.get(sessionId);
      if (live) {
        await live.journal.close();
        this.handles.delete(sessionId);
        return;
      }
      const failed = this.failedHandles.get(sessionId);
      if (failed) {
        try { await this.closeFailedRecord(sessionId, failed); }
        catch (error) { throw new ContextualCleanupError(this.cleanupFor(sessionId, failed), [error], this.cleanupFailure(error)); }
      }
    })();
    const holder: { task?: Promise<void> } = {};
    const task = raw.finally(() => { if (this.closing.get(sessionId) === holder.task) this.closing.delete(sessionId); });
    holder.task = task;
    this.closing.set(sessionId, task);
    return task;
  }
}
