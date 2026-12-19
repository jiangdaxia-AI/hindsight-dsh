import { SessionAttention } from "./session-attention";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextualJournal, factKey } from "./contextual-journal";
import { log } from "./log";
import { ContextualRecall, type ContextualConfig, type ContextualTransport } from "./contextual-recall";
const config: ContextualConfig = { attention: { endpoint: "http://unused.invalid/v1", model: "mocked", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 }, enabled: true, triggers: { newUser: "off", newAssistant: "off", toolTitle: "off", firstNonempty: "low", windowRenewal: "low", newEntries: "off", stepEnd: "off", turnEnd: "off" }, renewalPercent: 100, newEntries: 3, allowed: ["user_text", "assistant_text", "tool_title"], bounds: { maxCodePoints: 100 }, namespace: { backendContextIdentity: "server", bankId: "bank" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 10 };
let selectedEntries = 2;
beforeEach(() => { selectedEntries = 2; vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => entries.slice(-selectedEntries)); });
afterEach(() => vi.restoreAllMocks());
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
    expect(j.state.P).toEqual(["b", "c"]); expect(engine.window().map(e => e.entryId)).toEqual(["a", "b", "c"]);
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
  it("selects whole ranked facts by UTF-8 JSON bytes and never delivers skipped IDs", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    try {
      const facts = [{ id: "oversized", text: "private fact".repeat(100) }, { id: "fits", text: "🙂\n\"\\" }, { id: "later", text: "last" }];
      const max = Buffer.byteLength(JSON.stringify(facts.slice(1)));
      const { engine, j } = await setup(async request => {
        expect(request.maxResultBytes).toBe(max);
        return facts;
      }, { ...config, maxResultBytes: max });
      await engine.add({ ...entry("a"), text: "private query" }); await engine.settle();
      expect(engine.failure).toBeUndefined();
      expect(j.state.pending[0].facts).toEqual(facts.slice(1));
      expect(Buffer.byteLength(JSON.stringify(j.state.pending[0].facts))).toBe(max);
      const searchId = j.state.pending[0].searchId;
      await j.append({ type: "prepared", searchId, deliveryId: "d", messageId: "m", ids: ["fits", "later"] });
      await j.append({ type: "admitted", deliveryId: "d" });
      expect(j.state.delivered.has(factKey(config.namespace, "fits"))).toBe(true);
      expect(j.state.delivered.has(factKey(config.namespace, "oversized"))).toBe(false);
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|oversized|fits|later/);
      expect(warn).toHaveBeenCalledWith("contextual", "result bounded", { received: 3, selected: 2, dropped: 1, bytes: max, maxResultBytes: max });
    } finally { warn.mockRestore(); }
  });
  it("timeout stays unsuccessful, is observable without text, and retries only on a natural event", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    try {
      const transport = vi.fn<ContextualTransport>().mockRejectedValueOnce(new DOMException("private query/fact", "TimeoutError")).mockResolvedValue([]);
      const { engine, j } = await setup(transport);
      await engine.add(entry("a")); await engine.settle();
      expect(j.state.successes.size).toBe(0); expect(j.state.P).toEqual([]); expect(j.state.pending).toEqual([]);
      expect(engine.failure).toBeTruthy(); expect(engine.inFlight).toBe(false);
      expect(warn).toHaveBeenCalledWith("contextual", "search failed", { code: "timeout", maxResultBytes: 100 });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
      await engine.settle(); expect(transport).toHaveBeenCalledTimes(1);
      await engine.add(entry("b")); await engine.settle();
      expect(transport).toHaveBeenCalledTimes(2); expect(j.state.P).toEqual(["a", "b"]); expect(engine.failure).toBeUndefined();
    } finally { warn.mockRestore(); }
  });
  it("throwing diagnostics cannot prevent quota cleanup or a later successful search", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => { throw Error("logger failed"); });
    try {
      const transport = vi.fn<ContextualTransport>().mockResolvedValueOnce([{ id: "huge", text: "x".repeat(1000) }]).mockResolvedValue([]);
      const { engine, j } = await setup(transport);
      await engine.add(entry("a")); await engine.settle();
      expect(engine.failure).toBeTruthy(); expect(j.state.successes.size).toBe(0); expect(engine.inFlight).toBe(false);
      await engine.add(entry("b")); await engine.settle();
      expect(engine.failure).toBeUndefined(); expect(j.state.successes.size).toBe(1);
    } finally { warn.mockRestore(); }
  });
  it("bounded staged intake rejects overflow", async () => {
    const { engine } = await setup(async () => [], { ...config, maxStagedEntries: 1 });
    const first = engine.add(entry("a")); await expect(engine.add(entry("b"))).rejects.toThrow("staging quota");
    await first; await engine.settle();
  });
});
