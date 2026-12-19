/** Timeout typo guards survive removal of the legacy automatic inject deadline. */
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { ATTENTION_DEFAULTS } from "../vendor/coding-agents/src/core/session-attention-config";
import { DEFAULT_SEED_LIMIT } from "../vendor/coding-agents/src/core/seed";

describe("DSH-TM-13 invalid deadlines cannot silently break retrieval", () => {
  it.each([-1, -5, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NaN, 0, 99, 60001])(
    "rejects malformed Attention embedding deadline %s before dispatch", contextualAttentionTimeoutMs => {
      expect(() => resolveConfig({ contextualAttentionTimeoutMs })).toThrow("contextualAttentionTimeoutMs");
    });
  it("keeps valid Attention deadlines usable by AbortSignal.timeout", () => {
    expect(resolveConfig({}).contextualAttentionTimeoutMs).toBe(ATTENTION_DEFAULTS.contextualAttentionTimeoutMs);
    for (const value of [100, 12000, 60000]) {
      const resolved = resolveConfig({ contextualAttentionTimeoutMs: value }).contextualAttentionTimeoutMs;
      expect(resolved).toBe(value); expect(() => AbortSignal.timeout(resolved)).not.toThrow();
    }
  });
  it("ignores the removed legacy inject/reflect deadlines rather than restoring them", () => {
    const cfg = resolveConfig({ injectTimeoutMs: -1, reflectTimeoutMs: -1 } as never);
    expect(cfg).not.toHaveProperty("injectTimeoutMs"); expect(cfg).not.toHaveProperty("reflectTimeoutMs");
    expect(cfg.contextualAttentionTimeoutMs).toBe(ATTENTION_DEFAULTS.contextualAttentionTimeoutMs);
  });
  it("guards the preserved manual recall and reflect tool deadlines", () => {
    const defaults = resolveConfig({});
    for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, 0]) {
      const cfg = resolveConfig({ recallTimeoutMs: value, reflectToolTimeoutMs: value });
      expect(cfg.recallTimeoutMs).toBe(defaults.recallTimeoutMs);
      expect(cfg.reflectToolTimeoutMs).toBe(defaults.reflectToolTimeoutMs);
      expect(() => AbortSignal.timeout(cfg.recallTimeoutMs)).not.toThrow();
      expect(() => AbortSignal.timeout(cfg.reflectToolTimeoutMs)).not.toThrow();
    }
  });
  it("guards seedLimit in the same typo family", () => {
    for (const seedLimit of [-5, Number.NaN, 0]) expect(resolveConfig({ seedLimit }).seedLimit).toBe(DEFAULT_SEED_LIMIT);
    expect(resolveConfig({ seedLimit: 50 }).seedLimit).toBe(50);
  });
});
