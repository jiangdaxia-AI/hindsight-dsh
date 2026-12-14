import { describe, expect, it, vi } from "vitest";
import { RuntimeCore } from "./runtime";
import { resolveConfig } from "./config";
import type { HindsightClient } from "./hindsight";
import { buildContextualQuery } from "./contextual-query";

describe("contextual background transport limits", () => {
  it("uses recall timeout independently of the legacy turn deadline and budgets returned tokens", async () => {
    const recallStructured = vi.fn(async () => []);
    const cfg = resolveConfig({ recallMode: "contextual", injectTimeoutMs: 40000, recallTimeoutMs: 120000 });
    const runtime = new RuntimeCore({ apiUrl: "https://synthetic.invalid", recallStructured } as unknown as HindsightClient, "bank", cfg);
    const policy = runtime.contextualPolicy;
    const query = buildContextualQuery([{ entryId: "u", kind: "user_text", text: "question" }], { maxCodePoints: 100 });
    await policy.transport({ query, namespace: policy.config.namespace, budget: "mid", maxResultBytes: policy.config.maxResultBytes });
    expect(recallStructured).toHaveBeenCalledWith(query.wireQuery,
      { budget: "mid", max_tokens: 1024 },
      { timeoutMs: 120000, signal: expect.any(AbortSignal) });
  });
});
