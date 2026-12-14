import { afterEach, describe, expect, it, vi } from "vitest";
import { HindsightCardController } from "./controller";
import { DEFAULT_SETTINGS } from "../fields";
import { toRuntimeConfig } from "../settings";
import { DRAFT_STORAGE_KEY } from "./draft-store";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
class Scope implements SettingsScope {
  value: Record<string, unknown>;
  writes: SettingsOp[][] = [];
  constructor(adopted = false) { this.value = { adopted }; }
  getSnapshot(): SettingsScopeSnapshot { return { status: "ready", value: this.value, base: { ...DEFAULT_SETTINGS }, user: {}, revision: 1, writable: true, mode: "host" }; }
  subscribe() { return () => {}; }
  async set(field: string, value: unknown) { return this.mutate([{ op: "set", path: [field], value }]); }
  async unset(field: string) { return this.mutate([{ op: "unset", path: [field] }]); }
  async mutate(ops: SettingsOp[]) { this.writes.push(ops); for (const op of ops) { if (op.op === "set") this.value[op.path[0]!] = op.value; else delete this.value[op.path[0]!]; } return true; }
}
function start(scope: Scope) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, source: "file", ...DEFAULT_SETTINGS, toolDefaults: toRuntimeConfig(scope.value).toolDefaults ?? {}, apiUrl: "http://127.0.0.1:9077" }))));
  const card = new HindsightCardController(scope, { configForms: { get: () => scope } } as never);
  return { card, face: card.inject() };
}
afterEach(() => vi.unstubAllGlobals());
describe("tool defaults controller preservation", () => {
  it.each([false, true])("claims only new preference on adopted=%s and resets per-key/per-tool", async adopted => {
    const scope = new Scope(adopted); const { card, face } = start(scope);
    try {
      card.stageToolDefault("hindsight_search_pages", "limit", 7);
      card.stageToolDefault("hindsight_search_pages", "timeout_ms", 500);
      card.stageToolDefault("hindsight_diagnose", "include_environment", false);
      await face.save();
      expect(toRuntimeConfig(scope.value).toolDefaults).toEqual({ hindsight_search_pages: { limit: 7, timeout_ms: 500 }, hindsight_diagnose: { include_environment: false } });
      expect(JSON.parse(String(scope.value.ownedFields))).toEqual(["toolDefaults"]);
      card.resetToolDefault("hindsight_search_pages", "limit"); await face.save();
      expect(toRuntimeConfig(scope.value).toolDefaults?.hindsight_search_pages).toEqual({ timeout_ms: 500 });
      card.resetToolDefault("hindsight_search_pages"); await face.save();
      expect(toRuntimeConfig(scope.value).toolDefaults).toEqual({ hindsight_diagnose: { include_environment: false } });
      card.resetStagedField("toolDefaults"); await face.save();
      expect(toRuntimeConfig(scope.value).toolDefaults).toEqual({});
    } finally { card.dispose(); }
  });
  it("retains invalid raw drafts in a scalar envelope and refuses restored save", async () => {
    const map = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => map.set(key, value), removeItem: (key: string) => map.delete(key) });
    const scope = new Scope(); const first = start(scope);
    first.card.stageToolDefault("hindsight_search_pages", "limit", "invalid");
    expect(typeof JSON.parse(map.get(DRAFT_STORAGE_KEY)!).staged[0][1]).toBe("string");
    first.card.dispose();
    const { card, face } = start(scope);
    try {
      expect(face.hooks.hindsightCard.getSnapshot().toolDefaults?.hindsight_search_pages.limit).toBe("invalid");
      await face.save();
      expect(scope.writes).toEqual([]);
      expect(face.hooks.hindsightCard.getSnapshot().invalidFields).toContain("toolDefaults");
      card.stageToolDefault("hindsight_search_pages", "limit", 3); await face.save();
      expect(toRuntimeConfig(scope.value).toolDefaults).toEqual({ hindsight_search_pages: { limit: 3 } });
    } finally { card.dispose(); }
  });
  it("treats recall kind and types as one preference group", () => {
    const { card, face } = start(new Scope());
    try {
      card.stageToolDefault("hindsight_recall_facts", "kind", "code");
      card.stageToolDefault("hindsight_recall_facts", "types", ["world"]);
      expect(face.hooks.hindsightCard.getSnapshot().toolDefaults).toEqual({ hindsight_recall_facts: { types: ["world"] } });
    } finally { card.dispose(); }
  });
});
