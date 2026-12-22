import { SessionStore } from "@deepseek-ai/dsh-session";
import { Context } from "@deepseek-ai/cordis";
import { LlmRuntime, LlmAdapter, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { apply as applyDsh } from "../vendor/coding-agents/src/dsh";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextualDsh, contextualToolSummary, contextualCompositionFromServices, type ContextualSession, type ContextualOptions, type ContextualEvent } from "./contextual-dsh";
import { ContextualJournal } from "../vendor/coding-agents/src/core/contextual-journal";
import { ContextualCleanupError } from "./contextual-storage";
beforeEach(() => { vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url) !== "http://127.0.0.1:8891/v1/embeddings") throw Error("network prohibited");
      const body = JSON.parse(String(init?.body)) as { input: string[] };
      return new Response(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) }), { headers: { "content-type": "application/json" } });
    }); });
afterEach(() => vi.restoreAllMocks());
async function fixture(flush: () => Promise<boolean> = async () => true) {
  const records = new Map<string, unknown[]>();
  const live = new Map<string, ContextualJournal>();
  const fault = { ack: false, gateAppend: undefined as (() => Promise<void>) | undefined };
  const storage = { async open(id: string) {
    if (live.has(id)) throw Error("already open"); const rows = records.get(id) ?? []; records.set(id, rows);
    const j = await ContextualJournal.open({ async load() { return rows; }, async append(i, r) { if (fault.gateAppend) await fault.gateAppend(); if (fault.ack && JSON.stringify(r).includes('"admitted":["')) throw Error("sidecar ACK failure"); rows[i] = structuredClone(r); }, async close() {} }, 100000);
    live.set(id, j); return j;
  }, async close(id: string) { await live.get(id)?.close(); live.delete(id); } };
  const session: ContextualSession = { header: { id: "s" }, events: [] };
  const durable: ContextualEvent[] = [];
  const options: ContextualOptions = { storage: storage as never, sessionBytes: 100000, maxCaptureBytes: 1000, composition: { verifiedWriter: true, flush: async () => { const result = await flush(); if (result) durable.splice(0, durable.length, ...(session.events ?? [])); return result; }, durableEvents: async () => durable }, config: { enabled: true, attention: { endpoint: "http://127.0.0.1:8891/v1", model: "test", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 }, triggers: { newUser: "low", newAssistant: "low", toolTitle: "low", firstNonempty: "low", windowRenewal: "low", newEntries: "off", stepEnd: "off", turnEnd: "off" } as const, renewalPercent: 100, newEntries: 3, allowed: ["user_text", "assistant_text", "tool_title"], bounds: { maxCodePoints: 100 }, namespace: { backendContextIdentity: "server", bankId: "bank" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 10 }, transport: vi.fn(async () => [{ id: "f1", text: "same" }, { id: "f2", text: "same" }]) };
  return { adapter: new ContextualDsh(options), session, live, options, durable, fault, records };
}
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const signal = () => new AbortController().signal;
const textOf = (seq: number, text: string, id = `u${seq}`): ContextualEvent => ({
  seq, type: "user/message", data: { id, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] },
});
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

describe("contextual adapter recovery and lifecycle", () => {
  it("one-time open failure retries on the next committed event with ordered catch-up replay and keeps its trigger", async () => {
    const f = await fixture(), originalOpen = f.options.storage.open.bind(f.options.storage);
    let fail = true;
    vi.spyOn(f.options.storage, "open").mockImplementation(async (id, bytes) => {
      if (fail) { fail = false; throw Error("transient open failure"); }
      return originalOpen(id, bytes);
    });
    const first = textOf(0, "first"), second = textOf(1, "second");
    (f.session.events as ContextualEvent[]).push(first, second);
    await expect(f.adapter.committed(f.session, first)).rejects.toThrow("transient open failure");
    expect(f.adapter.failures.has("s")).toBe(false);
    // The next permitted entry arrives before pre-step: it replays the missed first event
    // with trigger=false, then captures itself with its normal trigger.
    await f.adapter.committed(f.session, second);
    await f.adapter.settle();
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0", "event-1"]);
    expect(f.live.get("s")!.state.entries.map(e => e.text)).toEqual(["first", "second"]);
    expect(f.options.transport).toHaveBeenCalledOnce();
    const decision = await f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    expect(decision.messages?.[0].content[0].text).toBe("same\n\nsame");
    expect(f.live.get("s")!.state.entries).toHaveLength(2);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("pre-step retry replays missed events in journal order exactly once before delivery", async () => {
    const f = await fixture(), originalOpen = f.options.storage.open.bind(f.options.storage);
    let fail = true;
    vi.spyOn(f.options.storage, "open").mockImplementation(async (id, bytes) => {
      if (fail) { fail = false; throw Error("transient open failure"); }
      return originalOpen(id, bytes);
    });
    const first = textOf(0, "first"), second = textOf(1, "second");
    (f.session.events as ContextualEvent[]).push(first, second);
    await expect(f.adapter.committed(f.session, first)).rejects.toThrow("transient open failure");
    const restored = await f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    expect(restored.messages).toEqual([]);
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0", "event-1"]);
    expect(f.options.transport).not.toHaveBeenCalled(); // replay never triggers a search
    const fresh = textOf(2, "third");
    (f.session.events as ContextualEvent[]).push(fresh);
    await f.adapter.committed(f.session, fresh);
    await f.adapter.settle();
    const delivered = await f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    expect(delivered.messages?.[0].content[0].text).toBe("same\n\nsame");
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0", "event-1", "event-2"]);
    expect(f.options.transport).toHaveBeenCalledOnce();
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("a genuine replay gap stays sticky even when adjacent owner initialization fails", async () => {
    const f = await fixture();
    vi.spyOn(f.options.storage, "open").mockImplementation(async () => { throw Error("transient open failure"); });
    const first = textOf(0, "first"), huge = textOf(1, "x".repeat(2000)), current = textOf(2, "third");
    (f.session.events as ContextualEvent[]).push(first, huge, current);
    await expect(f.adapter.committed(f.session, current)).rejects.toThrow("transient open failure");
    expect(String((f.adapter.failures.get("s") as Error).message)).toContain("byte quota");
    await expect(f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter" }))).rejects.toThrow("byte quota");
    expect(f.live.has("s")).toBe(false); // the irreversible gap is not retried away as initialization
    await f.adapter.closeAll();
  });

  it("suspend processes every owner and surfaces a rejected initialization after healthy ones", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    const bad = { header: { id: "bad" }, events: [] as ContextualEvent[] };
    const gate = deferred(), entered = deferred(), originalOpen = f.options.storage.open.bind(f.options.storage);
    vi.spyOn(f.options.storage, "open").mockImplementation(async (id, bytes) => {
      if (id === "bad") { entered.resolve(); await gate.promise; throw Error("transient open failure"); }
      return originalOpen(id, bytes);
    });
    const capture = f.adapter.capture(bad, user);
    const captureRejection = expect(capture).rejects.toThrow("transient open failure");
    await entered.promise;
    const suspension = f.adapter.suspend(true);
    gate.resolve();
    await captureRejection;
    await expect(suspension).rejects.toThrow("transient open failure");
    const owners = (f.adapter as unknown as { owners: Map<string, Promise<{ engine: { suspended: boolean } }>> }).owners;
    expect((await owners.get("s")!).engine.suspended).toBe(true);
    expect(owners.has("bad")).toBe(false);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.closeAll();
    expect(f.live.size).toBe(0);
  });

  it("configure applies to healthy owners before surfacing a rejected sibling initialization", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    const bad = { header: { id: "bad-configure" }, events: [] as ContextualEvent[] };
    const gate = deferred(), entered = deferred(), originalOpen = f.options.storage.open.bind(f.options.storage);
    let failOnce = true;
    vi.spyOn(f.options.storage, "open").mockImplementation(async (id, bytes) => {
      if (id === "bad-configure" && failOnce) { failOnce = false; entered.resolve(); await gate.promise; throw Error("transient open failure"); }
      return originalOpen(id, bytes);
    });
    const capture = f.adapter.capture(bad, user);
    const captureRejection = expect(capture).rejects.toThrow("transient open failure");
    await entered.promise;
    const configuration = f.adapter.configure({ ...f.options.config, budget: "high" });
    gate.resolve();
    await captureRejection;
    await expect(configuration).rejects.toThrow("transient open failure");
    const owners = (f.adapter as unknown as { owners: Map<string, Promise<{ engine: { config: { budget: string } } }>> }).owners;
    expect((await owners.get("s")!).engine.config.budget).toBe("high");
    expect(f.options.config.budget).toBe("high");
    expect(owners.has("bad-configure")).toBe(false);
    await f.adapter.capture(bad, user); // cleanup is available and the retry uses the new policy
    expect((await owners.get("bad-configure")!).engine.config.budget).toBe("high");
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.closeAll();
  });

  it("a downstream next error propagates without poisoning later pre-step or beforeModel", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    await f.adapter.settle();
    await expect(f.adapter.preStep(f.session, signal(), async () => { throw Error("downstream boom"); })).rejects.toThrow("downstream boom");
    expect(f.adapter.failures.has("s")).toBe(false);
    await f.adapter.beforeModel("s"); // must not throw the downstream error or a stored failure
    const decision = await f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    expect(decision.messages?.[0].content[0].text).toBe("same\n\nsame");
    (f.session.events as ContextualEvent[]).push({ seq: 1, type: "user/message", data: decision.messages![0] });
    await f.adapter.beforeModel("s");
    expect(f.live.get("s")!.state.delivered.size).toBe(2);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("concurrent beforeModel calls serialize reconciliation and admit exactly once", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    await f.adapter.settle();
    const decision = await f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    (f.session.events as ContextualEvent[]).push({ seq: 1, type: "user/message", data: decision.messages![0] });
    const gate = deferred(), entered = deferred(), originalFlush = f.options.composition.flush;
    let flushes = 0;
    f.options.composition.flush = async session => { flushes++; entered.resolve(); await gate.promise; return originalFlush(session); };
    const first = f.adapter.beforeModel("s"), second = f.adapter.beforeModel("s");
    await entered.promise;
    expect(flushes).toBe(1);
    gate.resolve();
    await Promise.all([first, second]);
    expect(flushes).toBe(1);
    expect(f.live.get("s")!.state.delivered.size).toBe(2);
    expect(f.live.get("s")!.state.prepared.size).toBe(0);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("mixed boundary and pre-step reconciliations do not duplicate a release", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    await f.adapter.settle();
    await f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    const gate = deferred(), entered = deferred(), originalDurable = f.options.composition.durableEvents;
    let calls = 0;
    f.options.composition.durableEvents = async session => { calls++; entered.resolve(); await gate.promise; return originalDurable(session); };
    const boundary = f.adapter.boundary(f.session);
    const step = f.adapter.preStep(f.session, signal(), async () => ({ kind: "reject" }));
    await entered.promise;
    expect(calls).toBe(1);
    gate.resolve();
    await Promise.all([boundary, step]);
    expect(calls).toBe(1);
    expect(f.live.get("s")!.state.prepared.size).toBe(0);
    expect(f.live.get("s")!.state.delivered.size).toBe(0);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("close drains gated queue and reconciliation work; late beforeModel and repeat close do not write", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    await f.adapter.settle();
    await f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    // The prepared plugin message is absent from the live session: closedAttempt reconciliation releases it.
    const nextEvent = textOf(1, "next");
    (f.session.events as ContextualEvent[]).push(nextEvent);
    const appendGate = deferred(), appendEntered = deferred();
    f.fault.gateAppend = async () => { appendEntered.resolve(); await appendGate.promise; };
    const queued = f.adapter.committed(f.session, nextEvent);
    await appendEntered.promise;
    const durableGate = deferred(), durableEntered = deferred(), originalDurable = f.options.composition.durableEvents;
    let durableCalls = 0;
    f.options.composition.durableEvents = async session => {
      durableCalls++;
      if (durableCalls === 1) { durableEntered.resolve(); await durableGate.promise; }
      return originalDurable(session);
    };
    const step = f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    let closeResolved = false;
    const closing = f.adapter.close(f.session).then(() => { closeResolved = true; });
    appendGate.resolve();
    await queued;
    f.fault.gateAppend = undefined;
    await durableEntered.promise;
    expect(durableCalls).toBe(1);
    expect(closeResolved).toBe(false);
    await expect(f.adapter.beforeModel("s")).rejects.toThrow("disposed");
    durableGate.resolve();
    await Promise.all([step, closing]);
    expect(closeResolved).toBe(true);
    expect(durableCalls).toBe(1);
    expect(f.live.has("s")).toBe(false);
    const records = JSON.stringify(f.records.get("s"));
    await expect(f.adapter.beforeModel("s")).rejects.toThrow("disposed");
    await f.adapter.close(f.session);
    expect(JSON.stringify(f.records.get("s"))).toBe(records);
    expect(f.adapter.failures.size).toBe(0);
  });

  it.each(["entry", "boundary"])("staging overflow on %s records a gap, returns a handled promise and blocks checkpoints", async mode => {
    const f = await fixture();
    f.options.config = { ...f.options.config, maxStagedEntries: 1 };
    const gate = deferred(), entered = deferred(), originalOpen = f.options.storage.open.bind(f.options.storage);
    vi.spyOn(f.options.storage, "open").mockImplementation(async (id, bytes) => { entered.resolve(); await gate.promise; return originalOpen(id, bytes); });
    const first = f.adapter.committed(f.session, user);
    await entered.promise;
    const overflow = mode === "entry" ? f.adapter.committed(f.session, textOf(1, "second")) : f.adapter.committed(f.session, { type: "turn/end", data: {} });
    await expect(overflow).resolves.toBeUndefined();
    expect(String((f.adapter.failures.get("s") as Error).message)).toContain("staging quota");
    gate.resolve();
    await first;
    await expect(f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter" }))).rejects.toThrow("staging quota");
    expect(f.options.transport).not.toHaveBeenCalled();
    await f.adapter.close(f.session);
  });

  it("duplicate-open rejection never closes a foreign live owner during failure or teardown", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    const other = new ContextualDsh(f.options);
    const close = vi.spyOn(f.options.storage, "close");
    await expect(other.capture(f.session, user)).rejects.toThrow("already open");
    expect(other.failures.has("s")).toBe(false);
    expect(close).not.toHaveBeenCalled();
    await other.closeAll();
    expect(close).not.toHaveBeenCalled();
    expect(f.live.has("s")).toBe(true);
    await f.adapter.capture(f.session, textOf(1, "still owned"));
    expect(f.live.get("s")!.state.entries.map(e => e.text)).toEqual(["hello", "still owned"]);
    await f.adapter.close(f.session);
    expect(f.live.has("s")).toBe(false);
  });

  it("failed open disposal keeps an explicit identity-bound teardown cleanup without hiding the original error", async () => {
    const f = await fixture();
    let cleanupCalls = 0;
    const cleanup = vi.fn(async () => { cleanupCalls++; });
    vi.spyOn(f.options.storage, "open").mockRejectedValueOnce(new ContextualCleanupError(cleanup, [Error("open failed"), Error("dispose failed")], "Contextual open and disposal failed"));
    const close = vi.spyOn(f.options.storage, "close").mockResolvedValue(undefined);
    await expect(f.adapter.capture(f.session, user)).rejects.toThrow("Contextual open and disposal failed");
    expect(f.adapter.failures.has("s")).toBe(false);
    await f.adapter.closeAll();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(cleanupCalls).toBe(1);
    expect(close).not.toHaveBeenCalled(); // generic AggregateError never grants storage.close; the callback owns the exact failed handle
    expect(f.adapter.failures.size).toBe(0);
  });

  it("engine initialization failure after a successful open closes its own domain and retries after configure", async () => {
    const f = await fixture();
    f.options.config = { ...f.options.config, maxStagedEntries: 0 };
    const close = vi.spyOn(f.options.storage, "close");
    await expect(f.adapter.capture(f.session, user)).rejects.toThrow("Invalid contextual config");
    expect(close).toHaveBeenCalledWith("s");
    expect(f.live.has("s")).toBe(false);
    expect(f.adapter.failures.has("s")).toBe(false);
    await f.adapter.configure({ ...f.options.config, maxStagedEntries: 10 });
    await f.adapter.capture(f.session, user);
    expect(f.live.get("s")!.state.entries.map(e => e.text)).toEqual(["hello"]);
    await f.adapter.close(f.session);
  });

  it("beforeModel waits for an unfinished recovery replay before reconciling", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    const missed = textOf(1, "missed");
    (f.session.events as ContextualEvent[]).push(user, missed);
    const gate = deferred(), entered = deferred();
    f.fault.gateAppend = async () => { entered.resolve(); await gate.promise; };
    const step = f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    await entered.promise;
    let beforeResolved = false;
    const before = f.adapter.beforeModel("s").then(() => { beforeResolved = true; });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(beforeResolved).toBe(false);
    gate.resolve();
    f.fault.gateAppend = undefined;
    await Promise.all([step, before]);
    expect(beforeResolved).toBe(true);
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0", "event-1"]);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("beforeModel does not consume a fresh event's trigger before its delayed committed admission", async () => {
    const f = await fixture();
    await f.adapter.committed(f.session, textOf(0, "first"));
    await f.adapter.settle();
    expect(f.options.transport).toHaveBeenCalledTimes(1);
    const fresh = textOf(1, "fresh");
    (f.session.events as ContextualEvent[]).push(fresh);
    const before = f.adapter.beforeModel("s");
    // The host admission is delayed past beforeModel; beforeModel must not capture this unseen event.
    await new Promise<void>(resolve => setImmediate(resolve));
    await Promise.all([before, f.adapter.committed(f.session, fresh)]);
    await f.adapter.settle();
    expect(f.options.transport).toHaveBeenCalledTimes(2);
    const searches = [...f.live.get("s")!.state.searches.values()].map(search => search.query.I);
    expect(searches.at(-1)).toEqual(["event-0", "event-1"]);
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0", "event-1"]);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("hook-level beforeModel does not steal a fresh event trigger queued behind pre-step admission", async () => {
    const f = await fixture(), callbacks = registered(f.adapter);
    const first = textOf(0, "first"), fresh = textOf(1, "fresh");
    (f.session.events as ContextualEvent[]).push(first);
    const agent = { session: f.session };
    callbacks.get("agent/created")!({ agent, source: "startup" });
    await callbacks.get("agent/pre-step")!({ agent, signal: signal() }, async () => ({ kind: "enter", messages: [] }));
    await f.adapter.settle();
    await callbacks.get("agent/pre-step")!({ agent, signal: signal() }, async () => {
      (f.session.events as ContextualEvent[]).push(fresh);
      callbacks.get("session/event")!(f.session, fresh);
      return { kind: "enter", messages: [] };
    });
    const stream = callbacks.get("llm/stream")!({ sessionId: "s" }, async function* () { yield "chunk"; });
    for await (const _ of stream) { /* consume */ }
    await f.adapter.settle();
    expect(f.options.transport).toHaveBeenCalledTimes(1);
    const searches = [...f.live.get("s")!.state.searches.values()].map(search => search.query.I);
    expect(searches).toHaveLength(1);
    expect(searches[0]).toEqual(["event-0", "event-1"]);
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0", "event-1"]);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("concurrent beforeModel checkpoints with a missed event do not create a false staging quota", async () => {
    const f = await fixture();
    f.options.config = { ...f.options.config, maxStagedEntries: 1 };
    const first = textOf(0, "first"), missed = textOf(1, "missed");
    (f.session.events as ContextualEvent[]).push(first);
    await f.adapter.committed(f.session, first);
    await f.adapter.settle();
    (f.session.events as ContextualEvent[]).push(missed);
    const outcomes = await Promise.allSettled([f.adapter.beforeModel("s"), f.adapter.beforeModel("s")]);
    expect(outcomes.map(outcome => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(f.adapter.failures.size).toBe(0);
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0"]);
    await f.adapter.committed(f.session, missed); // its normal trigger is still intact
    await f.adapter.settle();
    expect(f.live.get("s")!.state.entries.map(e => e.entryId)).toEqual(["event-0", "event-1"]);
    expect(f.options.transport).toHaveBeenCalledTimes(2);
    const searches = [...f.live.get("s")!.state.searches.values()].map(search => search.query.I);
    expect(searches.at(-1)).toEqual(["event-0", "event-1"]);
    expect(f.adapter.failures.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("an unconfirmed checkpoint stays sticky for the next beforeModel", async () => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    await f.adapter.settle();
    const decision = await f.adapter.preStep(f.session, signal(), async () => ({ kind: "enter", messages: [] }));
    (f.session.events as ContextualEvent[]).push({ seq: 1, type: "user/message", data: decision.messages![0] });
    f.options.composition.durableEvents = async () => [];
    await expect(f.adapter.beforeModel("s")).rejects.toThrow("unconfirmed");
    expect(f.adapter.failures.has("s")).toBe(true);
    f.options.composition.durableEvents = async () => f.session.events ?? [];
    await expect(f.adapter.beforeModel("s")).rejects.toThrow("unconfirmed");
    expect(f.live.get("s")!.state.delivered.size).toBe(0);
    await f.adapter.close(f.session);
  });

  it("two adapters sharing one storage recover independently from a transient open failure", async () => {
    const f = await fixture(), second = new ContextualDsh(f.options), secondSession = { header: { id: "s2" }, events: [] as ContextualEvent[] };
    const originalOpen = f.options.storage.open.bind(f.options.storage);
    let fail = true;
    vi.spyOn(f.options.storage, "open").mockImplementation(async (id, bytes) => {
      if (id === "s" && fail) { fail = false; throw Error("transient open failure"); }
      return originalOpen(id, bytes);
    });
    await expect(f.adapter.capture(f.session, user)).rejects.toThrow("transient open failure");
    await second.capture(secondSession, user);
    expect(f.live.has("s2")).toBe(true);
    await f.adapter.capture(f.session, user);
    expect(f.live.has("s")).toBe(true);
    expect(f.adapter.failures.size).toBe(0);
    expect(second.failures.size).toBe(0);
    await f.adapter.closeAll();
    await second.closeAll();
    expect(f.live.size).toBe(0);
  });

  it.each(["close", "closeAll"])("a downstream next that performs %s teardown does not deadlock pre-step", async mode => {
    const f = await fixture();
    await f.adapter.capture(f.session, user);
    await f.adapter.settle();
    const decision = await f.adapter.preStep(f.session, signal(), async () => {
      if (mode === "close") await f.adapter.close(f.session); else await f.adapter.closeAll();
      return { kind: "enter", messages: [] };
    });
    expect(decision).toEqual({ kind: "enter", messages: [] });
    expect(f.live.has("s")).toBe(false);
    expect(f.adapter.failures.size).toBe(0);
  });

  it("a tool admitted before close does not write its title after the close begins", async () => {
    const f = await fixture();
    const gate = deferred(), entered = deferred(), originalOpen = f.options.storage.open.bind(f.options.storage);
    vi.spyOn(f.options.storage, "open").mockImplementation(async (id, bytes) => { entered.resolve(); await gate.promise; return originalOpen(id, bytes); });
    const tool = f.adapter.tool(f.session, "call-1", "summary");
    const toolRejection = expect(tool).rejects.toThrow("disposed");
    await entered.promise;
    let closeResolved = false;
    const closing = f.adapter.close(f.session).then(() => { closeResolved = true; });
    gate.resolve();
    await toolRejection;
    await closing;
    expect(closeResolved).toBe(true);
    expect(f.records.get("s") ?? []).toEqual([]);
    expect(f.live.has("s")).toBe(false);
    expect(f.adapter.failures.size).toBe(0);
  });
});
