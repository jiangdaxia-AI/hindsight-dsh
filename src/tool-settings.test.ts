import { afterEach, describe, expect, it } from "vitest";
import { HINDSIGHT_TOOL_CATALOGUE, HINDSIGHT_TOOL_IDS, normalizeDisabledTools } from "./tool-settings";
import { DEFAULT_SETTINGS } from "./fields";
import { parseEffectiveConfig } from "./config-contract";
import { handleConfigRequest } from "./config-view";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { Config, toRuntimeConfig } from "./settings";
import { registerTools, setRuntimeConfigSource } from "../vendor/coding-agents/src/dsh";

afterEach(() => setRuntimeConfigSource(undefined));

describe("individual tool visibility", () => {
  it("keeps all tools enabled by default without adopting any configuration", () => {
    expect(DEFAULT_SETTINGS.disabledTools).toEqual([]);
    expect(toRuntimeConfig(DEFAULT_SETTINGS)).toEqual({});
    expect(toRuntimeConfig({ ...DEFAULT_SETTINGS, adopted: true }).disabledTools).toBeUndefined();
  });
  it("validates known ids and normalizes malformed raw inputs deterministically", () => {
    const validate = Config as unknown as (value: unknown) => unknown;
    expect(() => validate({ disabledTools: ["not-a-tool"] })).toThrow();
    expect(() => validate({ disabledTools: ["hindsight_reflect"] })).not.toThrow();
    expect(normalizeDisabledTools(["not-a-tool", "hindsight_reflect", "hindsight_reflect", 3])).toEqual(["hindsight_reflect"]);
    expect(toRuntimeConfig({ ownedFields: '["disabledTools"]', disabledTools: ["hindsight_reflect"] })).toEqual({ disabledTools: ["hindsight_reflect"] });
    expect(toRuntimeConfig({ ownedFields: '["disabledTools"]', disabledTools: [] })).toEqual({ disabledTools: [] });
  });
  it("reports the actual host preference and marks older or malformed payloads unknown", async () => {
    const request = () => new Request("http://localhost/api/hindsight/config");
    const deps = { cfg: () => resolveConfig({}), adopted: () => false };
    const older = parseEffectiveConfig(await handleConfigRequest(request(), deps).json());
    expect(older?.disabledTools).toBeUndefined();
    expect(older?.missing).toContain("disabledTools");
    const current = parseEffectiveConfig(await handleConfigRequest(request(), {
      ...deps, toolPreferences: () => ["hindsight_reflect"], pageFields: () => ["disabledTools"],
    }).json());
    expect(current?.disabledTools).toEqual(["hindsight_reflect"]);
    expect(current?.pageFields).toContain("disabledTools");
    expect(current?.missing).not.toContain("disabledTools");
    expect(parseEffectiveConfig({ ok: true, disabledTools: ["future-tool"] })?.missing).toContain("disabledTools");
    const defaulted = parseEffectiveConfig(await handleConfigRequest(request(), { ...deps, toolPreferences: () => [] }).json());
    expect(defaulted?.disabledTools).toEqual([]);
    expect(defaulted?.missing).not.toContain("disabledTools");
  });
  it("catalogues exactly the registered tools and removes offers live, not merely execution", () => {
    const offers = new Map<string, unknown>();
    const dispose = registerTools({ tools: {
      register(definition: unknown) {
        const name = (definition as { name: string }).name;
        expect(offers.has(name)).toBe(false);
        offers.set(name, definition);
        return () => { offers.delete(name); };
      },
    } }, "/registration-only");
    try {
      expect([...offers.keys()].sort()).toEqual([...HINDSIGHT_TOOL_IDS].sort());
      expect(HINDSIGHT_TOOL_CATALOGUE.map(row => row.id).sort()).toEqual([...HINDSIGHT_TOOL_IDS].sort());
      setRuntimeConfigSource(() => ({ disabledTools: ["hindsight_reflect", "hindsight_search_pages"] }));
      expect(offers.has("hindsight_reflect")).toBe(false);
      expect(offers.has("hindsight_search_pages")).toBe(false);
      expect(offers.has("hindsight_search_knowledge_pages")).toBe(true);
      expect(offers.size).toBe(HINDSIGHT_TOOL_IDS.length - 2);
      setRuntimeConfigSource(() => ({ disabledTools: [] }));
      expect(offers.size).toBe(HINDSIGHT_TOOL_IDS.length);
    } finally { dispose(); }
    expect(offers.size).toBe(0);
  });
});
