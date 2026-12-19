import { SessionStore } from "@deepseek-ai/dsh-session";
import { Context } from "@deepseek-ai/cordis";
import { LlmRuntime, LlmAdapter, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { apply as applyDsh } from "../vendor/coding-agents/src/dsh";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextualDsh, contextualToolSummary, contextualCompositionFromServices, type ContextualSession, type ContextualOptions, type ContextualEvent } from "./contextual-dsh";
import { ContextualJournal } from "../vendor/coding-agents/src/core/contextual-journal";
beforeEach(() => { vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url) !== "http://127.0.0.1:8891/v1/embeddings") throw Error("network prohibited");
      const body = JSON.parse(String(init?.body)) as { input: string[] };
      return new Response(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) }), { headers: { "content-type": "application/json" } });
    }); });
afterEach(() => vi.restoreAllMocks());
async function fixture(flush: () => Promise<boolean> = async () => true) {
  const records = new Map<string, unknown[]>();
  const live = new Map<string, ContextualJournal>();
  const fault = { ack: false };
  const storage = { async open(id: string) {
    if (live.has(id)) throw Error("already open"); const rows = records.get(id) ?? []; records.set(id, rows);
    const j = await ContextualJournal.open({ async load() { return rows; }, async append(i, r) { if (fault.ack && JSON.stringify(r).includes('"admitted":["')) throw Error("sidecar ACK failure"); rows[i] = structuredClone(r); }, async close() {} }, 100000);
    live.set(id, j); return j;
  }, async close(id: string) { await live.get(id)?.close(); live.delete(id); } };
  const session: ContextualSession = { header: { id: "s" }, events: [] };
  const durable: ContextualEvent[] = [];
  const options: ContextualOptions = { storage: storage as never, sessionBytes: 100000, maxCaptureBytes: 1000, composition: { verifiedWriter: true, flush: async () => { const result = await flush(); if (result) durable.splice(0, durable.length, ...(session.events ?? [])); return result; }, durableEvents: async () => durable }, config: { enabled: true, attention: { endpoint: "http://127.0.0.1:8891/v1", model: "test", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 }, triggers: { newUser: "low", newAssistant: "low", toolTitle: "low", firstNonempty: "low", windowRenewal: "low", newEntries: "off", stepEnd: "off", turnEnd: "off" } as const, renewalPercent: 100, newEntries: 3, allowed: ["user_text", "assistant_text", "tool_title"], bounds: { maxCodePoints: 100 }, namespace: { backendContextIdentity: "server", bankId: "bank" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 10 }, transport: vi.fn(async () => [{ id: "f1", text: "same" }, { id: "f2", text: "same" }]) };
  return { adapter: new ContextualDsh(options), session, live, options, durable, fault, records };
}
function registered(adapter: ContextualDsh) {
  const callbacks = new Map<string, Function>();
  applyDsh({ on(event: string, callback: Function) { callbacks.set(event, callback); }, inject() {}, effect() {} } as never, { adapter, summary: () => undefined });
  return callbacks;
}
const user: ContextualEvent = { seq: 0, type: "user/message", data: { id: "u", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "hello" }] } };
describe("contextual DSH delivery", () => {
  it("suspended first-open intake drains actual tails and inherits suspension before first check", async () => {
    const f = await fixture();
    const original = f.options.storage.open.bind(f.options.storage);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(f.options.storage, "open").mockImplementation(async (...args) => { await blocked; return original(...args); });
    const first = f.adapter.committed(f.session, user);
    const suspension = f.adapter.suspend(true);
    let drained = false;
    const drain = f.adapter.settle().then(() => { drained = true; });
    for (let i=0;i<20;i++) await Promise.resolve();
    expect(drained).toBe(false); expect(f.options.transport).not.toHaveBeenCalled();
    // Enqueue a newer tail while settle is blocked on the first storage open.
    const second = f.adapter.committed(f.session, { ...user, seq: 1 });
    release(); await Promise.all([first, second, suspension, drain]);
    expect(drained).toBe(true);
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0", "event-1"]);
    expect(f.options.transport).not.toHaveBeenCalled();
    await f.adapter.suspend(false); await f.adapter.settle();
    expect(f.options.transport).not.toHaveBeenCalled(); // resume is not a trigger
    await f.adapter.committed(f.session, { ...user, seq: 2 }); await f.adapter.settle();
    expect(f.options.transport).toHaveBeenCalledOnce();
    expect(f.live.get("s")!.state.pending).toHaveLength(1);
    await f.adapter.close(f.session);
  });

  it("registered session events exclude huge forbidden envelopes before owner/staging; project short prose once", async () => {
    const f = await fixture(), callbacks = registered(f.adapter), huge = "x".repeat(20000);
    const internal = f.adapter as unknown as { owners: Map<string, unknown>; queues: Map<string, { count: number }> };
    const excluded = [
      { type: "user/message", data: { source: { kind: "plugin:other" }, content: [{ type: "text", text: huge }] } },
      { type: "user/message", data: { source: { kind: "plugin:hindsight" }, content: [{ type: "text", text: huge }] } },
      { type: "assistant/message", data: { message: { content: [{ type: "reasoning", text: huge }] } } },
      { type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "   " }], metadata: huge } },
    ];
    for (let seq = 0; seq < 50; seq++) for (const event of excluded) callbacks.get("session/event")!(f.session, { ...event, seq });
    await Promise.resolve();
    expect(internal.owners.size).toBe(0); expect(internal.queues.size).toBe(0); expect(f.live.size).toBe(0);
    expect(f.adapter.failures.size).toBe(0); expect(f.options.transport).not.toHaveBeenCalled();
    const decision = await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter", messages: [] }));
    expect(decision.messages).toEqual([]); await f.adapter.beforeModel("s");
    const journal = f.live.get("s")!, before = journal.state;
    for (const event of excluded) callbacks.get("session/event")!(f.session, event);
    expect(journal.state).toEqual(before); expect(internal.queues.size).toBe(0);
    callbacks.get("session/event")!(f.session, { ...user, data: { ...(user.data as object), metadata: huge } });
    await f.adapter.beforeModel("s");
    callbacks.get("session/event")!(f.session, { seq: 1, type: "assistant/message", data: { metadata: huge, message: { content: [{ type: "reasoning", text: huge }, { type: "text", text: "answer" }] } } });
    await f.adapter.beforeModel("s");
    callbacks.get("session/event")!(f.session, { ...user, data: { ...(user.data as object), metadata: huge } });
    await f.adapter.beforeModel("s");
    expect(journal.state.entries.map(e => e.text)).toEqual(["hello", "answer"]);
    expect(f.adapter.failures.size).toBe(0); expect(internal.queues.get("s")?.count).toBe(0);
    await f.adapter.close(f.session);
  });
  it("registered giant permitted prose is a visible gap, while disallowed kind spends nothing", async () => {
    const f = await fixture();
    const adapter = new ContextualDsh({ ...f.options, config: { ...f.options.config, allowed: ["assistant_text"] } });
    const events = registered(adapter);
    events.get("session/event")!(f.session, { ...user, data: { source: { kind: "user" }, content: [{ type: "text", text: "x".repeat(20000) }] } });
    expect(f.live.size).toBe(0); expect(adapter.failures.size).toBe(0);
    events.get("session/event")!(f.session, { seq: 1, type: "assistant/message", data: { message: { content: [{ type: "text", text: "x".repeat(20000) }] } } });
    expect(adapter.failures.has("s")).toBe(true);
    await expect(adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter" }))).rejects.toThrow("byte quota");
    expect(f.options.transport).not.toHaveBeenCalled();
  });
  it("registered history checkpoint then sidecar ACK failure blocks adapter and restart reconciles without repeat", async () => {
    const f = await fixture(); await f.adapter.capture(f.session, user); for (let i = 0; i < 30; i++) await Promise.resolve();
    const callbacks = registered(f.adapter);
    const decision = await callbacks.get("agent/pre-step")!({ agent: { session: f.session }, signal: new AbortController().signal }, async () => ({ kind: "enter", messages: [] }));
    (f.session.events as ContextualEvent[]).push({ type: "user/message", data: decision.messages[0] });
    f.fault.ack = true; let dispatch = 0;
    const next = async function* () { dispatch++; };
    await expect(callbacks.get("llm/stream")!({ sessionId: "s" }, next)[Symbol.asyncIterator]().next()).rejects.toThrow("sidecar ACK failure");
    expect(dispatch).toBe(0); expect(f.durable).toHaveLength(1);
    expect(() => f.live.get("s")!.state).toThrow("sidecar ACK failure");
    const priorDurable = await ContextualJournal.open({ load: async () => f.records.get("s")!, append: async () => {}, close: async () => {} }, 100000);
    expect(priorDurable.state.delivered.size).toBe(0); expect(priorDurable.state.prepared.size).toBe(1); await priorDurable.close();
    // A poisoned journal's .state throws too; inspect its last durable rows only after restart.
    await f.adapter.close(f.session);
    // Simulate process restart: discard in-memory ownership, retain only durable rows/history.
    f.live.clear(); f.fault.ack = false;
    const resumed = new ContextualDsh(f.options), resumedHooks = registered(resumed);
    const restored = { header: { id: "s" }, events: [] };
    const again = await resumedHooks.get("agent/pre-step")!({ agent: { session: restored }, signal: new AbortController().signal }, async () => ({ kind: "enter", messages: [] }));
    expect(again.messages).toEqual([]); expect(f.live.get("s")!.state.delivered.size).toBe(2); expect(f.options.transport).toHaveBeenCalledOnce();
    await resumedHooks.get("llm/stream")!({ sessionId: "s" }, next)[Symbol.asyncIterator]().next(); expect(dispatch).toBe(1);
    await resumed.close(restored);
  });
  it("first committed event immediately beforeModel waits intake before looking up new owner", async () => {
    const f = await fixture(), callbacks = registered(f.adapter);
    expect(f.live.size).toBe(0);
    callbacks.get("session/event")!(f.session, user);
    await f.adapter.beforeModel("s");
    expect(f.live.get("s")!.state.entries.map(e => e.text)).toEqual(["hello"]);
    expect(f.adapter.failures.size).toBe(0); await f.adapter.close(f.session);
  });
  it("actual public SessionStore events, inherited fork prefix and registered disposal preserve isolated owners", async () => {
    const f = await fixture(), ctx = new Context(), sessions = new SessionStore(ctx);
    const hooks = registered(f.adapter);
    ctx.on("session/event", (session, event) => { hooks.get("session/event")!(session, event); });
    const parent = sessions.create();
    parent.append("user/message", user.data as never, { surfaceOp: "append" });
    await f.adapter.beforeModel(parent.header.id);
    expect(f.live.get(parent.header.id)!.state.entries.map(e => e.text)).toEqual(["hello"]);
    const fork = sessions.fork(parent);
    expect(f.live.has(fork.header.id)).toBe(false); // seed prefix is not re-emitted
    await hooks.get("agent/pre-step")!({ agent: { session: fork }, signal: new AbortController().signal }, async () => ({ kind: "reject" }));
    expect(f.live.get(fork.header.id)!.state.entries.map(e => e.text)).toEqual(["hello"]);
    fork.append("user/message", { ...(user.data as object), id: "fork-message", content: [{ type: "text", text: "child" }] } as never, { surfaceOp: "append" });
    await f.adapter.beforeModel(fork.header.id);
    expect(f.live.get(parent.header.id)!.state.entries.map(e => e.text)).toEqual(["hello"]);
    expect(f.live.get(fork.header.id)!.state.entries.map(e => e.text)).toEqual(["hello", "child"]);
    hooks.get("agent/disposed")!({ agent: { session: fork } });
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect(f.live.has(fork.header.id)).toBe(false); expect(f.live.has(parent.header.id)).toBe(true);
    await expect(f.adapter.capture(fork, user)).rejects.toThrow("disposed");
    await f.adapter.close(parent);
  });
  it("captures committed prose only and short tool summary once; excludes injected/results/reasoning", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user); await f.adapter.capture(f.session, user);
    await f.adapter.capture(f.session, { seq: 1, type: "user/message", data: { source: { kind: "plugin:hindsight" }, content: [{ type: "text", text: "injected" }] } });
    await f.adapter.capture(f.session, { seq: 2, type: "assistant/message", data: { message: { content: [{ type: "reasoning", text: "secret" }, { type: "text", text: "answer" }] } } });
    await f.adapter.tool(f.session, "native", "summary"); await f.adapter.tool(f.session, "native", "summary");
    await f.adapter.tool(f.session, "ptc-inner", "nested summary");
    const j = f.live.get("s")!; expect(j.state.entries.map(e => e.text)).toEqual(["hello", "answer", "summary", "nested summary"]);
    await f.adapter.close(f.session);
  });
  it("prepares before proposal, acknowledges only durable correlated history; same text distinct IDs retained", async () => {
    const f = await fixture(); await f.adapter.capture(f.session, user); await f.live.get("s")!.state;
    // settle the transport through its journal success microtasks
    for (let i = 0; i < 30; i++) await Promise.resolve();
    const result = await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter", messages: [] }));
    const message = result.messages![0]; expect(message.content[0].text).toBe("same\n\nsame");
    expect(f.live.get("s")!.state.delivered.size).toBe(0); expect(f.live.get("s")!.state.prepared.size).toBe(1);
    (f.session.events as ContextualEvent[]).push({ seq: 1, type: "user/message", data: message });
    const callbacks = registered(f.adapter);
    callbacks.get("session/event")!(f.session, { type: "turn/end", data: { metadata: "x".repeat(20000) } });
    await f.adapter.beforeModel("s"); expect(f.live.get("s")!.state.delivered.size).toBe(2);
    const again = await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter", messages: [] })); expect(again.messages).toEqual([]);
    await f.adapter.close(f.session);
  });
  it.each(["false", "throw"])("does not mark delivered on checkpoint %s", async mode => {
    const f = await fixture(async () => { if (mode === "throw") throw Error("writer failed"); return false; });
    await f.adapter.capture(f.session, user); for (let i = 0; i < 30; i++) await Promise.resolve();
    const result = await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter", messages: [] }));
    (f.session.events as ContextualEvent[]).push({ seq: 1, type: "user/message", data: result.messages![0] });
    await expect(f.adapter.boundary(f.session)).rejects.toThrow(); expect(f.live.get("s")!.state.delivered.size).toBe(0);
    await f.adapter.close(f.session);
  });
  it("reject/abort and serial-next release reservations; restart reconciles exact durable message", async () => {
    const f = await fixture(); await f.adapter.capture(f.session, user); for (let i = 0; i < 30; i++) await Promise.resolve();
    const reject = await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "reject" })); expect(reject.kind).toBe("reject");
    expect(f.live.get("s")!.state.prepared.size).toBe(0);
    const proposed = await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter", messages: [] }));
    const original = proposed.messages![0].id;
    await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "reject" }));
    expect(f.live.get("s")!.state.prepared.size).toBe(0);
    const reproposed = await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter", messages: [] }));
    expect(reproposed.messages![0].id).not.toBe(original);
    f.durable.push({ type: "user/message", data: reproposed.messages![0] });
    await f.adapter.close(f.session);
    const resumed = new ContextualDsh(f.options);
    const decision = await resumed.preStep({ header: { id: "s" }, events: [] }, new AbortController().signal, async () => ({ kind: "enter", messages: [] }));
    expect(decision.messages).toEqual([]); expect(f.live.get("s")!.state.delivered.size).toBe(2);
  });
  it("concurrent artificial pre-step cannot release live reservation; fork IDs own separate storage", async () => {
    const f = await fixture(); let release!: () => void;
    const first = f.adapter.preStep(f.session, new AbortController().signal, async () => { await new Promise<void>(r => { release = r; }); return { kind: "enter", messages: [] }; });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    await expect(f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter", messages: [] }))).rejects.toThrow("Concurrent");
    release(); await first;
    const fork = { header: { id: "fork" }, events: [user] };
    await f.adapter.capture(fork, user); expect(f.live.has("fork")).toBe(true);
    await f.adapter.close(fork); expect(f.live.has("fork")).toBe(false);
    await expect(f.adapter.capture(fork, user)).rejects.toThrow("disposed");
    await f.adapter.close(f.session);
  });
  it("public persistence supplier uses exact session read and closes reader", async () => {
    const close = vi.fn(async () => {}), open = vi.fn(async () => ({ read: async () => ({ events: [user] }), close }));
    const supplier = contextualCompositionFromServices({ sessions: { flush: async () => true }, sessionPersistence: { open } });
    const session = { header: { id: "exact-session" } };
    expect(await supplier.flush(session)).toBe(true); expect(await supplier.durableEvents(session)).toEqual([user]);
    expect(open).toHaveBeenCalledWith("exact-session", "read"); expect(close).toHaveBeenCalledOnce();
    const failed = contextualCompositionFromServices({ sessions: { flush: async () => true }, sessionPersistence: { open: async () => ({ read: async () => { throw Error("read failure"); }, close }) } });
    await expect(failed.durableEvents(session)).rejects.toThrow("read failure"); expect(close).toHaveBeenCalledTimes(2);
  });
  it("positive writer without exact durable message blocks model checkpoint", async () => {
    const f = await fixture(); await f.adapter.capture(f.session, user); for (let i = 0; i < 30; i++) await Promise.resolve();
    const result = await f.adapter.preStep(f.session, new AbortController().signal, async () => ({ kind: "enter", messages: [] }));
    (f.session.events as ContextualEvent[]).push({ type: "user/message", data: result.messages![0] });
    f.options.composition.durableEvents = async () => [{ type: "user/message", data: { ...result.messages![0], id: "wrong-message" } }];
    await expect(f.adapter.beforeModel("s")).rejects.toThrow("unconfirmed");
    await expect(f.adapter.beforeModel("wrong-session")).rejects.toThrow("unavailable");
    expect(f.live.get("s")!.state.delivered.size).toBe(0); await f.adapter.close(f.session);
  });
  it("registered real adapter hook chain blocks false, throw and wrong durable message before adapter", async () => {
    for (const mode of ["positive", "false", "throw", "wrong-message", "wrong-session"]) {
      const f = await fixture(async () => { if (mode === "throw") throw Error("writer failure"); return mode !== "false"; });
      await f.adapter.capture(f.session, user); for (let i = 0; i < 30; i++) await Promise.resolve();
      const listeners = new Map<string, Function>();
      applyDsh({ on(event: string, callback: Function) { listeners.set(event, callback); }, inject() {}, effect() {} } as never, { adapter: f.adapter, summary: () => undefined });
      const decision = await listeners.get("agent/pre-step")!({ agent: { session: f.session }, signal: new AbortController().signal }, async () => ({ kind: "enter", messages: [] }));
      (f.session.events as ContextualEvent[]).push({ type: "user/message", data: decision.messages[0] });
      if (mode === "wrong-message") f.options.composition.durableEvents = async () => [{ type: "user/message", data: { ...decision.messages[0], content: [{ type: "text", text: "wrong" }] } }];
      let dispatched = 0;
      const next = async function* () { dispatched++; yield "ok"; };
      const iter = listeners.get("llm/stream")!({ sessionId: mode === "wrong-session" ? "other" : "s" }, next)[Symbol.asyncIterator]();
      if (mode === "positive") { await iter.next(); expect(dispatched).toBe(1); expect(f.live.get("s")!.state.delivered.size).toBe(2); }
      else { await expect(iter.next()).rejects.toThrow(); expect(dispatched).toBe(0); expect(f.live.get("s")!.state.delivered.size).toBe(0); }
      await f.adapter.close(f.session);
    }
  });
  it.each(["ordinary", "prepared"])("actual public LLM %s call traverses contextual guard", async mode => {
    for (const outcome of ["positive", "false", "throw", "wrong-message", "wrong-session"]) {
      const f = await fixture(async () => { if (outcome === "throw") throw Error("writer failure"); return outcome !== "false"; });
      await f.adapter.capture(f.session, user); for (let i = 0; i < 30; i++) await Promise.resolve();
      const ctx = new Context();
      const llm = new LlmRuntime(ctx); let dispatched = 0;
      class Adapter extends LlmAdapter { async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { dispatched++; } }
      llm.registerAdapter(["fixture"], new Adapter());
      const callbacks = new Map<string, Function>();
      applyDsh({ on(event: string, callback: Function) { callbacks.set(event, callback); if (event === "llm/stream") ctx.on(event, callback as never); }, inject() {}, effect() {} } as never, { adapter: f.adapter, summary: () => undefined });
      const decision = await callbacks.get("agent/pre-step")!({ agent: { session: f.session }, signal: new AbortController().signal }, async () => ({ kind: "enter", messages: [] }));
      (f.session.events as ContextualEvent[]).push({ type: "user/message", data: decision.messages[0] });
      if (outcome === "wrong-message") f.options.composition.durableEvents = async () => [];
      const base = { provider: "fixture", model: "model" };
      const prepared = mode === "prepared" ? await llm.prepareCall(base) : undefined;
      const request: GenerateOptions = { ...(prepared?.config ?? base), messages: [], signal: new AbortController().signal, sessionId: (outcome === "wrong-session" ? "other" : "s") as GenerateOptions["sessionId"] };
      const consume = async () => { for await (const _chunk of prepared ? prepared.stream(request) : llm.stream(request)) {} };
      if (outcome === "positive") { await consume(); expect(dispatched).toBe(1); }
      else { await expect(consume()).rejects.toThrow(); expect(dispatched).toBe(0); }
      await f.adapter.close(f.session);
    }
  });
  it("unknown composition unavailable; no summary fallback to command/name/args", async () => {
    const f = await fixture(); expect(() => new ContextualDsh({ ...f.options, composition: {} as never })).toThrow("unverified");
    expect(contextualToolSummary("bash", { command: "secret", description: "short" }, { title: "secret" })).toBe("short");
    expect(contextualToolSummary("bash", { command: "secret" })).toBeUndefined();
    expect(contextualToolSummary("tool", {}, { type: "terminal", title: "command", description: "label" })).toBe("label");
  });
});
