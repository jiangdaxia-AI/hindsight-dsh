/**
 * REGRESSION (DSH-TM-12) — one file, two front doors, one answer: unknown is not a default.
 *
 * THE CONTRACT. `inspect.statusPolicyOf`: "unknown means the shared config carries something this
 * build cannot read — reported as such, never coerced to a default", and `fields.ts` forbids
 * writing back a recall class the page's Select cannot spell. For the same file the status report
 * said unknown/unknown, while the effective card mapped an unreadable `types` to the default combo
 * and an unreadable `budget` to "low" — claiming a fact class and depth the file never held, and
 * disagreeing with the report beside it.
 */
import { describe, expect, it } from "vitest";
import { applyBankConfig, resolveConfig } from "../vendor/coding-agents/src/core/config";
import { effectiveConfigOf } from "./config-view";
import { recallTypesExpressible } from "./fields";
import { statusPolicyOf } from "./inspect";

const unreadable = {
  serverMode: "self-hosted" as const,
  apiUrl: "http://127.0.0.1:8888",
  recallOptions: { types: ["hypothesis"], budget: "maximum" },
};

describe("DSH-TM-12 the card does not invent recall values it cannot read", () => {
  it("reports the same unknown class and depth as the status report", () => {
    const cfg = resolveConfig(unreadable);
    const status = statusPolicyOf(cfg);
    const card = effectiveConfigOf(cfg, "file");
    expect(recallTypesExpressible(unreadable.recallOptions.types)).toBe(false);
    expect(status.types).toBe("unknown");
    expect(status.budget).toBe("unknown");
    expect(card.missing).toEqual(["autoRecallTypes", "autoRecallBudget"]);
    // Valid control values plus unknown metadata, never a sentinel in a closed settings enum.
    expect(card.autoRecallTypes).toBe("observation");
    expect(card.autoRecallBudget).toBe("low");
  });

  it("keeps an unreadable value out of what a save would write back", () => {
    const card = effectiveConfigOf(resolveConfig(unreadable), "file");
    // The page cannot spell ["hypothesis"], so the original array must ride through untouched and
    // the control must not claim it.
    expect(card.recallOptions.types).toEqual(["hypothesis"]);
  });

  it("preserves opaque legacy budget through path then bank channel resolution", () => {
    const global = resolveConfig({
      ...unreadable,
      syncRecallDepth: "mid",
      paths: { "/repo": { backgroundRecall: true } },
      banks: { demo: { backgroundAssistantDepth: "high" } },
    });
    // The path boolean recomputes legacy policy; the bank channel then derives its inherited
    // options from that intermediate policy. Neither may reconstruct the opaque value as low.
    const { cfg } = applyBankConfig(global, "demo", "/repo");
    expect(cfg.legacyRecall.rawBudget).toBe("maximum");
    expect(cfg.legacyRecall.budget).toBe("low");
    expect(cfg.recallChannels.sync.depth).toBe("mid");
    expect(cfg.recallChannels.backgroundAssistant.depth).toBe("high");
    const card = effectiveConfigOf(cfg, "file");
    expect(card.missing).toContain("autoRecallBudget");
    expect(card.recallOptions.budget).toBe("maximum");
  });

  it("control: a readable pair is itself on both surfaces", () => {
    const cfg = resolveConfig({
      serverMode: "self-hosted",
      apiUrl: "http://127.0.0.1:8888",
      recallOptions: { types: ["world", "experience"], budget: "high" },
    });
    const status = statusPolicyOf(cfg);
    const card = effectiveConfigOf(cfg, "file");
    expect(status.types).toEqual(["world", "experience"]);
    expect(status.budget).toBe("high");
    expect(card.autoRecallTypes).toBe("world+experience");
    expect(card.autoRecallBudget).toBe("high");
  });
});
