import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextualJournal } from "./contextual-journal";
import { ContextualRecall, type ContextualConfig, type ContextualTransport } from "./contextual-recall";
import { SessionAttention } from "./session-attention";
import { log } from "./log";

const config: ContextualConfig = {
  attention: { endpoint: "http://unused.invalid/v1", model: "mocked", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 },
  enabled: true,
  triggers: { newUser: "off", newAssistant: "off", toolTitle: "off", firstNonempty: "off", windowRenewal: "off", newEntries: "off", stepEnd: "low", turnEnd: "high" },
  renewalPercent: 100, newEntries: 1, allowed: ["user_text", "assistant_text"],
  bounds: { maxCodePoints: 1000 }, namespace: { backendContextIdentity: "server", bankId: "bank" },
  budget: "low", maxResultBytes: 100, maxStagedEntries: 10,
};
const attention = { endpoint: "http://unused.invalid/v1", model: "mocked", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 };
const entry = (id: string, text = id) => ({ entryId: id, kind: "user_text" as const, text });
let selectedEntries = 2;
beforeEach(() => { selectedEntries = 2; vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => entries.slice(-selectedEntries)); });
afterEach(() => vi.restoreAllMocks());
async function setup(c = config, transport = vi.fn<ContextualTransport>(async () => []), records: unknown[] = []) {
  const j = await ContextualJournal.open({
    async load() { return records; },
    async append(i, row) { records[i] = structuredClone(row); },
    async close() {},
  }, 1000000);
  return { j, transport, records, engine: new ContextualRecall(j, c, transport) };
}
async function boundary(engine: ContextualRecall, kind: "stepEnd" | "turnEnd") { await engine.boundary(kind); await engine.settle(); }

describe("successful final contextual snapshot coverage", () => {
  it("allows low -> mid -> high and suppresses equal/lower depths, including empty successes", async () => {
    const { engine, transport, j } = await setup();
    await engine.add(entry("a"));
    await boundary(engine, "stepEnd");
    engine.configure({ ...config, triggers: { ...config.triggers, stepEnd: "mid" } });
    await boundary(engine, "stepEnd");
    await boundary(engine, "turnEnd");
    await boundary(engine, "turnEnd");
    await boundary(engine, "stepEnd");
    engine.configure(config); await boundary(engine, "stepEnd");
    expect(transport.mock.calls.map(([r]) => r.budget)).toEqual(["low", "mid", "high"]);
    expect(j.state.successes.size).toBe(3);
    expect(j.state.pending).toEqual([]);
  });

  it("suppresses high -> low even when configured default budget changes", async () => {
    const { engine, transport } = await setup(); await engine.add(entry("a"));
    await boundary(engine, "turnEnd");
    engine.configure({ ...config, budget: "high" }); await engine.settle();
    await boundary(engine, "stepEnd");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][0].budget).toBe("high");
  });

  it("allows changed final content with identical IDs on a real boundary, not configure/settle", async () => {
    const c: ContextualConfig = { ...config, bounds: { maxCodePoints: 30 } };
    const { engine, transport } = await setup(c);
    await engine.add({ ...entry("a", "GPU detail. More GPU detail about sharding."), kind: "assistant_text" });
    await boundary(engine, "turnEnd");
    engine.configure({ ...c, bounds: { maxCodePoints: 100 } }); await engine.settle();
    expect(transport).toHaveBeenCalledTimes(1);
    await boundary(engine, "stepEnd");
    const [first, second] = transport.mock.calls.map(([r]) => r.query);
    expect(second.I).toEqual(first.I); expect(second.wireQuery).not.toBe(first.wireQuery);
    expect(second.wireQuery).toContain("sharding.");
    await boundary(engine, "turnEnd");
    expect(transport).toHaveBeenCalledTimes(3); // changed snapshot low -> high is eligible too
    engine.configure(c); await boundary(engine, "turnEnd");
    expect(transport).toHaveBeenCalledTimes(3); // historical, not only latest, coverage
  });

  it("uses final packed content, not selected IDs, for changed attention excerpts", async () => {
    const select = vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => [...entries]);
    try {
      const c: ContextualConfig = { ...config, attention, bounds: { maxCodePoints: 75 } };
      const { engine, transport } = await setup(c);
      await engine.add({ entryId: "a", kind: "assistant_text", text: "GPU detail. More GPU detail about sharding." });
      await engine.add(entry("u", "GPU question")); await boundary(engine, "turnEnd");
      engine.configure({ ...c, bounds: { maxCodePoints: 150 } }); await boundary(engine, "stepEnd");
      const [first, second] = transport.mock.calls.map(([r]) => r.query);
      expect(first.I).toEqual(["a", "u"]); expect(second.I).toEqual(first.I);
      expect(first.wireQuery).not.toContain("sharding."); expect(second.wireQuery).toContain("sharding.");
      expect(select).toHaveBeenCalledTimes(2);
    } finally { select.mockRestore(); }
  });

  it("does not mark selected but unpacked entries as participating", async () => {
    const select = vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => entries.slice(0, 2));
    try {
      const c: ContextualConfig = { ...config, attention, bounds: { maxCodePoints: 25 }, triggers: { ...config.triggers, stepEnd: "off", turnEnd: "off", newEntries: "low" as const } };
      const { engine, transport } = await setup(c);
      await engine.add(entry("old", "older context"), false); await engine.add(entry("u", "GPU question")); await engine.settle();
      expect(transport.mock.calls[0][0].query.I).toEqual(["u"]);
      engine.configure({ ...c, bounds: { maxCodePoints: 100 } });
      await engine.add(entry("event")); await engine.settle();
      expect(transport).toHaveBeenCalledTimes(2);
      expect(transport.mock.calls[1][0].query.I).toContain("old");
    } finally { select.mockRestore(); }
  });

  it("qualifies thresholds before choosing depth; changed text alone is not newEntries", async () => {
    let changed = false;
    const select = vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => [{ ...entries[0], text: changed ? "changed excerpt" : "original excerpt" }]);
    try {
      const c: ContextualConfig = { ...config, attention, triggers: { ...config.triggers, turnEnd: "off", newEntries: "high" as const } };
      const { engine, transport } = await setup(c);
      await engine.add(entry("a")); await engine.settle();
      expect(transport.mock.calls[0][0].budget).toBe("high");
      changed = true; await engine.add(entry("b")); await engine.settle();
      expect(transport).toHaveBeenCalledTimes(1); // same final I, zero new entries
      await boundary(engine, "stepEnd");
      expect(transport).toHaveBeenCalledTimes(2);
      expect(transport.mock.calls[1][0].budget).toBe("low"); // unqualified high threshold cannot upgrade it
      await engine.add(entry("c")); await engine.settle();
      expect(transport).toHaveBeenCalledTimes(2);
    } finally { select.mockRestore(); }
  });

  it("allows changed snapshot on genuine newUser even if all final IDs participated before", async () => {
    let text = "original";
    const select = vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => [{ ...entries[0], text }]);
    try {
      const { engine, transport } = await setup({ ...config, attention, triggers: { ...config.triggers, newUser: "low" } });
      await engine.add(entry("a")); await engine.settle();
      text = "changed"; await engine.add(entry("b")); await engine.settle();
      expect(transport.mock.calls.map(([r]) => r.query.I)).toEqual([["a"], ["a"]]);
      await engine.add(entry("c")); await engine.settle();
      expect(transport).toHaveBeenCalledTimes(2); // unchanged final snapshot is still suppressed
    } finally { select.mockRestore(); }
  });

  it("requires exact I as well as wire text and allows previously-searched ID recombination", async () => {
    selectedEntries = 1;
    const c: ContextualConfig = { ...config };
    const { engine, transport } = await setup(c);
    await engine.add(entry("a", "same")); await boundary(engine, "turnEnd");
    await engine.add(entry("b", "same")); await boundary(engine, "turnEnd");
    expect(transport.mock.calls[0][0].query.wireQuery).toBe(transport.mock.calls[1][0].query.wireQuery);
    selectedEntries = 2;
    engine.configure({ ...c }); await boundary(engine, "stepEnd");
    expect(transport.mock.calls.map(([r]) => r.query.I)).toEqual([["a"], ["b"], ["a", "b"]]);
  });

  it("preserves firstNonempty and full-renewal gating rather than treating changed snapshots as triggers", async () => {
    const c: ContextualConfig = { ...config, triggers: { ...config.triggers, stepEnd: "off", turnEnd: "off", firstNonempty: "high", windowRenewal: "low" } };
    const { engine, transport } = await setup(c);
    await engine.add(entry("a")); await engine.settle();
    await engine.add(entry("b")); await engine.settle();
    expect(transport).toHaveBeenCalledTimes(1); // changed wire, but no qualifying reason
    await engine.add(entry("c")); await engine.settle();
    expect(transport.mock.calls.map(([r]) => r.budget)).toEqual(["high", "low"]);
    expect(transport.mock.calls[1][0].query.I).toEqual(["b", "c"]);
  });

  it("restores exact successful snapshot depth without configuration-triggered work", async () => {
    const first = await setup(); await first.engine.add(entry("a")); await boundary(first.engine, "stepEnd");
    first.engine.stop(); await first.j.close();
    const restored = await setup(config, vi.fn<ContextualTransport>(async () => []), structuredClone(first.records));
    await restored.engine.settle(); expect(restored.transport).not.toHaveBeenCalled();
    await boundary(restored.engine, "stepEnd"); expect(restored.transport).not.toHaveBeenCalled();
    await boundary(restored.engine, "turnEnd"); expect(restored.transport).toHaveBeenCalledTimes(1);
    await boundary(restored.engine, "turnEnd"); expect(restored.transport).toHaveBeenCalledTimes(1);
  });

  it("conservatively suppresses unknown-budget legacy exact snapshots without inventing depth", async () => {
    const first = await setup(); await first.engine.add(entry("a")); await boundary(first.engine, "stepEnd");
    const records = first.records.map(row => {
      const copy = structuredClone(row) as { type: string; budget?: string };
      if (copy.type === "started") delete copy.budget;
      return copy;
    });
    const { engine, transport, j } = await setup(config, vi.fn<ContextualTransport>(async () => []), records);
    await boundary(engine, "turnEnd"); expect(transport).not.toHaveBeenCalled();
    expect([...j.state.searches.values()][0].budget).toBeUndefined();
    engine.configure({ ...config, bounds: { maxCodePoints: 100 } });
    await engine.add(entry("b", "a materially different query")); await boundary(engine, "turnEnd");
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("scopes both snapshot depth and entry participation to backend identity and bank", async () => {
    const select = vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => [entries[0]]);
    try {
      const c: ContextualConfig = { ...config, attention, triggers: { ...config.triggers, newEntries: "low" } };
      const { engine, transport } = await setup(c); await engine.add(entry("a")); await engine.settle();
      for (const namespace of [{ ...config.namespace, bankId: "other" }, { backendContextIdentity: "other", bankId: "bank" }]) {
        engine.configure({ ...c, namespace }); await engine.settle();
        // A genuine addition triggers evaluation; final I stays [a], fresh only in this namespace.
        await engine.add(entry(`event-${namespace.backendContextIdentity}-${namespace.bankId}`)); await engine.settle();
      }
      engine.configure(c); await engine.add(entry("return-event")); await engine.settle();
      await boundary(engine, "stepEnd");
      expect(transport.mock.calls.map(([r]) => r.query.I)).toEqual([["a"], ["a"], ["a"]]);
      expect(transport.mock.calls.map(([r]) => r.namespace)).toEqual([config.namespace, { ...config.namespace, bankId: "other" }, { backendContextIdentity: "other", bankId: "bank" }]);
    } finally { select.mockRestore(); }
  });

  it("does not count transport errors as coverage or retry without a natural event", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    try {
      const transport = vi.fn<ContextualTransport>().mockRejectedValueOnce(Error("failed")).mockResolvedValue([]);
      const { engine, j } = await setup(config, transport); await engine.add(entry("a"));
      await boundary(engine, "turnEnd"); expect(j.state.successes.size).toBe(0);
      engine.configure(config); await engine.settle(); await engine.settle(); expect(transport).toHaveBeenCalledTimes(1);
      await boundary(engine, "turnEnd"); expect(transport).toHaveBeenCalledTimes(2);
      await boundary(engine, "stepEnd"); expect(transport).toHaveBeenCalledTimes(2);
    } finally { warn.mockRestore(); }
  });

  it("coalesces a queued higher-depth natural boundary while keeping physical singleflight", async () => {
    let release!: () => void, entered!: () => void, active = 0, peak = 0;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const transport = vi.fn<ContextualTransport>(async () => {
      active++; peak = Math.max(peak, active);
      if (transport.mock.calls.length === 1) { entered(); await new Promise<void>(resolve => { release = resolve; }); }
      active--; return [];
    });
    const { engine } = await setup(config, transport); await engine.add(entry("a"));
    await engine.boundary("stepEnd"); await started;
    await engine.boundary("turnEnd"); await engine.boundary("stepEnd"); await engine.boundary("turnEnd");
    expect(transport).toHaveBeenCalledTimes(1);
    release(); await engine.settle();
    expect(transport.mock.calls.map(([r]) => r.budget)).toEqual(["low", "high"]); expect(peak).toBe(1);
    await boundary(engine, "turnEnd"); expect(transport).toHaveBeenCalledTimes(2);
  });
});
