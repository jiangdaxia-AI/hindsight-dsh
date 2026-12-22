/**
 * REGRESSION (F2 host portion) — a rejected host `owner.tail` must not poison later resolves or
 * skip healthy neighbours.
 *
 * THE CONTRACT. `production.resolve` owns one adapter per session and serializes configure calls on
 * `owner.tail`. The error of a failed configure belongs to the caller of THAT resolve; the
 * serialized chain for the next resolve must continue, without replacing the adapter, and queued
 * work must still run in call order. `suspendContextual` must process every adapter even when one
 * rejects, report errors only after the sweep, and disposal must wait for queued work while still
 * closing healthy siblings.
 *
 * Driven through the real host hooks with fake services and a fake storage domain: no network, no
 * real HOME/config/log/credential paths.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextualDsh } from "./contextual-dsh";

const ROOT = mkdtempSync(join(tmpdir(), "contextual-host-tail-"));
const REPO = join(ROOT, "repo");
mkdirSync(REPO, { recursive: true });
const originalCwd = process.cwd();

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
for (const key of Object.keys(process.env)) if (key.startsWith("HINDSIGHT_")) setEnv(key, undefined);
setEnv("HOME", ROOT);
setEnv("USERPROFILE", ROOT);
setEnv("HINDSIGHT_CONFIG", join(ROOT, "coding-agent.json"));
setEnv("HINDSIGHT_LOG_FILE", join(ROOT, "plugin.log"));
setEnv("HINDSIGHT_SPAWN_CREDENTIALS", join(ROOT, ".spawn-credentials"));
setEnv("HINDSIGHT_HOST_OVERRIDES", "");
setEnv("HINDSIGHT_LOG_LEVEL", "error");
process.chdir(REPO);

let applyHost: typeof import("./host").apply;
let ContextualDshClass: typeof import("./contextual-dsh").ContextualDsh;
let HindsightClientClass: typeof import("../vendor/coding-agents/src/core/hindsight").HindsightClient;
let DEFAULT_SETTINGS: typeof import("./fields").DEFAULT_SETTINGS;

beforeAll(async () => {
  ({ apply: applyHost } = await import("./host"));
  ({ ContextualDsh: ContextualDshClass } = await import("./contextual-dsh"));
  ({ HindsightClient: HindsightClientClass } = await import("../vendor/coding-agents/src/core/hindsight"));
  ({ DEFAULT_SETTINGS } = await import("./fields"));
});

afterAll(() => {
  process.chdir(originalCwd);
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  vi.spyOn(HindsightClientClass.prototype, "hasDocuments").mockResolvedValue(true);
  vi.spyOn(HindsightClientClass.prototype, "listPages").mockResolvedValue([]);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network prohibited"));
});

type Mounted = {
  callbacks: Map<string, Function>;
  listeners: Map<string, Set<Function>>;
  disposers: Array<() => unknown>;
  serviceDisposers: Array<() => unknown>;
  emit(event: string, ...args: unknown[]): void;
};
const mountedHosts: Mounted[] = [];

function mountHost(): Mounted {
  const callbacks = new Map<string, Function>();
  const listeners = new Map<string, Set<Function>>();
  const disposers: Array<() => unknown> = [];
  const serviceDisposers: Array<() => unknown> = [];
  const rows = new Map<string, Map<string, unknown>>();
  const services = {
    sessions: { flush: async () => true },
    sessionPersistence: { open: async () => ({ read: async () => ({ events: [] }), close: async () => {} }) },
    storageDomain: {
      open: async (spec: { name: string }) => {
        const table = rows.get(spec.name) ?? new Map<string, unknown>();
        rows.set(spec.name, table);
        return {
          table: () => ({ entries: () => table.entries(), put: async (k: string, v: unknown) => { table.set(k, structuredClone(v)); } }),
          close: async () => {},
        };
      },
    },
    tools: { get() {}, register() {} },
    effect(fn: () => () => unknown) { serviceDisposers.push(fn()); },

  };
  const settings = {
    ...DEFAULT_SETTINGS,
    adopted: true,
    serverMode: "self-hosted" as const,
    apiUrl: "https://synthetic.invalid",
    bankId: "host-tail",
    contextualEnabled: true,
    autoSeed: false,
    retainSessions: false,
    codeFactEnabled: false,
    ownedFields: JSON.stringify([
      "contextualEnabled",
      "contextualTriggerNewUser", "contextualTriggerNewAssistant", "contextualTriggerToolTitle",
      "contextualTriggerFirstNonempty", "contextualTriggerWindowRenewal", "contextualTriggerNewEntries",
      "contextualTriggerStepEnd", "contextualTriggerTurnEnd",
    ]),
  };
  const ctx = {
    on(event: string, fn: Function) {
      callbacks.set(event, fn);
      const set = listeners.get(event) ?? new Set<Function>();
      set.add(fn);
      listeners.set(event, set);
      return () => { set.delete(fn); };
    },
    inject(deps: string[], fn: (child?: unknown) => void) {
      if (deps.includes("sessions")) fn(services);
      return () => {};
    },
    effect(fn: () => (() => unknown) | void) {
      const result = fn();
      if (typeof result === "function") disposers.push(result as () => unknown);
    },
    get() { return undefined; },
    fiber: {},
    logger: { error() {} },
  };
  applyHost(ctx as never, settings);
  const mounted: Mounted = {
    callbacks, listeners, disposers, serviceDisposers,
    emit(event, ...args) { for (const fn of listeners.get(event) ?? []) fn(...args); },
  };
  mountedHosts.push(mounted);
  return mounted;
}

async function disposeHost(mounted: Mounted) {
  for (const dispose of mounted.serviceDisposers.splice(0)) {
    try { await dispose(); } catch { /* failures are asserted where they matter */ }
  }
  for (const dispose of mounted.disposers.splice(0).reverse()) {
    try { await dispose(); } catch { /* failures are asserted where they matter */ }
  }
  mounted.emit("dispose");
}

afterEach(async () => {
  for (const mounted of mountedHosts.splice(0)) await disposeHost(mounted);
  vi.restoreAllMocks();
});

function agentFor(id: string) {
  const session = { header: { id, cwd: `/synthetic/${id}` }, events: [] as Array<{ seq?: number; type?: string; data?: unknown }> };
  return { agent: { session, cwd: session.header.cwd }, session, signal: new AbortController().signal };
}

async function flush(times = 40) {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

describe("host contextual resolve tail", () => {
  it("delivers a rejected configure to its caller, then runs queued work and the next configure once without replacing the adapter", async () => {
    const mounted = mountHost();
    const { agent, signal } = agentFor("host-tail-recover");
    const originalConfigure = ContextualDshClass.prototype.configure;
    const configureInstances: ContextualDsh[] = [];
    const events: string[] = [];
    let rejectFirst!: (error: Error) => void;
    let firstStarted!: () => void;
    const firstStartedP = new Promise<void>(resolve => { firstStarted = resolve; });
    vi.spyOn(ContextualDshClass.prototype, "configure").mockImplementation(function (
      this: ContextualDsh,
      config: Parameters<ContextualDsh["configure"]>[0],
      transport?: Parameters<ContextualDsh["configure"]>[1],
    ) {
      configureInstances.push(this);
      const attempt = configureInstances.length;
      events.push(`configure:${attempt}`);
      if (attempt === 1) {
        firstStarted();
        return new Promise<void>((_, reject) => { rejectFirst = reject; });
      }
      return originalConfigure.call(this, config, transport);
    });
    const originalSuspend = ContextualDshClass.prototype.suspend;
    vi.spyOn(ContextualDshClass.prototype, "suspend").mockImplementation(function (this: ContextualDsh, value: boolean) {
      events.push(`suspend:${value}`);
      return originalSuspend.call(this, value);
    });

    const next = async () => ({ kind: "enter", messages: [] });
    const preStep = mounted.callbacks.get("agent/pre-step")!;
    const first = preStep({ agent, signal }, next);
    await firstStartedP;
    // A configuration refresh queues suspend(true) on the same owner tail while configure #1 is pending.
    mounted.emit("loader/volatile-update");
    // The second hook call is already queued behind the first while it is still in flight.
    const second = preStep({ agent, signal }, next);
    rejectFirst(new Error("configure rejected"));

    await expect(first).rejects.toThrow("configure rejected");
    await expect(second).resolves.toEqual(expect.objectContaining({ kind: "enter" }));
    expect(configureInstances).toHaveLength(2);
    expect(configureInstances[1]).toBe(configureInstances[0]);
    expect(events).toEqual(["configure:1", "suspend:true", "configure:2", "suspend:false"]);

    const disposer = mounted.serviceDisposers.splice(0)[0]!;
    await expect(Promise.resolve(disposer())).resolves.toBeUndefined();
  });

  it("suspends healthy siblings and waits for queued work during disposal when one owner's suspend rejects", async () => {
    const mounted = mountHost();
    const a = agentFor("host-tail-a");
    const b = agentFor("host-tail-b");
    const originalConfigure = ContextualDshClass.prototype.configure;
    const instances: ContextualDsh[] = [];
    vi.spyOn(ContextualDshClass.prototype, "configure").mockImplementation(function (
      this: ContextualDsh,
      config: Parameters<ContextualDsh["configure"]>[0],
      transport?: Parameters<ContextualDsh["configure"]>[1],
    ) {
      instances.push(this);
      return originalConfigure.call(this, config, transport);
    });
    const originalSuspend = ContextualDshClass.prototype.suspend;
    let rejectA!: (error: Error) => void;
    const aSuspendGate = new Promise<void>((_, reject) => { rejectA = reject; });
    const suspendedTrue: ContextualDsh[] = [];
    vi.spyOn(ContextualDshClass.prototype, "suspend").mockImplementation(function (this: ContextualDsh, value: boolean) {
      if (!value) return originalSuspend.call(this, value);
      suspendedTrue.push(this);
      if (this === instances[0]) return aSuspendGate;
      return originalSuspend.call(this, value);
    });
    const originalCloseAll = ContextualDshClass.prototype.closeAll;
    const closed: ContextualDsh[] = [];
    vi.spyOn(ContextualDshClass.prototype, "closeAll").mockImplementation(function (this: ContextualDsh) {
      closed.push(this);
      return originalCloseAll.call(this);
    });

    const next = async () => ({ kind: "enter", messages: [] });
    const preStep = mounted.callbacks.get("agent/pre-step")!;
    await preStep({ agent: a.agent, signal: a.signal }, next);
    await preStep({ agent: b.agent, signal: b.signal }, next);
    expect(instances).toHaveLength(2);

    let disposal: Promise<unknown> | undefined;
    try {
      mounted.emit("loader/volatile-update");
      await flush();
      // The healthy sibling is suspended even though the first owner's suspend is still pending.
      expect(suspendedTrue).toEqual([instances[0], instances[1]]);

      const disposer = mounted.serviceDisposers.splice(0)[0]!;
      const disposalPromise = Promise.resolve(disposer());
      disposal = disposalPromise;
      let settled = false;
      void disposalPromise.then(() => { settled = true; }, () => { settled = true; });
      await flush();
      // Teardown waits for the in-flight suspend work.
      expect(settled).toBe(false);

      rejectA(new Error("suspend rejected"));
      await expect(disposalPromise).rejects.toThrow("disposal failed");
      expect(closed).toHaveLength(2);
      expect(closed).toEqual(expect.arrayContaining([instances[0], instances[1]]));
    } finally {
      rejectA(new Error("suspend rejected"));
      if (disposal) await disposal.catch(() => {});
    }
  });
});
