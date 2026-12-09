/**
 * Save must refuse `self-hosted` when NOBODY named an endpoint.
 *
 * Invariant (`src/client/controller.ts`, `save()`, G-19): "Self-hosted with no URL would silently
 * fall through to Cloud, which is a different server and a different account. Refuse instead of
 * saving a configuration nobody meant."
 *
 * The old guard tested the RESOLVED endpoint for emptiness — but `resolveConfig` always returns a
 * non-empty URL, so with nothing naming one it returned the mode's built-in default (the Cloud URL
 * for cloud/self-hosted, the derived daemon URL for daemon) and the condition never fired. A
 * first-run user switching to self-hosted without typing a URL saved "self-hosted" while memory
 * kept talking to Cloud: a 401 without a token, or — worse — their own server's token sent to the
 * wrong endpoint.
 *
 * What counts is a URL someone named: the user typed one now, this page already saved one, or the
 * host says some layer names one (`apiUrlExplicit`). A host half from before that field answered
 * nothing about it, and the page must not refuse a save on a guess — it keeps its old behaviour.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { HindsightCardController } from "./client/controller";
import { DEFAULT_SETTINGS, NAMESPACE, SECRET_FIELD } from "./fields";

class FakeScope implements SettingsScope {
  readonly writes: SettingsOp[][] = [];
  value: Record<string, unknown>;
  user: Record<string, unknown> = { serverMode: "cloud" };
  writable = true;
  status: SettingsScopeSnapshot["status"] = "ready";
  revision = 1;
  private readonly listeners = new Set<() => void>();
  constructor(value: Record<string, unknown> = {}) { this.value = { ...DEFAULT_SETTINGS, ...value }; }
  getSnapshot(): SettingsScopeSnapshot {
    return { status: this.status, value: this.value, base: { ...DEFAULT_SETTINGS }, user: this.user,
      revision: this.revision, writable: this.writable, mode: "host" };
  }
  subscribe(l: () => void): () => void { this.listeners.add(l); return () => this.listeners.delete(l); }
  async set(f: string, v: unknown) { return this.mutate([{ op: "set", path: [f], value: v }]); }
  async unset(f: string) { return this.mutate([{ op: "unset", path: [f] }]); }
  async mutate(ops: SettingsOp[]) {
    this.writes.push(ops);
    for (const op of ops) {
      if (op.op === "set" && op.path.length === 1) this.value[op.path[0]!] = op.value;
      if (op.op === "unset" && op.path.length === 1) delete this.value[op.path[0]!];
    }
    this.revision += 1;
    for (const l of [...this.listeners]) l();
    return true;
  }
}
const mirror = () => ({
  getSnapshot: () => ({ view: { namespaces: [{ ns: NAMESPACE, secrets: [{ path: [SECRET_FIELD], set: false }] }] } }),
  subscribe: () => () => {},
});

/** The host's answer for one resolved context. `apiUrlExplicit` omitted = a host that predates it. */
function stubHost(serverMode: string, apiUrl: string, apiUrlExplicit?: boolean) {
  vi.stubGlobal("fetch", async (url: string) => {
    if (String(url).includes("hindsight/config")) {
      return new Response(JSON.stringify({
        ok: true, source: "file", serverMode, enabled: true, apiUrl,
        ...(apiUrlExplicit === undefined ? {} : { apiUrlExplicit }),
        bankId: "", bankIdTemplate: "coding-agent::{gitProject}",
        autoInject: "reflect", autoInjectEveryTurn: false, backgroundRecall: false, injectTimeoutMs: 7000,
        autoRecallTypes: "observation", autoRecallBudget: "low", autoRecallMaxTokens: 2000,
        recallOptions: {}, recallToolBudget: "mid", recallToolMaxTokens: 0,
        recallChannelsConfigured: false, syncRecallDepth: "", syncRecallMaxTokens: 0,
        backgroundPromptDepth: "", backgroundPromptMaxTokens: 0, backgroundAssistantDepth: "", backgroundAssistantMaxTokens: 0,
        retainSessions: true, compactionAware: true, autoSeed: true, optInOnly: false,
        codeFactEnabled: false, rehydrateMode: "handle", logLevel: "info", apiPort: 9077, pageFields: [],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  });
}

/** Open the card against one host answer, switch to self-hosted, answer the move prompt, save. */
async function saveSelfHosted(doc: Record<string, unknown>, serverMode: string, apiUrl: string, apiUrlExplicit?: boolean) {
  stubHost(serverMode, apiUrl, apiUrlExplicit);
  const scope = new FakeScope(doc);
  const card = new HindsightCardController(scope, { configForms: { get: () => scope, describe: mirror } } as never);
  const face = card.inject();
  await new Promise((r) => setTimeout(r, 0)); // let the effective read land
  face.stage("serverMode", "self-hosted");
  await face.save();                          // raises the move confirmation
  face.confirmPending();                      // the user answers it
  await face.save();
  return { state: face.hooks.hindsightCard.getSnapshot(), writes: scope.writes, scope };
}

afterEach(() => { vi.unstubAllGlobals(); try { globalThis.sessionStorage?.clear(); } catch { /* disabled */ } });

describe("Save: self-hosted needs an endpoint somebody named", () => {
  it("refuses a Cloud profile whose file names no endpoint", async () => {
    const { state, writes } = await saveSelfHosted(
      { serverMode: "cloud", apiUrl: "" }, "cloud", "https://api.hindsight.vectorize.io", false);
    expect(state.saveBlocked).toBe("endpoint");
    expect(writes).toEqual([]);
  });

  it("refuses a daemon profile whose file names no endpoint (the daemon URL is not one)", async () => {
    const { state, writes } = await saveSelfHosted(
      { serverMode: "daemon", apiUrl: "" }, "daemon", "http://127.0.0.1:9077", false);
    expect(state.saveBlocked).toBe("endpoint");
    expect(writes).toEqual([]);
  });

  it("allows it when the FILE names the endpoint", async () => {
    const { state, writes } = await saveSelfHosted(
      { serverMode: "cloud", apiUrl: "" }, "cloud", "http://127.0.0.1:8888", true);
    expect(state.saveBlocked).toBeUndefined();
    expect(writes.flat().some((op) => op.path[0] === "serverMode" && op.value === "self-hosted")).toBe(true);
  });

  it("allows it when the user types the endpoint in this save", async () => {
    stubHost("cloud", "https://api.hindsight.vectorize.io", false);
    const scope = new FakeScope({ serverMode: "cloud", apiUrl: "" });
    const card = new HindsightCardController(scope, { configForms: { get: () => scope, describe: mirror } } as never);
    const face = card.inject();
    await new Promise((r) => setTimeout(r, 0));
    face.edit("apiUrl", "http://127.0.0.1:8888");
    face.stage("serverMode", "self-hosted");
    await face.save();
    face.confirmPending();
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBeUndefined();
    expect(scope.writes.flat().some((op) => op.path[0] === "apiUrl" && op.value === "http://127.0.0.1:8888")).toBe(true);
  });

  it("keeps the previous behaviour with an older host that cannot answer the question", async () => {
    // A host half from before `apiUrlExplicit` still resolves a non-empty URL; refusing on that
    // silence would block every save through an un-upgraded host.
    const { state, writes } = await saveSelfHosted(
      { serverMode: "cloud", apiUrl: "" }, "cloud", "http://127.0.0.1:8888");
    expect(state.saveBlocked).toBeUndefined();
    expect(writes.flat().some((op) => op.path[0] === "serverMode" && op.value === "self-hosted")).toBe(true);
  });
});
