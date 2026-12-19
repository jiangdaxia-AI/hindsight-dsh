import { SessionAttention } from "./session-attention";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextualJournal } from "./contextual-journal";
import { ContextualRecall, CONTEXTUAL_TRIGGERS, type ContextualConfig, type ContextualTrigger, type ContextualTransport } from "./contextual-recall";
const base: ContextualConfig = { attention: { endpoint: "http://unused.invalid/v1", model: "mocked", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 }, enabled: true, allowed: ["user_text", "assistant_text", "tool_title"], bounds: { maxCodePoints: 2000 }, namespace: { backendContextIdentity: "server", bankId: "bank" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 64, renewalPercent: 100, newEntries: 3, triggers: Object.fromEntries(CONTEXTUAL_TRIGGERS.map(k => [k, "off"])) as ContextualConfig["triggers"] };
const entry = (id: string, kind: "user_text" | "assistant_text" | "tool_title" = "user_text") => ({ entryId: id, text: id, kind });
let selectedEntries = 64;
beforeEach(() => { selectedEntries = 64; vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => entries.slice(-selectedEntries)); });
afterEach(() => vi.restoreAllMocks());
async function fixture(patch: Partial<ContextualConfig> = {}, run: ContextualTransport = async () => []) {
  const records: unknown[] = [];
  const store = { async load() { return records; }, async append(i: number, r: unknown) { records[i] = structuredClone(r); }, async close() {} };
  const j = await ContextualJournal.open(store, 1000000); const transport = vi.fn(run); const config = { ...base, ...patch };
  const engine = new ContextualRecall(j, config, transport); return { engine, j, records, transport, config, store };
}
const on = (key: ContextualTrigger, depth = "mid"): ContextualConfig["triggers"] => ({ ...base.triggers, [key]: depth });
describe("independent contextual admission and triggers", () => {
  it("enabled sources collect without triggering; configure and settle do not dispatch", async () => {
    const f = await fixture(); await f.engine.add(entry("a")); await f.engine.settle();
    expect(f.j.state.entries).toHaveLength(1); expect(f.transport).not.toHaveBeenCalled();
    f.engine.configure({ ...f.config, triggers: on("firstNonempty") }); await f.engine.settle(); expect(f.transport).not.toHaveBeenCalled();
    await f.engine.add(entry("b")); await f.engine.settle(); expect(f.transport).toHaveBeenCalledTimes(1);
  });
  it("master off and all sources off admit nothing and never create a search", async () => {
    for (const patch of [{ enabled: false }, { allowed: [] }]) {
      const f = await fixture({ ...patch, triggers: on("firstNonempty") }); await f.engine.add(entry("a")); await f.engine.boundary("stepEnd"); await f.engine.settle();
      expect(f.j.state.entries).toEqual([]); expect(f.transport).not.toHaveBeenCalled();
    }
  });
  it.each([["newUser", "user_text"], ["newAssistant", "assistant_text"], ["toolTitle", "tool_title"]] as const)("%s is source-specific but uses common context", async (trigger, kind) => {
    const f = await fixture({ triggers: on(trigger) });
    await f.engine.add(entry("other", kind === "user_text" ? "tool_title" : "user_text")); await f.engine.settle(); expect(f.transport).not.toHaveBeenCalled();
    await f.engine.add(entry("matching", kind)); await f.engine.settle();
    expect(f.transport.mock.calls[0][0].query.I).toEqual(["other", "matching"]); expect(f.transport.mock.calls[0][0].budget).toBe("mid");
    await f.engine.add(entry("matching", kind)); await f.engine.settle(); expect(f.transport).toHaveBeenCalledTimes(1);
  });
  it.each(["stepEnd", "turnEnd"] as const)("%s requires its real boundary and fresh context", async trigger => {
    const f = await fixture({ triggers: on(trigger) }); await f.engine.add(entry("a")); await f.engine.settle(); expect(f.transport).not.toHaveBeenCalled();
    await f.engine.boundary(trigger === "stepEnd" ? "turnEnd" : "stepEnd"); await f.engine.settle(); expect(f.transport).not.toHaveBeenCalled();
    await f.engine.boundary(trigger); await f.engine.settle(); expect(f.transport).toHaveBeenCalledTimes(1); expect(f.j.state.P).toEqual(["a"]);
    await f.engine.boundary(trigger); await f.engine.settle(); expect(f.transport).toHaveBeenCalledTimes(1);
  });
  it("first nonempty retries only a later natural event after error and marks empty success", async () => {
    let fail = true;
    const f = await fixture({ triggers: on("firstNonempty") }, async () => { if (fail) throw Error("bad"); return []; });
    await f.engine.add(entry("a")); await f.engine.settle(); expect(f.j.state.P).toEqual([]); expect(f.transport).toHaveBeenCalledTimes(1);
    fail = false; await f.engine.add(entry("b")); await f.engine.settle(); expect(f.j.state.P).toEqual(["a", "b"]);
    await f.engine.add(entry("c")); await f.engine.settle(); expect(f.transport).toHaveBeenCalledTimes(2);
  });
  it("K threshold counts bounded participants, not excluded older W entries", async () => {
    const f = await fixture({ triggers: on("newEntries"), newEntries: 2, bounds: { maxCodePoints: 18 } });
    await f.engine.add(entry("a")); await f.engine.add(entry("b")); await f.engine.add(entry("c")); await f.engine.settle(); expect(f.transport).not.toHaveBeenCalled();
    f.engine.configure({ ...f.config, bounds: { maxCodePoints: 2000 } }); await f.engine.settle(); expect(f.transport).not.toHaveBeenCalled();
    await f.engine.add(entry("d")); await f.engine.settle(); expect(f.transport.mock.calls[0][0].query.I).toEqual(["a", "b", "c", "d"]);
  });
  it("renewal uses bounded previous participants and configurable X; does not bootstrap", async () => {
    selectedEntries = 2;
    const f = await fixture({ triggers: on("windowRenewal"), renewalPercent: 50, });
    await f.engine.add(entry("a")); await f.engine.settle(); expect(f.transport).not.toHaveBeenCalled();
    f.engine.configure({ ...f.config, triggers: { ...on("windowRenewal"), newUser: "low" } });
    await f.engine.add(entry("b")); await f.engine.settle(); expect(f.j.state.P).toEqual(["a", "b"]);
    f.engine.configure(f.config); await f.engine.add(entry("c")); await f.engine.settle(); expect(f.transport).toHaveBeenCalledTimes(2); expect(f.j.state.P).toEqual(["b", "c"]);
  });
  it("collisions choose max budget and busy events coalesce without a second physical flight", async () => {
    let release!: () => void; let active = 0, max = 0;
    const f = await fixture({ triggers: { ...on("newEntries", "high"), newUser: "low", firstNonempty: "mid" }, newEntries: 2 }, async () => {
      active++; max = Math.max(max, active); if (f.transport.mock.calls.length === 1) await new Promise<void>(r => { release = r; }); active--; return [];
    });
    await f.engine.add(entry("a")); for (let i=0;i<20;i++) await Promise.resolve();
    await f.engine.add(entry("b")); await f.engine.add(entry("c")); expect(f.transport).toHaveBeenCalledTimes(1);
    release(); await f.engine.settle(); expect(f.transport).toHaveBeenCalledTimes(2); expect(max).toBe(1);
    expect(f.transport.mock.calls.map(c => c[0].budget)).toEqual(["mid", "high"]);
  });
  it("restored S prevents successful historical entries becoming new; replay itself never launches", async () => {
    const f = await fixture({ triggers: on("newUser") }); await f.engine.add(entry("a")); await f.engine.settle();
    const j = await ContextualJournal.open(f.store, 1000000); const transport = vi.fn(async () => []);
    const engine = new ContextualRecall(j, f.config, transport); await engine.add(entry("a")); await engine.settle(); expect(transport).not.toHaveBeenCalled();
    await engine.add(entry("b"), false); await engine.settle(); expect(transport).not.toHaveBeenCalled();
    await engine.add(entry("c")); await engine.settle(); expect(transport).toHaveBeenCalledTimes(1);
  });
});
