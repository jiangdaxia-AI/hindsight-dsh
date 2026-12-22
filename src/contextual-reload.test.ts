import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { DomainFacility } from "@deepseek-ai/dsh-storage-domain";
import { JsonStorageBackend } from "@deepseek-ai/dsh-storage-json";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { ContextualDsh, type ContextualOptions } from "./contextual-dsh";
import { ContextualStorage } from "./contextual-storage";
import { apply as applyHost } from "./host";
import { DEFAULT_SETTINGS } from "./fields";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";

beforeEach(() => { vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url) !== "http://127.0.0.1:8891/v1/embeddings") throw Error("network prohibited");
      const body = JSON.parse(String(init?.body)) as { input: string[] };
      return new Response(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [1, 0] })) }), { headers: { "content-type": "application/json" } });
    }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const event = { seq: 0, type: "user/message", data: { id: "u", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "Durable question" }] } };
async function realStorage() {
  const backend = new JsonStorageBackend(await mkdtemp(join(tmpdir(), "contextual-reload-")));
  const ctx = new Context();
  ctx.provide("storage", { backend: { get: () => backend } } as never);
  const facility = new DomainFacility(ctx, { backend: "json" });
  return { backend, facility, storage: new ContextualStorage(facility, 1000000) };
}
function options(storage: ContextualStorage): ContextualOptions {
  return { storage, sessionBytes: 100000, maxCaptureBytes: 1000, composition: { verifiedWriter: true, flush: async () => true, durableEvents: async () => [] },
    config: { enabled: true, attention: { endpoint: "http://127.0.0.1:8891/v1", model: "test", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 3 }, triggers: { newUser: "off", newAssistant: "off", toolTitle: "off", firstNonempty: "off", windowRenewal: "off", newEntries: "off", stepEnd: "off", turnEnd: "off" }, renewalPercent: 100, newEntries: 3, allowed: ["user_text"], bounds: { maxCodePoints: 100 }, namespace: { backendContextIdentity: "server", bankId: "bank" }, budget: "low", maxResultBytes: 100, maxStagedEntries: 10 }, transport: async () => [] };
}
describe("contextual reload resource ownership", () => {
  it("real Cordis effect disposal waits for inflight transport before releasing the real domain", async () => {
    const f = await realStorage(), opts = options(f.storage);
    opts.config = { ...opts.config, triggers: { ...opts.config.triggers, newUser: "low" } };
    let release!: () => void, dispatched!: () => void;
    const started = new Promise<void>(resolve => { dispatched = resolve; });
    const response = new Promise<[]>(resolve => { release = () => resolve([]); });
    opts.transport = async () => { dispatched(); return response; };
    const adapter = new ContextualDsh(opts), session = { header: { id: "flight" } };
    await adapter.capture(session, event); await started;
    const consumer = new Context();
    consumer.effect(() => () => adapter.closeAll());
    let finished = false;
    const disposal = consumer.fiber.dispose().then(() => { finished = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(finished).toBe(false);
    const next = new ContextualStorage(f.facility, 1000000);
    await expect(next.open("flight", 100000)).rejects.toThrow("already open");
    release(); await disposal;
    const restored = await next.open("flight", 100000);
    expect(restored.state.entries[0].text).toBe("Durable question");
    expect(restored.state.pending).toEqual([]); // stopped generation cannot commit late response
    await next.close("flight"); await f.backend.close();
  });
  it("actual host child effect is awaited by Cordis plugin disposal during a normal inflight reload", async () => {
    vi.stubEnv("HINDSIGHT_HOST_OVERRIDES", "{}");
    vi.spyOn(HindsightClient.prototype, "hasDocuments").mockResolvedValue(true);
    vi.spyOn(HindsightClient.prototype, "listPages").mockResolvedValue([]);
    let release!: () => void, dispatched!: () => void;
    const started = new Promise<void>(resolve => { dispatched = resolve; });
    const response = new Promise<[]>(resolve => { release = () => resolve([]); });
    vi.spyOn(HindsightClient.prototype, "recallStructured").mockImplementation(async () => { dispatched(); return response; });
    const f = await realStorage(), root = new Context();
    root.provide("sessions", { flush: async () => true } as never);
    root.provide("sessionPersistence", { open: async () => ({ read: async () => ({ events: [] }), close: async () => {} }) } as never);
    root.provide("storageDomain", f.facility);
    root.provide("tools", { get() {}, register() {} } as never);
    const callbacks = new Map<string, Function>();
    const fiber = await root.plugin((ctx: Context) => {
      const original = ctx.on.bind(ctx);
      ctx.on = ((name: string, fn: Function) => { callbacks.set(name, fn); return original(name as never, fn as never); }) as typeof ctx.on;
      applyHost(ctx as never, { ...DEFAULT_SETTINGS, adopted: true, serverMode: "self-hosted", apiUrl: "https://synthetic.invalid", bankId: "reload-real", contextualEnabled: true, contextualTriggerNewUser: "low", ownedFields: JSON.stringify(["contextualEnabled", "contextualTriggerNewUser"]), autoSeed: false, retainSessions: false, codeFactEnabled: false });
    });
    const session = { header: { id: "normal-reload", cwd: "/synthetic/normal-reload" }, events: [] as typeof event[] }, agent = { session, cwd: session.header.cwd };
    callbacks.get("agent/created")!({ agent, source: "startup" });
    session.events.push(event); callbacks.get("session/event")!(session, event);
    await callbacks.get("agent/pre-step")!({ agent, signal: new AbortController().signal }, async () => ({ kind: "enter", messages: [] }));
    const fresh = { ...event, seq: 1 }; session.events.push(fresh); callbacks.get("session/event")!(session, fresh);
    await started;
    const name = `contextual_${createHash("sha256").update(session.header.id).digest("hex")}`;
    expect(f.facility.get(name)).toBeDefined();
    let done = false;
    const disposal = fiber.dispose().then(() => { done = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(done).toBe(false);
    release(); await disposal;
    expect(f.facility.get(name)).toBeUndefined();
    const next = new ContextualStorage(f.facility, 1000000);
    expect((await next.open(session.header.id, 100000)).state.entries[0].text).toBe("Durable question");
    await next.close(session.header.id); await f.backend.close();
  });
  it.each(["all", "session"])("drains queued capture durably without dispatching a fresh search during %s disposal", async mode => {
    const f = await realStorage(), opts = options(f.storage);
    opts.config = { ...opts.config, triggers: { ...opts.config.triggers, newUser: "low" } };
    const transport = vi.fn(async () => []); opts.transport = transport;
    const adapter = new ContextualDsh(opts), session = { header: { id: "queued" } };
    const capture = adapter.committed(session, event);
    const disposal = mode === "all" ? adapter.closeAll() : adapter.close(session);
    await adapter.committed(session, { ...event, seq: 1 });
    await Promise.all([capture, disposal]);
    expect(transport).not.toHaveBeenCalled();
    const next = new ContextualStorage(f.facility, 1000000);
    expect((await next.open("queued", 100000)).state.entries.map(e => e.entryId)).toEqual(["event-0"]);
    await next.close("queued"); await f.backend.close();
  });
  it("persistence close failure stays visible and ownership remains retryable", async () => {
    const f = await realStorage(), adapter = new ContextualDsh(options(f.storage)), session = { header: { id: "close-fault" } };
    await adapter.capture(session, event);
    const close = vi.spyOn(f.storage, "close").mockRejectedValueOnce(Error("disk close failed"));
    await expect(adapter.closeAll()).rejects.toThrow("disposal failed");
    expect(adapter.failures.has("close-fault")).toBe(true);
    await expect(new ContextualStorage(f.facility, 1000000).open("close-fault", 100000)).rejects.toThrow("already open");
    await adapter.closeAll(); expect(close).toHaveBeenCalledTimes(2);
    const next = new ContextualStorage(f.facility, 1000000);
    expect((await next.open("close-fault", 100000)).state.entries[0].text).toBe("Durable question");
    await next.close("close-fault"); await f.backend.close();
  });
  it("rejected owner initialization releases its real domain and does not strand healthy owners", async () => {
    const f = await realStorage(), opts = options(f.storage), adapter = new ContextualDsh(opts);
    const healthy = { header: { id: "healthy" } }, failed = { header: { id: "failed" } };
    await adapter.capture(healthy, event);
    opts.config = { ...opts.config, maxStagedEntries: 0 };
    await expect(adapter.capture(failed, event)).rejects.toThrow("Invalid contextual config");
    // Initialization rejection is retryable and is not a sticky capture gap; its own domain is
    // already released, so teardown is clean and the failed session can be reopened.
    expect(adapter.failures.has("failed")).toBe(false);
    await adapter.closeAll();
    const next = new ContextualStorage(f.facility, 1000000);
    expect((await next.open("healthy", 100000)).state.entries[0].text).toBe("Durable question");
    expect((await next.open("failed", 100000)).state.entries).toEqual([]);
    await next.close("healthy"); await next.close("failed"); await f.backend.close();
  });
  it("two adapters sharing one real storage recover from a transient open failure independently", async () => {
    const f = await realStorage(), opts = options(f.storage), first = new ContextualDsh(opts), second = new ContextualDsh(opts);
    const a = { header: { id: "shared-a" } }, b = { header: { id: "shared-b" } };
    const open = vi.spyOn(f.storage, "open").mockRejectedValueOnce(Error("transient open failure"));
    await expect(first.capture(a, event)).rejects.toThrow("transient open failure");
    expect(first.failures.has("shared-a")).toBe(false);
    await second.capture(b, event); // the healthy sibling on the same storage is not poisoned
    await first.capture(a, event); // the next permitted entry retries without a timer
    expect(open).toHaveBeenCalledTimes(3);
    expect(first.failures.size).toBe(0); expect(second.failures.size).toBe(0);
    await first.closeAll(); await second.closeAll();
    const next = new ContextualStorage(f.facility, 1000000);
    expect((await next.open("shared-a", 100000)).state.entries[0].text).toBe("Durable question");
    expect((await next.open("shared-b", 100000)).state.entries[0].text).toBe("Durable question");
    await next.close("shared-a"); await next.close("shared-b"); await f.backend.close();
  });
  it("failed settle still closes storage, and real backend data survives the next generation", async () => {
    const f = await realStorage(), adapter = new ContextualDsh(options(f.storage)), session = { header: { id: "settle" } };
    await adapter.capture(session, event);
    const owners = (adapter as unknown as { owners: Map<string, Promise<{ engine: { settle(): Promise<void> } }>> }).owners;
    vi.spyOn((await owners.get("settle")!).engine, "settle").mockRejectedValue(Error("settle failure"));
    await expect(adapter.close(session)).rejects.toThrow("disposal failed");
    const next = new ContextualStorage(f.facility, 1000000);
    expect((await next.open("settle", 100000)).state.entries[0].text).toBe("Durable question");
    await next.close("settle"); await f.backend.close();
  });
  it("host service disposer is awaitable and releases shared real facility despite rejected configuration tail", async () => {
    vi.stubEnv("HINDSIGHT_HOST_OVERRIDES", "{}");
    vi.spyOn(HindsightClient.prototype, "hasDocuments").mockResolvedValue(true);
    vi.spyOn(HindsightClient.prototype, "listPages").mockResolvedValue([]);
    const f = await realStorage();
    const mount = () => {
      const callbacks = new Map<string, Function>(), disposers: (() => unknown)[] = [], servicesDisposers: (() => unknown)[] = [];
      const services = { sessions: { flush: async () => true }, sessionPersistence: { open: async () => ({ read: async () => ({ events: [] }), close: async () => {} }) }, storageDomain: f.facility, tools: { get() {}, register() {} }, effect(fn: () => () => unknown) { servicesDisposers.push(fn()); } };
      applyHost({ on(e: string, fn: Function) { callbacks.set(e, fn); }, effect(fn: () => (() => unknown) | void) { const result = fn(); if (result) disposers.push(result); }, inject(deps: string[], fn: (s: unknown) => void) { if (deps.includes("sessions")) fn(services); }, logger: { error() {} } },
        { ...DEFAULT_SETTINGS, adopted: true, serverMode: "self-hosted", apiUrl: "https://synthetic.invalid", bankId: "reload", contextualEnabled: true, contextualTriggerNewUser: "off", contextualTriggerFirstNonempty: "off", ownedFields: JSON.stringify(["contextualEnabled", "contextualTriggerNewUser", "contextualTriggerFirstNonempty"]), autoSeed: false, retainSessions: false, codeFactEnabled: false });
      return { callbacks, disposers, servicesDisposers };
    };
    const session = { header: { id: "host-reload", cwd: "/synthetic/reload" }, events: [event] }, agent = { session, cwd: session.header.cwd }, signal = new AbortController().signal;
    const first = mount();
    first.callbacks.get("agent/created")!({ agent, source: "startup" });
    await first.callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    const configure = vi.spyOn(ContextualDsh.prototype, "configure").mockRejectedValue(Error("configuration failed"));
    await expect(first.callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter" }))).rejects.toThrow("configuration failed");
    const disposal = first.servicesDisposers[0]();
    expect(disposal).toBeInstanceOf(Promise);
    await expect(disposal).rejects.toThrow("disposal failed");
    configure.mockRestore();
    const next = new ContextualStorage(f.facility, 1000000);
    expect((await next.open("host-reload", 100000)).state.entries[0].text).toBe("Durable question");
    await next.close("host-reload");
    const second = mount();
    second.callbacks.get("agent/created")!({ agent, source: "startup" });
    await second.callbacks.get("agent/pre-step")!({ agent, signal }, async () => ({ kind: "enter", messages: [] }));
    await second.servicesDisposers[0]();
    for (const dispose of [...first.disposers, ...second.disposers]) await dispose();
    await f.backend.close();
  });
});
