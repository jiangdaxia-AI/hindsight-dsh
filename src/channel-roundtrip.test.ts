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
    const values = { ...AUTORECALL_DEFAULTS, contextualEnabled: true, contextualUserText: false, contextualWindow: 17, contextualQueryChars: 42, contextualRenewalPercent: 33.3, contextualNewEntries: 7, ...Object.fromEntries(Object.keys(AUTORECALL_TRIGGERS).map((key, i) => [key, ["off", "low", "mid", "high"][i % 4]])) };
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
