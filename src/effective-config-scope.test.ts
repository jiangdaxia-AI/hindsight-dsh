/**
 * The settings page's "configuration in force" card must describe THIS PROCESS's context.
 *
 * Invariant: DESIGN.md "do show the configuration IN FORCE"; `config-contract.ts` "the same
 * `loadConfig` the runtime uses"; README — the SAME page's library card "describes the dsh process's
 * working directory ... With `optInOnly` set, or a `disabled` section for that path/bank, the card is
 * empty". A session in that directory resolves `resolveHostMemory` = loadConfig + deriveBankId +
 * applyBankConfig, so a `banks.<id>`/`paths` section that moves the endpoint, renames the bank or
 * switches memory off is the configuration in force — the status card answered from the global file
 * instead, while the library card on the same page used the resolved context.
 *
 * This drives the REAL host `apply()` and the REAL registered CONFIG_ROUTE handler.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "./fields";

const ROOT = mkdtempSync(join(tmpdir(), "effective-config-scope-"));
const directory = join(ROOT, "repo");
mkdirSync(directory, { recursive: true });
const cfgPath = join(ROOT, "coding-agent.json");
writeFileSync(cfgPath, JSON.stringify({
  serverMode: "self-hosted",
  apiUrl: "http://127.0.0.1:8888",
  bankId: "probe-bank",
  autoSeed: false,
  banks: { "probe-bank": { apiUrl: "http://127.0.0.1:9999", bank: "probe-bank-renamed", disabled: true } },
}, null, 2));
// THE config file this process reads. Set before the module graph (host -> vendor config) loads.
const previousConfig = process.env.HINDSIGHT_CONFIG;
process.env.HINDSIGHT_CONFIG = cfgPath;
process.env.HINDSIGHT_HOST_OVERRIDES = "";
// The variable is process-wide; `CONFIG_PATH` was captured by this file's import, so restoring it
// here cannot affect this test, and a later file in the same worker starts from its own value.
afterAll(() => {
  if (previousConfig === undefined) delete process.env.HINDSIGHT_CONFIG;
  else process.env.HINDSIGHT_CONFIG = previousConfig;
});

it("the config route describes this process's directory", async () => {
  const { apply } = await import("./host");
  const routes: Array<{ path: string; fetch(request: Request): Promise<Response> }> = [];
  const connection = { fetch: { register: (route: never) => { routes.push(route); return () => {}; } } };
  const services: Record<string, unknown> = { settings: {}, credentials: {}, llm: {}, connection };
  const listeners = new Map<string, Set<() => void>>();
  const target = {
    on(event: string, listener: () => void) {
      const set = listeners.get(event) ?? new Set(); set.add(listener); listeners.set(event, set); return () => {};
    },
    inject(deps: string[], callback: (child?: unknown) => void) {
      if (deps.every((dep) => services[dep] !== undefined)) callback(child);
      return () => {};
    },
    effect: (callback: () => (() => void) | void) => callback(),
    get: () => undefined,
    fiber: {},
    logger: { error: () => {} },
  };
  // The child an inject callback receives: the injected services AND the context methods.
  const child = new Proxy(services, {
    get(services, prop, receiver) {
      if (Reflect.has(services, prop)) return Reflect.get(services, prop, receiver);
      return Reflect.get(target, prop, receiver);
    },
  });
  const ctx = new Proxy(target, {
    get(t, prop, receiver) {
      if (typeof prop === "string" && prop in services) throw new Error(`cannot get property "${prop}" without inject`);
      return Reflect.get(t, prop, receiver);
    },
  });
  // The plugin belongs to THIS process, whose directory is the one the card is about.
  const cwd = process.cwd();
  process.chdir(directory);
  try {
    apply(ctx as never, { ...DEFAULT_SETTINGS });
    const config = routes.find((route) => route.path === "/api/hindsight/config");
    expect(config).toBeDefined();
    const body = (await (await config!.fetch(new Request("http://localhost/api/hindsight/config"))).json()) as Record<string, unknown>;
    expect(body.enabled).toBe(false);                     // the section says disabled: true
    expect(body.bankId).toBe("probe-bank-renamed");        // the section's `bank`
    expect(body.apiUrl).toBe("http://127.0.0.1:9999");     // the section's endpoint
  } finally {
    process.chdir(cwd);
  }
});
