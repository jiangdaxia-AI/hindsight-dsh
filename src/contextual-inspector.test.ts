import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionAttention } from "../vendor/coding-agents/src/core/session-attention";
afterEach(() => vi.restoreAllMocks());
import { ContextualDsh, type ContextualOptions } from "./contextual-dsh";
import { ContextualJournal } from "../vendor/coding-agents/src/core/contextual-journal";
import { buildContextualQuery } from "../vendor/coding-agents/src/core/contextual-query";
import { contextWindowView, handleContextWindowRequest, type ContextWindowDeps, type ContextWindowSnapshot } from "./contextual-inspector";

async function fixture() {
  vi.spyOn(SessionAttention.prototype, "select").mockImplementation(async entries => [...entries]);
  const rows: unknown[] = [];
  const journal = await ContextualJournal.open({ load: async () => rows, append: async (i, r) => { rows[i] = r; }, close: async () => {} }, 8 * 1024 * 1024);
  const open = vi.fn(async () => journal), transport = vi.fn(async () => []);
  const flush = vi.fn(async () => true), durableEvents = vi.fn(async () => []);
  const options: ContextualOptions = {
    storage: { open, close: async () => {} } as never, sessionBytes: 8 * 1024 * 1024, maxCaptureBytes: 65536,
    composition: { verifiedWriter: true, flush, durableEvents }, transport,
    config: { enabled: true, attention: { endpoint: "http://127.0.0.1:8891/v1", model: "test", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 }, triggers: { newUser: "off", newAssistant: "off", toolTitle: "off", firstNonempty: "off", windowRenewal: "off", newEntries: "off", stepEnd: "off", turnEnd: "off" }, renewalPercent: 50, newEntries: 2, allowed: ["user_text", "tool_title"], bounds: { maxCodePoints: 35, compatibility: { maxCost: 30, cost: s => [...s].length } }, namespace: { bankId: "bank", backendContextIdentity: "private-server" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 10 },
  };
  const adapter = new ContextualDsh(options), session = { header: { id: "current" } };
  return { adapter, session, options, open, transport, flush, durableEvents, journal, rows };
}
const request = (suffix = "?sessionId=current", method = "GET") => new Request(`http://localhost/api/hindsight/context-window${suffix}`, { method });
describe("read-only live context inspector", () => {
  it("projects actual queries separately and caps them without leaking private fields", () => {
    const latestQuery = buildContextualQuery([{ entryId: "actual", kind: "user_text", text: "actual semantic query" }], { maxCodePoints: 100 });
    const snapshot: ContextWindowSnapshot = { entries: [], query: buildContextualQuery([], { maxCodePoints: 100 }),
      policy: { enabled: true, windowSize: 2, allowed: ["user_text"], maxCodePoints: 100 },
      recall: { phase: "idle", attention: "semantic", latestQuery, latestOutcome: "results", storedFacts: 2, pendingFacts: 2, deliveredFacts: 0 } };
    const view = contextWindowView("current", snapshot);
    expect(view.recall?.latestQuery).toEqual(latestQuery);
    expect(view.selectedEntryIds).toEqual([]);
    expect(view.recall?.latestOutcome).toBe("results");
    (snapshot.recall as unknown as Record<string, unknown>).secret = "do-not-project";
    expect(JSON.stringify(contextWindowView("current", snapshot))).not.toContain("do-not-project");
    snapshot.recall!.latestQuery = buildContextualQuery([{ entryId: "big", kind: "user_text", text: "😀".repeat(20000) }], { maxCodePoints: 30000 });
    const bounded = contextWindowView("current", snapshot);
    expect(bounded.recall?.queryTruncated).toBe(true);
    expect(bounded.recall?.latestQuery).toBeUndefined();
    expect(bounded.recall?.pendingFacts).toBe(2);
    expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThanOrEqual(128 * 1024);
  });
  it("observes actual dispatch outcome without storage writes, inference or transport", async () => {
    const f = await fixture();
    await f.adapter.configure({ ...f.options.config, triggers: { ...f.options.config.triggers, newUser: "low" } });
    await f.adapter.capture(f.session, { seq: 1, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "question" }] } });
    await f.adapter.settle();
    const rows = structuredClone(f.rows), calls = f.transport.mock.calls.length;
    const snapshot = (await f.adapter.inspect("current"))!;
    expect(snapshot.recall).toMatchObject({ phase: "idle", attention: "semantic", latestOutcome: "empty", storedFacts: 0, pendingFacts: 0, deliveredFacts: 0 });
    expect(snapshot.recall?.latestQuery?.wireQuery).toContain("question");
    expect(snapshot.policy.maxResultBytes).toBe(100);
    expect(snapshot.policy.attention).toEqual({ enabled: true, focusEntries: 1, selectedEntries: 3, maxEntries: 64 });
    expect(f.rows).toEqual(rows); expect(f.transport).toHaveBeenCalledTimes(calls);
    expect(f.flush).not.toHaveBeenCalled(); expect(f.durableEvents).not.toHaveBeenCalled();
    await f.adapter.closeAll();
  });
  it("does not create owners on first inspection and never opens unrelated storage", async () => {
    const f = await fixture();
    expect(await f.adapter.inspect("current")).toBeUndefined();
    expect(await f.adapter.inspect("other")).toBeUndefined();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.transport).not.toHaveBeenCalled();
  });
  it("uses the applied engine's canonical source/window/query policy without side effects", async () => {
    const f = await fixture();
    const capture = (seq: number, text: string) => f.adapter.capture(f.session, { seq, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text }] } });
    await capture(1, "oldest"); await capture(2, "second");
    await f.adapter.tool(f.session, "call", "newest message exceeding cap 😀😀😀");
    const before = f.journal.state, rowsBefore = structuredClone(f.rows);
    const snapshot = (await f.adapter.inspect("current"))!;
    expect(snapshot.entries.map(e => e.entryId)).toEqual(["event-1", "event-2", "tool-call"]);
    expect(snapshot.entries[0].seq).toBe(1);
    expect(snapshot.entries[0]).not.toHaveProperty("timestamp");
    expect(snapshot.query).toEqual(buildContextualQuery(snapshot.entries, f.options.config.bounds));
    expect(snapshot.query.I).toEqual(["tool-call"]);
    expect([...snapshot.query.wireQuery].length).toBe(30);
    expect(f.journal.state).toEqual(before); expect(f.rows).toEqual(rowsBefore);
    expect(f.open).toHaveBeenCalledOnce(); expect(f.transport).not.toHaveBeenCalled();
    expect(f.flush).not.toHaveBeenCalled(); expect(f.durableEvents).not.toHaveBeenCalled();
    await f.adapter.configure({ ...f.options.config, allowed: ["user_text"] });
    expect((await f.adapter.inspect("current"))!.entries.map(e => e.entryId)).toEqual(["event-1", "event-2"]);
    await f.adapter.closeAll(); expect(await f.adapter.inspect("current")).toBeUndefined();
  });
  it.each(["Error", "AbortError"])("projects actual successful dispatch budgets per source ID, not policy or delivery state (%s)", async failureName => {
    const f = await fixture();
    const capture = (seq: number) => f.adapter.capture(f.session, { seq, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: `message ${seq}` }] } });
    const config = { ...f.options.config, bounds: { maxCodePoints: 1000 }, triggers: { ...f.options.config.triggers, newUser: "low" as const } };
    await f.adapter.configure(config);
    await capture(1); await f.adapter.settle();
    expect((await f.adapter.inspect("current"))!.entries.map(e => e.completedRecallBudget)).toEqual(["low"]);
    // The trigger-selected transport budget, not config.budget, is the actual budget.
    const mid = vi.fn(async (request: Parameters<ContextualOptions["transport"]>[0]) => {
      expect(request.budget).toBe("mid"); return [{ id: "pending-fact", text: "not delivered" }];
    });
    await f.adapter.configure({ ...config, triggers: { ...config.triggers, newUser: "mid" } }, mid);
    await capture(2); await f.adapter.settle();
    expect(mid.mock.calls[0]).toBeDefined();
    expect(f.journal.state.pending).toHaveLength(1);
    expect(f.journal.state.delivered.size).toBe(0);
    expect((await f.adapter.inspect("current"))!.entries.map(e => e.completedRecallBudget)).toEqual(["mid", "mid"]);
    await f.adapter.configure({ ...config, triggers: { ...config.triggers, newUser: "high" } }, async request => {
      expect(request.budget).toBe("high"); return []; // empty success still completed
    });
    await capture(3); await f.adapter.settle();
    expect((await f.adapter.inspect("current"))!.entries.map(e => e.completedRecallBudget)).toEqual(["high", "high", "high"]);
    const budgets = [...f.journal.state.searches.values()].map(s => s.budget);
    expect(budgets).toEqual(["low", "mid", "high"]);
    await f.adapter.configure(config, async () => { throw Object.assign(new Error("failed"), { name: failureName }); });
    await capture(4); await f.adapter.settle();
    const before = structuredClone(f.rows), calls = f.transport.mock.calls.length;
    const view = contextWindowView("current", (await f.adapter.inspect("current"))!);
    expect(view.entries.map(e => e.completedRecallBudget)).toEqual(["high", "high", "high", undefined]);
    expect(f.rows).toEqual(before); expect(f.transport.mock.calls).toHaveLength(calls);
    // Persisted records survive reopen without requiring a delivery acknowledgement.
    const restored = await ContextualJournal.open({ load: async () => f.rows, append: async () => {}, close: async () => {} }, 8 * 1024 * 1024);
    expect([...restored.state.searches.values()].map(s => s.budget)).toEqual(["low", "mid", "high", "low"]);
    await restored.close();
    await f.adapter.configure({ ...config, namespace: { ...config.namespace, bankId: "other" } });
    expect((await f.adapter.inspect("current"))!.entries.every(e => e.completedRecallBudget === undefined)).toBe(true);
    expect(await f.adapter.inspect("other-session")).toBeUndefined();
    await f.adapter.closeAll();
  });
  it("marks only final query provenance, never the whole engine window or pending requests", async () => {
    const f = await fixture();
    const capture = (seq: number, text: string) => f.adapter.capture(f.session, { seq, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text }] } });
    await capture(1, "oldest");
    let complete!: () => void;
    const response = new Promise<readonly []>(resolve => { complete = () => resolve([]); });
    await f.adapter.configure({ ...f.options.config, triggers: { ...f.options.config.triggers, newUser: "mid" } }, async () => response);
    await capture(2, "fresh 😀😀😀");
    expect((await f.adapter.inspect("current"))!.entries.every(e => e.completedRecallBudget === undefined)).toBe(true);
    for (let i = 0; i < 50 && ![...f.journal.state.searches.values()].length; i++) await Promise.resolve();
    expect([...f.journal.state.searches.values()][0]?.budget).toBe("mid");
    // A settings change during transport must not relabel its captured dispatch budget.
    await f.adapter.configure({ ...f.options.config, triggers: { ...f.options.config.triggers, newUser: "high" }, budget: "high" });
    complete(); await f.adapter.settle();
    const snapshot = (await f.adapter.inspect("current"))!;
    expect(snapshot.query.I).toEqual(["event-2"]);
    expect(snapshot.entries.map(e => e.completedRecallBudget)).toEqual([undefined, "mid"]);
    await f.adapter.closeAll();
  });
  it("restores legacy successes without inventing a historical budget", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, { seq: 1, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "legacy" }] } });
    const query = buildContextualQuery(f.journal.state.entries, f.options.config.bounds);
    await f.journal.append({ type: "started", searchId: "legacy", namespace: f.options.config.namespace, query: { ...query, I: [...query.I], provenanceSpans: query.provenanceSpans.map(span => ({ ...span })) } });
    await f.journal.append({ type: "success", searchId: "legacy", facts: [] });
    expect((await f.adapter.inspect("current"))!.entries[0]).not.toHaveProperty("completedRecallBudget");
    await f.adapter.closeAll();
  });
  it("authorizes before checking even session existence, and sanitizes errors", async () => {
    const snapshot = vi.fn(async () => { throw new Error("secret transcript credential"); });
    const available = vi.fn(() => true);
    const deps: ContextWindowDeps = { authorize: () => false, available, snapshot };
    expect((await handleContextWindowRequest(request(), deps)).status).toBe(403);
    expect(available).not.toHaveBeenCalled(); expect(snapshot).not.toHaveBeenCalled();
    deps.authorize = () => true;
    const response = await handleContextWindowRequest(request(), deps);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).not.toContain("secret");
  });
  it("reports only bounded failure stages, even when the diagnostic sink throws", async () => {
    const diagnose = vi.fn(() => { throw new Error("sink secret"); });
    const deps: ContextWindowDeps = { authorize: () => true, available: () => true, snapshot: async () => { throw new Error("transcript credential"); }, diagnose };
    const response = await handleContextWindowRequest(request(), deps);
    expect(await response.json()).toMatchObject({ status: "error", diagnostic: "snapshot", reason: "Live context could not be read" });
    expect(diagnose).toHaveBeenCalledExactlyOnceWith("snapshot");
    deps.authorize = () => { throw new Error("authorization credential"); };
    expect(await (await handleContextWindowRequest(request(), deps)).json()).toMatchObject({ status: "error", diagnostic: "authorization" });
    deps.authorize = () => true;
    deps.snapshot = async () => ({ entries: [], query: undefined, policy: { enabled: true, allowed: [] } } as never);
    expect(await (await handleContextWindowRequest(request(), deps)).json()).toMatchObject({ status: "error", diagnostic: "presentation" });
  });
  it("distinguishes no current session, unavailable, uninitialized and empty", async () => {
    const deps: ContextWindowDeps = { authorize: () => true, available: () => false, snapshot: async () => undefined };
    expect((await (await handleContextWindowRequest(request(""), deps)).json()).status).toBe("no-session");
    expect((await (await handleContextWindowRequest(request(), deps)).json()).status).toBe("unavailable");
    deps.available = () => true;
    expect((await (await handleContextWindowRequest(request(), deps)).json()).status).toBe("not-initialized");
    deps.snapshot = async () => ({ entries: [], query: buildContextualQuery([], { maxCodePoints: 100 }), policy: { enabled: true, windowSize: 2, allowed: ["user_text"], maxCodePoints: 100 } });
    expect((await (await handleContextWindowRequest(request(), deps)).json()).status).toBe("empty");
    expect((await handleContextWindowRequest(request("?sessionId=../foreign"), deps)).status).toBe(400);
    expect((await handleContextWindowRequest(request("?sessionId=current&other=foreign"), deps)).status).toBe(400);
    expect((await handleContextWindowRequest(request("?sessionId=current&sessionId=foreign"), deps)).status).toBe(400);
    expect((await handleContextWindowRequest(request("?sessionId=current", "POST"), deps)).status).toBe(405);
  });
  it("bounds entries and UTF-8 response without falsifying canonical query provenance", () => {
    const entries = Array.from({ length: 250 }, (_, i) => ({ entryId: `event-${i}`, kind: "user_text" as const, text: "small" }));
    entries[249].text = "😀".repeat(65536);
    const snapshot: ContextWindowSnapshot = { entries, query: buildContextualQuery([entries[249]], { maxCodePoints: 300000 }), policy: { enabled: true, windowSize: 250, allowed: ["user_text"], maxCodePoints: 300000 } };
    const view = contextWindowView("current", snapshot);
    expect(view.truncated).toBe(true); expect(view.totalEntries).toBe(250);
    expect(view.entries.length).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThanOrEqual(128 * 1024);
    expect(view.query).toBeUndefined(); expect(view.selectedEntryIds).toEqual([]);
    expect(view.entries.at(-1)!.entryId).toBe("event-249");
    expect(view.entries.at(-1)!.truncated).toBe(true);
    expect(view.entries.at(-1)!.text).not.toContain("\uFFFD");
  });
});
