/** Manual recall caps remain independent after removal of the automatic legacy body/omit list. */
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { buildKnowledgeTools } from "../vendor/coding-agents/src/core/knowledge-tools";
import { applyBankConfig, loadConfig, resolveConfig, type Config } from "../vendor/coding-agents/src/core/config";

const dirs: string[] = [];
let server: Server | undefined;
let base = "";
const bodies: Record<string, unknown>[] = [];
function startServer(): Promise<void> {
  if (server) return Promise.resolve();
  return new Promise(resolve => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", chunk => { raw += chunk; });
      req.on("end", () => {
        bodies.push(JSON.parse(raw));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ results: [{ text: "fact" }] }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server!.address();
      base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
      resolve();
    });
  });
}
function fileWith(body: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "hindsight-cap-")); dirs.push(dir);
  const path = join(dir, "coding-agent.json");
  writeFileSync(path, JSON.stringify({ harnesses: { dsh: { bankId: "probe-bank", ...body } } }));
  return path;
}
async function wireBody(cfg: Config, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  await startServer(); bodies.length = 0;
  const client = new HindsightClient({ apiUrl: base, bank: "probe-bank" });
  const recall = buildKnowledgeTools(client, "probe-bank", { recallBudget: cfg.recallToolBudget,
    recallMaxTokens: cfg.recallToolMaxTokens, recallTimeoutMs: 2000, toolDefaults: cfg.toolDefaults })
    .find(tool => tool.name === "hindsight_recall_facts")!;
  const result = await recall.handler({ query: "q", kind: "all", ...args });
  expect(result.isError).not.toBe(true); expect(bodies).toHaveLength(1);
  return bodies[0]!;
}
afterAll(() => { server?.close(); for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

describe("manual recall caps reach the actual client wire", () => {
  it.each([undefined, 0])("omits max_tokens for an unset/cleared manual cap %s", async recallToolMaxTokens => {
    const cfg = loadConfig({ harness: "dsh", path: fileWith({ recallToolMaxTokens, recallToolBudget: "high" }) });
    const body = await wireBody(cfg);
    expect(body).not.toHaveProperty("max_tokens"); expect(body.budget).toBe("high");
  });
  it("keeps a configured manual cap and lets a single call override it", async () => {
    const cfg = loadConfig({ harness: "dsh", path: fileWith({ recallToolMaxTokens: 4000, recallToolBudget: "low" }) });
    expect((await wireBody(cfg)).max_tokens).toBe(4000);
    const override = await wireBody(cfg, { max_tokens: 500, budget: "mid" });
    expect(override.max_tokens).toBe(500); expect(override.budget).toBe("mid");
    expect(cfg.recallToolMaxTokens).toBe(4000);
  });
  it("does not resurrect the removed automatic body or omit list", async () => {
    const cfg = loadConfig({ harness: "dsh", path: fileWith({ recallOptions: { budget: "low", max_tokens: 4000 }, recallOmit: ["max_tokens"] }) });
    expect(cfg).not.toHaveProperty("recallOptions"); expect(cfg).not.toHaveProperty("recallOmit");
    const body = await wireBody(cfg); expect(body).not.toHaveProperty("max_tokens"); expect(body.budget).toBe("mid");
  });
  it("preserves scoped manual policy and tag defaults without automatic recall settings", async () => {
    const base = resolveConfig({ bankId: "probe-bank", recallToolMaxTokens: 1000,
      toolDefaults: { hindsight_recall_facts: { types: ["world"] } },
      banks: { "probe-bank": { recallToolMaxTokens: 8000, recallToolBudget: "high" } } });
    const cfg = applyBankConfig(base, "probe-bank").cfg;
    const body = await wireBody(cfg, { kind: undefined });
    expect(body.max_tokens).toBe(8000); expect(body.budget).toBe("high"); expect(body.types).toEqual(["world"]);
  });
});
