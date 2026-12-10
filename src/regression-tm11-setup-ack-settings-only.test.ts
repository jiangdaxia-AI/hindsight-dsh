/**
 * REGRESSION (DSH-TM-11) — a setup click is acknowledged wherever the settings service exists.
 *
 * THE CONTRACT. `host.ts`: "clearing the request IS the acknowledgement", and a request needs no
 * model facts — the boot reconcile injects `settings` ALONE for exactly that reason. But the
 * runtime acknowledgement used `settingsService`, which was only assigned inside
 * `ctx.inject(["settings","credentials","llm"])`. A composition with settings and no model service —
 * precisely the state one-click setup exists to fix — consumed the nonce into `lastRequest`, never
 * cleared it and never published a status: the button looked dead, and a later restart adopted the
 * stale nonce as already seen.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function stubContext(services: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<() => void>>();
  const ctx = {
    on(event: string, listener: () => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => {};
    },
    inject(deps: string[], callback: (child?: unknown) => void) {
      if (deps.every((dep) => services[dep] !== undefined)) callback({ ...ctx, ...services });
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
  return { ctx, emit: (event = "loader/volatile-update") => [...(listeners.get(event) ?? [])].forEach((l) => l()) };
}

const settingsOver = (log: { mutations: unknown[]; updates: unknown[] }) => ({
  configure: () => {},
  describe: () => [],
  update: async (_ns: string, patch: unknown) => {
    log.updates.push(patch);
  },
  mutate: async (_ns: string, ops: unknown) => {
    log.mutations.push(ops);
  },
});

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tm11-"));
  process.env.HINDSIGHT_LOG_FILE = join(dir, "plugin.log");
  process.env.HINDSIGHT_CONFIG = join(dir, "coding-agent.json");
  process.env.HINDSIGHT_HOST_OVERRIDES = "";
  process.env.HINDSIGHT_SPAWN_CREDENTIALS = join(dir, ".spawn-credentials");
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const mentions = (values: unknown[], key: string): boolean => values.some((value) => JSON.stringify(value).includes(key));

describe("DSH-TM-11 a setup request is acknowledged with settings alone", () => {
  it("clears the nonce (or publishes a status) on a settings-only composition", async () => {
    const { apply } = await import("./host");
    const log = { mutations: [] as unknown[], updates: [] as unknown[] };
    let request = "";
    const { ctx, emit } = stubContext({ settings: settingsOver(log) });
    apply(ctx as never, {
      get setupRequest() {
        return request;
      },
      enabled: true,
    });
    request = "nonce-regression";
    emit();
    await flush();
    expect(mentions(log.mutations, "setupRequest") || mentions(log.updates, "setupStatus")).toBe(true);
  });

  it("does not act on the nonce it adopted at bind", async () => {
    const { apply } = await import("./host");
    const log = { mutations: [] as unknown[], updates: [] as unknown[] };
    const { ctx, emit } = stubContext({ settings: settingsOver(log) });
    apply(ctx as never, { setupRequest: "already-seen", enabled: true });
    emit();
    await flush();
    // The boot acknowledgement of an adopted request is allowed, but it must not START a run; the
    // status must never claim progress for a request this process did not receive.
    expect(mentions(log.updates, '"phase":"running"')).toBe(false);
  });

  it("control: with the model services present the same acknowledgement happens", async () => {
    const { apply } = await import("./host");
    const log = { mutations: [] as unknown[], updates: [] as unknown[] };
    let request = "";
    const { ctx, emit } = stubContext({
      settings: settingsOver(log),
      credentials: { resolve: async () => undefined },
      llm: { listProviders: () => [] },
    });
    apply(ctx as never, {
      get setupRequest() {
        return request;
      },
      enabled: true,
    });
    request = "nonce-trio";
    emit();
    await flush();
    expect(mentions(log.mutations, "setupRequest")).toBe(true);
  });
});
