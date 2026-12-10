/**
 * REGRESSION (DSH-TM-10) — the bind line must answer "is memory on, and where is it pointed".
 *
 * THE CONTRACT. `host.ts`: the "memory plugin bound" line is "the only way to answer 'is memory
 * actually on, and where is it pointed' without a session in flight". `doctor` reports the RESOLVED
 * `serverMode`/`apiUrl`/`disabled` for the same process, and the two must agree. The line printed
 * the settings DOCUMENT's fields (`settings.serverMode`, `settings.apiUrl`, `settings.enabled`);
 * unsaved fields there are schema defaults (daemon, no URL), so a profile configured in the shared
 * file bound self-hosted and logged `mode: daemon` — sending every diagnosis to the wrong mode.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function stubContext(services: Record<string, unknown> = {}) {
  const ctx = {
    on() {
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
  return { ctx };
}

let dir: string;
let logFile: string;
let configFile: string;
const boundLines = (): string[] =>
  readFileSync(logFile, "utf8")
    .split("\n")
    .filter((line) => line.includes("memory plugin bound"));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tm10-"));
  logFile = join(dir, "plugin.log");
  configFile = join(dir, "coding-agent.json");
  process.env.HINDSIGHT_LOG_FILE = logFile;
  process.env.HINDSIGHT_CONFIG = configFile;
  process.env.HINDSIGHT_HOST_OVERRIDES = "";
  process.env.HINDSIGHT_SPAWN_CREDENTIALS = join(dir, ".spawn-credentials");
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("DSH-TM-10 the bind line names the configuration memory uses", () => {
  it("reports the file's self-hosted endpoint when the page never saved one", async () => {
    const { apply } = await import("./host");
    writeFileSync(
      configFile,
      JSON.stringify({ serverMode: "self-hosted", apiUrl: "http://127.0.0.1:9100", bankId: "regression::bank" })
    );
    const { ctx } = stubContext({});
    apply(ctx as never, { enabled: true }); // page document: schema defaults only
    const line = boundLines().at(-1) ?? "";
    expect(line).toContain('"mode":"self-hosted"');
    expect(line).toContain('"apiUrl":"http://127.0.0.1:9100"');
    expect(line).toContain('"enabled":true');
  });

  it("control: a page that saved a mode and endpoint reports exactly those", async () => {
    const { apply } = await import("./host");
    writeFileSync(configFile, JSON.stringify({ bankId: "regression::bank" })); // no mode, no URL
    const { ctx } = stubContext({});
    apply(ctx as never, {
      ownedFields: JSON.stringify(["serverMode", "apiUrl"]),
      serverMode: "self-hosted",
      apiUrl: "http://127.0.0.1:9111",
      enabled: true,
    });
    const line = boundLines().at(-1) ?? "";
    expect(line).toContain('"mode":"self-hosted"');
    expect(line).toContain('"apiUrl":"http://127.0.0.1:9111"');
  });
});
