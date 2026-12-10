/**
 * REGRESSION (the bind line names this DIRECTORY's target) — a follow-up to #49.
 *
 * THE CONTRACT. `host.ts` says the bind line must be "the same answer `doctor` and the effective
 * card give", and the config route beside it spells out what that answer is: `resolveHostMemory`
 * = `loadConfig` + `deriveBankId` + `applyBankConfig`. #24 and #54 moved the other surfaces onto
 * that resolver for exactly this reason.
 *
 * THE DEFECT THIS PINS. #49 printed a bare `loadConfig`, so a `banks.<id>` section that renames the
 * bank, moves the endpoint or switches memory off for this directory stayed invisible: the line
 * reported the global file while memory in that directory talked somewhere else — the very
 * contradiction the line was added to remove.
 *
 * It drives the REAL `apply()` and reads the REAL log file, so reverting to a bare `loadConfig`
 * fails here: the line would report `:8888` / `probe-bank` instead of the section's values.
 *
 * Nothing from `core/config` is imported at module scope: that module captures `CONFIG_PATH` from
 * the environment as it evaluates, so a static import would freeze the real user path before the
 * assignments below (the same trap `effective-config-scope.test.ts` documents).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type DshSettings } from "./fields";

const ROOT = mkdtempSync(join(tmpdir(), "bind-line-scope-"));
const directory = join(ROOT, "repo");
mkdirSync(directory, { recursive: true });
const cfgPath = join(ROOT, "coding-agent.json");
const logPath = join(ROOT, "plugin.log");
writeFileSync(
  cfgPath,
  JSON.stringify({
    serverMode: "self-hosted",
    apiUrl: "http://127.0.0.1:8888",
    bankId: "probe-bank",
    token: "",
    banks: { "probe-bank": { apiUrl: "http://127.0.0.1:9999", bank: "probe-bank-renamed" } },
  })
);

const OVERRIDES = "HINDSIGHT_HOST_OVERRIDES";
const saved: Record<string, string | undefined> = {
  HINDSIGHT_CONFIG: process.env.HINDSIGHT_CONFIG,
  HINDSIGHT_LOG_FILE: process.env.HINDSIGHT_LOG_FILE,
  [OVERRIDES]: process.env[OVERRIDES],
  HINDSIGHT_SPAWN_CREDENTIALS: process.env.HINDSIGHT_SPAWN_CREDENTIALS,
};
process.env.HINDSIGHT_CONFIG = cfgPath;
process.env.HINDSIGHT_LOG_FILE = logPath;
process.env[OVERRIDES] = "";
process.env.HINDSIGHT_SPAWN_CREDENTIALS = join(ROOT, "spawn-credentials.json");
const cwd = process.cwd();
process.chdir(directory);

afterAll(() => {
  process.chdir(cwd);
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(ROOT, { recursive: true, force: true });
});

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

/** A host context that records nothing the line cares about, and resolves no services. */
function stubContext() {
  const ctx = {
    on: () => () => {},
    inject: () => () => {},
    effect: (callback: () => (() => void) | void) => callback(),
    get: () => undefined,
    fiber: {},
    logger: { error: () => {} },
  };
  return ctx;
}

describe("the bind line reports this directory's bank section", () => {
  it("prints the section's endpoint and bank, not the global file's", async () => {
    const { apply } = await import("./host");
    apply(stubContext() as never, volatileConfig() as never);

    const text = readFileSync(logPath, "utf8");
    const line = text.split("\n").find((candidate) => candidate.includes("memory plugin bound"));
    expect(line, `no bind line in:\n${text}`).toBeDefined();
    const body = JSON.parse(line!.slice(line!.indexOf("{"))) as Record<string, unknown>;

    // The `banks.probe-bank` section, which a bare `loadConfig` cannot see.
    expect(body.mode).toBe("self-hosted");
    expect(body.apiUrl).toBe("http://127.0.0.1:9999");
    // …and the credential never appears in the line.
    expect(line).not.toContain("sk-");
  });
});
