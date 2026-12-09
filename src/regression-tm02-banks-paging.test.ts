/**
 * REGRESSION (DSH-TM-02) — a bank listing window is not the server's bank list.
 *
 * THE CONTRACT. `BanksReport.hidden` is "How many of the server's banks are outside this profile's
 * managed set", and `formatBanks` renders that count as other profiles' memories
 * ("N more bank(s) on this server are not managed by this profile"). The list endpoint's `total`
 * counts every bank and ignores limit/offset (Hindsight's own paging contract), so reading ONE
 * `?limit=200` page and subtracting `shown.length` from `total` labels every managed bank past that
 * page as foreign — and, mirrored, hides a managed bank that sorts beyond the page.
 *
 * THE FIX. Read the listing across its documented `offset` pages (bounded, progress-safe) and take
 * `hidden` from the managed set that was actually read. A server that ignores `offset` (it answers
 * the same page again) must not spin: a page that adds no new id ends the loop, and the count stays
 * the pre-paging answer (`total - managedShown`) rather than claiming an unread tail.
 */
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { listLibraries } from "./bank-admin";
import { collectBanks, createInspectApi, formatBanks, type InspectDeps, type InspectTransport } from "./inspect";

const PAGE = 200;
const ids = (count: number): string[] => Array.from({ length: count }, (_, i) => `mine::repo-${String(i).padStart(3, "0")}`);

/** A server whose listing honours the documented limit/offset paging (or, optionally, ignores offset). */
function listing(bankIds: string[], opts: { ignoreOffset?: boolean } = {}): { transport: InspectTransport; asked: string[] } {
  const asked: string[] = [];
  const rows = bankIds.map((bank_id, i) => ({ bank_id, fact_count: i, last_write_at: `2026-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z` }));
  const transport: InspectTransport = {
    apiUrl: "http://127.0.0.1:9077",
    async req(_method, url) {
      asked.push(url);
      if (url.includes("/documents")) return new Response(JSON.stringify({ total: 0 }), { status: 200 });
      const parsed = new URL(url);
      const offset = opts.ignoreOffset === true ? 0 : Number(parsed.searchParams.get("offset") ?? 0);
      const limit = Number(parsed.searchParams.get("limit") ?? PAGE);
      return new Response(JSON.stringify({ banks: rows.slice(offset, offset + limit), total: rows.length }), { status: 200 });
    },
  };
  return { transport, asked };
}

function inspectDeps(transport: InspectTransport, allowed: string[]): InspectDeps {
  const cfg = resolveConfig({ serverMode: "self-hosted", apiUrl: "http://127.0.0.1:9077", manageBanks: allowed });
  return {
    api: createInspectApi(transport),
    policy: { current: allowed[0] ?? "", allowed },
    cfg,
    directory: "/tmp/repo",
    bankId: allowed[0] ?? "",
  };
}

describe("DSH-TM-02 the banks report reads the whole managed set, not one window", () => {
  it("calls none of the profile's own banks foreign on a server larger than one page", async () => {
    const all = ids(260);
    const { transport, asked } = listing(all);
    const report = await collectBanks(inspectDeps(transport, all));
    // Every bank on this server is named by this profile: none is "outside the managed set".
    expect(report.shown).toHaveLength(260);
    expect(report.hidden).toBe(0);
    const text = formatBanks(report);
    expect(text).toContain("260 managed here (of 260 on this server)");
    expect(text).not.toMatch(/not managed by this profile/);
    // It paged by the documented parameter, and the first request kept the historical URL.
    expect(asked[0]).toContain("/v1/default/banks?limit=200");
    expect(asked.some((url) => url.includes("offset=200"))).toBe(true);
  });

  it("the settings card's listing pages the same way", async () => {
    const all = ids(230);
    const { transport } = listing(all);
    const listed = await listLibraries(transport, { current: all[0]!, allowed: all });
    expect(listed.libraries).toHaveLength(230);
    expect(listed.total).toBe(230);
    expect(listed.hidden).toBe(0);
    expect(listed.libraries.filter((row) => row.canDelete)).toHaveLength(1);
  });

  it("is progress-safe against a server that ignores offset", async () => {
    const all = ids(300);
    const { transport, asked } = listing(all, { ignoreOffset: true });
    // ONE managed bank, one 200-row page repeated: the unread tail is not claimed as foreign by
    // inventing rows, and the read ends instead of looping on the same page.
    const report = await collectBanks(inspectDeps(transport, [all[0]!]));
    expect(report.shown).toHaveLength(1);
    expect(report.hidden).toBe(299);
    expect(asked.length).toBeLessThan(10);
  });

  it("control: a server that fits in one page keeps the pre-paging count", async () => {
    const all = ids(3);
    const report = await collectBanks(inspectDeps(listing(all).transport, [all[0]!]));
    expect(report.shown).toHaveLength(1);
    expect(report.total).toBe(3);
    expect(report.hidden).toBe(2);
    expect(formatBanks(report)).toContain("2 more bank(s) on this server are not managed by this profile");
  });
});
