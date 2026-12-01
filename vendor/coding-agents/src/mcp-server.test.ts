/**
 * The MCP server's wiring, which the recall-timeout fix touched.
 *
 * `selectTools` is the one path from the resolved config to the tool specs this server publishes;
 * `RuntimeCore.toolSpecs()` covers the host's path, and this covers the MCP one. Importing the
 * module must NOT start a server — the file's `main` is guarded by an argv check — so this test can
 * call the exported builder directly.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_RECALL_TOOL_TIMEOUT_MS, DEFAULT_REFLECT_TOOL_TIMEOUT_MS, resolveConfig } from "./core/config";
import type { HindsightClient } from "./core/hindsight";
import { selectTools } from "./mcp-server";

/** A client that records the deadlines it is given, and answers with a shaped body. */
function recorder(): {
  client: HindsightClient;
  recalls: Array<{ timeoutMs: number | undefined }>;
} {
  const recalls: Array<{ timeoutMs: number | undefined }> = [];
  const client = {
    async recallRaw(_query: string, _body: Record<string, unknown>, opts: { timeoutMs?: number }) {
      recalls.push({ timeoutMs: opts.timeoutMs });
      return { memories: [] };
    },
  } as unknown as HindsightClient;
  return { client, recalls };
}

describe("the MCP server's tool list", () => {
  it("publishes no tools when the config is disabled", () => {
    const { client } = recorder();
    expect(selectTools(resolveConfig({ disabled: true }), client, "coding-agent::repo")).toEqual([]);
  });

  it("threads the configured recall deadline into the published tool", async () => {
    // The nit the review raised: mcp-server.ts passed cfg.recallTimeoutMs with no test behind it, so
    // a dropped argument would have silently reverted the published budget.
    const { client, recalls } = recorder();
    const cfg = resolveConfig({ recallTimeoutMs: 45_000 });
    const spec = selectTools(cfg, client, "coding-agent::repo").find(
      (candidate) => candidate.name === "hindsight_recall_facts",
    );
    await spec!.handler({ query: "q" });
    expect(recalls[0]?.timeoutMs).toBe(45_000);
  });

  it("keeps the default deadline when the config does not name one", async () => {
    const { client, recalls } = recorder();
    const spec = selectTools(resolveConfig({}), client, "coding-agent::repo").find(
      (candidate) => candidate.name === "hindsight_recall_facts",
    );
    await spec!.handler({ query: "q" });
    expect(recalls[0]?.timeoutMs).toBe(DEFAULT_RECALL_TOOL_TIMEOUT_MS);
    // Reflect keeps its own, larger budget: recall must not be handed the same window.
    expect(DEFAULT_RECALL_TOOL_TIMEOUT_MS).toBeLessThan(DEFAULT_REFLECT_TOOL_TIMEOUT_MS);
  });
});