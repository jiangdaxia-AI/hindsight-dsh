/** Status must describe the sole contextual master, never a retired every-turn policy. */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { resolveConfig, type Config } from "../vendor/coding-agents/src/core/config";
import { bankPolicyOf } from "./bank-policy";
import { collectStatus, createInspectApi, formatStatus, statusPolicyOf, type InspectDeps } from "./inspect";

const BANK = "coding-agent::every-turn";
let server: Server | undefined;
let base = "";
beforeAll(() => new Promise<void>(resolve => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ nodes_by_fact_type: { observation: 1, world: 0, experience: 0 }, total_documents: 1, pending_operations: 0 }));
  });
  server.listen(0, "127.0.0.1", () => {
    const address = server!.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    resolve();
  });
}));
afterAll(() => server?.close());
function deps(cfg: Config): InspectDeps {
  return { api: createInspectApi(new HindsightClient({ apiUrl: base, bank: BANK })), policy: bankPolicyOf(cfg, BANK), cfg, directory: "/tmp/every-turn", bankId: BANK };
}
describe("status reports contextual Attention rather than old cadence flags", () => {
  it.each(["reflect", "pages", "recall", "none"])("ignores retired source %s and every-turn flags", async autoInject => {
    const cfg = resolveConfig({ serverMode: "self-hosted", apiUrl: base, bankId: BANK,
      autoInject, autoInjectEveryTurn: true, autoInjectEveryTurns: 1, autoReflect: true } as never);
    expect(statusPolicyOf(cfg)).toEqual({ contextualEnabled: false, attention: "required" });
    const text = formatStatus(await collectStatus(deps(cfg)));
    expect(text).toContain("autorecall off · Session Attention required");
    expect(text).not.toContain("every message");
    expect(text).not.toContain("first prompt");
    expect(text).not.toContain("policy    ");
  });
  it("reports enabled independently of trigger cadence and obsolete attention-off switches", async () => {
    const cfg = resolveConfig({ serverMode: "self-hosted", apiUrl: base, bankId: BANK,
      contextualEnabled: true, contextualTriggerNewUser: "high", contextualAttentionEnabled: false } as never);
    expect(statusPolicyOf(cfg)).toEqual({ contextualEnabled: true, attention: "required" });
    const text = formatStatus(await collectStatus(deps(cfg)));
    expect(text).toContain("autorecall enabled · Session Attention required");
    expect(text).toContain("observations 1");
    expect(text).not.toContain("every message");
  });
});
