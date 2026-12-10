/**
 * REGRESSION (DSH-TM-13) — one typo in a config file must not disable every automatic retrieval.
 *
 * THE CONTRACT. `config.ts positiveMs`: "AbortSignal.timeout() throws on a negative or non-finite
 * delay, which would turn a typo in a config file into a failed tool call instead of a usable
 * default" — the guard `reflectTimeoutMs` and `recallTimeoutMs` already use. `injectTimeoutMs`, the
 * deadline EVERY automatic retrieval uses, bypassed it with `raw.injectTimeoutMs || DEFAULT`, so a
 * negative survived to `AbortSignal.timeout()` and every step's memory became "retrieve failed"
 * while status printed the value as if fine. `seedLimit` used the same unguarded pattern: a negative
 * made `git log -n <negative>` throw and the session-start seed silently never ran (same
 * typo-class; fixed here, not counted as a second bug).
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_INJECT_TIMEOUT_MS, resolveConfig } from "../vendor/coding-agents/src/core/config";
import { DEFAULT_SEED_LIMIT } from "../vendor/coding-agents/src/core/seed";

describe("DSH-TM-13 a typo cannot disable automatic retrieval", () => {
  it("resolves a negative or non-finite injectTimeoutMs to the usable default", () => {
    expect(resolveConfig({ injectTimeoutMs: -1 }).injectTimeoutMs).toBe(DEFAULT_INJECT_TIMEOUT_MS);
    expect(resolveConfig({ injectTimeoutMs: -5 }).injectTimeoutMs).toBe(DEFAULT_INJECT_TIMEOUT_MS);
    expect(resolveConfig({ injectTimeoutMs: Number.NEGATIVE_INFINITY }).injectTimeoutMs).toBe(DEFAULT_INJECT_TIMEOUT_MS);
    expect(resolveConfig({ injectTimeoutMs: Number.POSITIVE_INFINITY }).injectTimeoutMs).toBe(DEFAULT_INJECT_TIMEOUT_MS);
    expect(resolveConfig({ injectTimeoutMs: Number.NaN }).injectTimeoutMs).toBe(DEFAULT_INJECT_TIMEOUT_MS);
  });

  it("respects the documented floor the settings schema enforces", () => {
    expect(resolveConfig({ injectTimeoutMs: 100 }).injectTimeoutMs).toBe(500);
    expect(resolveConfig({ injectTimeoutMs: 0 }).injectTimeoutMs).toBe(DEFAULT_INJECT_TIMEOUT_MS);
  });

  it("the resolved deadline is always something AbortSignal.timeout can take", () => {
    for (const value of [-1, -5, Number.NaN, Number.POSITIVE_INFINITY, 0]) {
      const resolved = resolveConfig({ injectTimeoutMs: value }).injectTimeoutMs;
      expect(() => AbortSignal.timeout(resolved)).not.toThrow();
    }
  });

  it("guards seedLimit in the same family: a typo keeps the default seed window", () => {
    expect(resolveConfig({ seedLimit: -5 }).seedLimit).toBe(DEFAULT_SEED_LIMIT);
    expect(resolveConfig({ seedLimit: Number.NaN }).seedLimit).toBe(DEFAULT_SEED_LIMIT);
    expect(resolveConfig({ seedLimit: 0 }).seedLimit).toBe(DEFAULT_SEED_LIMIT);
  });

  it("control: usable values are preserved", () => {
    expect(resolveConfig({ injectTimeoutMs: 12_000 }).injectTimeoutMs).toBe(12_000);
    expect(resolveConfig({ seedLimit: 50 }).seedLimit).toBe(50);
  });
});
