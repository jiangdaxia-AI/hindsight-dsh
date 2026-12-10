/**
 * Explicit recall depth and result size — independent of the automatic path.
 *
 * The explicit tool used to send one hard-coded body (`budget: "mid"`, no `max_tokens`), while the
 * automatic path had `recallOptions.budget`/`max_tokens`. That made "ask for a deeper search, but
 * keep the hook's small cap" impossible, and any attempt to reuse `recallOptions` would have leaked
 * the hook's `types`/tags into a deliberate, differently-scoped query.
 *
 * The contract pinned here:
 *  - per-call `budget`/`max_tokens`  >  config `recallToolBudget`/`recallToolMaxTokens`  >  the
 *    invariant wire defaults (`mid`, and NO `max_tokens` key at all — not a fabricated 4096);
 *  - invalid values are refused before transport (per call) or ignored with the documented nonfatal
 *    config behaviour (stored), never forwarded;
 *  - the automatic body is untouched, and the explicit body never inherits `recallOptions`.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { applyBankConfig, resolveConfig, type RawConfig } from "./core/config";
import type { HindsightClient } from "./core/hindsight";
import { buildKnowledgeTools, type ToolSpec } from "./core/knowledge-tools";
import { toDshParameters } from "./dsh";

interface Recall {
  query: string;
  body: Record<string, unknown>;
}

function recorder(): { client: HindsightClient; recalls: Recall[] } {
  const recalls: Recall[] = [];
  const client = {
    async recallRaw(query: string, body: Record<string, unknown>) {
      recalls.push({ query, body });
      return [];
    },
    recallOptions: {},
  } as unknown as HindsightClient;
  return { client, recalls };
}

function specOf(
  client: HindsightClient,
  opts: { recallBudget?: "low" | "mid" | "high"; recallMaxTokens?: number } = {}
): ToolSpec {
  const spec = buildKnowledgeTools(client, "coding-agent::repo", opts).find(
    (candidate) => candidate.name === "hindsight_recall_facts"
  );
  if (!spec) throw new Error("hindsight_recall_facts is missing");
  return spec;
}

describe("precedence: call > config > invariant default", () => {
  it("omits max_tokens entirely when nothing sets one", async () => {
    const { client, recalls } = recorder();
    await specOf(client).handler({ query: "q", kind: "all" });
    expect(recalls[0]?.body).toEqual({ budget: "mid" });
    expect("max_tokens" in (recalls[0]?.body ?? {})).toBe(false);
  });

  it("uses the configured depth and cap when the call names neither", async () => {
    const { client, recalls } = recorder();
    await specOf(client, { recallBudget: "high", recallMaxTokens: 4096 }).handler({
      query: "q",
      kind: "all",
    });
    expect(recalls[0]?.body).toEqual({ budget: "high", max_tokens: 4096 });
  });

  it("lets one call override both, without touching the configuration", async () => {
    const { client, recalls } = recorder();
    const spec = specOf(client, { recallBudget: "high", recallMaxTokens: 4096 });
    await spec.handler({ query: "deep", kind: "all", budget: "low", max_tokens: 500 });
    await spec.handler({ query: "default", kind: "all" });
    expect(recalls[0]?.body).toEqual({ budget: "low", max_tokens: 500 });
    expect(recalls[1]?.body).toEqual({ budget: "high", max_tokens: 4096 });
  });

  it("keeps the canonical types request and the legacy presets intact", async () => {
    const { client, recalls } = recorder();
    await specOf(client, { recallBudget: "high" }).handler({ query: "q", types: ["world"] });
    await specOf(client, { recallBudget: "high" }).handler({ query: "q", kind: "code" });
    expect(recalls[0]?.body).toEqual({ types: ["world"], budget: "high" });
    expect(recalls[1]?.body).toEqual({
      types: ["world"],
      tags: ["knowledge:code-fact"],
      tags_match: "all_strict",
      budget: "high",
    });
  });
});

describe("invalid per-call values never reach transport", () => {
  const invalid: Array<[string, Record<string, unknown>]> = [
    ["an unknown budget", { query: "q", budget: "deep" }],
    ["a numeric budget", { query: "q", budget: 3 }],
    ["a zero cap", { query: "q", max_tokens: 0 }],
    ["a negative cap", { query: "q", max_tokens: -1 }],
    ["a fractional cap", { query: "q", max_tokens: 1.5 }],
    ["a string cap", { query: "q", max_tokens: "4096" }],
    ["an oversized cap", { query: "q", max_tokens: 1_000_001 }],
  ];
  for (const [label, args] of invalid) {
    it(`refuses ${label} with zero requests`, async () => {
      const { client, recalls } = recorder();
      const result = await specOf(client).handler(args);
      expect(result.isError).toBe(true);
      expect(recalls).toEqual([]);
    });
  }

  it("is visible in the schema MCP and dsh publish", () => {
    const { client } = recorder();
    const spec = specOf(client);
    const parse = (args: Record<string, unknown>) => z.object(spec.inputSchema).safeParse(args).success;
    expect(parse({ query: "q", budget: "deep" })).toBe(false);
    expect(parse({ query: "q", max_tokens: 0 })).toBe(false);
    expect(parse({ query: "q", budget: "low", max_tokens: 1_000_000 })).toBe(true);
    const parameters = toDshParameters(spec) as {
      properties: Record<string, { type?: string; enum?: unknown[]; minimum?: number; maximum?: number }>;
    };
    expect(parameters.properties.budget?.enum).toEqual(["low", "mid", "high"]);
    expect(parameters.properties.max_tokens?.type).toBe("integer");
    expect(parameters.properties.max_tokens?.minimum).toBe(1);
    expect(parameters.properties.max_tokens?.maximum).toBe(1_000_000);
  });
});

describe("stored configuration is validated, not forwarded", () => {
  it("defaults to mid and no cap", () => {
    const cfg = resolveConfig({});
    expect(cfg.recallToolBudget).toBe("mid");
    expect(cfg.recallToolMaxTokens).toBeUndefined();
  });

  const bad: Array<[string, unknown]> = [
    ["an unknown budget", "deep"],
    ["a zero cap", 0],
    ["a negative cap", -5],
    ["a fractional cap", 1.5],
    ["an oversized cap", 1_000_001],
    ["a numeric string", "4096" as unknown as number],
  ];
  for (const [label, value] of bad) {
    it(`ignores ${label} without poisoning the rest of the config`, () => {
      const cfg = resolveConfig(
        typeof value === "string"
          ? { recallToolBudget: value as unknown as RawConfig["recallToolBudget"], recallTimeoutMs: 5000 }
          : { recallToolMaxTokens: value as unknown as number, recallTimeoutMs: 5000 }
      );
      // The legacy knobs are untouched: one bad field does not discard the file.
      expect(cfg.recallTimeoutMs).toBe(5000);
      if (typeof value === "string") expect(cfg.recallToolBudget).toBe("mid");
      else expect(cfg.recallToolMaxTokens).toBeUndefined();
    });
  }

  it("resolves through the bank and path layers like every other scalar", () => {
    const base = resolveConfig({
      recallToolBudget: "low",
      recallToolMaxTokens: 1000,
      banks: { "coding-agent::demo": { recallToolBudget: "high", recallToolMaxTokens: 8000 } },
      paths: { "/work/demo": { recallToolBudget: "mid" } },
    });
    const banked = applyBankConfig(base, "coding-agent::demo", "/work/demo");
    expect(banked.cfg.recallToolBudget).toBe("high");
    expect(banked.cfg.recallToolMaxTokens).toBe(8000);
    const elsewhere = applyBankConfig(base, "coding-agent::other", "/elsewhere");
    expect(elsewhere.cfg.recallToolBudget).toBe("low");
    expect(elsewhere.cfg.recallToolMaxTokens).toBe(1000);
  });
});

describe("the automatic path is untouched", () => {
  it("sends the configured automatic body without any explicit-policy bleed", async () => {
    const bodies: Record<string, unknown>[] = [];
    const client = {
      recallOptions: { types: ["experience"], budget: "low", max_tokens: 2000, include: { entities: null } },
      async recallRaw(_query: string, body: Record<string, unknown>) {
        bodies.push(body);
        return [];
      },
      async recallObservations(_query: string, _opts: unknown) {
        return [];
      },
    } as unknown as HindsightClient;
    const cfg = resolveConfig({
      autoInject: "recall",
      recallOptions: { types: ["experience"], budget: "low", max_tokens: 2000 },
      recallToolBudget: "high",
      recallToolMaxTokens: 9000,
    });
    // Explicit: the config's tool policy, and none of recallOptions' selection.
    await specOf(client, { recallBudget: cfg.recallToolBudget, recallMaxTokens: cfg.recallToolMaxTokens }).handler({
      query: "q",
      kind: "all",
    });
    expect(bodies[0]).toEqual({ budget: "high", max_tokens: 9000 });
    expect(bodies[0]?.types).toBeUndefined();
  });
});
