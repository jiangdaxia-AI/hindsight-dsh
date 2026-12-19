import { describe, expect, it } from "vitest";
import { AUTORECALL_DEFAULTS, AUTORECALL_KEYS, AUTORECALL_TRIGGERS } from "./autorecall-fields";
import { DEFAULT_SETTINGS } from "./fields";
import { Config, toRuntimeConfig } from "./settings";
import { readSettings } from "./host";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { effectiveConfigOf } from "./config-view";
import { parseEffectiveConfig } from "./config-contract";
describe("independent autorecall settings roundtrip", () => {
  it("roundtrips every new flat key through schema/runtime/effective parser", () => {
    const values = { ...AUTORECALL_DEFAULTS, contextualMinFinalScoreEnabled: true, contextualMinFinalScore: 0.025, contextualEnabled: true, contextualUserText: false, contextualQueryChars: 42, contextualRenewalPercent: 33.3, contextualNewEntries: 7, ...Object.fromEntries(Object.keys(AUTORECALL_TRIGGERS).map((key, i) => [key, ["off", "low", "mid", "high"][i % 4]])) };
    const validated = readSettings((Config as unknown as (v: unknown) => unknown)({ ...DEFAULT_SETTINGS, ...values, ownedFields: JSON.stringify(AUTORECALL_KEYS) }));
    const raw = toRuntimeConfig(validated); const resolved = resolveConfig(raw);
    const eff = effectiveConfigOf(resolved, "page"); const parsed = parseEffectiveConfig({ ok: true, ...eff });
    expect(parsed).toBeDefined();
    for (const key of AUTORECALL_KEYS) { expect(raw[key]).toEqual(values[key]); expect(resolved[key]).toEqual(values[key]); expect(parsed?.[key]).toEqual(values[key]); }
  });
  it("does not migrate old settings or adopted defaults into new automation", () => {
    const old = { adopted: true, recallMode: "contextual", contextualSources: "user_text", contextualBudget: "high", syncRecallDepth: "high", backgroundRecall: true };
    expect(toRuntimeConfig(old)).not.toHaveProperty("contextualEnabled");
    const cfg = resolveConfig(old as never); expect(cfg.contextualEnabled).toBe(false);
    for (const key of Object.keys(AUTORECALL_TRIGGERS)) expect(cfg[key as keyof typeof AUTORECALL_TRIGGERS]).toBe("off");
  });
  it("retains independent manual policy and does not let old channels rewrite it", () => {
    const cfg = resolveConfig({ recallToolBudget: "high", recallToolMaxTokens: 1234, syncRecallDepth: "off", backgroundPromptMaxTokens: 9 } as never);
    expect(cfg.recallToolBudget).toBe("high"); expect(cfg.recallToolMaxTokens).toBe(1234); expect(cfg).not.toHaveProperty("recallChannels");
  });
});


describe("removed reranker settings", () => {
  it("cannot own or project obsolete score controls", () => {
    const legacy = { contextualMinRerankerScoreEnabled: true, contextualMinRerankerScore: 0.3,
      ownedFields: '["contextualMinRerankerScoreEnabled","contextualMinRerankerScore"]' };
    expect(toRuntimeConfig(legacy)).toEqual({});
    expect(AUTORECALL_KEYS).not.toContain("contextualMinRerankerScore");
    expect(resolveConfig(legacy as never)).not.toHaveProperty("contextualMinRerankerScore");
  });
});

describe("optional contextual final floor", () => {
  it("defaults disabled and leaves unsupplied/partial ownership independent", () => {
    expect(resolveConfig({})).toMatchObject({ contextualMinFinalScoreEnabled: false, contextualMinFinalScore: 0 });
    expect(toRuntimeConfig(DEFAULT_SETTINGS)).toEqual({});
    expect(toRuntimeConfig({ contextualMinFinalScoreEnabled: true, contextualMinFinalScore: 0.25,
      ownedFields: '["contextualMinFinalScore"]' })).toEqual({ contextualMinFinalScore: 0.25 });
    expect(toRuntimeConfig({ contextualMinFinalScoreEnabled: true, contextualMinFinalScore: 0,
      ownedFields: '["contextualMinFinalScoreEnabled"]' })).toEqual({ contextualMinFinalScoreEnabled: true });
  });
  it.each([0, 0.001, 0.5, 1, 1.0999, 1000000])("accepts inclusive finite floor %s", contextualMinFinalScore => {
    expect(resolveConfig({ contextualMinFinalScore })).toHaveProperty("contextualMinFinalScore", contextualMinFinalScore);
    expect(() => (Config as unknown as (v: unknown) => unknown)({ contextualMinFinalScore })).not.toThrow();
  });
  it.each([-0.01, -Infinity])("rejects invalid schema floor %s", contextualMinFinalScore => {
    expect(() => (Config as unknown as (v: unknown) => unknown)({ contextualMinFinalScore })).toThrow();
  });
  // NaN cannot cross the JSON settings wire; programmatic callers still meet the runtime guard.
  it.each([-0.01, NaN, Infinity, -Infinity])("rejects invalid enabled runtime floor %s", contextualMinFinalScore => {
    expect(resolveConfig({ contextualMinFinalScore })).toHaveProperty("contextualMinFinalScore", 0);
    expect(() => resolveConfig({ contextualMinFinalScoreEnabled: true, contextualMinFinalScore })).toThrow("must be finite");
    expect(() => toRuntimeConfig({ contextualMinFinalScoreEnabled: true, contextualMinFinalScore,
      ownedFields: '["contextualMinFinalScoreEnabled","contextualMinFinalScore"]' })).toThrow("must be finite");
  });
});
