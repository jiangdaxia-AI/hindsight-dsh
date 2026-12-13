import { describe, expect, it } from "vitest";
import { ContextualJournal, type ContextualRecord, type JournalStore, factKey } from "./contextual-journal";
export function memoryStore(records: unknown[] = []): JournalStore {
  return { async load() { return structuredClone(records); }, async append(i, r) { if (i > records.length) throw Error("sequence"); records[i] = structuredClone(r); }, async close() {} };
}
const ns = { backendContextIdentity: "server", bankId: "bank" };
const e = { entryId: "u", kind: "user_text" as const, text: "hello" };
async function success(j: ContextualJournal) {
  await j.append({ type: "entry", entry: e });
  await j.append({ type: "started", searchId: "s", namespace: ns, query: { wireQuery: "[user_text] hello", I: ["u"], provenanceSpans: [{ entryId: "u", start: 12, end: 17 }] } });
  await j.append({ type: "success", searchId: "s", facts: [{ id: "f", text: "fact" }] });
}
describe("durable contextual journal", () => {
  it("replays FIFO/P and prepared/released/admitted without marking found IDs delivered", async () => {
    const records: unknown[] = [], store = memoryStore(records); const j = await ContextualJournal.open(store, 100000);
    await success(j); expect(j.state.P).toEqual(["u"]); expect(j.state.delivered.size).toBe(0);
    const prep: ContextualRecord = { type: "prepared", deliveryId: "d", searchId: "s", messageId: "m", ids: ["f"] };
    await j.append(prep); await j.append({ type: "released", deliveryId: "d" });
    expect(j.state.pending).toHaveLength(1);
    await j.append(prep); await j.append({ type: "admitted", deliveryId: "d" });
    expect(j.state.pending).toHaveLength(0); expect(j.state.delivered.has(factKey(ns, "f"))).toBe(true);
    const reopened = await ContextualJournal.open(store, 100000);
    expect(reopened.state.delivered).toEqual(j.state.delivered);
    expect(factKey({ ...ns, bankId: "other" }, "f")).not.toBe(factKey(ns, "f"));
  });
  it("clones queued input/state and changes memory only after append resolution", async () => {
    let release!: () => void;
    const store = memoryStore(); store.append = async () => new Promise<void>(r => { release = r; });
    const j = await ContextualJournal.open(store, 100000);
    const input = { ...e }; const write = j.append({ type: "entry", entry: input }); input.text = "mutated";
    await Promise.resolve(); expect(j.state.entries).toEqual([]); release(); await write;
    const state = j.state; state.entries[0]!.text = "other";
    expect(j.state.entries[0]!.text).toBe("hello");
  });
  it("fails visible on corrupt sequence semantics and unknown durable write outcome", async () => {
    await expect(ContextualJournal.open(memoryStore([{ type: "mystery" }]), 10000)).rejects.toThrow();
    await expect(ContextualJournal.open(memoryStore([{ type: "success", searchId: "missing", facts: [] }]), 10000)).rejects.toThrow();
    const store = memoryStore(); store.append = async () => { throw Error("unknown-state"); };
    const j = await ContextualJournal.open(store, 10000);
    await expect(j.append({ type: "entry", entry: e })).rejects.toThrow("unknown-state");
    expect(() => j.state).toThrow("unknown-state");
    await expect(j.append({ type: "entry", entry: { ...e, entryId: "v" } })).rejects.toThrow("unknown-state");
  });
  it("keeps lifecycle headroom across full intake, reopen and unlimited release/reprepare", async () => {
    const records: unknown[] = [], store = memoryStore(records);
    let j = await ContextualJournal.open(store, 14000); await success(j);
    // Queue ordinary writes: rejected admissions must not spend lifecycle reserve.
    const writes = Array.from({ length: 30 }, (_, i) => j.append({ type: "entry", entry: { ...e, entryId: `fill${i}`, text: "x".repeat(500) } }));
    const outcomes = await Promise.allSettled(writes); expect(outcomes.some(o => o.status === "rejected")).toBe(true);
    j = await ContextualJournal.open(store, 14000);
    const prep: ContextualRecord = { type: "prepared", deliveryId: "d", searchId: "s", messageId: "m", ids: ["f"] };
    await j.append(prep); const bytes = j.bytes;
    for (let i = 0; i < 50; i++) {
      await j.append({ type: "released", deliveryId: "d" }); await j.append(prep);
      expect(j.bytes).toBe(bytes);
    }
    j = await ContextualJournal.open(store, 14000); expect(j.state.prepared.has("d")).toBe(true);
    await j.append({ type: "admitted", deliveryId: "d" });
    j = await ContextualJournal.open(store, 14000);
    expect(j.state.delivered.has(factKey(ns, "f"))).toBe(true); expect(j.state.P).toEqual(["u"]);
    expect(j.state.pending).toEqual([]);
    expect(() => j.append({ ...prep, deliveryId: "d".repeat(257) })).toThrow();
  });
  it("reserves quota and refuses overflow without deleting pending/IDs", async () => {
    const j = await ContextualJournal.open(memoryStore(), 1000);
    const release = j.reserve(950);
    await expect(j.append({ type: "entry", entry: e })).rejects.toThrow("quota");
    expect(j.state.entries).toEqual([]); release(); release();
    const large = await ContextualJournal.open(memoryStore(), 20000);
    await success(large); expect(large.state.pending).toHaveLength(1);
    await expect(large.append({ type: "entry", entry: { ...e, entryId: "big", text: "x".repeat(20000) } })).rejects.toThrow("quota");
    expect(large.state.pending).toHaveLength(1);
  });
});
