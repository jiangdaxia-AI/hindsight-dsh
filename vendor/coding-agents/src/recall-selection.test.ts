/**
 * `hindsight_recall_facts` — canonical fact-type selection.
 *
 * The explicit recall tool had only the semantic presets (`kind`: all/code/preference/experience),
 * which cannot express "world facts about X" or a mixed class set, and conflates a fact TYPE with a
 * provenance TAG (`code`). This suite pins the new contract and, just as importantly, the old one:
 *
 *  - `types` is the API's own `types` field: optional, 1..3 distinct canonical classes.
 *  - `types` and an explicitly supplied `kind` are mutually exclusive. Mixing them would either
 *    narrow `kind=all` behind the caller's back or silently drop one selector; both are refused
 *    BEFORE any request is built (zero HTTP).
 *  - Legacy `kind` values keep their exact request bodies, including `unknown → all`.
 *  - The dsh native registrar's string-only projection could not carry an array or an integer at
 *    all; the projection must publish the real shape, and the handler must validate it on that
 *    path too (dsh does not run the MCP SDK's Zod parse).
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { HindsightClient } from "./core/hindsight";
import { buildKnowledgeTools, type ToolSpec } from "./core/knowledge-tools";
import { toDshParameters } from "./dsh";

interface Recall {
  query: string;
  body: Record<string, unknown>;
  timeoutMs: number | undefined;
}

function recorder(): { client: HindsightClient; recalls: Recall[] } {
  const recalls: Recall[] = [];
  const client = {
    async recallRaw(query: string, body: Record<string, unknown>, opts: { timeoutMs?: number }) {
      recalls.push({ query, body, timeoutMs: opts.timeoutMs });
      return ["a memory"];
    },
  } as unknown as HindsightClient;
  return { client, recalls };
}

function recallSpec(client: HindsightClient): ToolSpec {
  const spec = buildKnowledgeTools(client, "coding-agent::repo", {}).find(
    (candidate) => candidate.name === "hindsight_recall_facts"
  );
  if (!spec) throw new Error("hindsight_recall_facts is missing from the tool list");
  return spec;
}

/** The tool as MCP sees it: the SDK parses this raw shape before the handler runs. */
function parseArgs(spec: ToolSpec, args: Record<string, unknown>) {
  return z.object(spec.inputSchema).safeParse(args);
}

describe("canonical fact types select the request body directly", () => {
  it("sends one class, with no tag filter and the explicit default budget", async () => {
    const { client, recalls } = recorder();
    await recallSpec(client).handler({ query: "how is auth wired", types: ["world"] });
    expect(recalls).toHaveLength(1);
    expect(recalls[0]?.body).toEqual({ types: ["world"], budget: "mid" });
    expect(recalls[0]?.query).toBe("how is auth wired");
  });

  it("sends a mixed class set in the caller's order", async () => {
    const { client, recalls } = recorder();
    await recallSpec(client).handler({ query: "q", types: ["experience", "observation"] });
    expect(recalls[0]?.body).toEqual({ types: ["experience", "observation"], budget: "mid" });
  });

  it("accepts all three canonical classes", async () => {
    const { client, recalls } = recorder();
    await recallSpec(client).handler({ query: "q", types: ["world", "experience", "observation"] });
    expect(recalls[0]?.body.types).toEqual(["world", "experience", "observation"]);
  });
});

describe("invalid selectors are refused before any request", () => {
  const invalid: Array<[string, Record<string, unknown>]> = [
    ["types together with an explicit kind", { query: "q", kind: "all", types: ["world"] }],
    ["types together with a preset kind", { query: "q", kind: "code", types: ["world"] }],
    ["an empty list", { query: "q", types: [] }],
    ["a duplicate class", { query: "q", types: ["world", "world"] }],
    ["an unknown class", { query: "q", types: ["facts"] }],
    ["a non-array value", { query: "q", types: "world" }],
    ["a non-string member", { query: "q", types: ["world", 7] }],
  ];

  for (const [label, args] of invalid) {
    it(`rejects ${label}`, async () => {
      const { client, recalls } = recorder();
      const result = await recallSpec(client).handler(args);
      expect(recalls).toEqual([]);
      expect(result.isError).toBe(true);
    });
  }

  it("is enforced by the schema MCP itself parses, for every single-field violation", () => {
    const { client } = recorder();
    const spec = recallSpec(client);
    // Cross-field exclusion (types XOR kind) cannot be expressed in an MCP input SHAPE, so it is
    // the handler's — and the handler test above proves it costs zero HTTP.
    const fieldLevel = invalid.filter(([, args]) => !("kind" in args && "types" in args));
    for (const [label, args] of fieldLevel) {
      expect(parseArgs(spec, args).success, label).toBe(false);
    }
    expect(parseArgs(spec, { query: "q", types: ["world", "experience"] }).success).toBe(true);
  });
});

describe("the legacy presets keep their exact bodies", () => {
  const cases: Array<[Record<string, unknown> | undefined, Record<string, unknown>]> = [
    [undefined, { budget: "mid" }],
    [{ kind: "all" }, { budget: "mid" }],
    [{ kind: "code" }, { types: ["world"], tags: ["knowledge:code-fact"], tags_match: "all_strict", budget: "mid" }],
    [{ kind: "preference" }, { types: ["observation"], budget: "mid" }],
    [{ kind: "experience" }, { types: ["experience"], budget: "mid" }],
    // A typo still widens to the whole bank rather than returning nothing.
    [{ kind: "expierence" }, { budget: "mid" }],
  ];

  for (const [args, body] of cases) {
    it(`sends ${JSON.stringify(args ?? {})} unchanged`, async () => {
      const { client, recalls } = recorder();
      await recallSpec(client).handler({ query: "q", ...(args ?? {}) });
      expect(recalls[0]?.body).toEqual(body);
    });
  }

  it("still applies the caller's query last", async () => {
    const { client, recalls } = recorder();
    await recallSpec(client).handler({ query: "the real question", kind: "all" });
    expect(recalls[0]?.body).toEqual({ budget: "mid" });
  });
});

describe("dsh's native projection carries the real parameter shapes", () => {
  it("publishes an array of the canonical enum for types", () => {
    const { client } = recorder();
    const parameters = toDshParameters(recallSpec(client)) as {
      type: string;
      properties: Record<string, { type?: string; enum?: unknown[]; items?: { enum?: unknown[] }; minItems?: number; maxItems?: number; description?: string }>;
      required?: string[];
    };
    const types = parameters.properties.types;
    expect(types?.type).toBe("array");
    expect(types?.items?.enum).toEqual(["observation", "world", "experience"]);
    expect(types?.minItems).toBe(1);
    expect(types?.maxItems).toBe(3);
    expect(types?.description).toBeTruthy();
    // Optional stays optional, and query stays required.
    expect(parameters.required).toEqual(["query"]);
    expect(parameters.properties.kind?.type).toBe("string");
  });

  it("projects every tool in the suite without throwing", () => {
    const { client } = recorder();
    const specs = buildKnowledgeTools(client, "coding-agent::repo", {});
    // Nine shared specs. dsh registers two more of its own (hindsight_list_compacted /
    // hindsight_read_compacted), which are hand-written in dsh.ts and never pass through here.
    expect(specs.map(spec => spec.name)).toEqual(expect.arrayContaining([
      "hindsight_search_pages", "hindsight_list_pages", "hindsight_read_page",
      "hindsight_search_knowledge_pages", "hindsight_list_knowledge_pages", "hindsight_read_knowledge_page",
    ]));
    expect(new Set(specs.map(spec => spec.name)).size).toBe(specs.length);
    for (const spec of specs) {
      const schema = toDshParameters(spec) as { properties: Record<string, { type?: string }> };
      for (const [name, property] of Object.entries(schema.properties)) {
        expect(property.type, `${spec.name}.${name}`).toMatch(/^(string|integer|number|array|boolean)$/);
      }
    }
  });

  it("validates native args at the shared handler, which dsh calls without a Zod parse", async () => {
    const { client, recalls } = recorder();
    const spec = recallSpec(client);
    // Exactly what `execute` hands the spec: plain JSON from the host.
    const rejected = await spec.handler({ query: "q", types: ["observations"] });
    expect(rejected.isError).toBe(true);
    expect(recalls).toEqual([]);
    const accepted = await spec.handler({ query: "q", types: ["observation"] });
    expect(accepted.isError).toBeUndefined();
    expect(recalls[0]?.body).toEqual({ types: ["observation"], budget: "mid" });
  });
});
