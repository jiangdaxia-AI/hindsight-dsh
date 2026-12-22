/**
 * D6: `recallTimeoutMs` is the one configurable deadline passed to
 * `AbortSignal.timeout`/Node timers. It must be a whole millisecond in Node's
 * timer-safe range 1..2_147_483_647; anything else falls back to 120s.
 *
 * The client is a recorder: no real timer, transport, credentials or network is
 * involved in these checks.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_RECALL_TOOL_TIMEOUT_MS,
  DEFAULT_REFLECT_TOOL_TIMEOUT_MS,
  loadConfig,
  readEnvConfig,
  resolveConfig,
} from "./config";
import type { HindsightClient } from "./hindsight";
import { buildKnowledgeTools } from "./knowledge-tools";

const DEFAULT = 120_000;
const MAX_TIMER_MS = 2_147_483_647;
const UINT32_MAX = 4_294_967_295;
const NONE = "/nonexistent-hs-recall-timeout-test/coding-agent.json";
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function configFile(raw: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "recall-timeout-"));
  dirs.push(dir);
  const path = join(dir, "coding-agent.json");
  writeFileSync(path, JSON.stringify(raw), { mode: 0o600 });
  return path;
}

describe("recallTimeoutMs deadline validation (D6)", () => {
  it("defaults to 120000 and accepts whole milliseconds from 1 through 2147483647", () => {
    expect(DEFAULT_RECALL_TOOL_TIMEOUT_MS).toBe(DEFAULT);
    expect(resolveConfig({}).recallTimeoutMs).toBe(DEFAULT);
    for (const value of [1, 45_000, MAX_TIMER_MS]) {
      expect(resolveConfig({ recallTimeoutMs: value }).recallTimeoutMs, String(value)).toBe(value);
      expect(
        loadConfig({ path: NONE, overrides: { recallTimeoutMs: value } }).recallTimeoutMs,
        `override ${value}`,
      ).toBe(value);
    }
  });

  it("falls back to 120000 for out-of-range, fractional, zero, negative and non-finite values", () => {
    const invalid = [
      MAX_TIMER_MS + 1,
      UINT32_MAX,
      UINT32_MAX + 1,
      0.5,
      1.5,
      120_000.5,
      0,
      -1,
      -5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const value of invalid) {
      expect(resolveConfig({ recallTimeoutMs: value }).recallTimeoutMs, `resolve ${String(value)}`).toBe(DEFAULT);
      expect(
        loadConfig({ path: NONE, overrides: { recallTimeoutMs: value } }).recallTimeoutMs,
        `override ${String(value)}`,
      ).toBe(DEFAULT);
    }
  });

  it("applies the same validation to the config file and its harness section", () => {
    expect(loadConfig({ path: configFile({ recallTimeoutMs: MAX_TIMER_MS }) }).recallTimeoutMs).toBe(MAX_TIMER_MS);
    expect(loadConfig({ path: configFile({ recallTimeoutMs: 0.5 }) }).recallTimeoutMs).toBe(DEFAULT);
    expect(
      loadConfig({ path: configFile({ harnesses: { dsh: { recallTimeoutMs: 45_000 } } }), harness: "dsh" }).recallTimeoutMs,
    ).toBe(45_000);
    expect(
      loadConfig({ path: configFile({ harnesses: { dsh: { recallTimeoutMs: MAX_TIMER_MS + 1 } } }), harness: "dsh" })
        .recallTimeoutMs,
    ).toBe(DEFAULT);
  });

  it("applies the same validation to the environment fallback", () => {
    expect(resolveConfig(readEnvConfig({ HINDSIGHT_RECALL_TIMEOUT_MS: "90000" })).recallTimeoutMs).toBe(90_000);
    expect(resolveConfig(readEnvConfig({ HINDSIGHT_RECALL_TIMEOUT_MS: String(MAX_TIMER_MS) })).recallTimeoutMs).toBe(
      MAX_TIMER_MS,
    );
    for (const value of ["0.5", "1.5", "0", "-5", String(MAX_TIMER_MS + 1), String(UINT32_MAX), String(UINT32_MAX + 1)]) {
      expect(resolveConfig(readEnvConfig({ HINDSIGHT_RECALL_TIMEOUT_MS: value })).recallTimeoutMs, value).toBe(DEFAULT);
    }
  });

  it("forwards the validated deadline to the recall tool without a timer or transport", async () => {
    const timeouts: Array<number | undefined> = [];
    const client = {
      async recallRaw(_query: string, _body: Record<string, unknown>, opts: { timeoutMs?: number }) {
        timeouts.push(opts.timeoutMs);
        return { memories: [] };
      },
    } as unknown as HindsightClient;
    const cases: Array<[number | undefined, number]> = [
      [undefined, DEFAULT],
      [1, 1],
      [45_000, 45_000],
      [MAX_TIMER_MS, MAX_TIMER_MS],
      [0.5, DEFAULT],
      [MAX_TIMER_MS + 1, DEFAULT],
    ];
    for (const [raw, expected] of cases) {
      const cfg = resolveConfig(raw === undefined ? {} : { recallTimeoutMs: raw });
      const spec = buildKnowledgeTools(client, "coding-agent::repo", { recallTimeoutMs: cfg.recallTimeoutMs }).find(
        (candidate) => candidate.name === "hindsight_recall_facts",
      );
      expect(spec, String(raw)).toBeDefined();
      await spec!.handler({ query: "q" });
      expect(timeouts.at(-1), String(raw)).toBe(expected);
    }
  });

  it("leaves other positiveMs settings on their existing policy", () => {
    expect(resolveConfig({ reflectToolTimeoutMs: 45_000 }).reflectToolTimeoutMs).toBe(45_000);
    // Existing positiveMs semantics are intentionally unchanged: only recallTimeoutMs is stricter.
    expect(resolveConfig({ reflectToolTimeoutMs: 0.5 }).reflectToolTimeoutMs).toBe(0.5);
    expect(resolveConfig({ reflectToolTimeoutMs: MAX_TIMER_MS + 1 }).reflectToolTimeoutMs).toBe(MAX_TIMER_MS + 1);
    expect(resolveConfig({ reflectToolTimeoutMs: 0 }).reflectToolTimeoutMs).toBe(DEFAULT_REFLECT_TOOL_TIMEOUT_MS);
  });
});
