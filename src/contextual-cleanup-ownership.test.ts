import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextualStorage } from "./contextual-storage";
import { ContextualDsh, type ContextualEvent, type ContextualSession } from "./contextual-dsh";

type Row = [string, unknown];
function fakeHandle(rows: Row[] = [], onClose?: () => Promise<void> | void) {
  return {
    table: () => ({ entries: () => rows[Symbol.iterator](), put: async (key: string, value: unknown) => { rows[Number(key)] = value as Row; } }),
    close: async () => { await onClose?.(); },
  };
}
function corruptHandle(onClose: () => Promise<void> | void) {
  return {
    table: () => ({ entries: () => { throw new Error("journal load failed"); }, put: async () => {} }),
    close: async () => { await onClose(); },
  };
}
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}
const config = {
  enabled: true,
  attention: { endpoint: "http://127.0.0.1:8891/v1", model: "test", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 },
  triggers: { newUser: "low", newAssistant: "low", toolTitle: "low", firstNonempty: "low", windowRenewal: "low", newEntries: "off", stepEnd: "off", turnEnd: "off" },
  renewalPercent: 100, newEntries: 3, allowed: ["user_text", "assistant_text", "tool_title"], bounds: { maxCodePoints: 100 },
  namespace: { backendContextIdentity: "server", bankId: "bank" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 2,
};
function makeAdapter(storage: ContextualStorage, sessionBytes: number) {
  const durable: ContextualEvent[] = [];
  return new ContextualDsh({
    storage, sessionBytes, maxCaptureBytes: 1000,
    composition: {
      verifiedWriter: true,
      flush: async (session: ContextualSession) => { durable.splice(0, durable.length, ...(session.events ?? [])); return true; },
      durableEvents: async () => durable,
    },
    config,
    transport: async () => [],
  } as never);
}
function session(id: string): ContextualSession { return { header: { id }, events: [] }; }
function event(seq: number, text: string): ContextualEvent {
  return { seq, type: "user/message", data: { id: `u${seq}`, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] } };
}

describe("contextual adapter/storage cleanup ownership", () => {
  beforeEach(() => { vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network prohibited")); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("fresh adapter closeAll retries the retained failed-handle disposal on its fourth close", async () => {
    let opens = 0, oldCloseCalls = 0, failOld = true;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return corruptHandle(() => { oldCloseCalls++; if (failOld) throw new Error("disposal failed"); });
        return fakeHandle();
      },
    } as never, 1000);
    const a = makeAdapter(storage, 500), xa = session("X");
    await expect(a.committed(xa, event(0, "hello"))).rejects.toThrow("disposal failed");
    expect(oldCloseCalls).toBe(1);
    await expect(a.closeAll()).rejects.toThrow("disposal failed");
    expect(oldCloseCalls).toBe(2);
    const b = makeAdapter(storage, 500), xb = session("X");
    await expect(b.committed(xb, event(0, "hello"))).rejects.toThrow("disposal failed");
    expect(oldCloseCalls).toBe(3);
    failOld = false;
    await b.closeAll();
    expect(oldCloseCalls).toBe(4);
    const c = makeAdapter(storage, 600), y = session("Y");
    await c.committed(y, event(0, "hello"));
    await c.closeAll();
  });

  it("fresh adapter keeps its cleanup callback when the teardown retry fails and retries it again", async () => {
    let opens = 0, oldCloseCalls = 0, failOld = true;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return corruptHandle(() => { oldCloseCalls++; if (failOld) throw new Error("disposal failed"); });
        return fakeHandle();
      },
    } as never, 1000);
    const a = makeAdapter(storage, 500), xa = session("X");
    await expect(a.committed(xa, event(0, "hello"))).rejects.toThrow("disposal failed");
    await expect(a.closeAll()).rejects.toThrow("disposal failed");
    const b = makeAdapter(storage, 500), xb = session("X");
    await expect(b.committed(xb, event(0, "hello"))).rejects.toThrow("disposal failed");
    expect(oldCloseCalls).toBe(3);
    await expect(b.closeAll()).rejects.toThrow("disposal failed");
    expect(oldCloseCalls).toBe(4);
    failOld = false;
    await b.closeAll();
    expect(oldCloseCalls).toBe(5);
    const c = makeAdapter(storage, 600), y = session("Y");
    await c.committed(y, event(0, "hello"));
    await c.closeAll();
  });

  it("stale cleanup callback after a fresh adapter opens does not close its live handle", async () => {
    let opens = 0, oldCloseCalls = 0, newCloseCalls = 0, failOld = true;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return corruptHandle(() => { oldCloseCalls++; if (failOld) throw new Error("disposal failed"); });
        return fakeHandle([], () => { newCloseCalls++; });
      },
    } as never, 1000);
    const a = makeAdapter(storage, 500), xa = session("X");
    await expect(a.committed(xa, event(0, "hello"))).rejects.toThrow("disposal failed");
    expect(oldCloseCalls).toBe(1);
    failOld = false;
    const b = makeAdapter(storage, 500), xb = session("X");
    await b.committed(xb, event(0, "hello"));
    expect(oldCloseCalls).toBe(2);
    expect(newCloseCalls).toBe(0);
    await a.closeAll();
    expect(newCloseCalls).toBe(0);
    await b.capture(xb, event(1, "after"));
    expect(b.failures.size).toBe(0);
    await b.closeAll();
    expect(newCloseCalls).toBe(1);
  });

  it("stale cleanup callback invoked during a fresh adapter open waits and does not close its live handle", async () => {
    const cleanupStarted = deferred(), cleanupGate = deferred();
    let opens = 0, oldCloseCalls = 0, newCloseCalls = 0, failOld = true;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return corruptHandle(async () => {
          oldCloseCalls++;
          if (failOld) throw new Error("disposal failed");
          cleanupStarted.resolve();
          await cleanupGate.promise;
        });
        return fakeHandle([], () => { newCloseCalls++; });
      },
    } as never, 1000);
    const a = makeAdapter(storage, 500), xa = session("X");
    await expect(a.committed(xa, event(0, "hello"))).rejects.toThrow("disposal failed");
    expect(oldCloseCalls).toBe(1);
    failOld = false;
    const b = makeAdapter(storage, 500), xb = session("X");
    const bOpen = b.committed(xb, event(0, "hello"));
    await cleanupStarted.promise;
    let aSettled = false;
    const aClose = a.closeAll().then(() => { aSettled = true; }, () => { aSettled = true; });
    let failure: unknown;
    try {
      await Promise.resolve(); await Promise.resolve();
      expect(aSettled).toBe(false);
      expect(newCloseCalls).toBe(0);
    } catch (error) { failure = error; }
    cleanupGate.resolve();
    await bOpen;
    await aClose;
    if (failure) throw failure;
    expect(newCloseCalls).toBe(0);
    await b.capture(xb, event(1, "after"));
    expect(b.failures.size).toBe(0);
    await b.closeAll();
    expect(newCloseCalls).toBe(1);
  });

  it("a generic foreign AggregateError does not grant cleanup", async () => {
    const storage = new ContextualStorage({ async open() { return fakeHandle(); } } as never, 1000);
    vi.spyOn(storage, "open").mockRejectedValueOnce(new AggregateError([new Error("open failed"), new Error("dispose failed")], "Contextual open and disposal failed"));
    const close = vi.spyOn(storage, "close");
    const a = makeAdapter(storage, 500), x = session("X");
    await expect(a.committed(x, event(0, "hello"))).rejects.toThrow("Contextual open and disposal failed");
    await a.closeAll();
    expect(close).not.toHaveBeenCalled();
    expect((a as unknown as { cleanup: Map<string, unknown> }).cleanup.size).toBe(0);
  });
});
