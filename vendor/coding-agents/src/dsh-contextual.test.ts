import { mkdirSync, rmSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { apply, setRuntimeConfigSource, type DshContextualMode } from "./dsh";
import { log } from "./core/log";
import { registerSecret } from "./core/secrets";

// Isolate every path this module reads or writes BEFORE importing `dsh`/`core/config`: the config
// path is captured at module load, and the hooks resolve a real workspace from that config.
const testEnv = vi.hoisted(() => {
  const base = `${process.env.TMPDIR || "/tmp"}/hindsight-dsh-contextual-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const keys = ["HOME", "HINDSIGHT_CONFIG", "HINDSIGHT_HOST_OVERRIDES", "HINDSIGHT_LOG_FILE", "HINDSIGHT_LOG_LEVEL", "HINDSIGHT_DIAG_FILE", "HINDSIGHT_SPAWN_CREDENTIALS", "HINDSIGHT_DISABLE_HOOKS"] as const;
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.HOME = base;
  process.env.HINDSIGHT_CONFIG = `${base}/coding-agent.json`;
  process.env.HINDSIGHT_HOST_OVERRIDES = "";
  process.env.HINDSIGHT_LOG_FILE = `${base}/plugin.log`;
  process.env.HINDSIGHT_LOG_LEVEL = "error";
  process.env.HINDSIGHT_DIAG_FILE = `${base}/diag.jsonl`;
  process.env.HINDSIGHT_SPAWN_CREDENTIALS = `${base}/spawn-credentials.json`;
  process.env.HINDSIGHT_DISABLE_HOOKS = "1";
  return { base, saved };
});

beforeAll(() => { mkdirSync(testEnv.base, { recursive: true, mode: 0o700 }); });
afterAll(() => {
  rmSync(testEnv.base, { recursive: true, force: true });
  for (const [key, value] of Object.entries(testEnv.saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

type ModePreStep = DshContextualMode["adapter"]["preStep"];
type ModeCounts = { preStep: number; committed: number; close: number; tool: number; beforeModel: number; settle: number; suspend: number };
function fakeMode() {
  const calls: ModeCounts = { preStep: 0, committed: 0, close: 0, tool: 0, beforeModel: 0, settle: 0, suspend: 0 };
  const mode: DshContextualMode = {
    adapter: {
      preStep: vi.fn(async (...args: Parameters<ModePreStep>) => { calls.preStep++; return args[2](); }),
      committed: vi.fn(async () => { calls.committed++; }),
      close: vi.fn(async () => { calls.close++; }),
      tool: vi.fn(async () => { calls.tool++; }),
      beforeModel: vi.fn(async () => { calls.beforeModel++; }),
    },
    settle: vi.fn(async () => { calls.settle++; }),
    suspend: vi.fn(async () => { calls.suspend++; }),
    summary: () => undefined,
  };
  return { mode, calls };
}

const cleanups: Array<() => void> = [];
function mount(contextual: Parameters<typeof apply>[1]) {
  const listeners = new Map<string, Function>();
  const disposers: Array<() => void> = [];
  apply({
    on(event: string, callback: Function) { listeners.set(event, callback); },
    inject() {},
    effect(fn: () => (() => void) | void) { const dispose = fn(); if (typeof dispose === "function") disposers.push(dispose); },
  } as never, contextual);
  cleanups.push(() => { for (const dispose of disposers.splice(0).reverse()) dispose(); });
  return listeners;
}

function setContextual(enabled: boolean, bankId = "m-hooks") {
  setRuntimeConfigSource(() => ({
    serverMode: "self-hosted" as const,
    apiUrl: "https://synthetic.invalid",
    bankId,
    contextualEnabled: enabled,
    autoSeed: false,
    retainSessions: false,
    codeFactEnabled: false,
  }));
}

function agentFixture(id: string) {
  const session = { header: { id, cwd: `/synthetic/${id}` }, events: [] as unknown[] };
  return { session, agent: { session }, signal: new AbortController().signal };
}

function streamCall(listeners: Map<string, Function>, sessionId: string) {
  const state = { dispatched: 0 };
  const next = async function* () { state.dispatched++; yield "chunk"; };
  const iterator = listeners.get("llm/stream")!({ sessionId }, next)[Symbol.asyncIterator]();
  return { iterator, state };
}

describe("dormant contextual hook registration", () => {
  it("routes internal pre-step instead of automatic legacy A/B/C; keeps tool registration", async () => {
    const listeners = new Map<string, Function>();
    const adapter = { preStep: vi.fn(async (_session, _signal, next) => next()), beforeModel: vi.fn(async () => {}), close: vi.fn(), committed: vi.fn(), tool: vi.fn(async () => {}) };
    const inject = vi.fn();
    apply({ on(event: string, callback: Function) { listeners.set(event, callback); }, inject, effect() {} } as never, { adapter: adapter as never, summary: () => "short" });
    const session = { header: { id: "s" } }, signal = new AbortController().signal;
    const next = vi.fn(async () => ({ kind: "enter", messages: [] }));
    await listeners.get("agent/pre-step")!({ agent: { session }, signal }, next);
    expect(adapter.preStep).toHaveBeenCalledOnce(); expect(next).toHaveBeenCalledOnce();
    await listeners.get("tools/execute")!({ agent: { session }, callId: "nested", name: "bash", arguments: { description: "short" }, parent: {} }, async () => "result");
    expect(adapter.tool).toHaveBeenCalledWith(session, "nested", "short");
    expect(inject.mock.calls.some(c => c[0][0] === "tools")).toBe(true);
  });
  it("stream wrapper awaits guard and never dispatches on false/throw failure", async () => {
    const listeners = new Map<string, Function>();
    let release!: () => void;
    const adapter = { preStep: vi.fn(), close: vi.fn(), committed: vi.fn(), tool: vi.fn(), beforeModel: vi.fn(async () => { await new Promise<void>(r => { release = r; }); }) };
    apply({ on(event: string, callback: Function) { listeners.set(event, callback); }, inject() {}, effect() {} } as never, { adapter: adapter as never, summary: () => undefined });
    let dispatched = 0;
    const next = async function* () { dispatched++; yield "chunk"; };
    const iterator = listeners.get("llm/stream")!({ sessionId: "s" }, next)[Symbol.asyncIterator]();
    const chunk = iterator.next(); await Promise.resolve(); expect(dispatched).toBe(0); release(); await chunk; expect(dispatched).toBe(1);
    adapter.beforeModel.mockRejectedValueOnce(Error("checkpoint false"));
    await expect(listeners.get("llm/stream")!({ sessionId: "s" }, next)[Symbol.asyncIterator]().next()).rejects.toThrow("checkpoint false");
    expect(dispatched).toBe(1);
    adapter.beforeModel.mockRejectedValueOnce(Error("writer throw"));
    await expect(listeners.get("llm/stream")!({ sessionId: "s" }, next)[Symbol.asyncIterator]().next()).rejects.toThrow("writer throw");
    expect(dispatched).toBe(1);
  });

});

describe("contextual hooks mode transitions", () => {
  beforeEach(() => { vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("network prohibited")); });
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    setRuntimeConfigSource(undefined);
    vi.restoreAllMocks();
  });

  it("clears the stale stream mode on disable, keeps legacy dispatch, and re-enables without reload", async () => {
    const old = fakeMode(), fresh = fakeMode();
    const resolve = vi.fn().mockResolvedValueOnce(old.mode).mockResolvedValue(fresh.mode);
    setContextual(true);
    const listeners = mount({ resolve, close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-off");
    const first = vi.fn(async () => ({ kind: "enter" as const, messages: [] }));
    await listeners.get("agent/pre-step")!({ agent, signal }, first);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(old.calls.preStep).toBe(1);
    expect(first).toHaveBeenCalledTimes(1);

    setContextual(false);
    const legacy = vi.fn(async () => ({ kind: "enter" as const, messages: [] }));
    const decision = await listeners.get("agent/pre-step")!({ agent, signal }, legacy);
    expect(decision).toEqual({ kind: "enter", messages: [] });
    expect(legacy).toHaveBeenCalledTimes(1);
    expect(old.calls.preStep).toBe(1);
    expect(old.calls.suspend).toBe(1);
    expect(old.calls.settle).toBe(1);

    const afterDisable = streamCall(listeners, session.header.id);
    await afterDisable.iterator.next();
    expect(afterDisable.state.dispatched).toBe(1);
    expect(old.calls.beforeModel).toBe(0);

    setContextual(true);
    const resumed = vi.fn(async () => ({ kind: "enter" as const, messages: [] }));
    await listeners.get("agent/pre-step")!({ agent, signal }, resumed);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(fresh.calls.preStep).toBe(1);
    const afterEnable = streamCall(listeners, session.header.id);
    await afterEnable.iterator.next();
    expect(afterEnable.state.dispatched).toBe(1);
    expect(fresh.calls.beforeModel).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
  });

  it("retains the old mode for suspend, settle, and close after disabling", async () => {
    const old = fakeMode();
    setContextual(true);
    const listeners = mount({ resolve: vi.fn(async () => old.mode), close: vi.fn(async () => {}) });
    const { agent, signal } = agentFixture("mode-cleanup");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(false);
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(old.calls.suspend).toBe(1);
    expect(old.calls.settle).toBe(1);
    expect(old.calls.close).toBe(0);
    listeners.get("agent/disposed")!({ agent });
    expect(old.calls.close).toBe(1);
    expect(old.mode.adapter.close).toHaveBeenCalledWith(agent.session);
  });

  it("closes each distinct replaced mode once at dispose", async () => {
    const old = fakeMode(), fresh = fakeMode();
    const resolve = vi.fn().mockResolvedValueOnce(old.mode).mockResolvedValue(fresh.mode);
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve, close: vi.fn(async () => {}) });
    const { agent, signal } = agentFixture("mode-replace-close");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(true, "m-hooks-b");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(old.calls.suspend).toBe(1);
    expect(old.calls.settle).toBe(1);
    expect(old.calls.close).toBe(0);
    listeners.get("agent/disposed")!({ agent });
    expect(old.calls.close).toBe(1);
    expect(fresh.calls.close).toBe(1);
  });

  it("does not let a stale old beforeModel error abort stream after disable", async () => {
    const old = fakeMode();
    old.mode.adapter.beforeModel = vi.fn(async () => { old.calls.beforeModel++; throw Error("stale owner unavailable"); });
    setContextual(true);
    const listeners = mount({ resolve: vi.fn(async () => old.mode), close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-stale-error");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(false);
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    const stream = streamCall(listeners, session.header.id);
    await expect(stream.iterator.next()).resolves.toMatchObject({ done: false, value: "chunk" });
    expect(stream.state.dispatched).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
  });

  it("bypasses a stale old error on disable even before any resolve-triggering hook", async () => {
    const old = fakeMode();
    old.mode.adapter.beforeModel = vi.fn(async () => { old.calls.beforeModel++; throw Error("stale owner unavailable"); });
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve: vi.fn(async () => old.mode), close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-disable-no-prestep-error");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(false, "m-hooks-a");
    const stream = streamCall(listeners, session.header.id);
    await expect(stream.iterator.next()).resolves.toMatchObject({ done: false, value: "chunk" });
    expect(stream.state.dispatched).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
  });

  it("bypasses a prepared old delivery on disable even before any resolve-triggering hook", async () => {
    const old = fakeMode();
    const admitted: string[] = [];
    let prepared = false;
    old.mode.adapter.preStep = vi.fn(async (...args: Parameters<ModePreStep>) => { prepared = true; old.calls.preStep++; return args[2](); });
    old.mode.adapter.beforeModel = vi.fn(async () => { old.calls.beforeModel++; if (prepared) admitted.push("admitted"); });
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve: vi.fn(async () => old.mode), close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-disable-no-prestep-prepared");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(prepared).toBe(true);
    setContextual(false, "m-hooks-a");
    const stream = streamCall(listeners, session.header.id);
    await stream.iterator.next();
    expect(stream.state.dispatched).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
    expect(admitted).toEqual([]);
  });

  it("rejects stream after core replacement before any resolve-triggering hook, then recovers on the next resolve", async () => {
    const old = fakeMode(), fresh = fakeMode();
    old.mode.adapter.beforeModel = vi.fn(async () => { old.calls.beforeModel++; throw Error("old checkpoint gap"); });
    const resolve = vi.fn().mockResolvedValueOnce(old.mode).mockResolvedValue(fresh.mode);
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve, close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-replace-no-prestep");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(true, "m-hooks-b");
    const stream = streamCall(listeners, session.header.id);
    await expect(stream.iterator.next()).rejects.toThrow("Contextual stream guard unavailable");
    expect(stream.state.dispatched).toBe(0);
    expect(old.calls.beforeModel).toBe(0);
    expect(fresh.calls.beforeModel).toBe(0);

    // The next normal resolve trigger installs the fresh mode for the new core.
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(fresh.calls.preStep).toBe(1);
    const after = streamCall(listeners, session.header.id);
    await after.iterator.next();
    expect(after.state.dispatched).toBe(1);
    expect(fresh.calls.beforeModel).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
  });

  it("rejects stream after a failed replacement transition instead of dispatching unguarded", async () => {
    const old = fakeMode();
    old.mode.adapter.beforeModel = vi.fn(async () => { old.calls.beforeModel++; throw Error("old checkpoint gap"); });
    let releaseSuspend!: () => void;
    const suspendGate = new Promise<void>(resolve => { releaseSuspend = resolve; });
    let suspendEntered!: () => void;
    const suspendEnteredPromise = new Promise<void>(resolve => { suspendEntered = resolve; });
    old.mode.suspend = vi.fn(async () => { old.calls.suspend++; suspendEntered(); await suspendGate; });
    const resolve = vi.fn().mockResolvedValueOnce(old.mode).mockRejectedValueOnce(Error("resolve failed"));
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve, close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-transition-failed");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(true, "m-hooks-b");
    const preStep = listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    await suspendEnteredPromise;
    let outcome: PromiseSettledResult<unknown> | undefined;
    const stream = streamCall(listeners, session.header.id);
    const settled = stream.iterator.next().then(
      (value: unknown) => { outcome = { status: "fulfilled", value }; },
      (reason: unknown) => { outcome = { status: "rejected", reason }; },
    );
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(outcome).toBeUndefined();
    releaseSuspend();
    await expect(preStep).rejects.toThrow("resolve failed");
    await settled;
    expect(outcome?.status).toBe("rejected");
    if (outcome?.status === "rejected") expect(String(outcome.reason)).toContain("Contextual stream guard unavailable");
    expect(stream.state.dispatched).toBe(0);
    expect(old.calls.beforeModel).toBe(0);
  });

  it("detaches a mode resolved by a non-permitted session event when disabled", async () => {
    const old = fakeMode();
    let committed!: () => void;
    const committedSignal = new Promise<void>(resolve => { committed = resolve; });
    old.mode.adapter.committed = vi.fn(async () => { old.calls.committed++; committed(); });
    setContextual(true);
    const listeners = mount({ resolve: vi.fn(async () => old.mode), close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-event-resolved");
    listeners.get("agent/created")!({ agent, source: "startup" });
    listeners.get("session/event")!(session, { seq: 0, type: "assistant/message", data: { message: { content: [{ type: "reasoning", text: "hidden" }] } } });
    await committedSignal;
    expect(old.calls.committed).toBe(1);
    setContextual(false);
    const legacy = vi.fn(async () => ({ kind: "enter" as const, messages: [] }));
    await listeners.get("agent/pre-step")!({ agent, signal }, legacy);
    expect(legacy).toHaveBeenCalledTimes(1);
    const stream = streamCall(listeners, session.header.id);
    await stream.iterator.next();
    expect(stream.state.dispatched).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
  });

  it("does not reconcile a prepared old delivery through a stale stream after disable", async () => {
    const old = fakeMode();
    const admitted: string[] = [];
    let prepared = false;
    old.mode.adapter.preStep = vi.fn(async (...args: Parameters<ModePreStep>) => { prepared = true; old.calls.preStep++; return args[2](); });
    old.mode.adapter.beforeModel = vi.fn(async () => { old.calls.beforeModel++; if (prepared) admitted.push("admitted"); });
    setContextual(true);
    const listeners = mount({ resolve: vi.fn(async () => old.mode), close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-prepared");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(prepared).toBe(true);
    setContextual(false);
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    const stream = streamCall(listeners, session.header.id);
    await stream.iterator.next();
    expect(stream.state.dispatched).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
    expect(admitted).toEqual([]);
  });

  it("keeps an active beforeModel checkpoint error visible and blocks dispatch", async () => {
    const old = fakeMode();
    old.mode.adapter.beforeModel = vi.fn(async () => { old.calls.beforeModel++; throw Error("active checkpoint failed"); });
    setContextual(true);
    const listeners = mount({ resolve: vi.fn(async () => old.mode), close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-active-error");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    const stream = streamCall(listeners, session.header.id);
    await expect(stream.iterator.next()).rejects.toThrow("active checkpoint failed");
    expect(stream.state.dispatched).toBe(0);
    expect(old.calls.beforeModel).toBe(1);
  });

  it("stream during a gated disable drain bypasses immediately without using the old mode", async () => {
    const old = fakeMode();
    let releaseSuspend!: () => void;
    const suspendGate = new Promise<void>(resolve => { releaseSuspend = resolve; });
    let suspendEntered!: () => void;
    const suspendEnteredPromise = new Promise<void>(resolve => { suspendEntered = resolve; });
    old.mode.suspend = vi.fn(async () => { old.calls.suspend++; suspendEntered(); await suspendGate; });
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve: vi.fn(async () => old.mode), close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-transition-disable");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(false, "m-hooks-b");
    const next = vi.fn(async () => ({ kind: "enter" as const, messages: [] }));
    const preStep = listeners.get("agent/pre-step")!({ agent, signal }, next);
    await suspendEnteredPromise;
    // While the retiring mode is draining, stream must already be detached from it.
    const during = streamCall(listeners, session.header.id);
    let settled = false;
    const streamNext = during.iterator.next().then((result: unknown) => { settled = true; return result; });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const settledDuringTransition = settled;
    releaseSuspend();
    await preStep;
    await streamNext;
    expect(settledDuringTransition).toBe(true);
    expect(old.calls.beforeModel).toBe(0);
    expect(during.state.dispatched).toBe(1);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("stream during a gated replacement drain waits for the fresh mode and is guarded", async () => {
    const old = fakeMode(), fresh = fakeMode();
    const admitted: string[] = [];
    let prepared = false;
    old.mode.adapter.preStep = vi.fn(async (...args: Parameters<ModePreStep>) => { prepared = true; old.calls.preStep++; return args[2](); });
    old.mode.adapter.beforeModel = vi.fn(async () => { old.calls.beforeModel++; if (prepared) admitted.push("admitted"); });
    let releaseSuspend!: () => void;
    const suspendGate = new Promise<void>(resolve => { releaseSuspend = resolve; });
    let suspendEntered!: () => void;
    const suspendEnteredPromise = new Promise<void>(resolve => { suspendEntered = resolve; });
    old.mode.suspend = vi.fn(async () => { old.calls.suspend++; suspendEntered(); await suspendGate; });
    const resolve = vi.fn().mockResolvedValueOnce(old.mode).mockResolvedValue(fresh.mode);
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve, close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-transition-replace");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    expect(prepared).toBe(true);
    setContextual(true, "m-hooks-b");
    const next = vi.fn(async () => ({ kind: "enter" as const, messages: [] }));
    const preStep = listeners.get("agent/pre-step")!({ agent, signal }, next);
    await suspendEnteredPromise;
    const during = streamCall(listeners, session.header.id);
    let settled = false;
    const streamNext = during.iterator.next().then((result: unknown) => { settled = true; return result; });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(settled).toBe(false);
    expect(old.calls.beforeModel).toBe(0);
    expect(fresh.calls.beforeModel).toBe(0);
    expect(during.state.dispatched).toBe(0);
    releaseSuspend();
    await preStep;
    await streamNext;
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(old.calls.beforeModel).toBe(0);
    expect(admitted).toEqual([]);
    expect(fresh.calls.beforeModel).toBe(1);
    expect(during.state.dispatched).toBe(1);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("keeps a fresh active checkpoint error visible after waiting out a replacement drain", async () => {
    const old = fakeMode(), fresh = fakeMode();
    fresh.mode.adapter.beforeModel = vi.fn(async () => { fresh.calls.beforeModel++; throw Error("fresh checkpoint failed"); });
    let releaseSuspend!: () => void;
    const suspendGate = new Promise<void>(resolve => { releaseSuspend = resolve; });
    let suspendEntered!: () => void;
    const suspendEnteredPromise = new Promise<void>(resolve => { suspendEntered = resolve; });
    old.mode.suspend = vi.fn(async () => { old.calls.suspend++; suspendEntered(); await suspendGate; });
    const resolve = vi.fn().mockResolvedValueOnce(old.mode).mockResolvedValue(fresh.mode);
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve, close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-transition-replace-error");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(true, "m-hooks-b");
    const preStep = listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    await suspendEnteredPromise;
    let outcome: PromiseSettledResult<unknown> | undefined;
    const streamNext = streamCall(listeners, session.header.id);
    const settled = streamNext.iterator.next().then(
      (value: unknown) => { outcome = { status: "fulfilled", value }; },
      (reason: unknown) => { outcome = { status: "rejected", reason }; },
    );
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(outcome).toBeUndefined();
    expect(fresh.calls.beforeModel).toBe(0);
    expect(streamNext.state.dispatched).toBe(0);
    releaseSuspend();
    await preStep;
    await settled;
    expect(outcome?.status).toBe("rejected");
    if (outcome?.status === "rejected") expect(String(outcome.reason)).toContain("fresh checkpoint failed");
    expect(fresh.calls.beforeModel).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
    expect(streamNext.state.dispatched).toBe(0);
  });

  it("stream nested in a post-replacement pre-step downstream does not wait on a stale gate", async () => {
    const old = fakeMode(), fresh = fakeMode();
    const resolve = vi.fn().mockResolvedValueOnce(old.mode).mockResolvedValue(fresh.mode);
    setContextual(true, "m-hooks-a");
    const listeners = mount({ resolve, close: vi.fn(async () => {}) });
    const { session, agent, signal } = agentFixture("mode-nested");
    await listeners.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    setContextual(true, "m-hooks-b");
    let dispatched = 0;
    const nested = vi.fn(async () => {
      const next = async function* () { dispatched++; yield "chunk"; };
      await listeners.get("llm/stream")!({ sessionId: session.header.id }, next)[Symbol.asyncIterator]().next();
      return { kind: "enter" as const, messages: [] };
    });
    await listeners.get("agent/pre-step")!({ agent, signal }, nested);
    expect(nested).toHaveBeenCalledTimes(1);
    expect(fresh.calls.beforeModel).toBe(1);
    expect(old.calls.beforeModel).toBe(0);
    expect(dispatched).toBe(1);
  });
});

describe("direct contextual event admission", () => {
  beforeEach(() => { vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("network prohibited")); });
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    setRuntimeConfigSource(undefined);
    vi.restoreAllMocks();
  });

  it("catches a rejected direct committed call with a safe diagnostic", async () => {
    const secret = "m-hooks-secret-token-value";
    registerSecret(secret);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    const errorSpy = vi.spyOn(log, "error").mockImplementation(() => {});
    try {
      let committedCalls = 0;
      const adapter = {
        preStep: vi.fn(),
        // A plain async method (not vi.fn): a mock wrapper handles its own rejections, which would
        // hide the exact unhandled-rejection defect this test exists to catch.
        committed: async () => { committedCalls++; throw Error(`boundary staging quota ${secret} at https://user:pass@example.invalid/path?token=${secret}`); },
        close: vi.fn(),
        tool: vi.fn(),
        beforeModel: vi.fn(),
      };
      const listeners = mount({ adapter: adapter as never, summary: () => undefined });
      const session = { header: { id: "direct-reject" }, events: [] };
      listeners.get("session/event")!(session, { seq: 0, type: "turn/end", data: {} });
      await new Promise<void>(resolve => setImmediate(resolve));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(committedCalls).toBe(1);
      expect(unhandled).toEqual([]);
      expect(errorSpy).toHaveBeenCalledWith("dsh", "contextual event admission failed", { error: expect.any(String) });
      const logged = JSON.stringify(errorSpy.mock.calls);
      expect(logged).not.toContain(secret);
      expect(logged).not.toContain("user:pass");
      expect(logged).toContain("https://example.invalid");
    } finally {
      process.off("unhandledRejection", onUnhandled);
      errorSpy.mockRestore();
    }
  });
});
