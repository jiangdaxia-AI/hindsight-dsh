import { describe, expect, it, vi } from "vitest";
import { RuntimeCore } from "./runtime";
import { resolveConfig } from "./config";
import type { HindsightClient } from "./hindsight";
import { buildContextualQuery } from "./contextual-query";

describe("contextual native reranker floor", () => {
  it.each(["low", "mid", "high"] as const)("sends enabled zero and fractional floors with %s budget", async budget => {
    for (const contextualMinRerankerScore of [0, 0.001, 1]) {
      const recallStructured = vi.fn(async () => []);
      const cfg = resolveConfig({ contextualMinRerankerScoreEnabled: true, contextualMinRerankerScore });
      const runtime = new RuntimeCore({ apiUrl: "https://synthetic.invalid", recallStructured } as unknown as HindsightClient, "bank", cfg);
      const policy = runtime.contextualPolicy;
      const query = buildContextualQuery([{ entryId: "u", kind: "user_text", text: "question" }], { maxCodePoints: 100 });
      await policy.transport({ query, namespace: policy.config.namespace, budget });
      expect(recallStructured).toHaveBeenCalledWith(query.wireQuery,
        { budget, min_scores: { reranker: contextualMinRerankerScore } }, expect.anything());
      expect(cfg.recallToolBudget).toBe("mid");
    }
  });
  it("disabled omits the native filter even with a stored nonzero threshold", async () => {
    const recallStructured = vi.fn(async () => []);
    const runtime = new RuntimeCore({ apiUrl: "https://synthetic.invalid", recallStructured } as unknown as HindsightClient, "bank",
      resolveConfig({ contextualMinRerankerScoreEnabled: false, contextualMinRerankerScore: 0.8 }));
    const policy = runtime.contextualPolicy;
    await policy.transport({ query: buildContextualQuery([{ entryId: "u", kind: "user_text", text: "question" }], { maxCodePoints: 100 }), namespace: policy.config.namespace, budget: "low" });
    expect(recallStructured).toHaveBeenCalledWith(expect.anything(), { budget: "low" }, expect.anything());
  });
});
