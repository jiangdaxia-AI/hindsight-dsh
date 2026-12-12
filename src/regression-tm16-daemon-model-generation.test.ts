/**
 * REGRESSION (DSH-TM-16) — a superseded model resolution must not re-pin the daemon.
 *
 * THE CONTRACT. The same file guards every other async refresh with `configGeneration`; the daemon
 * model is what the next spawn persists to the profile, and the page shows the document's pick.
 * `refreshDaemonModelEnv()` is fire-and-forget and writes `process.env` through
 * `installDaemonLlmEnv`. Two runs overlap whenever a settings write arrives while an earlier one
 * awaits `credentials.resolve`; with no generation guard the OLDER revision, resolving LAST,
 * overwrote the newer pick — the daemon was started/pinned on the retired model and provider while
 * page and status claimed the new one.
 *
 * Determinism: both credential reads are held on promises the test resolves in a chosen order. No
 * sleeps, no wall-clock assumptions.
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

const flush = async (): Promise<void> => {
  for (let i = 0; i < 60; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tm16-"));
  process.env.HINDSIGHT_LOG_FILE = join(dir, "plugin.log");
  process.env.HINDSIGHT_CONFIG = join(dir, "coding-agent.json");
  process.env.HINDSIGHT_HOST_OVERRIDES = "";
  process.env.HINDSIGHT_SPAWN_CREDENTIALS = join(dir, ".spawn-credentials");
  delete process.env.HINDSIGHT_API_LLM_PROVIDER;
  delete process.env.HINDSIGHT_API_LLM_MODEL;
  delete process.env.HINDSIGHT_API_LLM_API_KEY;
  delete process.env.HINDSIGHT_API_LLM_BASE_URL;
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("DSH-TM-16 the daemon model follows the newest settings revision", () => {
  it("does not let a superseded credential read land last and re-pin the retired model", async () => {
    const gates: Record<string, (value: string) => void> = {};
    const credentials = {
      resolve: (ref: string) =>
        new Promise<{ value?: string }>((resolve) => {
          gates[ref] = (value: string) => resolve({ value });
        }),
    };
    const llm = { listProviders: () => [{ id: "old-route" }, { id: "new-route" }] };
    const describeDoc = () => [
      {
        ns: "model",
        value: {
          provider: "old-route",
          model: "retired-model",
          providers: { "old-route": { models: ["retired-model"], apiKeyEnv: "OLD_KEY" } },
        },
      },
      {
        ns: "model.alt",
        value: {
          provider: "new-route",
          model: "current-model",
          providers: { "new-route": { models: ["current-model"], apiKeyEnv: "NEW_KEY" } },
        },
      },
    ];
    const { apply } = await import("./host");
    const { ctx, emit } = stubContext({
      settings: { describe: describeDoc, mutate: async () => true, update: async () => {}, configure: () => {} },
      credentials,
      llm,
    });
    let choice = "old-route::retired-model";
    const config = {
      get enabled() {
        return true;
      },
      get serverMode() {
        return "daemon";
      },
      get llmChoice() {
        return choice;
      },
    };
    apply(ctx as never, config);
    await flush();
    // The page picks the newer model while the older revision's credential read is still pending.
    choice = "new-route::current-model";
    emit();
    await flush();
    // Deterministic completion order: the NEWER revision first, the superseded one last.
    gates.NEW_KEY?.("new-key");
    await flush();
    gates.OLD_KEY?.("old-key");
    await flush();
    expect(process.env.HINDSIGHT_API_LLM_MODEL).toBeUndefined();
    expect(process.env.HINDSIGHT_API_LLM_API_KEY).toBeUndefined();
    const { startDaemonDetached } = await import("../vendor/coding-agents/src/core/daemon");
    const { resolveConfig } = await import("../vendor/coding-agents/src/core/config");
    let childEnv: NodeJS.ProcessEnv = {};
    startDaemonDetached(resolveConfig({ serverMode: "daemon" }), "dsh", ((_cmd: unknown, _args: unknown, opts: { env: NodeJS.ProcessEnv }) => {
      childEnv = opts.env; return { on() {}, unref() {} };
    }) as never);
    expect(childEnv.HINDSIGHT_API_LLM_MODEL).toBe("current-model");
    expect(childEnv.HINDSIGHT_API_LLM_API_KEY).toBe("new-key");
    emit("dispose");
  });

  it("control: a single refresh installs its own pick", async () => {
    const credentials = { resolve: async (ref: string) => ({ value: ref === "SOLO_KEY" ? "solo-key" : undefined }) };
    const llm = { listProviders: () => [{ id: "solo-route" }] };
    const describeDoc = () => [
      {
        ns: "model",
        value: {
          provider: "solo-route",
          model: "solo-model",
          providers: { "solo-route": { models: ["solo-model"], apiKeyEnv: "SOLO_KEY" } },
        },
      },
    ];
    delete process.env.HINDSIGHT_API_LLM_MODEL;
    const { apply } = await import("./host");
    const { ctx, emit } = stubContext({
      settings: { describe: describeDoc, mutate: async () => true, update: async () => {}, configure: () => {} },
      credentials,
      llm,
    });
    apply(ctx as never, { enabled: true, serverMode: "daemon", llmChoice: "solo-route::solo-model" });
    await flush();
    expect(process.env.HINDSIGHT_API_LLM_MODEL).toBeUndefined();
    const { startDaemonDetached } = await import("../vendor/coding-agents/src/core/daemon");
    const { resolveConfig } = await import("../vendor/coding-agents/src/core/config");
    let childEnv: NodeJS.ProcessEnv = {};
    startDaemonDetached(resolveConfig({ serverMode: "daemon" }), "dsh", ((_cmd: unknown, _args: unknown, opts: { env: NodeJS.ProcessEnv }) => {
      childEnv = opts.env; return { on() {}, unref() {} };
    }) as never);
    expect(childEnv.HINDSIGHT_API_LLM_MODEL).toBe("solo-model");
    expect(childEnv.HINDSIGHT_API_LLM_API_KEY).toBe("solo-key");
    emit("dispose");
  });
});
