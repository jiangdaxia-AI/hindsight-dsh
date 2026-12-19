import { apply as applyHost } from "./host";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { afterEach, beforeEach } from "vitest";
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
import { describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { DEFAULT_SETTINGS } from "./fields";
import { contextualToolSummary } from "./contextual-dsh";
import { ContextualRecall } from "../vendor/coding-agents/src/core/contextual-recall";
import { ContextualJournal } from "../vendor/coding-agents/src/core/contextual-journal";
beforeEach(() => { vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url) !== "http://127.0.0.1:8891/v1/embeddings") throw Error("network prohibited");
      const body = JSON.parse(String(init?.body)) as { input: string[] };
      return new Response(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) }), { headers: { "content-type": "application/json" } });
    }); });
describe("contextual public policy integration", () => {
  it("defaults automation off without any migration", () => {
    expect(resolveConfig({}).contextualEnabled).toBe(false);
    expect(resolveConfig({ recallMode: "contextual", contextualBudget: "high" } as never).contextualEnabled).toBe(false);
  });
  it("production host public injection selects contextual exclusively and scopes actual native/PTC summaries", async () => {
    vi.stubEnv("HINDSIGHT_HOST_OVERRIDES", "{}");
    const callbacks = new Map<string, Function>(), dispose: (() => void)[] = [], serviceDispose: (() => void)[] = [], rows = new Map<string, Map<string, unknown>>();
    const get = vi.fn((_name: string, _agent: unknown, _set: unknown) => ({ presentCall: () => ({ card: "terminal", title: "secret command", description: "Short task" }) }));
    const durable: unknown[] = [];
    const services = { sessions: { flush: async (session: { events: unknown[] }) => { durable.splice(0, durable.length, ...session.events); return true; } }, sessionPersistence: { open: async () => ({ read: async () => ({ events: durable }), close: async () => {} }) },
      storageDomain: { open: async (spec: { name: string }) => { const table = rows.get(spec.name) ?? new Map(); rows.set(spec.name, table); return { table: () => ({ entries: () => table.entries(), put: async (k: string, v: unknown) => { table.set(k, structuredClone(v)); } }), close: async () => {} }; } }, tools: { get, register() {} }, effect(fn: () => () => void) { serviceDispose.push(fn()); } };
    const structured = vi.spyOn(HindsightClient.prototype, "recallStructured").mockResolvedValue([{ id: "f", text: "Fact" }]);
    const legacy = vi.spyOn(HindsightClient.prototype, "recallRaw").mockRejectedValue(Error("legacy forbidden"));
    vi.spyOn(HindsightClient.prototype, "hasDocuments").mockResolvedValue(true);
    vi.spyOn(HindsightClient.prototype, "listPages").mockResolvedValue([]);
    const reflect = vi.spyOn(HindsightClient.prototype, "reflect").mockRejectedValue(Error("legacy reflect forbidden"));
    const settings = { ...DEFAULT_SETTINGS, adopted: true, serverMode: "self-hosted" as const, apiUrl: "https://synthetic.invalid", bankId: "fixture", contextualEnabled: true, contextualTriggerToolTitle: "low" as const, ownedFields: JSON.stringify(["contextualEnabled", "contextualTriggerToolTitle"]), autoSeed: false, retainSessions: false, codeFactEnabled: false };
    applyHost({ on(event: string, fn: Function) { callbacks.set(event, fn); }, effect(fn: () => (() => void) | void) { const result = fn(); if (result) dispose.push(result); }, inject(deps: string[], fn: (s: unknown) => void) { if (deps.includes("sessions")) fn(services); }, logger: { error() {} } }, settings);
    const session = { header: { id: "e2e", cwd: "/synthetic/contextual-e2e" }, events: [{ seq: 0, type: "user/message", data: { id: "u", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "Question" }] } }] };
    const agent = { session, cwd: session.header.cwd }, signal = new AbortController().signal;
    callbacks.get("agent/created")!({ agent, source: "startup" });
    await callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    for (let i=0;i<50;i++) await Promise.resolve();
    const toolSet = {};
    await callbacks.get("tools/execute")!({ agent, name: "shell", arguments: { command: "secret" }, callId: "native", toolSet }, async () => ({}));
    await callbacks.get("tools/execute")!({ agent, name: "shell", arguments: { command: "secret" }, callId: "ptc-inner", parent: {}, toolSet }, async () => ({}));
    expect(get).toHaveBeenCalledWith("shell", agent, toolSet);
    const decision = await callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(decision.messages[0].content[0].text).toBe("Fact");
    session.events.push({ seq: 1, type: "user/message", data: decision.messages[0] });
    let modelCalls = 0;
    const next = async function* () { modelCalls++; };
    await callbacks.get("llm/stream")!({ sessionId: "e2e" }, next)[Symbol.asyncIterator]().next();
    expect(modelCalls).toBe(1); expect(legacy).not.toHaveBeenCalled(); expect(reflect).not.toHaveBeenCalled();
    expect(globalThis.fetch).toHaveBeenCalledWith("http://127.0.0.1:8891/v1/embeddings", expect.objectContaining({ method: "POST" }));
    expect(durable).toContainEqual(expect.objectContaining({ type: "user/message", data: decision.messages[0] }));
    expect(JSON.stringify([...rows.values()].flatMap(table => [...table.values()]))).toContain('"admitted":["f"]');
    settings.contextualEnabled = false; callbacks.get("loader/volatile-update")!();
    const off = await callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(off.messages).toEqual([]); const count = structured.mock.calls.length;
    await callbacks.get("tools/execute")!({ agent, name: "shell", arguments: {}, callId: "off", toolSet }, async () => ({}));
    expect(structured).toHaveBeenCalledTimes(count);
    settings.contextualEnabled = true; callbacks.get("loader/volatile-update")!();
    const resumed = await callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(resumed.messages).toEqual([]);
    const serialized = JSON.stringify([...rows.values()].flatMap(t => [...t.values()]));
    expect(serialized).toContain("Short task"); expect(serialized).not.toContain("secret command"); expect(serialized).not.toContain('"command":"secret"');
    for (const close of serviceDispose) close();
    await expect(callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }))).rejects.toThrow("services unavailable");
    callbacks.get("agent/disposed")!({ agent }); for (let i=0;i<50;i++) await Promise.resolve();
    for (const close of dispose) close();
  });
  it.each(["newUser", "firstNonempty", "newEntries", "triggersOff", "masterOff", "sourceOff", "offToOn"])("first genuine user lifecycle: %s", async scenario => {
    vi.spyOn(HindsightClient.prototype, "hasDocuments").mockResolvedValue(true);
    vi.spyOn(HindsightClient.prototype, "listPages").mockResolvedValue([]);
    const structured = vi.spyOn(HindsightClient.prototype, "recallStructured").mockResolvedValue([{ id: "f", text: "First user fact" }]);
    const callbacks = new Map<string, Function>(), cleanup: (() => void)[] = [], rows = new Map<string, Map<string, unknown>>();
    const durable: unknown[] = [];
    const services = {
      sessions: { flush: async (session: { events: unknown[] }) => { durable.splice(0, durable.length, ...session.events); return true; } },
      sessionPersistence: { open: async () => ({ read: async () => ({ events: durable }), close: async () => {} }) },
      storageDomain: { open: async (spec: { name: string }) => { const table = rows.get(spec.name) ?? new Map(); rows.set(spec.name, table); return { table: () => ({ entries: () => table.entries(), put: async (k: string, v: unknown) => { table.set(k, structuredClone(v)); } }), close: async () => {} }; } },
      tools: { get() {}, register() {} }, effect(fn: () => () => void) { cleanup.push(fn()); }
    };
    const settings = { ...DEFAULT_SETTINGS, adopted: true, serverMode: "self-hosted" as const, apiUrl: "https://synthetic.invalid", bankId: "first-user-fixture", autoSeed: false, retainSessions: false, codeFactEnabled: false,
      contextualEnabled: !["masterOff", "offToOn"].includes(scenario), contextualUserText: scenario !== "sourceOff", contextualNewEntries: 1,
      contextualTriggerNewUser: ["newUser", "sourceOff", "masterOff", "offToOn"].includes(scenario) ? "mid" as const : "off" as const,
      contextualTriggerFirstNonempty: scenario === "firstNonempty" ? "mid" as const : "off" as const,
      contextualTriggerNewEntries: scenario === "newEntries" ? "mid" as const : "off" as const,
      ownedFields: JSON.stringify(["contextualEnabled", "contextualUserText", "contextualNewEntries", "contextualTriggerNewUser", "contextualTriggerFirstNonempty", "contextualTriggerNewEntries"]) };
    applyHost({ on(event: string, fn: Function) { callbacks.set(event, fn); }, effect(fn: () => (() => void) | void) { const result = fn(); if (result) cleanup.push(result); }, inject(deps: string[], fn: (s: unknown) => void) { if (deps.includes("sessions")) fn(services); }, logger: { error() {} } }, settings);
    const user = (seq: number, text: string) => ({ seq, type: "user/message", data: { id: `u${seq}`, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] } });
    const session = { header: { id: `first-user-${scenario}`, cwd: `/synthetic/first-user-${scenario}` }, events: [user(0, "Historical only")] };
    const agent = { session, cwd: session.header.cwd }, signal = new AbortController().signal;
    callbacks.get("agent/created")!({ agent, source: "startup" });
    // No pre-step yet: only this newly committed event, not history, can trigger.
    const first = user(1, "Genuine first question"); session.events.push(first); callbacks.get("session/event")!(session, first);
    if (scenario === "offToOn") {
      settings.contextualEnabled = true; callbacks.get("loader/volatile-update")!();
      await callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
      expect(structured).not.toHaveBeenCalled(); // replay/config enable never searches
      const next = user(2, "Genuine after enable"); session.events.push(next); callbacks.get("session/event")!(session, next);
    }
    const decision = await callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    for (let i=0;i<100;i++) await Promise.resolve();
    const expected = !["triggersOff", "masterOff", "sourceOff"].includes(scenario);
    expect(structured).toHaveBeenCalledTimes(expected ? 1 : 0);
    const delivered = await callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    if (expected) {
      expect([...decision.messages, ...delivered.messages].some((m: { content: { text?: string }[] }) => m.content[0]?.text === "First user fact")).toBe(true);
      expect(globalThis.fetch).toHaveBeenCalledWith("http://127.0.0.1:8891/v1/embeddings", expect.objectContaining({ method: "POST" }));
    } else expect(globalThis.fetch).not.toHaveBeenCalled();
    const serialized = JSON.stringify([...rows.values()].flatMap(t => [...t.values()]));
    if (scenario === "triggersOff") expect(serialized).toContain("Genuine first question");
    if (["masterOff", "sourceOff"].includes(scenario)) expect(serialized).not.toContain("Genuine first question");
    callbacks.get("agent/disposed")!({ agent }); for (let i=0;i<100;i++) await Promise.resolve();
    for (const close of cleanup.reverse()) close();
  });
  it("actual card shape never admits terminal command or presenter detail", () => {
    expect(contextualToolSummary("shell", {}, { card: "terminal", title: "rm secret", description: "Short task" })).toBe("Short task");
    expect(contextualToolSummary("shell", {}, { card: "terminal", title: "rm secret" })).toBeUndefined();
    expect(contextualToolSummary("read", {}, { card: "generic", title: "Read file" })).toBe("Read file");
    expect(contextualToolSummary("edit", {}, { card: "diff", title: "Update file" })).toBe("Update file");
    expect(contextualToolSummary("other", {})).toBeUndefined();
  });
  it("oversized whole user intent abstains instead of truncating into a legacy recall", async () => {
    const rows: unknown[] = [];
    const journal = await ContextualJournal.open({ load: async () => rows, append: async (i, r) => { rows[i] = structuredClone(r); }, close: async () => {} }, 100000);
    const transport = vi.fn(async () => []);
    const engine = new ContextualRecall(journal, {
      enabled: true, attention: { endpoint: "http://127.0.0.1:8891/v1", model: "test", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 },
      triggers: { newUser: "low", newAssistant: "off", toolTitle: "off", firstNonempty: "off", windowRenewal: "off", newEntries: "off", stepEnd: "off", turnEnd: "off" },
      renewalPercent: 100, newEntries: 3, allowed: ["user_text"], bounds: { maxCodePoints: 20 },
      namespace: { backendContextIdentity: "a", bankId: "bank" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 10,
    }, transport);
    await engine.add({ entryId: "oversized", kind: "user_text", text: "Long prose exceeds final query cap by a large amount" });
    await engine.settle();
    expect(globalThis.fetch).toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
    expect(journal.state.searches.size).toBe(0); expect(journal.state.pending).toEqual([]);
    await journal.close();
  });
  it("bounded final I and empty success retain oneflight across config refresh and namespace capture", async () => {
    const rows: unknown[] = [];
    const journal = await ContextualJournal.open({ load: async () => rows, append: async (i, r) => { rows[i] = structuredClone(r); }, close: async () => {} }, 100000);
    let release!: () => void, dispatched!: () => void;
    const started = new Promise<void>(resolve => { dispatched = resolve; });
    const transport = vi.fn(async () => { dispatched(); await new Promise<void>(r => { release = r; }); return []; });
    const replacement = vi.fn(async () => []);
    const config = { enabled: true, attention: { endpoint: "http://127.0.0.1:8891/v1", model: "test", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 }, triggers: { newUser: "low", newAssistant: "off", toolTitle: "off", firstNonempty: "off", windowRenewal: "off", newEntries: "off", stepEnd: "off", turnEnd: "off" } as const, renewalPercent: 100, newEntries: 3, allowed: ["user_text"] as const, bounds: { maxCodePoints: 20 }, namespace: { backendContextIdentity: "a", bankId: "bank" }, budget: "low" as const, maxResultBytes: 100, maxStagedEntries: 10 };
    const engine = new ContextualRecall(journal, config, transport);
    await engine.add({ entryId: "a", kind: "user_text", text: "Question" });
    await started;
    engine.configure({ ...config, namespace: { backendContextIdentity: "b", bankId: "bank" } }, replacement);
    expect(engine.inFlight).toBe(true); expect(transport).toHaveBeenCalledOnce(); release(); await engine.settle();
    const search = [...journal.state.searches.values()][0];
    expect(search.namespace.backendContextIdentity).toBe("a"); expect(search.query.I).toEqual(["a"]); expect(Array.from(search.query.wireQuery).length).toBeLessThanOrEqual(20);
    expect(journal.state.P).toEqual(["a"]); expect(journal.state.pending).toHaveLength(0);
    await engine.add({ entryId: "b", kind: "user_text", text: "Next?" }); await engine.settle();
    expect(replacement).toHaveBeenCalledOnce(); expect(transport).toHaveBeenCalledOnce();
    await journal.close();
  });
});
