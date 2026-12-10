/**
 * REGRESSION (a failed page read) — "the server did not answer" is not "this bank has no pages".
 *
 * THE CONTRACT. `inspect.ts`'s module header: "FAILURE-TOLERANT. One unreachable endpoint must not
 * blank the report: a failed lookup becomes `—`". Its sibling `activeOps` already distinguishes
 * "could not ask" (null → "— (the server did not answer)") from a real 0. `BankDetail.pages` is the
 * one field that collapsed the two.
 *
 * THE BUG. `collectBank` wrote `pages ?? []` and `formatBank` renders `[]` as "pages none yet", so
 * a 503 on `/knowledge-base/tree` told the user the bank was never seeded while hiding the failure.
 * PR #29 fixed the overview counters, not this detail line.
 *
 * A real client against a real 127.0.0.1 server whose tree route fails, with the rest of the report
 * still answering — the failure tolerance is part of what is pinned.
 */
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { bankPolicyOf } from "./bank-policy";
import { collectBank, createInspectApi, formatBank, type InspectDeps } from "./inspect";

const BANK = "coding-agent::pages-unknown";
let server: Server | undefined;
let base = "";

function serve(tree: { status: number; body: unknown }): Promise<void> {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    const hit = url.includes("/knowledge-base/tree")
      ? tree
      : url.includes("/v1/default/banks?")
        ? { status: 200, body: { banks: [{ bank_id: BANK, fact_count: 2 }], total: 1 } }
        : url.includes("/documents?limit=1")
          ? { status: 200, body: { items: [], total: 4 } }
          : { status: 200, body: { status: "healthy" } };
    res.writeHead(hit.status, { "content-type": "application/json" });
    res.end(JSON.stringify(hit.body));
  });
  return new Promise((resolve) => {
    server!.listen(0, "127.0.0.1", () => {
      const address = server!.address();
      base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
      resolve();
    });
  });
}
function stop(): Promise<void> {
  return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
}
function deps(): InspectDeps {
  const cfg = resolveConfig({ serverMode: "self-hosted", apiUrl: base, bankId: BANK });
  return {
    api: createInspectApi(new HindsightClient({ apiUrl: base, bank: BANK })),
    policy: bankPolicyOf(cfg, BANK),
    cfg,
    directory: "/tmp/pages-unknown",
    bankId: BANK,
  };
}
afterEach(stop);

describe("a knowledge-page read that failed (HTTP 503)", () => {
  it("is reported as unknown, not as 'none yet'", async () => {
    await serve({ status: 503, body: { error: "tree down" } });
    const bank = await collectBank(deps(), BANK);
    // The rest of the report is failure-tolerant and still prints its answered counters.
    const text = formatBank(bank);
    expect(text).toContain("documents  4");
    expect(bank.pages).toBeNull();
    expect(text).not.toContain("pages      none yet");
    expect(text).toContain("pages      — (the server did not answer)");
  });

  // CONTROL: an answered empty tree truthfully says the bank has no pages yet.
  it("keeps 'none yet' for an answered empty tree", async () => {
    await serve({ status: 200, body: { roots: [] } });
    expect(formatBank(await collectBank(deps(), BANK))).toContain("pages      none yet");
  });

  // CONTROL: the real parse path still lists an answered page.
  it("lists an answered page", async () => {
    await serve({ status: 200, body: { roots: [{ id: "kp-1", kind: "page", name: "Decisions" }] } });
    expect(formatBank(await collectBank(deps(), BANK))).toContain("Decisions");
  });
});
