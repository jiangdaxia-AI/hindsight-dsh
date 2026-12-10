/**
 * REGRESSION (DSH-TM-15) — the move dialog's "before" side must describe THIS directory's bank.
 *
 * THE CONTRACT. `configViewDeps`'s own comment: a bare `loadConfig` here "answered with the global
 * file, so a `banks.<id>`/`paths` section that moves the endpoint or switches memory off was
 * invisible to the card that claims to show the configuration IN FORCE" — #24 moved the card to
 * `resolveHostMemory` for exactly that. `targetFallback` (the confirmation dialog's before side, in
 * the same deps builder) still called the bare `loadConfig`, so one answer carried a card that
 * resolved a `banks.<derived>.bank` rename and a fallback that denied it: the consent dialog
 * described a different move than the one that would happen.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function stubContext(services: Record<string, unknown> = {}) {
  const ctx = {
    on() {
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
  return { ctx };
}

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tm15-"));
  process.env.HINDSIGHT_LOG_FILE = join(dir, "plugin.log");
  process.env.HINDSIGHT_CONFIG = join(dir, "coding-agent.json");
  process.env.HINDSIGHT_HOST_OVERRIDES = "";
  process.env.HINDSIGHT_SPAWN_CREDENTIALS = join(dir, ".spawn-credentials");
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function configAnswer(): Promise<{ targetFallback?: { bankId?: string; apiUrl?: string } }> {
  const { apply } = await import("./host");
  const { CONFIG_ROUTE } = await import("./config-contract");
  const routes: unknown[] = [];
  const services = {
    connection: {
      fetch: {
        register: (route: unknown) => {
          routes.push(route);
          return () => {};
        },
      },
    },
  };
  const { ctx } = stubContext(services);
  apply(ctx as never, { ownedFields: "[]", bankId: "" });
  const route = routes.find((candidate) => (candidate as { path: string }).path === CONFIG_ROUTE) as
    | { path: string; fetch(request: Request): Promise<Response> }
    | undefined;
  expect(route).toBeTruthy();
  const response = await route!.fetch(new Request(`http://localhost${CONFIG_ROUTE}`, { method: "GET" }));
  return (await response.json()) as never;
}

describe("DSH-TM-15 the confirmation's before side resolves this directory", () => {
  it("sees the bank this directory's banks section renames memory to", async () => {
    const { deriveBankId } = await import("../vendor/coding-agents/src/core/bank");
    const { resolveConfig } = await import("../vendor/coding-agents/src/core/config");
    const { HARNESS } = await import("./harness");
    const { resolveHostMemory } = await import("../vendor/coding-agents/src/core/host-client");
    const derived = deriveBankId(
      resolveConfig({ serverMode: "self-hosted", apiUrl: "http://127.0.0.1:8888" }),
      process.cwd(),
      HARNESS
    );
    writeFileSync(
      process.env.HINDSIGHT_CONFIG as string,
      JSON.stringify({
        serverMode: "self-hosted",
        apiUrl: "http://127.0.0.1:8888",
        banks: { [derived]: { bank: "team::shared" } },
      })
    );
    const answer = await configAnswer();
    // What a session in THIS directory writes:
    expect(resolveHostMemory(HARNESS, process.cwd(), {}).bankId).toBe("team::shared");
    // The dialog's before side must name the same bank.
    expect(answer.targetFallback?.bankId).toBe("team::shared");
  });

  it("control: with no banks section it keeps the file's own (empty) raw bank id", async () => {
    writeFileSync(
      process.env.HINDSIGHT_CONFIG as string,
      JSON.stringify({ serverMode: "self-hosted", apiUrl: "http://127.0.0.1:8888" })
    );
    const answer = await configAnswer();
    expect(answer.targetFallback?.bankId).toBe("");
  });
});
