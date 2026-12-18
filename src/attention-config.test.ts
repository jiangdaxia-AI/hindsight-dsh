import { describe, expect, it } from "vitest";
import { ATTENTION_DEFAULTS, ATTENTION_KEYS, ATTENTION_LIMITS, attentionSettingsOf, attentionValidationErrors } from "../vendor/coding-agents/src/core/session-attention-config";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { DEFAULT_SETTINGS, parseOwnedFields, serializeOwnedFields } from "./fields";
import { Config, toRuntimeConfig } from "./settings";
import { effectiveConfigOf, pageFieldsOf } from "./config-view";
import { parseEffectiveConfig } from "./config-contract";
import { readSettings } from "./host";

const schema = Config as unknown as (value: unknown) => unknown;
describe("opt-in bounded Session Attention configuration", () => {
  it("defaults disabled and never claims untouched or legacy adopted fields", () => {
    expect(resolveConfig({})).toMatchObject(ATTENTION_DEFAULTS);
    expect(toRuntimeConfig(DEFAULT_SETTINGS)).toEqual({});
    expect(toRuntimeConfig({ adopted: true })).not.toHaveProperty("contextualAttentionEnabled");
    expect(toRuntimeConfig({ ...DEFAULT_SETTINGS, adopted: true })).not.toHaveProperty("contextualAttentionEnabled");
  });
  it("roundtrips explicit ownership and secret-free effective settings", () => {
    const values = { ...ATTENTION_DEFAULTS, contextualAttentionEnabled: true, contextualAttentionApiKey: "synthetic-secret", contextualAttentionMaxEntries: 128 };
    const settings = readSettings(schema({ ...values, ownedFields: JSON.stringify(ATTENTION_KEYS) }));
    const raw = toRuntimeConfig(settings);
    expect(raw).toMatchObject(values);
    const resolved = resolveConfig(raw);
    expect(resolved).toMatchObject(values);
    const effective = effectiveConfigOf(resolved, "page");
    const parsed = parseEffectiveConfig({ ok: true, ...effective });
    expect(parsed).toMatchObject({ contextualAttentionEnabled: true, contextualAttentionMaxEntries: 128 });
    expect(JSON.stringify(effective)).not.toContain("synthetic-secret");
    expect(effective).not.toHaveProperty("contextualAttentionApiKey");
    expect(effective.contextualAttentionApiKeyConfigured).toBe(true);
    expect(parsed?.contextualAttentionApiKeyConfigured).toBe(true);
    expect(parsed).not.toHaveProperty("contextualAttentionApiKey");
    expect(pageFieldsOf(raw)).not.toContain("contextualAttentionApiKey");
    expect([...parseOwnedFields(serializeOwnedFields(ATTENTION_KEYS))].sort()).toEqual([...ATTENTION_KEYS].sort());
  });
  it("projects only explicitly named keys, including false and cleared secrets", () => {
    expect(toRuntimeConfig({ contextualAttentionEnabled: false, contextualAttentionApiKey: "", contextualAttentionModel: "other",
      ownedFields: '["contextualAttentionEnabled","contextualAttentionApiKey"]' })).toEqual({ contextualAttentionEnabled: false, contextualAttentionApiKey: "" });
  });
  for (const [key, bounds] of Object.entries(ATTENTION_LIMITS)) {
    it.each([bounds.min - 1, bounds.max + 1, NaN, Infinity, 1.5])(`rejects invalid ${key}=%s at runtime and settings projection`, value => {
      expect(() => resolveConfig({ [key]: value })).toThrow(key);
      expect(() => toRuntimeConfig({ [key]: value, ownedFields: JSON.stringify([key]) })).toThrow(key);
    });
    it.each([bounds.min, bounds.max])(`accepts inclusive ${key}=%s in schema and resolver`, value => {
      expect(() => schema({ [key]: value })).not.toThrow();
      expect(resolveConfig({ [key]: value, contextualAttentionFocusEntries: key === "contextualAttentionFocusEntries" ? value : 1, contextualAttentionSelectedEntries: key === "contextualAttentionSelectedEntries" ? value : key === "contextualAttentionMaxEntries" ? Math.min(value, 16) : 16 })).toHaveProperty(key, value);
    });
    it.each([bounds.min - 1, bounds.max + 1, Infinity, 1.5])(`rejects schema ${key}=%s`, value => {
      expect(() => schema({ [key]: value })).toThrow();
    });
  }
  it.each(["http://localhost", "http://localhost/v2", "http://localhost/custom/v1", "file:///tmp/test", "ftp://localhost", "http://user:secret@localhost/v1", "http://localhost/v1?key=secret", "http://localhost/#secret", "", "bad"])("rejects unsafe embedding endpoint %s", contextualAttentionEndpoint => {
    expect(() => attentionSettingsOf({ contextualAttentionEndpoint })).toThrow("contextualAttentionEndpoint");
  });
  it.each(["http://localhost/v1", "https://localhost/v1/"])("accepts exact API base %s", contextualAttentionEndpoint => {
    expect(attentionSettingsOf({ contextualAttentionEndpoint }).contextualAttentionEndpoint).toBe(contextualAttentionEndpoint);
  });
  it("bounds optional API keys without exposing values", () => {
    expect(attentionSettingsOf({ contextualAttentionApiKey: "x".repeat(8192) }).contextualAttentionApiKey).toHaveLength(8192);
    expect(() => attentionSettingsOf({ contextualAttentionApiKey: "x".repeat(8193) })).toThrow("contextualAttentionApiKey");
  });
  it("rejects contradictory entry bounds instead of silently rewriting them", () => {
    const raw = { contextualAttentionMaxEntries: 2, contextualAttentionFocusEntries: 16, contextualAttentionSelectedEntries: 1 };
    expect(attentionValidationErrors(raw)).toMatchObject({ contextualAttentionFocusEntries: "focusExceedsSelected" });
    expect(() => attentionSettingsOf(raw)).toThrow("focusExceedsSelected");
    expect(() => attentionSettingsOf({contextualAttentionMaxEntries:2})).toThrow("selectedExceedsHistory");
    expect(attentionSettingsOf({contextualAttentionMaxEntries:2,contextualAttentionFocusEntries:1,contextualAttentionSelectedEntries:2})).toMatchObject({contextualAttentionMaxEntries:2,contextualAttentionFocusEntries:1,contextualAttentionSelectedEntries:2});
  });
  it("does not validate a partial page ownership layer against unrelated defaults",()=>{
    const raw=toRuntimeConfig({contextualAttentionMaxEntries:2,ownedFields:'["contextualAttentionMaxEntries"]'});
    expect(raw).toEqual({contextualAttentionMaxEntries:2});
    expect(resolveConfig({...raw,contextualAttentionFocusEntries:1,contextualAttentionSelectedEntries:2})).toMatchObject({contextualAttentionMaxEntries:2,contextualAttentionSelectedEntries:2});
  });
  it("rejects malformed types, unbounded strings and header injection without leaking values", () => {
    expect(() => attentionSettingsOf({ contextualAttentionEnabled: "yes" })).toThrow("contextualAttentionEnabled");
    expect(() => attentionSettingsOf({ contextualAttentionModel: "" })).toThrow("contextualAttentionModel");
    expect(() => attentionSettingsOf({ contextualAttentionModel: "x".repeat(257) })).toThrow("contextualAttentionModel");
    expect(() => attentionSettingsOf({ contextualAttentionApiKey: "secret\r\nAuthorization: other" })).toThrow("contextualAttentionApiKey");
    expect(() => attentionSettingsOf({ contextualAttentionApiKey: 123 })).toThrow("contextualAttentionApiKey");
  });
});
