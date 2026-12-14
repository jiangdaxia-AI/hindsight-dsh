import { describe, expect, it, vi } from "vitest";
import { ContextualJournal } from "./contextual-journal";
import { ContextualRecall, type ContextualConfig, type ContextualTransport } from "./contextual-recall";
const config: ContextualConfig = { enabled: true, triggers: { newUser: "off", newAssistant: "off", toolTitle: "off", firstNonempty: "low", windowRenewal: "low", newEntries: "off", stepEnd: "off", turnEnd: "off" }, renewalPercent: 100, newEntries: 3, windowSize: 2, allowed: ["user_text", "assistant_text", "tool_title"], bounds: { maxCodePoints: 100 }, namespace: { backendContextIdentity: "server", bankId: "bank" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 10 };
async function setup(transport: ContextualTransport, c = config) {
  const records: unknown[] = [];
  const j = await ContextualJournal.open({ async load() { return records; }, async append(_i, r) { records.push(structuredClone(r)); }, async close() {} }, 100000);
  return { j, engine: new ContextualRecall(j, c, transport) };
}
const entry = (id: string) => ({ entryId: id, kind: "user_text" as const, text: id });
const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
describe("session contextual scheduler", () => {
  it("A01-A04/A08: empty first, first search, cross-turn window, full P eviction and empty success", async () => {
    const transport = vi.fn<ContextualTransport>(async () => []);
    const { engine, j } = await setup(transport);
    await engine.add({ ...entry("empty"), text: " " }); expect(transport).not.toHaveBeenCalled();
    await engine.add(entry("a")); await engine.settle(); expect(j.state.P).toEqual(["a"]);
    await engine.add(entry("b")); await engine.settle(); expect(transport).toHaveBeenCalledTimes(1);
    // No turn boundary method clears W/P.
    await engine.add(entry("c")); await engine.settle(); expect(transport).toHaveBeenCalledTimes(2);
    expect(j.state.P).toEqual(["b", "c"]); expect(engine.window().map(e => e.entryId)).toEqual(["b", "c"]);
  });
  it("A05-A07: one running call, dirty coalesced once; final truncated I and captured namespace/budget", async () => {
    let resolve!: (value: []) => void;
    const requests: Parameters<ContextualTransport>[0][] = [];
    const transport = vi.fn((request: Parameters<ContextualTransport>[0]) => { requests.push(request); return requests.length === 1 ? new Promise<[]>(r => { resolve = r; }) : Promise.resolve([]); });
    const { engine, j } = await setup(transport);
    await engine.add(entry("a")); await tick();
    await engine.add(entry("b")); await engine.add(entry("c")); await engine.add(entry("d"));
    expect(transport).toHaveBeenCalledTimes(1);
    engine.configure({ ...config, namespace: { ...config.namespace, bankId: "new" }, budget: "high", bounds: { maxCodePoints: 18 } });
    expect(requests[0]!.namespace.bankId).toBe("bank"); expect(requests[0]!.budget).toBe("low");
    resolve([]); await engine.settle(); expect(transport).toHaveBeenCalledTimes(2);
    expect(requests[1]!.namespace.bankId).toBe("new"); expect(j.state.P).toEqual(["d"]);
  });
  it("failure keeps P and re-evaluates one queued natural event without timer retries", async () => {
    let reject!: (e: Error) => void;
    const transport = vi.fn(() => transport.mock.calls.length === 1 ? new Promise<[]>( (_r, bad) => { reject = bad; }) : Promise.resolve([]));
    const { engine, j } = await setup(transport);
    await engine.add(entry("a")); await tick(); await engine.add(entry("b")); reject(Error("failed")); await engine.settle();
    expect(transport).toHaveBeenCalledTimes(2); expect(j.state.P).toEqual(["a", "b"]);
    await tick(); await engine.settle(); expect(transport).toHaveBeenCalledTimes(2);
  });
  it("A16-A18: only allowed types consume W; no wake/timer triggers, single budget", async () => {
    const transport = vi.fn<ContextualTransport>(async () => []);
    const { engine } = await setup(transport, { ...config, allowed: ["tool_title"] });
    await engine.add(entry("u")); expect(engine.window()).toEqual([]);
    await engine.add({ ...entry("t"), kind: "tool_title" }); await engine.settle();
    expect(transport).toHaveBeenCalledTimes(1); expect(transport.mock.calls[0]?.[0]).toMatchObject({ budget: "low" });
    engine.configure(config); await engine.settle(); expect(transport).toHaveBeenCalledTimes(1);
  });
  it("stop during awaited started write prevents dispatch; stop before queued check too", async () => {
    let release!: () => void, entered!: () => void;
    const enteredPromise = new Promise<void>(r => { entered = r; });
    const j = await ContextualJournal.open({ async load() { return []; }, async append(_i, r) {
      if (r.type === "started") { entered(); await new Promise<void>(done => { release = done; }); }
    }, async close() {} }, 100000);
    const transport = vi.fn<ContextualTransport>(async () => []);
    const engine = new ContextualRecall(j, config, transport);
    await engine.add(entry("a")); await enteredPromise; engine.stop(); release(); await engine.settle();
    expect(transport).not.toHaveBeenCalled(); expect(engine.inFlight).toBe(false); expect(j.state.P).toEqual([]);
    const second = await setup(transport); const addition = second.engine.add(entry("b")); second.engine.stop();
    await addition; await second.engine.settle(); expect(transport).not.toHaveBeenCalled();
  });
  it("disposed generation neither aborts transport nor commits late response", async () => {
    let resolve!: (value: []) => void;
    const { engine, j } = await setup(() => new Promise<[]>(r => { resolve = r; }));
    await engine.add(entry("a")); await tick(); engine.stop(); resolve([]); await engine.settle();
    expect(j.state.P).toEqual([]); expect(j.state.pending).toEqual([]);
    await expect(engine.add(entry("b"))).rejects.toThrow("stopped");
  });
  it("reserves response capacity and fails giant response without success/marks", async () => {
    const { engine, j } = await setup(async () => [{ id: "f", text: "x".repeat(2000) }]);
    await engine.add(entry("a")); await engine.settle();
    expect(engine.failure).toBeTruthy(); expect(j.state.P).toEqual([]); expect(j.state.pending).toEqual([]);
  });
  it("bounded staged intake rejects overflow", async () => {
    const { engine } = await setup(async () => [], { ...config, maxStagedEntries: 1 });
    const first = engine.add(entry("a")); await expect(engine.add(entry("b"))).rejects.toThrow("staging quota");
    await first; await engine.settle();
  });
});
