import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { DomainFacility } from "@deepseek-ai/dsh-storage-domain";
import { JsonStorageBackend } from "@deepseek-ai/dsh-storage-json";
import { ContextualStorage } from "./contextual-storage";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
describe("public domain JSON single adapter", () => {
  it("real backend durably reopens per-session records; enforces open quotas", async () => {
    const root = await mkdtemp(join(tmpdir(), "contextual-storage-"));
    const backend = new JsonStorageBackend(root), ctx = new Context();
    ctx.provide("storage", { backend: { get: () => backend } } as never);
    const facility = new DomainFacility(ctx, { backend: "json" });
    const storage = new ContextualStorage(facility, 20000);
    const j = await storage.open("session/unsafe:name", 15000);
    await j.append({ type: "entry", entry: { entryId: "u", kind: "user_text", text: "persisted" } });
    await expect(storage.open("second", 15000)).rejects.toThrow("quota");
    await expect(storage.open("session/unsafe:name", 15000)).rejects.toThrow("already open");
    await storage.close("session/unsafe:name");
    const restored = await storage.open("session/unsafe:name", 15000);
    expect(restored.state.entries[0]!.text).toBe("persisted");
    await restored.append({ type: "started", searchId: "s", namespace: { backendContextIdentity: "b", bankId: "bank" }, query: { wireQuery: "[user_text] persisted", I: ["u"], provenanceSpans: [{ entryId: "u", start: 12, end: 21 }] } });
    await restored.append({ type: "success", searchId: "s", facts: [{ id: "f", text: "fact" }] });
    for (let i = 0; i < 50; i++) {
      try { await restored.append({ type: "entry", entry: { entryId: `v${i}`, kind: "user_text", text: "x".repeat(500) } }); } catch { break; }
    }
    await restored.append({ type: "prepared", deliveryId: "d", searchId: "s", messageId: "m", ids: ["f"] });
    await storage.close("session/unsafe:name");
    const prepared = await storage.open("session/unsafe:name", 15000);
    expect(prepared.state.prepared.has("d")).toBe(true);
    await prepared.append({ type: "released", deliveryId: "d" });
    await prepared.append({ type: "prepared", deliveryId: "e", searchId: "s", messageId: "m2", ids: ["f"] });
    await prepared.append({ type: "admitted", deliveryId: "e" });
    await storage.close("session/unsafe:name");
    const admitted = await storage.open("session/unsafe:name", 15000);
    expect(admitted.state.delivered.size).toBe(1); expect(admitted.state.pending).toEqual([]);
    await storage.close("session/unsafe:name");
    const files = await readdir(root); expect(files).toHaveLength(1); expect(files[0]).toMatch(/^contextual_[a-f0-9]+\.json$/);
    await writeFile(join(root, files[0]!), "corrupt", "utf8");
    await expect(storage.open("session/unsafe:name", 15000)).rejects.toThrow();
    await backend.close();
  });
  it("real JSON reopen preserves opaque preparation IDs across independent admissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "contextual-collision-"));
    const backend = new JsonStorageBackend(root), ctx = new Context();
    ctx.provide("storage", { backend: { get: () => backend } } as never);
    const storage = new ContextualStorage(new DomainFacility(ctx, { backend: "json" }), 100000);
    let j = await storage.open("collision", 100000);
    const reopen = async () => { await storage.close("collision"); j = await storage.open("collision", 100000); };
    await j.append({ type: "entry", entry: { entryId: "u", kind: "user_text", text: "text" } });
    for (const id of ["a", "b"]) {
      await j.append({ type: "started", searchId: id, namespace: { backendContextIdentity: "server", bankId: id }, query: { wireQuery: "[user_text] text", I: ["u"], provenanceSpans: [{ entryId: "u", start: 12, end: 16 }] } });
      await j.append({ type: "success", searchId: id, facts: [{ id: "fact", text: id }] }); await reopen();
    }
    await j.append({ type: "prepared", deliveryId: "restore-admitted", searchId: "a", messageId: "m", ids: ["fact"] }); await reopen();
    await j.append({ type: "prepared", deliveryId: "real-b", searchId: "b", messageId: "n", ids: ["fact"] }); await reopen();
    await j.append({ type: "admitted", deliveryId: "real-b" }); await reopen();
    expect(j.state.prepared.has("restore-admitted")).toBe(true);
    expect(j.state.delivered).toEqual(new Set([JSON.stringify(["server", "b", "fact"])]));
    expect(j.state.pending[0].facts[0].text).toBe("a"); expect(j.state.searches.size).toBe(2); expect(j.state.entries).toHaveLength(1);
    await storage.close("collision"); await backend.close();
  });
  it("fails visible when facility unsupported or writes fail", async () => {
    await expect(new ContextualStorage({} as never, 1000).open("s", 100)).rejects.toThrow("unsupported");
    const fake = { async open() { return { table: () => ({ entries: () => [], async put() { throw Error("disk full"); } }), async close() {} }; } };
    const storage = new ContextualStorage(fake as never, 10000);
    const j = await storage.open("s", 1000);
    await expect(j.append({ type: "entry", entry: { entryId: "u", kind: "user_text", text: "x" } })).rejects.toThrow("disk full");
    expect(() => j.state).toThrow("disk full"); await storage.close("s");
  });
});

const MiB = 1024 * 1024;
type Row = [string, unknown];
function fakeHandle(rows: Row[] = [], onClose?: () => Promise<void> | void) {
  return {
    table: () => ({ entries: () => rows[Symbol.iterator](), put: async () => {} }),
    close: async () => { await onClose?.(); },
  };
}
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function failedRetryHarness() {
  const cleanupStarted = deferred(), cleanupGate = deferred();
  let oldCloseCalls = 0, newCloseCalls = 0, opens = 0;
  const storage = new ContextualStorage({
    async open() {
      opens++;
      if (opens === 1) return {
        table: () => ({ entries: () => { throw new Error("journal load failed"); }, put: async () => {} }),
        close: async () => {
          oldCloseCalls++;
          if (oldCloseCalls === 1) throw new Error("first disposal failed");
          cleanupStarted.resolve();
          await cleanupGate.promise;
        },
      };
      return fakeHandle([], () => { newCloseCalls++; });
    },
  } as never, 1000);
  return { storage, cleanupStarted, cleanupGate, oldCloseCalls: () => oldCloseCalls, newCloseCalls: () => newCloseCalls };
}

describe("contextual storage open reservations and lifecycle", () => {
  beforeEach(() => { vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network prohibited")); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("opens different sessions concurrently under the aggregate quota", async () => {
    const gate = deferred();
    let first = true;
    const storage = new ContextualStorage({
      async open() {
        if (first) { first = false; await gate.promise; }
        return fakeHandle();
      },
    } as never, 16 * MiB);
    const a = storage.open("A", 8 * MiB);
    const b = storage.open("B", 8 * MiB);
    gate.resolve();
    const [ja, jb] = await Promise.all([a, b]);
    expect(ja.state.entries).toEqual([]);
    expect(jb.state.entries).toEqual([]);
    await storage.close("A"); await storage.close("B");
  });

  it("serializes facility.open calls so a non-concurrent facility is not entered twice", async () => {
    const started = deferred(), gate = deferred();
    let active = 0, maxActive = 0, first = true;
    const storage = new ContextualStorage({
      async open() {
        active++; maxActive = Math.max(maxActive, active);
        try {
          if (first) { first = false; started.resolve(); await gate.promise; }
          return fakeHandle();
        } finally { active--; }
      },
    } as never, 16 * MiB);
    const a = storage.open("A", 8 * MiB);
    await started.promise;
    const b = storage.open("B", 8 * MiB);
    let bSettled = false;
    void b.then(() => { bSettled = true; }, () => { bSettled = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(bSettled).toBe(false);
    expect(maxActive).toBe(1);
    gate.resolve();
    await Promise.all([a, b]);
    expect(maxActive).toBe(1);
    await storage.close("A"); await storage.close("B");
  });

  it("admits exactly eight 8 MiB sessions and rejects the ninth until one is released", async () => {
    const storage = new ContextualStorage({ async open() { return fakeHandle(); } } as never, 64 * MiB);
    const pending = Array.from({ length: 8 }, (_, i) => storage.open(`s${i}`, 8 * MiB));
    await expect(storage.open("s8", 8 * MiB)).rejects.toThrow("quota");
    await Promise.all(pending);
    await expect(storage.open("s8", 8 * MiB)).rejects.toThrow("quota");
    await storage.close("s0");
    const ninth = await storage.open("s8", 8 * MiB);
    expect(ninth.state.entries).toEqual([]);
    await Promise.all(["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"].map(id => storage.close(id)));
  });

  it("returns the reservation when an open fails without retaining a domain", async () => {
    let opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) throw new Error("open failed");
        return fakeHandle();
      },
    } as never, 1000);
    await expect(storage.open("X", 1000)).rejects.toThrow("open failed");
    const y = await storage.open("Y", 1000);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("returns the reservation when journal load fails and disposal succeeds", async () => {
    let closeCalls = 0, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return fakeHandle([["0", { type: "not-a-real-record" }]], () => { closeCalls++; });
        return fakeHandle();
      },
    } as never, 1000);
    await expect(storage.open("X", 1000)).rejects.toThrow();
    expect(closeCalls).toBe(1);
    const y = await storage.open("Y", 1000);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("retains a failed handle against quota and retries explicit close until disposal succeeds", async () => {
    const openError = new Error("journal row corrupt");
    const closeError = new Error("domain close failed");
    let closeCalls = 0, failClose = true, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw openError; }, put: async () => {} }),
          close: async () => { closeCalls++; if (failClose) throw closeError; },
        };
        return fakeHandle([], () => { closeCalls++; });
      },
    } as never, 1000);
    let caught: unknown;
    try { await storage.open("X", 1000); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors).toEqual([openError, closeError]);
    expect(closeCalls).toBe(1);
    await expect(storage.open("Y", 1000)).rejects.toThrow("quota");
    await expect(storage.close("X")).rejects.toThrow("domain close failed");
    expect(closeCalls).toBe(2);
    await expect(storage.open("Y", 1000)).rejects.toThrow("quota");
    failClose = false;
    await storage.close("X");
    expect(closeCalls).toBe(3);
    const y = await storage.open("Y", 1000);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("retries a failed handle once on open and opens after disposal succeeds", async () => {
    const closeError = new Error("first disposal failed");
    let oldCloseCalls = 0, oldFail = true, opens = 0, newCloseCalls = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw new Error("journal load failed"); }, put: async () => {} }),
          close: async () => { oldCloseCalls++; if (oldFail) throw closeError; },
        };
        return fakeHandle([], () => { newCloseCalls++; });
      },
    } as never, 1000);
    await expect(storage.open("X", 500)).rejects.toBeInstanceOf(AggregateError);
    expect(oldCloseCalls).toBe(1);
    oldFail = false;
    const journal = await storage.open("X", 500);
    expect(oldCloseCalls).toBe(2);
    expect(opens).toBe(2);
    expect(journal.state.entries).toEqual([]);
    await storage.close("X");
    expect(newCloseCalls).toBe(1);
  });

  it("retains a failed handle and quota when the open-time disposal retry fails again", async () => {
    const closeError = new Error("disposal still failing");
    let closeCalls = 0, failClose = true, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw new Error("journal load failed"); }, put: async () => {} }),
          close: async () => { closeCalls++; if (failClose) throw closeError; },
        };
        return fakeHandle([], () => { closeCalls++; });
      },
    } as never, 1000);
    await expect(storage.open("X", 1000)).rejects.toBeInstanceOf(AggregateError);
    expect(closeCalls).toBe(1);
    await expect(storage.open("X", 1000)).rejects.toThrow("disposal still failing");
    expect(closeCalls).toBe(2);
    expect(opens).toBe(1);
    await expect(storage.open("Y", 1000)).rejects.toThrow("quota");
    failClose = false;
    await storage.close("X");
    expect(closeCalls).toBe(3);
    const y = await storage.open("Y", 1000);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("rejects a duplicate open without closing the live handle or releasing its reservation", async () => {
    let closeCalls = 0;
    const storage = new ContextualStorage({
      async open() { return fakeHandle([], () => { closeCalls++; }); },
    } as never, 1000);
    await storage.open("A", 500);
    await expect(storage.open("A", 500)).rejects.toThrow("already open");
    expect(closeCalls).toBe(0);
    await storage.open("B", 500);
    await expect(storage.open("C", 1)).rejects.toThrow("quota");
    await storage.close("A");
    expect(closeCalls).toBe(1);
    await storage.close("B");
  });

  it("close joins an in-flight open and releases its handle", async () => {
    const started = deferred(), gate = deferred();
    let closeCalls = 0, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) { started.resolve(); await gate.promise; }
        return fakeHandle([], () => { closeCalls++; });
      },
    } as never, 1000);
    const opening = storage.open("C", 500);
    await started.promise;
    let closeSettled = false;
    const closing = storage.close("C").then(() => { closeSettled = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(closeSettled).toBe(false);
    gate.resolve();
    const journal = await opening;
    await closing;
    expect(closeCalls).toBe(1);
    expect(journal.state.entries).toEqual([]);
    const reopened = await storage.open("C", 500);
    expect(reopened.state.entries).toEqual([]);
    await storage.close("C");
    expect(closeCalls).toBe(2);
  });

  it("shares one disposal between concurrent closes that join an in-flight open", async () => {
    const started = deferred(), gate = deferred();
    let closeCalls = 0;
    const storage = new ContextualStorage({
      async open() { started.resolve(); await gate.promise; return fakeHandle([], () => { closeCalls++; }); },
    } as never, 1000);
    const opening = storage.open("C", 500);
    await started.promise;
    const c1 = storage.close("C"), c2 = storage.close("C");
    gate.resolve();
    await opening;
    await Promise.all([c1, c2]);
    expect(closeCalls).toBe(1);
    const reopened = await storage.open("C", 500);
    expect(reopened.state.entries).toEqual([]);
    await storage.close("C");
    expect(closeCalls).toBe(2);
  });

  it("close joins an in-flight failing open and releases a retained failed handle", async () => {
    const started = deferred(), gate = deferred();
    const openError = new Error("journal load failed"), closeError = new Error("first disposal failed");
    let closeCalls = 0, failOnce = true, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) {
          started.resolve();
          await gate.promise;
          return {
            table: () => ({ entries: () => { throw openError; }, put: async () => {} }),
            close: async () => {
              closeCalls++;
              if (failOnce) { failOnce = false; throw closeError; }
            },
          };
        }
        return fakeHandle([], () => { closeCalls++; });
      },
    } as never, 1000);
    const opening = storage.open("C", 500);
    await started.promise;
    const closing = storage.close("C");
    gate.resolve();
    await expect(opening).rejects.toBeInstanceOf(AggregateError);
    await closing;
    expect(closeCalls).toBe(2);
    const reopened = await storage.open("C", 500);
    expect(reopened.state.entries).toEqual([]);
    await storage.close("C");
    expect(closeCalls).toBe(3);
  });

  it("leaves the id reusable after close joins an in-flight open that fails with successful disposal", async () => {
    const started = deferred(), gate = deferred();
    const openError = new Error("journal load failed");
    let closeCalls = 0, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) {
          started.resolve();
          await gate.promise;
          return {
            table: () => ({ entries: () => { throw openError; }, put: async () => {} }),
            close: async () => { closeCalls++; },
          };
        }
        return fakeHandle([], () => { closeCalls++; });
      },
    } as never, 1000);
    const opening = storage.open("C", 500);
    await started.promise;
    const closing = storage.close("C");
    gate.resolve();
    await expect(opening).rejects.toThrow("journal load failed");
    await closing;
    expect(closeCalls).toBe(1);
    const reopened = await storage.open("C", 500);
    expect(reopened.state.entries).toEqual([]);
    await storage.close("C");
    expect(closeCalls).toBe(2);
  });

  it("rejects a second open while close is in progress and releases once", async () => {
    const closeStarted = deferred(), closeGate = deferred();
    let closeCalls = 0, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        return fakeHandle([], async () => {
          closeCalls++;
          if (closeCalls === 1) { closeStarted.resolve(); await closeGate.promise; }
        });
      },
    } as never, 1000);
    await storage.open("A", 500);
    const closing = storage.close("A");
    await closeStarted.promise;
    await expect(storage.open("A", 500)).rejects.toThrow("already open");
    closeGate.resolve();
    await closing;
    expect(closeCalls).toBe(1);
    const reopened = await storage.open("A", 500);
    expect(reopened.state.entries).toEqual([]);
    await storage.close("A");
    expect(closeCalls).toBe(2);
  });

  it("retains ownership and quota when close fails and releases once on retry", async () => {
    const closeError = new Error("live close failed");
    let closeCalls = 0, failClose = true;
    const storage = new ContextualStorage({
      async open() { return fakeHandle([], () => { closeCalls++; if (failClose) throw closeError; }); },
    } as never, 1000);
    await storage.open("A", 500);
    await expect(storage.close("A")).rejects.toThrow("live close failed");
    expect(closeCalls).toBe(1);
    await expect(storage.open("A", 500)).rejects.toThrow("already open");
    await expect(storage.open("B", 600)).rejects.toThrow("quota");
    failClose = false;
    await storage.close("A");
    expect(closeCalls).toBe(2);
    await storage.close("A");
    expect(closeCalls).toBe(2);
    const b = await storage.open("B", 600);
    expect(b.state.entries).toEqual([]);
    await storage.close("B");
    expect(closeCalls).toBe(3);
  });

  it("rejects a duplicate open while the first open is in flight and keeps the first result", async () => {
    const started = deferred(), gate = deferred();
    let closeCalls = 0;
    const storage = new ContextualStorage({
      async open() { started.resolve(); await gate.promise; return fakeHandle([], () => { closeCalls++; }); },
    } as never, 1000);
    const first = storage.open("A", 500);
    await started.promise;
    await expect(storage.open("A", 500)).rejects.toThrow("already open");
    gate.resolve();
    const journal = await first;
    expect(journal.state.entries).toEqual([]);
    expect(closeCalls).toBe(0);
    await storage.close("A");
    expect(closeCalls).toBe(1);
  });

  it.each([NaN, -1000, 0, 1.5, Infinity, -Infinity])("rejects invalid maxBytes %s before facility access or quota mutation", async (bad) => {
    let facilityCalls = 0;
    const storage = new ContextualStorage({
      async open() { facilityCalls++; return fakeHandle(); },
    } as never, 1000);
    await expect(storage.open("X", bad)).rejects.toThrow("Invalid journal quota");
    expect(facilityCalls).toBe(0);
    const y = await storage.open("Y", 1000);
    expect(y.state.entries).toEqual([]);
    expect(facilityCalls).toBe(1);
    await expect(storage.open("Z", 1)).rejects.toThrow("quota");
    await storage.close("Y");
  });

  it("rejects a request larger than the aggregate cap before facility access or quota mutation", async () => {
    let facilityCalls = 0;
    const storage = new ContextualStorage({
      async open() { facilityCalls++; return fakeHandle(); },
    } as never, 1000);
    await expect(storage.open("X", 1001)).rejects.toThrow("quota");
    expect(facilityCalls).toBe(0);
    const y = await storage.open("Y", 1000);
    expect(y.state.entries).toEqual([]);
    expect(facilityCalls).toBe(1);
    await storage.close("Y");
  });

  it("rejects invalid maxBytes before failed-handle cleanup and keeps the retained quota", async () => {
    let facilityCalls = 0, closeCalls = 0, opens = 0, failClose = true;
    const storage = new ContextualStorage({
      async open() {
        facilityCalls++; opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw new Error("journal load failed"); }, put: async () => {} }),
          close: async () => { closeCalls++; if (failClose) throw new Error("disposal failed"); },
        };
        return fakeHandle([], () => { closeCalls++; });
      },
    } as never, 1000);
    await expect(storage.open("X", 500)).rejects.toBeInstanceOf(AggregateError);
    expect(facilityCalls).toBe(1);
    expect(closeCalls).toBe(1);
    await expect(storage.open("X", NaN)).rejects.toThrow("Invalid journal quota");
    expect(facilityCalls).toBe(1);
    expect(closeCalls).toBe(1);
    await expect(storage.open("Y", 600)).rejects.toThrow("quota");
    failClose = false;
    await storage.close("X");
    expect(closeCalls).toBe(2);
    const y = await storage.open("Y", 600);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("rejects invalid aggregate open-unit caps in the constructor", () => {
    for (const bad of [NaN, -1, 1.5, Infinity, -Infinity]) {
      expect(() => new ContextualStorage({ async open() { return fakeHandle(); } } as never, bad)).toThrow("Invalid contextual open-unit quota");
    }
  });

  it("does not double-count a failed handle and its equal replacement while cleanup is pending", async () => {
    const h = failedRetryHarness();
    await expect(h.storage.open("X", 500)).rejects.toBeInstanceOf(AggregateError);
    const retry = h.storage.open("X", 500);
    await h.cleanupStarted.promise;
    let failure: unknown;
    try {
      const y = await h.storage.open("Y", 500);
      expect(y.state.entries).toEqual([]);
      await expect(h.storage.open("Z", 1)).rejects.toThrow("quota");
    } catch (error) { failure = error; }
    h.cleanupGate.resolve();
    const x = await retry;
    await h.storage.close("X");
    await h.storage.close("Y").catch(() => {});
    if (failure) throw failure;
    expect(x.state.entries).toEqual([]);
    expect(h.oldCloseCalls()).toBe(2);
  });

  it("keeps the larger retained quota while a shrinking replacement cleans up", async () => {
    const h = failedRetryHarness();
    await expect(h.storage.open("X", 500)).rejects.toBeInstanceOf(AggregateError);
    const retry = h.storage.open("X", 100);
    await h.cleanupStarted.promise;
    let failure: unknown;
    try {
      await expect(h.storage.open("Z", 501)).rejects.toThrow("quota");
      const y = await h.storage.open("Y", 500);
      expect(y.state.entries).toEqual([]);
    } catch (error) { failure = error; }
    h.cleanupGate.resolve();
    const x = await retry;
    if (failure) {
      await h.storage.close("X");
      await h.storage.close("Y").catch(() => {});
      throw failure;
    }
    expect(x.state.entries).toEqual([]);
    const w = await h.storage.open("W", 400);
    expect(w.state.entries).toEqual([]);
    await expect(h.storage.open("V", 401)).rejects.toThrow("quota");
    await h.storage.close("W");
    await h.storage.close("X");
    await h.storage.close("Y");
  });

  it("reserves the larger replacement quota while a growing replacement cleans up", async () => {
    const h = failedRetryHarness();
    await expect(h.storage.open("X", 500)).rejects.toBeInstanceOf(AggregateError);
    const retry = h.storage.open("X", 800);
    await h.cleanupStarted.promise;
    let failure: unknown;
    try {
      const y = await h.storage.open("Y", 200);
      expect(y.state.entries).toEqual([]);
      await expect(h.storage.open("Z", 201)).rejects.toThrow("quota");
    } catch (error) { failure = error; }
    h.cleanupGate.resolve();
    const x = await retry;
    await h.storage.close("X");
    await h.storage.close("Y").catch(() => {});
    if (failure) throw failure;
    expect(x.state.entries).toEqual([]);
  });

  it("returns an explicit cleanup error with reasons and a record-bound cleanup callback", async () => {
    const openError = new Error("journal load failed");
    const closeError = new Error("disposal failed");
    let oldCloseCalls = 0, failClose = true, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw openError; }, put: async () => {} }),
          close: async () => { oldCloseCalls++; if (failClose) throw closeError; },
        };
        return fakeHandle([], () => { oldCloseCalls++; });
      },
    } as never, 1000);
    let caught: any;
    try { await storage.open("X", 500); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(AggregateError);
    expect(caught.name).toBe("ContextualCleanupError");
    expect(caught.errors).toEqual([openError, closeError]);
    expect(caught.reasons).toEqual([openError, closeError]);
    expect(typeof caught.cleanup).toBe("function");
    expect(oldCloseCalls).toBe(1);
    await expect(storage.open("Y", 600)).rejects.toThrow("quota");
    await expect(caught.cleanup()).rejects.toThrow("disposal failed");
    expect(oldCloseCalls).toBe(2);
    await expect(storage.open("Y", 600)).rejects.toThrow("quota");
    failClose = false;
    await caught.cleanup();
    expect(oldCloseCalls).toBe(3);
    await caught.cleanup();
    expect(oldCloseCalls).toBe(3);
    const y = await storage.open("Y", 600);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("returns an explicit cleanup error when failed-handle retry disposal fails on open", async () => {
    const openError = new Error("journal load failed");
    const closeError = new Error("disposal still failing");
    let oldCloseCalls = 0, failClose = true, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw openError; }, put: async () => {} }),
          close: async () => { oldCloseCalls++; if (failClose) throw closeError; },
        };
        return fakeHandle([], () => { oldCloseCalls++; });
      },
    } as never, 1000);
    let first: any;
    try { await storage.open("X", 500); } catch (error) { first = error; }
    expect(first.name).toBe("ContextualCleanupError");
    expect(first.errors).toEqual([openError, closeError]);
    let retry: any;
    try { await storage.open("X", 500); } catch (error) { retry = error; }
    expect(retry).toBeInstanceOf(AggregateError);
    expect(retry.name).toBe("ContextualCleanupError");
    expect(retry.errors).toEqual([closeError]);
    expect(retry.reasons).toEqual([closeError]);
    expect(typeof retry.cleanup).toBe("function");
    expect(oldCloseCalls).toBe(2);
    await expect(storage.open("Y", 600)).rejects.toThrow("quota");
    failClose = false;
    await retry.cleanup();
    expect(oldCloseCalls).toBe(3);
    const y = await storage.open("Y", 600);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("returns an explicit cleanup error when failed-handle disposal fails on explicit close", async () => {
    const openError = new Error("journal load failed");
    const closeError = new Error("domain close failed");
    let oldCloseCalls = 0, failClose = true, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw openError; }, put: async () => {} }),
          close: async () => { oldCloseCalls++; if (failClose) throw closeError; },
        };
        return fakeHandle([], () => { oldCloseCalls++; });
      },
    } as never, 1000);
    let first: any;
    try { await storage.open("X", 500); } catch (error) { first = error; }
    expect(first.name).toBe("ContextualCleanupError");
    let closeFailure: any;
    try { await storage.close("X"); } catch (error) { closeFailure = error; }
    expect(closeFailure).toBeInstanceOf(AggregateError);
    expect(closeFailure.name).toBe("ContextualCleanupError");
    expect(closeFailure.errors).toEqual([closeError]);
    expect(closeFailure.reasons).toEqual([closeError]);
    expect(typeof closeFailure.cleanup).toBe("function");
    expect(oldCloseCalls).toBe(2);
    await expect(storage.open("Y", 600)).rejects.toThrow("quota");
    failClose = false;
    await closeFailure.cleanup();
    expect(oldCloseCalls).toBe(3);
    const y = await storage.open("Y", 600);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("joins concurrent cleanup callbacks for the same failed record into one disposal", async () => {
    const started = deferred(), gate = deferred();
    let oldCloseCalls = 0, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw new Error("journal load failed"); }, put: async () => {} }),
          close: async () => {
            oldCloseCalls++;
            if (oldCloseCalls === 1) throw new Error("first disposal failed");
            started.resolve();
            await gate.promise;
          },
        };
        return fakeHandle();
      },
    } as never, 1000);
    let caught: any;
    try { await storage.open("X", 500); } catch (error) { caught = error; }
    expect(oldCloseCalls).toBe(1);
    const c1 = caught.cleanup(), c2 = caught.cleanup();
    await started.promise;
    expect(oldCloseCalls).toBe(2);
    gate.resolve();
    await Promise.all([c1, c2]);
    expect(oldCloseCalls).toBe(2);
    const y = await storage.open("Y", 600);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });

  it("makes a stale cleanup callback a no-op after its failed record is replaced", async () => {
    let oldCloseCalls = 0, opens = 0;
    const storage = new ContextualStorage({
      async open() {
        opens++;
        if (opens === 1) return {
          table: () => ({ entries: () => { throw new Error("first journal load failed"); }, put: async () => {} }),
          close: async () => { oldCloseCalls++; if (oldCloseCalls === 1) throw new Error("first disposal failed"); },
        };
        if (opens === 2) return {
          table: () => ({ entries: () => { throw new Error("second journal load failed"); }, put: async () => {} }),
          close: async () => { oldCloseCalls++; if (oldCloseCalls === 3) throw new Error("second disposal failed"); },
        };
        return fakeHandle();
      },
    } as never, 1000);
    let first: any, second: any;
    try { await storage.open("X", 500); } catch (error) { first = error; }
    expect(oldCloseCalls).toBe(1);
    try { await storage.open("X", 500); } catch (error) { second = error; }
    expect(oldCloseCalls).toBe(3);
    expect(second.name).toBe("ContextualCleanupError");
    expect(second).not.toBe(first);
    await first.cleanup();
    expect(oldCloseCalls).toBe(3);
    await expect(storage.open("Y", 600)).rejects.toThrow("quota");
    await second.cleanup();
    expect(oldCloseCalls).toBe(4);
    const y = await storage.open("Y", 600);
    expect(y.state.entries).toEqual([]);
    await storage.close("Y");
  });
});
