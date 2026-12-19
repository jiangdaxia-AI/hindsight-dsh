import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { HindsightCardController } from "./controller";
import { DEFAULT_SETTINGS } from "../fields";
import { toRuntimeConfig } from "../settings";
import { effectiveConfigOf, pageFieldsOf } from "../config-view";
import { CONFIG_CLIENT_ROUTE } from "../config-contract";
import { resolveConfig } from "../../vendor/coding-agents/src/core/config";

/** A durable sparse settings document reused across completely separate controller lifetimes. */
class PersistentScope implements SettingsScope {
  readonly writes: SettingsOp[][] = [];
  revision = 1;
  constructor(public value: Record<string, unknown>) {}
  getSnapshot(): SettingsScopeSnapshot {
    return { status: "ready", value: this.value, base: { ...DEFAULT_SETTINGS }, user: {}, revision: this.revision, writable: true, mode: "host" };
  }
  subscribe() { return () => {}; }
  async set(field: string, value: unknown) { return this.mutate([{ op: "set", path: [field], value }]); }
  async unset(field: string) { return this.mutate([{ op: "unset", path: [field] }]); }
  async mutate(ops: SettingsOp[]) {
    this.writes.push(structuredClone(ops));
    const next = structuredClone(this.value);
    for (const op of ops) {
      if (op.op === "set") next[op.path[0]!] = structuredClone(op.value);
      else delete next[op.path[0]!];
    }
    this.value = next;
    this.revision++;
    return true;
  }
}
const cloud = "https://api.hindsight.vectorize.io";
const savedUrl = "http://10.23.45.67:8888";
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
function installConfigRoute(scope: PersistentScope) {
  const requests: { url: string; method: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? "GET" });
    // Recompute from the durable document on EVERY request, as the real host does after Save.
    // The secret stays in storage/runtime; effectiveConfigOf intentionally never sends it back.
    const raw = toRuntimeConfig(scope.value);
    const cfg = resolveConfig({ serverMode: "self-hosted", ...raw });
    return new Response(JSON.stringify({ ok: true, ...effectiveConfigOf(cfg, "page"),
      pageFields: pageFieldsOf(raw),
      targetFallback: { apiUrl: cloud, bankId: "stable-bank", bankIdTemplate: cfg.bankIdTemplate },
    }));
  }));
  return requests;
}
function open(scope: PersistentScope) {
  const card = new HindsightCardController(scope, { configForms: { get: () => scope } } as never);
  return { card, face: card.inject() };
}
afterEach(() => {
  vi.unstubAllGlobals();
  try { globalThis.sessionStorage?.clear(); } catch { /* optional browser storage */ }
});

describe("saved connection survives reopening and unrelated Autorecall saves", () => {
  it.each([false, true])("saves URL once, reopens, then saves Autorecall without retyping URL (legacy=%s)", async adopted => {
    const scope = new PersistentScope({ adopted, ownedFields: '["serverMode","apiToken","bankId"]',
      serverMode: "self-hosted", apiToken: "durable-secret", bankId: "stable-bank" });
    const requests = installConfigRoute(scope);
    const first = open(scope);
    try {
      await settle();
      first.face.edit("apiUrl", savedUrl);
      await first.face.save();
      expect(first.face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({ field: "apiUrl", to: savedUrl });
      expect(scope.writes).toEqual([]);
      first.face.confirmPending();
      await first.face.save();
      await settle();
      expect(scope.value.apiUrl).toBe(savedUrl);
      expect(toRuntimeConfig(scope.value).apiUrl).toBe(savedUrl);
    } finally { first.card.dispose(); }

    const connection = { apiUrl: scope.value.apiUrl, apiToken: scope.value.apiToken,
      serverMode: scope.value.serverMode, bankId: scope.value.bankId };
    const savedWrites = scope.writes.length;
    const reopened = open(scope);
    try {
      await settle();
      expect(reopened.face.hooks.hindsightCard.getSnapshot().effective?.apiUrl).toBe(savedUrl);
      // Connection fields are neither mounted nor edited in this second controller lifetime.
      reopened.face.edit("contextualQueryChars", "1700");
      await reopened.face.save();
      expect(reopened.face.hooks.hindsightCard.getSnapshot().saveBlocked).toBeUndefined();
      expect(scope.writes.slice(savedWrites).flat().filter(op => op.path[0] !== "ownedFields")).toEqual([
        { op: "set", path: ["contextualQueryChars"], value: 1700 },
      ]);
      expect(scope.value).toMatchObject(connection);
      expect(toRuntimeConfig(scope.value)).toMatchObject({ ...connection, contextualQueryChars: 1700 });
      expect(requests.length).toBeGreaterThanOrEqual(3);
      expect(requests.every(request => request.url === CONFIG_CLIENT_ROUTE && request.method === "GET")).toBe(true);
    } finally { reopened.card.dispose(); }
  });

  it("still refuses explicit URL clear after reopen when the fallback would be Cloud", async () => {
    const scope = new PersistentScope({ ownedFields: '["serverMode","apiUrl","apiToken","bankId"]',
      serverMode: "self-hosted", apiUrl: savedUrl, apiToken: "durable-secret", bankId: "stable-bank" });
    installConfigRoute(scope);
    const first = open(scope);
    await settle();
    first.card.dispose();
    const before = structuredClone(scope.value);
    const reopened = open(scope);
    try {
      await settle();
      reopened.face.edit("apiUrl", "");
      reopened.face.edit("contextualQueryChars", "1700");
      await reopened.face.save();
      expect(reopened.face.hooks.hindsightCard.getSnapshot().saveBlocked).toBe("endpoint");
      // A stale or unconditional confirmation must not bypass the missing-endpoint guard.
      reopened.face.confirmPending();
      await reopened.face.save();
      expect(scope.writes).toEqual([]);
      expect(scope.value).toEqual(before);
    } finally { reopened.card.dispose(); }
  });
});
