import z from "@deepseek-ai/schemastery";
import { describe, expect, it } from "vitest";
import { Config, toRuntimeConfig } from "./settings";
import { DEFAULT_SETTINGS } from "./fields";
import { normalizeToolDefaults, sameToolDefaults, type ToolDefaults } from "./tool-settings";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { effectiveConfigOf } from "./config-view";
import { parseEffectiveConfig } from "./config-contract";

function browserSchema(): z {
  const schema = new z(JSON.parse(JSON.stringify(Config.toJSON())));
  const walk = (node: z) => {
    delete node.meta.volatile;
    for (const child of Object.values(node.dict ?? {})) walk(child);
    if (node.inner) walk(node.inner);
    for (const child of node.list ?? []) walk(child);
  };
  walk(schema);
  expect(JSON.stringify(schema.toJSON())).not.toContain('"callback"');
  return new z(JSON.parse(JSON.stringify(schema.toJSON())));
}
const prefs = { hindsight_search_pages: { limit: 7, timeout_ms: 500 }, hindsight_recall_facts: { types: ["world"] } };
describe("tool defaults native configuration", () => {
  it("roundtrips the whole native namespace without materializing tool arguments", () => {
    const schema = browserSchema();
    const resolved = schema({ ...DEFAULT_SETTINGS, toolDefaults: prefs });
    expect(resolved.toolDefaults).toEqual(prefs);
    expect(schema({}).toolDefaults).toEqual({});
    expect(Object.keys(resolved)).toEqual(expect.arrayContaining(Object.keys(DEFAULT_SETTINGS)));
  });
  it.each([
    { hindsight_search_pages: { limit: 0 } },
    { hindsight_search_pages: { limit: 1.5 } },
    { hindsight_search_pages: { timeout_ms: 499 } },
    { hindsight_search_pages: { timeout_ms: 600001 } },
    { hindsight_recall_facts: { types: [] } },
    { hindsight_recall_facts: { types: ["bad"] } },
    { hindsight_reflect: { budget: "off" } },
    { hindsight_diagnose: { include_environment: "true" } },
  ])("rejects malformed native values %j after JSON hydration", toolDefaults => {
    expect(() => browserSchema()({ toolDefaults })).toThrow();
  });
  it.each([false, true])("projects only explicitly owned defaults on adopted=%s", adopted => {
    expect(toRuntimeConfig({ adopted, toolDefaults: prefs }).toolDefaults).toBeUndefined();
    expect(toRuntimeConfig({ adopted, ownedFields: '["toolDefaults"]', toolDefaults: prefs }).toolDefaults).toEqual(prefs);
    expect(toRuntimeConfig({ adopted, ownedFields: '["toolDefaults"]', toolDefaults: {} }).toolDefaults).toEqual({});
  });
  it.each([
    { unknown_tool: { limit: 1 } }, { hindsight_search_pages: { query: "not a default" } },
    { hindsight_recall_facts: { types: ["bad"] } },
    { hindsight_recall_facts: { types: ["world"], kind: "all" } },
  ])("fails closed for malformed or unknown runtime preferences %j", toolDefaults => {
    expect(() => normalizeToolDefaults(toolDefaults)).toThrow();
    expect(() => resolveConfig({ toolDefaults: toolDefaults as unknown as ToolDefaults })).toThrow();
    expect(() => toRuntimeConfig({ ownedFields: '["toolDefaults"]', toolDefaults: toolDefaults as unknown as ToolDefaults })).toThrow();
  });
  it("keeps equality independent of object order, and effective DTO roundtrips", () => {
    expect(sameToolDefaults(prefs, { hindsight_recall_facts: { types: ["world"] }, hindsight_search_pages: { timeout_ms: 500, limit: 7 } })).toBe(true);
    const cfg = resolveConfig({ toolDefaults: prefs });
    expect(parseEffectiveConfig({ ok: true, ...effectiveConfigOf(cfg, "file") })?.toolDefaults).toEqual(prefs);
    expect(parseEffectiveConfig({ ok: true, toolDefaults: { bad: {} } })?.missing).toContain("toolDefaults");
  });
});
