/**
 * REGRESSION (a synthesis source + the every-turn flag) — the status must apply the runtime gate.
 *
 * THE CONTRACT. README: "Repeats `pages` or raw `recall` for each user turn; `reflect` and `none`
 * ignore it". The runtime gate in vendor/coding-agents/src/core/auto-inject.ts is exactly
 * `autoInjectEveryTurn === true && (autoInject === "pages" || autoInject === "recall")`, and the
 * settings page marks the row "not applicable" for a non-retrieval source.
 *
 * THE BUG. `statusPolicyOf` copied the raw flag (`everyTurn: cfg.autoInjectEveryTurn === true`), so
 * `hindsight status` printed "policy reflect · every message" for a configuration the runtime never
 * re-asks — a false yes to "is memory refreshed every turn?" for every reflect user who once saved
 * the flag. PR #20 resolved the CHANNELS; this legacy flag stayed raw.
 *
 * A real client against a real 127.0.0.1 server for the end-to-end line, plus the pure gate matrix.
 */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { resolveConfig, type Config } from "../vendor/coding-agents/src/core/config";
import { bankPolicyOf } from "./bank-policy";
import {
  collectStatus,
  createInspectApi,
  formatStatus,
  statusPolicyOf,
  type InspectDeps,
} from "./inspect";

const BANK = "coding-agent::every-turn";
let server: Server | undefined;
let base = "";

beforeAll(() => {
  server = createServer((req, res) => {
    const hit = (req.url ?? "").includes("/stats")
      ? {
          status: 200,
          body: {
            nodes_by_fact_type: { observation: 1, world: 0, experience: 0 },
            total_documents: 1,
            pending_operations: 0,
          },
        }
      : { status: 200, body: { status: "healthy" } };
    res.writeHead(hit.status, { "content-type": "application/json" });
    res.end(JSON.stringify(hit.body));
  });
  return new Promise<void>((resolve) => {
    server!.listen(0, "127.0.0.1", () => {
      const address = server!.address();
      base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
      resolve();
    });
  });
});
afterAll(() => server?.close());

function cfgOf(autoInject: "reflect" | "pages" | "recall" | "none", flag: boolean): Config {
  return resolveConfig({
    serverMode: "self-hosted",
    apiUrl: base,
    bankId: BANK,
    autoInject,
    autoInjectEveryTurn: flag,
  });
}
function deps(cfg: Config): InspectDeps {
  return {
    api: createInspectApi(new HindsightClient({ apiUrl: base, bank: BANK })),
    policy: bankPolicyOf(cfg, BANK),
    cfg,
    directory: "/tmp/every-turn",
    bankId: BANK,
  };
}

describe("the every-message claim for a synthesis source", () => {
  it("is gated by the runtime rule", async () => {
    const cfg = cfgOf("reflect", true);
    // The saved flag really is on; the runtime ignores it for a synthesis source.
    expect(cfg.autoInjectEveryTurn).toBe(true);
    expect(statusPolicyOf(cfg).everyTurn).toBe(false);
    const text = formatStatus(await collectStatus(deps(cfg)));
    expect(text).toContain("policy    reflect · first prompt");
    expect(text).not.toContain("every message");
  });

  // CONTROL: a retrieval source with the flag DOES run every message.
  it("keeps 'every message' for recall + flag", async () => {
    const cfg = cfgOf("recall", true);
    expect(statusPolicyOf(cfg).everyTurn).toBe(true);
    expect(formatStatus(await collectStatus(deps(cfg)))).toContain("every message");
  });

  // CONTROL: pages is the other retrieval source the gate allows.
  it("keeps 'every message' for pages + flag", () => {
    expect(statusPolicyOf(cfgOf("pages", true)).everyTurn).toBe(true);
  });

  // CONTROL: a source without the flag, and `none`, never claim it.
  it("says 'first prompt' without the flag", async () => {
    const text = formatStatus(await collectStatus(deps(cfgOf("reflect", false))));
    expect(text).toContain("first prompt");
  });
});
