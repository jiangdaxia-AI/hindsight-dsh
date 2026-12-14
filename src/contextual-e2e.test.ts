import { apply as applyHost } from "./host";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { afterEach } from "vitest";
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
import { describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { DEFAULT_SETTINGS } from "./fields";
import { toRuntimeConfig } from "./settings";
import { effectiveConfigOf } from "./config-view";
import { parseEffectiveConfig } from "./config-contract";
import { contextualToolSummary } from "./contextual-dsh";
import { ContextualRecall } from "../vendor/coding-agents/src/core/contextual-recall";
import { ContextualJournal } from "../vendor/coding-agents/src/core/contextual-journal";
describe("contextual public policy integration", () => {
  it("defaults automation off without any migration", () => {
    expect(resolveConfig({}).contextualEnabled).toBe(false);
    expect(resolveConfig({ recallMode: "contextual", contextualBudget: "high" } as never).contextualEnabled).toBe(false);
  });
  it("production host public injection selects contextual exclusively and scopes actual native/PTC summaries", async () => {
    vi.stubEnv("HINDSIGHT_HOST_OVERRIDES", "{}");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("network prohibited"));
    const callbacks = new Map<string, Function>(), dispose: (() => void)[] = [], serviceDispose: (() => void)[] = [], rows = new Map<string, Map<string, unknown>>();
    const get = vi.fn((_name: string, _agent: unknown, _set: unknown) => ({ presentCall: () => ({ card: "terminal", title: "secret command", description: "Short task" }) }));
    const durable: unknown[] = [];
    const services = { sessions: { flush: async (session: { events: unknown[] }) => { durable.splice(0, durable.length, ...session.events); return true; } }, sessionPersistence: { open: async () => ({ read: async () => ({ events: durable }), close: async () => {} }) },
      storageDomain: { open: async (spec: { name: string }) => { const table = rows.get(spec.name) ?? new Map(); rows.set(spec.name, table); return { table: () => ({ entries: () => table.entries(), put: async (k: string, v: unknown) => { table.set(k, structuredClone(v)); } }), close: async () => {} }; } }, tools: { get, register() {} }, effect(fn: () => () => void) { serviceDispose.push(fn()); } };
    const structured = vi.spyOn(HindsightClient.prototype, "recallStructured").mockResolvedValue([{ id: "f", text: "Fact" }]);
    const legacy = vi.spyOn(HindsightClient.prototype, "recallRaw").mockRejectedValue(Error("legacy forbidden"));
    vi.spyOn(HindsightClient.prototype, "hasDocuments").mockResolvedValue(true);
    vi.spyOn(HindsightClient.prototype, "listPages").mockResolvedValue([]);
    vi.spyOn(HindsightClient.prototype, "recallObservations").mockResolvedValue([]);
    const reflect = vi.spyOn(HindsightClient.prototype, "reflect").mockRejectedValue(Error("legacy reflect forbidden"));
    const settings = { ...DEFAULT_SETTINGS, adopted: true, serverMode: "self-hosted" as const, apiUrl: "https://synthetic.invalid", bankId: "fixture", contextualEnabled: true, contextualTriggerToolTitle: "low" as const, ownedFields: JSON.stringify(["contextualEnabled", "contextualTriggerToolTitle"]), autoInject: "none" as const, autoSeed: false, retainSessions: false, codeFactEnabled: false };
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
    vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("network prohibited"));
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
    const settings = { ...DEFAULT_SETTINGS, adopted: true, serverMode: "self-hosted" as const, apiUrl: "https://synthetic.invalid", bankId: "first-user-fixture", autoInject: "none" as const, autoSeed: false, retainSessions: false, codeFactEnabled: false,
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
    if (expected) expect([...decision.messages, ...delivered.messages].some((m: { content: { text?: string }[] }) => m.content[0]?.text === "First user fact")).toBe(true);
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
  it("bounded final I and empty success retain oneflight across config refresh and namespace capture", async () => {
    const rows: unknown[] = [];
    const journal = await ContextualJournal.open({ load: async () => rows, append: async (i, r) => { rows[i] = structuredClone(r); }, close: async () => {} }, 100000);
    let release!: () => void;
    const transport = vi.fn(async () => { await new Promise<void>(r => { release = r; }); return []; });
    const replacement = vi.fn(async () => []);
    const config = { enabled: true, triggers: { newUser: "low", newAssistant: "off", toolTitle: "off", firstNonempty: "off", windowRenewal: "off", newEntries: "off", stepEnd: "off", turnEnd: "off" } as const, renewalPercent: 100, newEntries: 3, windowSize: 1, allowed: ["user_text"] as const, bounds: { maxCodePoints: 20 }, namespace: { backendContextIdentity: "a", bankId: "bank" }, budget: "low" as const, maxResultBytes: 100, maxStagedEntries: 10 };
    const engine = new ContextualRecall(journal, config, transport);
    await engine.add({ entryId: "a", kind: "user_text", text: "Long prose exceeds final query cap by a large amount" });
    for (let i=0;i<20;i++) await Promise.resolve();
    engine.configure({ ...config, namespace: { backendContextIdentity: "b", bankId: "bank" } }, replacement);
    expect(engine.inFlight).toBe(true); expect(transport).toHaveBeenCalledOnce(); release(); await engine.settle();
    const search = [...journal.state.searches.values()][0];
    expect(search.namespace.backendContextIdentity).toBe("a"); expect(search.query.I).toEqual(["a"]); expect(Array.from(search.query.wireQuery).length).toBeLessThanOrEqual(20);
    expect(journal.state.P).toEqual(["a"]); expect(journal.state.pending).toHaveLength(0);
    await engine.add({ entryId: "b", kind: "user_text", text: "New namespace question" }); await engine.settle();
    expect(replacement).toHaveBeenCalledOnce(); expect(transport).toHaveBeenCalledOnce();
    await journal.close();
  });
});
