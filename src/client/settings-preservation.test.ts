import { afterEach, describe, expect, it, vi } from "vitest";
import { HindsightCardController } from "./controller";
import { DEFAULT_SETTINGS } from "../fields";
import { toRuntimeConfig } from "../settings";
import { AUTORECALL_DEFAULTS } from "../autorecall-fields";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";

/** Independent audit regression: tool choices on a legacy whole-page profile need explicit ownership. */
class AuditScope implements SettingsScope {
  value: Record<string, unknown>;
  readonly writes: SettingsOp[][] = [];
  constructor(adopted: boolean) { this.value = { adopted }; }
  getSnapshot(): SettingsScopeSnapshot {
    return { status: "ready", value: this.value, base: { ...DEFAULT_SETTINGS }, user: {}, revision: 1, writable: true, mode: "host" };
  }
  subscribe() { return () => {}; }
  async set(field: string, value: unknown) { return this.mutate([{ op: "set", path: [field], value }]); }
  async unset(field: string) { return this.mutate([{ op: "unset", path: [field] }]); }
  async mutate(ops: SettingsOp[]) {
    this.writes.push(ops);
    for (const op of ops) {
      if (op.op === "set") this.value[op.path[0]!] = op.value;
      else delete this.value[op.path[0]!];
    }
    return true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  try { globalThis.sessionStorage?.clear(); } catch { /* optional browser storage */ }
});

describe("independent settings-preservation audit", () => {
  it.each([false, true])("preserves attention settings and ownership through unrelated saves on adopted=%s", async adopted => {
    const scope = new AuditScope(adopted);
    Object.assign(scope.value, { contextualAttentionEnabled: true, contextualAttentionEndpoint: "http://127.0.0.1:8891/v1", contextualAttentionModel: "local-model", contextualAttentionApiKey: "synthetic-secret", contextualAttentionTimeoutMs: 2000, ownedFields: '["contextualAttentionEnabled","contextualAttentionEndpoint","contextualAttentionModel","contextualAttentionApiKey","contextualAttentionTimeoutMs"]' });
    const before = toRuntimeConfig(scope.value);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, ...DEFAULT_SETTINGS }), { headers: { "content-type": "application/json" } })));
    const card = new HindsightCardController(scope, { configForms: { get: () => scope } } as never);
    try {
      const face = card.inject();
      await new Promise(resolve => setTimeout(resolve, 0));
      card.stage("disabledTools", ["hindsight_reflect"]);
      await face.save();
      expect(toRuntimeConfig(scope.value)).toMatchObject(before);
      card.stage("contextualAttentionEnabled", false);
      face.edit("contextualAttentionMaxEntries", "42");
      await face.save();
      expect(toRuntimeConfig(scope.value)).toMatchObject({ contextualAttentionEnabled: false, contextualAttentionMaxEntries: 42, contextualAttentionApiKey: "synthetic-secret" });
    } finally { card.dispose(); }
  });
  it.each([false, true])("applies a saved tool choice on adopted=%s profiles", async adopted => {
    const scope = new AuditScope(adopted);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      ok: true, source: "file", ...DEFAULT_SETTINGS, ...AUTORECALL_DEFAULTS,
      disabledTools: toRuntimeConfig(scope.value).disabledTools ?? [],
      apiUrl: "http://127.0.0.1:9077", pageFields: [],
    }), { status: 200, headers: { "content-type": "application/json" } })));
    const card = new HindsightCardController(scope, { configForms: { get: () => scope } } as never);
    try {
      const face = card.inject();
      await new Promise(resolve => setTimeout(resolve, 0));
      card.stage("disabledTools", ["hindsight_reflect"]);
      await face.save();
      expect(scope.value.disabledTools).toEqual(["hindsight_reflect"]);
      expect(toRuntimeConfig(scope.value).disabledTools).toEqual(["hindsight_reflect"]);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(face.hooks.hindsightCard.getSnapshot().effective?.disabledTools).toEqual(["hindsight_reflect"]);
      expect(JSON.parse(String(scope.value.ownedFields))).toContain("disabledTools");
      card.resetStagedField("disabledTools");
      await face.save();
      expect(toRuntimeConfig(scope.value).disabledTools).toEqual([]);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(face.hooks.hindsightCard.getSnapshot().effective?.disabledTools).toEqual([]);
      expect(JSON.parse(String(scope.value.ownedFields))).toContain("disabledTools");
    } finally { card.dispose(); }
  });
});
