import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { HindsightCardController } from "./controller";
import { DEFAULT_SETTINGS } from "../fields";
import { toRuntimeConfig } from "../settings";
import { CONFIG_CLIENT_ROUTE } from "../config-contract";

class RegressionScope implements SettingsScope {
  readonly writes: SettingsOp[][] = [];
  constructor(public value: Record<string, unknown>, private readonly inherited: Record<string, unknown>) {}
  getSnapshot(): SettingsScopeSnapshot {
    return { status: "ready", value: this.value, base: { ...DEFAULT_SETTINGS, ...this.inherited }, user: {}, revision: 1, writable: true, mode: "host" };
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
function start(scope: RegressionScope, effective: Record<string, unknown>) {
  const requests: { url: string; method: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? "GET" });
    return new Response(JSON.stringify({ ok: true, source: "file", ...DEFAULT_SETTINGS, ...effective }));
  }));
  const card = new HindsightCardController(scope, { configForms: { get: () => scope } } as never);
  return { card, face: card.inject(), requests };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
afterEach(() => {
  vi.unstubAllGlobals();
  try { globalThis.sessionStorage?.clear(); } catch { /* browser storage is optional */ }
});

describe("additional native-controller defaults preservation", () => {
  it.each([
    [false, ""], [true, ""],
    [false, "https://api.hindsight.vectorize.io"], [true, "https://api.hindsight.vectorize.io"],
    [false, "http://127.0.0.1:8888"], [true, "http://127.0.0.1:8888"],
  ] as const)("saves only preferences on adopted=%s with inherited endpoint=%s", async (adopted, apiUrl) => {
    const connection = { serverMode: "self-hosted", apiUrl, bankId: "inherited-bank", apiToken: "inherited-secret" };
    const scope = new RegressionScope({ adopted }, connection);
    const { card, face, requests } = start(scope, { ...connection, apiUrlExplicit: false });
    try {
      await settle();
      card.stageToolDefault("hindsight_sync_status", "include_details", false);
      await face.save();
      expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBeUndefined();
      expect(scope.writes.flat().filter(op => op.path[0] !== "ownedFields")).toEqual([
        { op: "set", path: ["toolDefaults"], value: { hindsight_sync_status: { include_details: false } } },
      ]);
      expect(JSON.parse(String(scope.value.ownedFields))).toEqual(["toolDefaults"]);
      expect(toRuntimeConfig(scope.value)).toEqual({ toolDefaults: { hindsight_sync_status: { include_details: false } } });
      expect(scope.getSnapshot().base).toMatchObject(connection);
      for (const field of Object.keys(connection)) expect(scope.value).not.toHaveProperty(field);
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every(request => request.url === CONFIG_CLIENT_ROUTE && request.method === "GET")).toBe(true);
    } finally { card.dispose(); }
  });

  it("edits inherited preferences without losing siblings and resets to absence, not fabricated arguments", async () => {
    const inherited = {
      hindsight_search_pages: { limit: 9 },
      hindsight_search_knowledge_pages: { limit: 2 },
      hindsight_recall_facts: { types: ["world"] },
    };
    const scope = new RegressionScope({}, {});
    const { card, face } = start(scope, { toolDefaults: inherited, apiUrl: "http://127.0.0.1:8888" });
    try {
      await settle();
      card.stageToolDefault("hindsight_recall_facts", "kind", "code");
      card.resetToolDefault("hindsight_search_pages", "limit");
      await face.save();
      expect(toRuntimeConfig(scope.value).toolDefaults).toEqual({
        hindsight_search_knowledge_pages: { limit: 2 }, hindsight_recall_facts: { kind: "code" },
      });
      card.resetStagedField("toolDefaults");
      await face.save();
      expect(toRuntimeConfig(scope.value)).toEqual({ toolDefaults: {} });
      expect(scope.writes.flat().every(op => ["toolDefaults", "ownedFields"].includes(op.path[0]!))).toBe(true);
      expect(inherited).toEqual({
        hindsight_search_pages: { limit: 9 }, hindsight_search_knowledge_pages: { limit: 2 }, hindsight_recall_facts: { types: ["world"] },
      });
    } finally { card.dispose(); }
  });

  it.each([
    ["hindsight_recall_facts", "types", ["world", "world"]],
    ["hindsight_recall_facts", "types", ["observation", "world", "experience", "world"]],
    ["hindsight_read_compacted", "span_id", "seq:1"],
    ["constructor", "limit", 1],
  ])("refuses invalid %s.%s drafts through the real native save path", async (tool, key, value) => {
    const scope = new RegressionScope({}, {});
    const { card, face } = start(scope, { apiUrl: "http://127.0.0.1:8888" });
    try {
      await settle();
      card.stageToolDefault(String(tool), String(key), value);
      await face.save();
      expect(scope.writes).toEqual([]);
      expect(face.hooks.hindsightCard.getSnapshot().invalidFields).toContain("toolDefaults");
    } finally { card.dispose(); }
  });
});
