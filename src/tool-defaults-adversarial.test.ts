import NativeSchema from "@deepseek-ai/schemastery";
import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import { Config, toRuntimeConfig } from "./settings";
import { normalizeToolDefaults, validToolDefaults } from "./tool-settings";
import { mergeToolDefaults } from "../vendor/coding-agents/src/core/tool-defaults";
import { buildKnowledgeTools } from "../vendor/coding-agents/src/core/knowledge-tools";
import type { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";

// The Settings wire strips host volatile wrappers before browser-side schema evaluation.
function browserSchema() {
  const schema = new NativeSchema(JSON.parse(JSON.stringify(Config.toJSON())));
  const strip = (node: NativeSchema) => {
    delete node.meta.volatile;
    for (const child of Object.values(node.dict ?? {})) strip(child);
    if (node.inner) strip(node.inner);
    for (const child of node.list ?? []) strip(child);
  };
  strip(schema);
  return new NativeSchema(JSON.parse(JSON.stringify(schema.toJSON())));
}

// Deliberately keep this matrix separate from UI/control tests: persisted policy is untrusted JSON.
const invalidPolicies: [string, unknown][] = [
  ["null namespace", null], ["array namespace", []], ["string namespace", "{}"],
  ["null tool", { hindsight_search_pages: null }],
  ["array tool", { hindsight_search_pages: [] }],
  ["JSON constructor tool", JSON.parse('{"constructor":{}}')],
  ["JSON prototype tool", JSON.parse('{"prototype":{}}')],
  ["JSON constructor option", JSON.parse('{"hindsight_search_pages":{"constructor":1}}')],
  ["JSON prototype option", JSON.parse('{"hindsight_search_pages":{"prototype":1}}')],
  ["required page id", { hindsight_read_page: { page_id: "p" } }],
  ["required span id", { hindsight_read_compacted: { span_id: "seq:1" } }],
  ["required write content", { hindsight_ingest_document: { content: "body" } }],
  ["canonical recall budget", { hindsight_recall_facts: { budget: "low" } }],
  ["canonical recall token cap", { hindsight_recall_facts: { max_tokens: 100 } }],
  ["numeric string", { hindsight_search_pages: { limit: "7" } }],
  ["NaN integer", { hindsight_search_pages: { limit: NaN } }],
  ["infinite integer", { hindsight_search_pages: { timeout_ms: Infinity } }],
  ["unsafe integer", { hindsight_list_pages: { limit: Number.MAX_SAFE_INTEGER + 1 } }],
  ["boolean as integer", { hindsight_list_compacted: { limit: true } }],
  ["number as boolean", { hindsight_list_pages: { include_descriptions: 0 } }],
  ["null boolean", { hindsight_read_page: { include_metadata: null } }],
  ["invalid format", { hindsight_read_compacted: { response_format: "compact" } }],
  ["duplicate selector", { hindsight_recall_facts: { types: ["world", "world"] } }],
  ["too many selectors", { hindsight_recall_facts: { types: ["world", "experience", "observation", "world"] } }],
  ["scalar selector", { hindsight_recall_facts: { types: "world" } }],
  ["nonstring selector", { hindsight_recall_facts: { types: [1] } }],
];

describe("additional adversarial tool-default boundaries", () => {
  it.each(invalidPolicies)("rejects %s without coercion", (_label, policy) => {
    expect(() => normalizeToolDefaults(policy)).toThrow();
    expect(validToolDefaults(policy)).toBe(false);
    expect(() => toRuntimeConfig({ ownedFields: '["toolDefaults"]', toolDefaults: policy as never })).toThrow();
  });

  it.each([
    ["hindsight_search_pages", "limit", 1, 100],
    ["hindsight_search_knowledge_pages", "timeout_ms", 500, 600000],
    ["hindsight_list_pages", "limit", 1, 1000],
    ["hindsight_list_compacted", "limit", 1, 1000],
  ] as const)("keeps inclusive hydrated integer bounds for %s.%s", (tool, key, min, max) => {
    const schema = browserSchema();
    for (const value of [min, max]) {
      const policy = { [tool]: { [key]: value } };
      expect(schema({ toolDefaults: policy }).toolDefaults).toEqual(policy);
      expect(normalizeToolDefaults(policy)).toEqual(policy);
    }
    for (const value of [min - 1, max + 1, min + 0.5]) {
      expect(() => schema({ toolDefaults: { [tool]: { [key]: value } } })).toThrow();
    }
  });

  it("keeps JSON hydration declarative but checks selector uniqueness at the runtime boundary", () => {
    const serialized = JSON.stringify(Config.toJSON());
    expect(serialized).not.toContain('"callback"');
    const schema = browserSchema();
    const policy = { hindsight_recall_facts: { types: ["observation", "world", "experience"] } };
    expect(schema({ toolDefaults: policy }).toolDefaults).toEqual(policy);
    // Native array min/max is not a uniqueness constraint; normalization is the final authority.
    const duplicate = schema({ toolDefaults: { hindsight_recall_facts: { types: ["world", "world"] } } });
    expect(() => toRuntimeConfig({ ...duplicate, ownedFields: '["toolDefaults"]' })).toThrow();
  });

  it.each([
    [{ kind: "code" }, { types: ["experience"] }, { types: ["experience"] }],
    [{ types: ["world"] }, { kind: "all" }, { kind: "all" }],
    [{ kind: "code" }, { kind: undefined }, { kind: "code" }],
    [{ types: ["world"] }, { types: undefined, query: "q" }, { types: ["world"], query: "q" }],
  ])("merges selector groups without stale selectors: defaults=%j args=%j", (configured, args, expected) => {
    expect(mergeToolDefaults("hindsight_recall_facts", args, { hindsight_recall_facts: configured })).toEqual(expected);
  });

  it("does not alias or mutate policy arrays while normalizing and merging", () => {
    const input = { hindsight_recall_facts: { types: ["world"] }, hindsight_search_pages: { limit: 3 } };
    const normalized = normalizeToolDefaults(input);
    (normalized.hindsight_recall_facts!.types as string[]).push("experience");
    expect(input.hindsight_recall_facts.types).toEqual(["world"]);
    const args = { limit: 100, timeout_ms: undefined };
    expect(mergeToolDefaults("hindsight_search_pages", args, input)).toEqual({ limit: 100 });
    expect(args).toEqual({ limit: 100, timeout_ms: undefined });
    expect(mergeToolDefaults("hindsight_search_knowledge_pages", {}, input)).toEqual({});
  });

  it("keeps list/read aliases isolated in real handlers and required fields required in published schemas", async () => {
    const client = {
      listPages: vi.fn(async () => ({ items: [{ id: "p", name: "Page", description: "details" }] })),
      getPage: vi.fn(async () => ({ id: "p", name: "Page", body: "FULL", tags: ["tag"] })),
    } as unknown as HindsightClient;
    const specs = buildKnowledgeTools(client, "bank", { toolDefaults: {
      hindsight_list_pages: { include_descriptions: false },
      hindsight_read_page: { include_metadata: false },
      hindsight_ingest_document: { response_format: "compact" },
    } });
    const spec = (name: string) => specs.find(s => s.name === name)!;
    const call = async (name: string, args = {}) => JSON.parse((await spec(name).handler(args)).content[0]!.text);
    expect((await call("hindsight_list_pages")).items[0]).not.toHaveProperty("description");
    expect((await call("hindsight_list_knowledge_pages")).items[0]).toHaveProperty("description", "details");
    expect(await call("hindsight_read_page", { page_id: "p" })).not.toHaveProperty("tags");
    expect(await call("hindsight_read_knowledge_page", { page_id: "p" })).toHaveProperty("tags", ["tag"]);
    for (const name of ["hindsight_search_pages", "hindsight_read_page", "hindsight_reflect", "hindsight_capture_initiative", "hindsight_ingest_document"]) {
      expect(z.object(spec(name).inputSchema).safeParse({}).success, name).toBe(false);
    }
  });
});
