/**
 * REGRESSION (setup request acknowledgement) - a request this host never acts on must still be
 * acknowledged, and a run that died must stop claiming to be in progress.
 *
 * THE CONTRACT. The setup nonce "rides the settings document because the request and its answer
 * ARE configuration ... The host clears it once the run is accepted" (src/fields.ts); src/host.ts
 * repeats it: "Clearing the request IS the acknowledgement, and it keeps a nonce out of the saved
 * profile." Not re-running a request that was already in the document when the plugin loaded is
 * deliberate and stays (host.test.ts pins it).
 *
 * THE BUG. `apply` adopted the document's nonce into `lastRequest` and then did nothing with it:
 * no run (correct) and no clear (wrong), so the nonce survived in the saved profile forever. The
 * dead process's `setupStatus` still said `phase: "running"`, and nothing rewrote it, so the page
 * showed a setup that was not happening. A click that arrived during a long run was similarly
 * swallowed: `acceptRequest` returned without clearing, leaving the nonce behind.
 */
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type DshSettings } from "./fields";
import { parseSetupStatus, serializeSetupStatus } from "./setup-types";
import { apply } from "./host";

// The host half records the credential its children carry in ~/.hindsight/.spawn-credentials at
// bind. Point that path into scratch so this test cannot touch a user's install.
process.env.HINDSIGHT_SPAWN_CREDENTIALS = join(tmpdir(), `dsh-ack-test-spawn-${process.pid}.json`);

type Op = { op: string; path: string[]; value?: unknown };

/** A host context that records what the plugin bound, without a Cordis runtime behind it. */
function stubContext(services: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<() => void>>();
  const ctx = {
    on(event: string, listener: () => void) {
      const forEvent = listeners.get(event) ?? new Set();
      forEvent.add(listener);
      listeners.set(event, forEvent);
      return () => {};
    },
    inject(deps: string[], callback: (child?: unknown) => void) {
      if (deps.every((dep) => services[dep] !== undefined)) callback(ctx);
      return () => {};
    },
    effect(callback: () => (() => void) | void) {
      return callback();
    },
    get(name: string) {
      return services[name];
    },
    fiber: {},
    logger: { error: () => {} },
  };
  return { ctx, emit: (event = "loader/volatile-update") => [...(listeners.get(event) ?? [])].forEach((fn) => fn()) };
}

/** A Settings service stand-in that records every write the plugin issues. */
function stubSettings() {
  const updates: Array<Record<string, unknown>> = [];
  const mutations: Op[][] = [];
  return {
    updates,
    mutations,
    service: {
      configure: () => {},
      // No dsh models: the setup run itself cannot reach a daemon from this test.
      describe: () => [] as Array<{ ns: string; value?: unknown }>,
      update: async (_ns: string, patch: Record<string, unknown>) => {
        updates.push(patch);
      },
      mutate: async (_ns: string, ops: Op[]) => {
        mutations.push(ops);
      },
    },
  };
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

/** Let the plugin's serialized settings writer drain (it runs on a module-load interval). */
async function settle(until: () => boolean = () => false): Promise<void> {
  for (let i = 0; i < 14; i++) {
    if (until()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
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
});

/** One write batch: does it unset the request field? */
const unsetRequestIn = (ops: Op[]) => ops.some((op) => op.op === "unset" && op.path[0] === "setupRequest");
const unsetRequest = (mutations: Op[][]) => mutations.some(unsetRequestIn);

describe("a setup request the host will not run is still acknowledged", () => {
  it("clears the nonce left by a process that died, and stops claiming its run is in progress", async () => {
    const { mutations, updates, service } = stubSettings();
    const { ctx } = stubContext({ settings: service });
    apply(ctx as never, volatileConfig({ setupRequest: "stale-nonce-1", setupStatus: RUNNING }));

    await settle(
      () =>
        unsetRequest(mutations) &&
        (updates.length > 0 || mutations.some((ops) => ops.some((op) => op.op === "unset" && op.path[0] === "setupStatus"))),
    );

    // 1. The nonce must not survive in the saved profile as if it were a preference.
    expect(unsetRequest(mutations)).toBe(true);

    // 2. The dead process's "running" must become a terminal state, so the page stops claiming it.
    const written = updates
      .map((patch) => parseSetupStatus(patch.setupStatus))
      .filter((status) => status !== undefined)
      .map((status) => status!.phase);
    const statusCleared = mutations.some((ops) => ops.some((op) => op.op === "unset" && op.path[0] === "setupStatus"));
    expect(statusCleared || written.some((phase) => phase !== "running")).toBe(true);
  });

  it("acknowledges a click that arrives while a run is already in flight", async () => {
    const { mutations, service } = stubSettings();
    // The live host has all three services; the acknowledgement path needs `settings` to be one of
    // them. (The boot-reconcile test above deliberately omits the other two.)
    const { ctx, emit } = stubContext({ settings: service, credentials: {}, llm: {} });
    const config = volatileConfig();
    apply(ctx as never, config);
    const request = config.setupRequest as unknown as { [key: symbol]: (next: string) => void };
    const write = Symbol.for("cosmokit.volatile.write");
    request[write]("click-1");
    emit();
    // A second click before the first run's acknowledgement has drained: the run is still "busy".
    request[write]("click-2");
    emit();
    await settle(() => mutations.filter(unsetRequestIn).length >= 2);
    // Each click is acknowledged; neither starts a second run (the request field is cleared).
    expect(mutations.filter(unsetRequestIn).length).toBeGreaterThanOrEqual(2);
  });

  // CONTROL: a normal boot writes nothing into the settings document.
  it("stays silent on a boot with no request and no status", async () => {
    const { mutations, updates, service } = stubSettings();
    const { ctx, emit } = stubContext({ settings: service });
    apply(ctx as never, volatileConfig());
    emit();
    await settle();
    expect(mutations).toEqual([]);
    expect(updates).toEqual([]);
  });

  // CONTROL: a completed run's status is evidence, not a leak - it must be left exactly as it is.
  it("does not rewrite the status of a run that already finished", async () => {
    const done = serializeSetupStatus({
      at: Date.now() - 60_000,
      phase: "ok",
      code: "ok",
      steps: [{ id: "uv", ok: true }],
      service: { url: "http://127.0.0.1:9077" },
    });
    const { mutations, updates, service } = stubSettings();
    const { ctx } = stubContext({ settings: service });
    apply(ctx as never, volatileConfig({ setupStatus: done }));
    await settle();
    const rewroteStatus =
      updates.some((patch) => typeof patch.setupStatus === "string") ||
      mutations.some((ops) => ops.some((op) => op.path[0] === "setupStatus"));
    expect(rewroteStatus).toBe(false);
  });
});
