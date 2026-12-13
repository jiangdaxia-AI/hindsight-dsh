import { describe, expect, it, vi } from "vitest";
import { apply } from "./dsh";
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
