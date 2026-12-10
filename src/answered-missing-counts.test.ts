/**
 * REGRESSION (a 200 answer that OMITS a counter) — an unanswered count is unknown, never 0.
 *
 * THE CONTRACT. README: "prints a counter the server did not report as `—` — a zero it did report
 * stays 0"; `BankDetail.factCount` is documented `number | null` with "null when the listing did not
 * include it"; `inspect.ts`'s module header says a failed lookup becomes `—`. PR #29 fixed the
 * THROWN path (a 5xx). The supported, more common shape is the other one: a 200 whose body simply
 * carries no `fact_count` / `total`, which both mappers coerced to 0.
 *
 * THE BUG. `rowOf` mapped an absent `fact_count` to 0 and `createInspectApi.documentCount` mapped an
 * absent `total` to 0, so a bank that never answered its counters printed "0 facts · 0 documents"
 * (and `--json` carried the fabricated zeros) next to "projects — (the server did not answer)".
 *
 * A real client against a real 127.0.0.1 server: nothing here inspects an internal field the page
 * does not already show.
 */
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { bankPolicyOf } from "./bank-policy";
import {
  collectBanks,
  collectOverview,
  createInspectApi,
  formatBanks,
  formatOverview,
  type InspectDeps,
} from "./inspect";

const BANK = "coding-agent::answered-missing";
let server: Server | undefined;
let base = "";

/** One server whose answer depends on which route the request names. */
function serve(routes: Record<string, { status: number; body: unknown }>): Promise<void> {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    const hit =
      Object.entries(routes).find(([needle]) => url.includes(needle))?.[1] ??
      { status: 200, body: { status: "healthy" } };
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
    directory: "/tmp/answered-missing",
    bankId: BANK,
  };
}
afterEach(stop);
afterAll(stop);

describe("a 200 answer that omits the counters", () => {
  it("keeps the facts/documents counts unknown instead of printing 0", async () => {
    await serve({
      "/v1/default/banks?": { status: 200, body: { banks: [{ bank_id: BANK }], total: 1 } },
      "/documents?limit=1": { status: 200, body: { items: [] } },
    });
    const overview = await collectOverview(deps());
    expect(overview.records).not.toBeNull();
    expect(overview.records!.facts).toBeNull();
    expect(overview.records!.documents).toBeNull();
    const text = formatOverview(overview);
    expect(text).toContain("— facts");
    expect(text).toContain("— documents");
    expect(text).not.toContain("0 facts");
    expect(text).not.toContain("0 documents");
  });

  it("prints an omitted count in the bank table as a dash, not as 0", async () => {
    await serve({
      "/v1/default/banks?": { status: 200, body: { banks: [{ bank_id: BANK }], total: 1 } },
    });
    const text = formatBanks(await collectBanks(deps()));
    // The row is `BANK  FACTS  CREATED  LAST WRITE`; an absent fact_count is a dash cell.
    expect(text).toMatch(new RegExp(`${BANK}\\s+—`));
    expect(text).not.toMatch(new RegExp(`${BANK}\\s+0`));
  });

  // CONTROL: a count the server DID report stays a count, and a real zero stays zero.
  it("keeps reported zeros as zeros", async () => {
    await serve({
      "/v1/default/banks?": { status: 200, body: { banks: [{ bank_id: BANK, fact_count: 0 }], total: 1 } },
      "/documents?limit=1": { status: 200, body: { items: [], total: 0 } },
    });
    const overview = await collectOverview(deps());
    expect(overview.records!.facts).toBe(0);
    expect(overview.records!.documents).toBe(0);
    expect(formatOverview(overview)).toContain("0 facts · 0 documents");
  });

  // CONTROL: the thrown path PR #29 fixed still reads as unknown.
  it("keeps a thrown listing/document read unknown", async () => {
    await serve({
      "/v1/default/banks?": { status: 503, body: { error: "listing down" } },
      "/documents?limit=1": { status: 503, body: { error: "documents down" } },
    });
    const overview = await collectOverview(deps());
    expect(overview.records!.facts).toBeNull();
    expect(overview.records!.documents).toBeNull();
    expect(formatOverview(overview)).toContain("— facts");
  });
});
