/**
 * REGRESSION (hidden-banks count) - `/hindsight banks` must count every bank on the server that
 * this profile does not manage, not only the ones that happen to fit in one listing page.
 *
 * THE CONTRACT. `BanksReport.hidden` is "How many of the server's banks are outside this profile's
 * managed set" (src/inspect.ts). The sibling surface that shows the same number to the page spells
 * out the arithmetic: `total` is the server's own count and the listing window may hold fewer rows,
 * so `hidden` is derived from `total`, not from `every.length` (src/bank-admin.ts,
 * src/library-contract.ts). The report's own header already prints `of ${total} on this server`.
 *
 * WHY IT MATTERS. On a 300-bank server the report printed "199 more bank(s)" while the page, using
 * the same answer, printed 299. The number people read to learn "how much more memory is out there"
 * was short by every bank beyond the first page.
 */
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { bankPolicyOf } from "./bank-policy";
import { collectBanks, formatBanks, runInspect, type BankRow, type InspectApi, type InspectDeps } from "./inspect";

const MANAGED = "coding-agent::proj-a";
const cfg = resolveConfig({
  serverMode: "self-hosted",
  apiUrl: "http://127.0.0.1:9",
  bankId: MANAGED,
  bankIdTemplate: "coding-agent::{gitProject}",
});

/** A server with `total` banks, of which one `limit=200` page is returned. */
function depsWith(total: number, listed: number): InspectDeps {
  const rows: BankRow[] = Array.from({ length: listed }, (_, i) => ({
    bankId: i === 0 ? MANAGED : `other-project-${String(i).padStart(3, "0")}`,
    factCount: i === 0 ? 42 : 1,
    lastWriteAt: "2026-01-02T03:04:05Z",
  }));
  const api: InspectApi = {
    banks: async () => ({ total, banks: rows }),
    documentCount: async () => 0,
    documents: async () => ({ total: 0, items: [] }),
    pages: async () => [],
    activeOperations: async () => 0,
    health: async () => true,
    stats: async () => "not-found",
  };
  return { api, policy: bankPolicyOf(cfg, MANAGED), cfg, directory: "/tmp/proj-a", bankId: MANAGED };
}

describe("the banks report counts every server bank it cannot show", () => {
  it("derives hidden from the server's total, not from the listing window", async () => {
    const report = await collectBanks(depsWith(300, 200));
    expect(report.total).toBe(300);
    expect(report.shown.map((row) => row.bankId)).toEqual([MANAGED]);
    // 299 of the server's 300 banks are not managed here; one page only carried 200 rows.
    expect(report.hidden).toBe(299);
  });

  it("renders the same number in the text report", async () => {
    const text = formatBanks(await collectBanks(depsWith(300, 200)));
    expect(text).toContain("of 300 on this server");
    expect(text).toContain("299 more bank(s) on this server are not managed by this profile");
  });

  it("answers the command surface with the same total (runInspect)", async () => {
    const text = await runInspect(depsWith(300, 200), { kind: "banks" });
    expect(text).toContain("299 more bank(s) on this server are not managed by this profile");
  });

  // CONTROL: when the whole server fits in one page, the window length and `total` agree, so the
  // count is unchanged. The fix must not move it.
  it("leaves the count alone when the whole server fits in one page", async () => {
    const report = await collectBanks(depsWith(200, 200));
    expect(report.total).toBe(200);
    expect(report.hidden).toBe(199);
    expect(formatBanks(report)).toContain("199 more bank(s)");
  });
});
