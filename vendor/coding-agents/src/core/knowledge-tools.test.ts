/**
 * The tool specs, and the two invariants a model-facing surface has to keep.
 *
 * 1. Every tool is bound to ONE bank, closed over by the caller. None takes a `bank` parameter — not
 *    as a convenience, but because a bank parameter on a model tool is a cross-tenant read waiting
 *    for a prompt to name one. Tested over the whole spec list, so adding such a parameter fails
 *    here rather than in a review.
 * 2. `hindsight_recall_facts` waits as long as the caller's config says. It used to hard-code 20s,
 *    which is below the measured recall latency of a populated bank, so the tool aborted on every
 *    call there and no setting could raise it.
 *
 * The client is a recorder: these are the specs' own contracts, not the HTTP layer's.
 */
import { createServer, type Server } from "node:http";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "./config";
import { HindsightClient } from "./hindsight";
import { buildKnowledgeTools } from "./knowledge-tools";
import { DEFAULT_RECALL_TOOL_TIMEOUT_MS } from "./config";
import { RuntimeCore } from "./runtime";

/** A client that records the deadlines it was given and answers with a shaped body. */
function recorder(): {
  client: HindsightClient;
  recalls: Array<{ query: string; body: Record<string, unknown>; timeoutMs: number | undefined }>;
} {
  const recalls: Array<{ query: string; body: Record<string, unknown>; timeoutMs: number | undefined }> = [];
  const client = {
    async recallRaw(query: string, body: Record<string, unknown>, opts: { timeoutMs?: number }) {
      recalls.push({ query, body, timeoutMs: opts.timeoutMs });
      return { memories: [] };
    },
    // Everything else the specs close over is unused by the two tools these tests call.
  } as unknown as HindsightClient;
  return { client, recalls };
}

const BANK_KEYS = ["bank", "bankId", "bank_id", "bankID", "banks"];

describe("the tool list's shape", () => {
  const specs = buildKnowledgeTools(recorder().client, "coding-agent::repo", {});

  it("registers the curated surface, with recall among it", () => {
    expect(specs.map((spec) => spec.name)).toContain("hindsight_recall_facts");
    expect(specs.map((spec) => spec.name)).toContain("hindsight_reflect");
    // No raw page CRUD: pages are the server's to maintain.
    expect(specs.some((spec) => /delete|forget|create_page|update_page/.test(spec.name))).toBe(false);
  });

  it("gives no tool a bank parameter, in any spelling", () => {
    for (const spec of specs) {
      const names = Object.keys(spec.inputSchema);
      for (const key of names) {
        const lower = key.toLowerCase();
        expect(
          BANK_KEYS.some((bankKey) => lower === bankKey.toLowerCase()),
          `${spec.name} exposes "${key}" — a model tool may not choose its bank`,
        ).toBe(false);
      }
    }
  });
});

describe("hindsight_recall_facts' deadline", () => {
  it("passes the configured deadline through to the client", async () => {
    const { client, recalls } = recorder();
    const spec = buildKnowledgeTools(client, "coding-agent::repo", { recallTimeoutMs: 45_000 }).find(
      (candidate) => candidate.name === "hindsight_recall_facts",
    );
    await spec!.handler({ query: "how is the build wired", kind: "all" });
    expect(recalls).toHaveLength(1);
    expect(recalls[0]?.timeoutMs).toBe(45_000);
  });

  it("is threaded from the resolved config through RuntimeCore's own tool list", async () => {
    // The host publishes `core.toolSpecs()`, not a hand-built list — so the wiring that matters is
    // cfg -> runtime -> spec -> client, and this is that path end to end.
    const { client, recalls } = recorder();
    const core = new RuntimeCore(client, "coding-agent::repo", resolveConfig({ recallTimeoutMs: 33_000 }), "dsh", "/tmp/repo");
    const spec = core.toolSpecs().find((candidate) => candidate.name === "hindsight_recall_facts");
    await spec!.handler({ query: "q" });
    expect(recalls[0]?.timeoutMs).toBe(33_000);
  });

  it("aborts a stalled server at the configured deadline, on the real client", async () => {
    // A real socket that accepts and never answers: the only way to prove the deadline reaches the
    // request rather than being counted and dropped. 250ms is far below the old 20s hard-code, so
    // this test fails loudly if the constant ever finds its way back into the handler.
    const server: Server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("no port");
      const client = new HindsightClient({ apiUrl: `http://127.0.0.1:${address.port}`, bank: "coding-agent::t" });
      const core = new RuntimeCore(client, "coding-agent::t", resolveConfig({ recallTimeoutMs: 250 }), "dsh", "/tmp");
      const spec = core.toolSpecs().find((candidate) => candidate.name === "hindsight_recall_facts");
      const t0 = Date.now();
      const result = await spec!.handler({ query: "q" });
      expect(Date.now() - t0).toBeLessThan(5_000);
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text ?? "").toMatch(/abort|timed out|timeout/i);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("defaults to 120s — above a populated bank's recall latency, below reflect's ceiling", async () => {
    expect(DEFAULT_RECALL_TOOL_TIMEOUT_MS).toBe(120_000);
    const { client, recalls } = recorder();
    const spec = buildKnowledgeTools(client, "coding-agent::repo", {}).find(
      (candidate) => candidate.name === "hindsight_recall_facts",
    );
    await spec!.handler({ query: "q" });
    expect(recalls[0]?.timeoutMs).toBe(DEFAULT_RECALL_TOOL_TIMEOUT_MS);
    // The body still asks for the mid budget and carries no bank: the deadline is the only change.
    expect(recalls[0]?.body).toMatchObject({ budget: "mid" });
    expect(recalls[0]?.body).not.toHaveProperty("bank");
  });
});
