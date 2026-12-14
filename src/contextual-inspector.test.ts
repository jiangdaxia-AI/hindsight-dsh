import { describe, expect, it, vi } from "vitest";
import { ContextualDsh, type ContextualOptions } from "./contextual-dsh";
import { ContextualJournal } from "../vendor/coding-agents/src/core/contextual-journal";
import { buildContextualQuery } from "../vendor/coding-agents/src/core/contextual-query";
import { contextWindowView, handleContextWindowRequest, type ContextWindowDeps, type ContextWindowSnapshot } from "./contextual-inspector";

async function fixture() {
  const rows: unknown[] = [];
  const journal = await ContextualJournal.open({ load: async () => rows, append: async (i, r) => { rows[i] = r; }, close: async () => {} }, 8 * 1024 * 1024);
  const open = vi.fn(async () => journal), transport = vi.fn(async () => []);
  const flush = vi.fn(async () => true), durableEvents = vi.fn(async () => []);
  const options: ContextualOptions = {
    storage: { open, close: async () => {} } as never, sessionBytes: 8 * 1024 * 1024, maxCaptureBytes: 65536,
    composition: { verifiedWriter: true, flush, durableEvents }, transport,
    config: { enabled: true, triggers: { newUser: "off", newAssistant: "off", toolTitle: "off", firstNonempty: "off", windowRenewal: "off", newEntries: "off", stepEnd: "off", turnEnd: "off" }, renewalPercent: 50, newEntries: 2, windowSize: 2, allowed: ["user_text", "tool_title"], bounds: { maxCodePoints: 35, compatibility: { maxCost: 30, cost: s => [...s].length } }, namespace: { bankId: "bank", backendContextIdentity: "private-server" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 10 },
  };
  const adapter = new ContextualDsh(options), session = { header: { id: "current" } };
  return { adapter, session, options, open, transport, flush, durableEvents, journal, rows };
}
const request = (suffix = "?sessionId=current", method = "GET") => new Request(`http://localhost/api/hindsight/context-window${suffix}`, { method });
describe("read-only live context inspector", () => {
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
    expect(snapshot.entries.map(e => e.entryId)).toEqual(["event-2", "tool-call"]);
    expect(snapshot.entries[0].seq).toBe(2);
    expect(snapshot.entries[0]).not.toHaveProperty("timestamp");
    expect(snapshot.query).toEqual(buildContextualQuery(snapshot.entries, f.options.config.bounds));
    expect(snapshot.query.I).toEqual(["tool-call"]);
    expect([...snapshot.query.wireQuery].length).toBe(30);
    expect(f.journal.state).toEqual(before); expect(f.rows).toEqual(rowsBefore);
    expect(f.open).toHaveBeenCalledOnce(); expect(f.transport).not.toHaveBeenCalled();
    expect(f.flush).not.toHaveBeenCalled(); expect(f.durableEvents).not.toHaveBeenCalled();
    await f.adapter.configure({ ...f.options.config, windowSize: 1, allowed: ["user_text"] });
    expect((await f.adapter.inspect("current"))!.entries.map(e => e.entryId)).toEqual(["event-2"]);
    await f.adapter.closeAll(); expect(await f.adapter.inspect("current")).toBeUndefined();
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
