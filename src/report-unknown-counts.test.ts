/**
 * REGRESSION (unknown counts) - a count the server did not answer must read as unknown, never as 0.
 *
 * THE CONTRACT (src/inspect.ts, module header): "FAILURE-TOLERANT. One unreachable endpoint must
 * not blank the report: a failed lookup becomes `—` and the rest still prints." The module already
 * states the rule for its own counters: "a class the server did not report ... is `null` -- never
 * 0, which is a real count" (BankStats). README: "prints a counter the server did not report as
 * `—` -- a zero it did report stays 0".
 *
 * THE BUG. `collectRecords` and `collectBank` collapsed an unanswerable count to 0
 * (`row?.factCount ?? 0`, `documents ?? 0`), so a broken bank listing or a bank outside the first
 * `limit=200` page printed "0 facts", "written - (0 facts)" and "documents 0" for a bank the report
 * never read. The same output already said "projects - (the server did not answer)" next to it.
 */
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { bankPolicyOf } from "./bank-policy";
import {
  collectBank,
  collectOverview,
  formatBank,
  formatOverview,
  type InspectApi,
  type InspectDeps,
} from "./inspect";

const BANK = "coding-agent::proj-a";
const cfg = resolveConfig({
  serverMode: "self-hosted",
  apiUrl: "http://127.0.0.1:9",
  bankId: BANK,
  bankIdTemplate: "coding-agent::{gitProject}",
});

/** The server answers documents/pages, but the bank listing fails - a 5xx on one endpoint. */
function depsWithBrokenListing(): InspectDeps {
  const api: InspectApi = {
    banks: async () => {
      throw new Error("HTTP 503 from /v1/default/banks");
    },
    documentCount: async () => 7,
    documents: async () => ({ total: 7, items: [] }),
    pages: async () => ["decisions", "handover"],
    activeOperations: async () => 0,
    health: async () => false,
    stats: async () => "unreadable",
  };
  return { api, policy: bankPolicyOf(cfg, BANK), cfg, directory: "/tmp/proj-a", bankId: BANK };
}

describe("a count the server did not answer is unknown, not zero", () => {
  it("keeps the fact count unknown when the listing did not answer", async () => {
    const overview = await collectOverview(depsWithBrokenListing());
    expect(overview.records).not.toBeNull();
    expect(overview.records!.facts).toBeNull();
    const text = formatOverview(overview);
    expect(text).not.toContain("0 facts");
    expect(text).toContain("projects  — (the server did not answer)");
  });

  it("keeps the document count unknown when that request did not answer", async () => {
    const deps = depsWithBrokenListing();
    deps.api.documentCount = async () => {
      throw new Error("HTTP 500 from /documents");
    };
    const overview = await collectOverview(deps);
    expect(overview.records!.documents).toBeNull();
    expect(formatOverview(overview)).not.toContain("0 documents");
  });

  it("keeps the page count unknown when that request did not answer", async () => {
    const deps = depsWithBrokenListing();
    deps.api.pages = async () => {
      throw new Error("HTTP 500 from /pages");
    };
    const overview = await collectOverview(deps);
    expect(overview.records!.pages).toBeNull();
    expect(formatOverview(overview)).toContain("— knowledge pages");
  });

  it("does not claim a bank it never listed has zero facts and zero documents", async () => {
    const deps = depsWithBrokenListing();
    deps.api.documentCount = async () => {
      throw new Error("HTTP 500 from /documents");
    };
    const detail = await collectBank(deps, BANK);
    expect(detail.factCount).toBeNull();
    expect(detail.documents).toBeNull();
    const text = formatBank(detail);
    expect(text).not.toContain("(0 facts)");
    expect(text).not.toContain("documents  0");
  });

  // CONTROL: a count the server answered stays a count, and a real zero stays zero.
  it("keeps reported zeros as zeros", async () => {
    const deps = depsWithBrokenListing();
    deps.api.banks = async () => ({
      total: 1,
      banks: [{ bankId: BANK, factCount: 0, lastWriteAt: "2026-01-02T03:04:05Z" }],
    });
    deps.api.documentCount = async () => 0;
    deps.api.pages = async () => [];
    const overview = await collectOverview(deps);
    expect(overview.records!.facts).toBe(0);
    expect(overview.records!.documents).toBe(0);
    expect(overview.records!.pages).toBe(0);
    const text = formatOverview(overview);
    expect(text).toContain("0 facts · 0 documents · 0 knowledge pages");

    const detail = await collectBank(deps, BANK);
    expect(detail.factCount).toBe(0);
    expect(detail.documents).toBe(0);
    expect(formatBank(detail)).toContain("(0 facts)");
    expect(formatBank(detail)).toContain("documents  0");
  });

  // CONTROL: an answered document count is still shown even when the listing failed.
  it("keeps an answered document count when only the listing failed", async () => {
    const detail = await collectBank(depsWithBrokenListing(), BANK);
    expect(detail.factCount).toBeNull();
    expect(detail.documents).toBe(7);
    expect(formatBank(detail)).toContain("documents  7");
  });
});
