/**
 * REGRESSION (settings writes inside an HMR transaction) - a write issued while dsh's hot-reload
 * transaction is running must still land.
 *
 * THE CONTRACT. `src/host.ts` says every settings write goes through `settleSettingsWrite`, because
 * `configEditor.edit` serializes itself under dsh-hmr's exclusive transaction (`runExclusive`), and
 * that transaction is an `AsyncLocalStorage` store: a write attempted while it is open is rejected
 * on the spot with "HMR transactions cannot be nested".
 *
 * THE BUG THE FIRST ESCAPE MISSED. The escape was a `setInterval` created at module load, on the
 * theory that "the plugin is imported outside any transaction". That holds at boot and fails on
 * every HMR reload: the reload imports the plugin module INSIDE `runExclusive`, so the interval —
 * and every callback it later delivers — inherits the store permanently. The live log showed the
 * cost: 180 "settings write never landed" lines, 155 of them `publish modelChoices`, i.e. a model
 * picked on the settings page could fail to persist.
 *
 * WHAT MAKES THIS TEST MEANINGFUL. Async-resource context is captured when the resource is
 * CREATED, so no primitive created inside the transaction can escape it: `setTimeout`,
 * `setImmediate`, `queueMicrotask`, `process.nextTick`, a `then()` on an outside promise and an
 * `fs` callback all still read the store (checked directly against `node:async_hooks`). A
 * `MessagePort` created BEFORE the transaction delivers its messages with an empty store no matter
 * which context posts to it — and because it is cached on `globalThis`, a reloaded module instance
 * reuses that clean port instead of building a poisoned one.
 *
 * The test therefore models a RELOAD: it drops the module registry, then imports the plugin again
 * from inside a transaction, which is exactly the sequence that used to fail.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type DshSettings } from "./fields";
import { serializeSetupStatus } from "./setup-types";

// The host half records the credential its children carry at bind; point it into scratch.
process.env.HINDSIGHT_SPAWN_CREDENTIALS = join(tmpdir(), `dsh-hmr-test-spawn-${process.pid}.json`);

type Op = { op: string; path: string[]; value?: unknown };

/** dsh-hmr's `executing`: the exclusive-transaction store `runExclusive` sets. */
const hmr = new AsyncLocalStorage<true>();

/** A Settings service that refuses a write issued inside the transaction, exactly as dsh does. */
function guardedSettings() {
  const updates: Array<Record<string, unknown>> = [];
  const mutations: Op[][] = [];
  const guard = (): void => {
    if (hmr.getStore()) throw new Error("HMR transactions cannot be nested");
  };
  return {
    updates,
    mutations,
    service: {
      configure: () => {},
      describe: () => [] as Array<{ ns: string; value?: unknown }>,
      update: async (_ns: string, patch: Record<string, unknown>) => {
        guard();
        updates.push(patch);
      },
      mutate: async (_ns: string, ops: Op[]) => {
        guard();
        mutations.push(ops);
      },
    },
  };
}

/**
 * A host context whose `inject` callbacks run inside the transaction, as the Loader's do.
 *
 * `inTransaction: false` models the ordinary START of the process, where the Loader resolves the
 * plugin with no transaction open. That load is the one that owns a clean drainer port.
 */
function stubContext(services: Record<string, unknown>, inTransaction = true) {
  const ctx = {
    on: () => () => {},
    inject(deps: string[], callback: (child?: unknown) => void) {
      if (!deps.every((dep) => services[dep] !== undefined)) return () => {};
      if (inTransaction) hmr.run(true, () => callback(ctx));
      else callback(ctx);
      return () => {};
    },
    effect: (callback: () => (() => void) | void) => callback(),
    get: (name: string) => services[name],
    fiber: {},
    logger: { error: () => {} },
  };
  return ctx;
}

/** A config field as the Loader hands a `.volatile()` field to `apply`: a live reference. */
function ref<T>(initial: T) {
  let current = initial;
  return {
    get: () => current,
    [Symbol.for("cosmokit.volatile.write")]: (next: T) => {
      current = next;
    },
  };
}

function volatileConfig(overrides: Partial<DshSettings> = {}) {
  const values: DshSettings = { ...DEFAULT_SETTINGS, ...overrides };
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, ref(value)])) as Record<
    keyof DshSettings,
    { get(): unknown; [key: symbol]: (next: unknown) => void }
  >;
}

const RUNNING = serializeSetupStatus({
  at: Date.now() - 60_000,
  phase: "running",
  step: "uv",
  steps: [],
});

const savedHostOverrides = process.env.HINDSIGHT_HOST_OVERRIDES;
beforeEach(() => {
  delete process.env.HINDSIGHT_HOST_OVERRIDES;
});
afterEach(() => {
  if (savedHostOverrides === undefined) delete process.env.HINDSIGHT_HOST_OVERRIDES;
  else process.env.HINDSIGHT_HOST_OVERRIDES = savedHostOverrides;
  vi.resetModules();
});

/** Poll until `until()` holds, on the real event loop the drainer uses. */
async function settle(until: () => boolean): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if (until()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("a settings write issued inside an HMR transaction", () => {
  it("boots and writes with no transaction open", async () => {
    // Production boot: the plugin is loaded by a normal start, outside any transaction. This load
    // owns the drainer's port, and it is the one every later reload will post to.
    const { apply } = await import("./host");
    const { updates, service } = guardedSettings();
    apply(
      stubContext({ settings: service }, false) as never,
      volatileConfig({ setupStatus: RUNNING }) as never
    );
    await settle(() => updates.length > 0);
    expect(updates.length).toBeGreaterThan(0);
  });

  it("lands even when the reload loaded the plugin module inside the transaction", async () => {
    // THE REGRESSION. A reload imports the module from inside `runExclusive`, so a drainer built by
    // THIS load inherits the store and every retry off it is refused. The port cached by the boot
    // load above is clean, and the reloaded instance must reuse it.
    vi.resetModules();
    const { apply } = await hmr.run(true, () => import("./host"));

    const { updates, service } = guardedSettings();
    const ctx = stubContext({ settings: service });
    await hmr.run(true, async () => {
      apply(ctx as never, volatileConfig({ setupStatus: RUNNING }) as never);
    });

    await settle(() => updates.length > 0);
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.some((patch) => JSON.stringify(patch).includes("interrupted"))).toBe(true);
  });

  it("lands for an event handler that fires while the transaction is open", async () => {
    // `loader/volatile-update` fires from inside the transaction; its write must not be lost. A
    // stale nonce exercises the OTHER write verb (`mutate`, the unset), so both paths are covered.
    const { apply } = await import("./host");
    const { mutations, service } = guardedSettings();
    apply(
      stubContext({ settings: service }) as never,
      volatileConfig({ setupStatus: RUNNING, setupRequest: "stale-nonce" }) as never
    );
    await settle(() => mutations.length > 0);
    expect(mutations.length).toBeGreaterThan(0);
    expect(mutations.flat().some((op) => op.op === "unset" && op.path[0] === "setupRequest")).toBe(true);
  });

  it("lands when the first write of the process happens inside a transaction", async () => {
    // THE LAZY-PORT REGRESSION. The drainer used to be created by the first `settleSettingsWrite`.
    // A boot load that wrote nothing (no model-list change, no setup request) left the port to be
    // built by the first write, and that write can arrive from inside an HMR transaction — a
    // settings document update or a volatile update. The port then inherited the store and, being
    // cached on globalThis, poisoned every later write in the process: setup progress, the
    // setupRequest acknowledgement, modelChoices. Creating the port when the module is loaded
    // (outside the transaction) is the fix; this test imports at boot and writes only inside a
    // transaction.
    vi.resetModules();
    delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for("hindsight-dsh.settings-write-drainer")];

    const { apply } = await import("./host");
    const { updates, service } = guardedSettings();
    const ctx = stubContext({ settings: service });
    await hmr.run(true, async () => {
      apply(ctx as never, volatileConfig({ setupStatus: RUNNING }) as never);
    });

    await settle(() => updates.length > 0);
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.some((patch) => JSON.stringify(patch).includes("interrupted"))).toBe(true);
  });
});
