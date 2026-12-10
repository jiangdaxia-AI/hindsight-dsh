/**
 * REGRESSION (a recall edit while the effective config is unreadable) — claim nothing unseen.
 *
 * THE CONTRACT. `recallClaimOps` documents why an automatic-recall save claims the whole rendered
 * group: `recallOptions` is ONE object on the wire, so the page writes the three keys "each with the
 * value already in force (`effective()`), so claiming them changes nothing by itself". Claiming is
 * only behaviour-neutral when those values were actually read.
 *
 * THE BUG. When the config GET failed, `effectiveConfig` stayed undefined and `inForce()` fell back
 * to the settings document / DEFAULT_SETTINGS, so a single `autoRecallTypes` edit also planned
 * `autoRecallBudget: "low"` and `autoRecallMaxTokens: 2000` — schema defaults the server never
 * reported — and named them in `ownedFields`, writing them over a file the page never read.
 *
 * The page already knows the read failed (`effectiveRead: "unreadable"` + Retry); the save must not
 * pretend otherwise. The user's own edit still travels.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { HindsightCardController } from "./client/controller";
import { DEFAULT_SETTINGS, NAMESPACE, SECRET_FIELD } from "./fields";

class FakeScope implements SettingsScope {
  readonly writes: SettingsOp[][] = [];
  value: Record<string, unknown>;
  user: Record<string, unknown> = {};
  writable = true;
  status: SettingsScopeSnapshot["status"] = "ready";
  revision = 1;
  private readonly listeners = new Set<() => void>();
  constructor(value: Record<string, unknown> = {}) {
    this.value = { ...DEFAULT_SETTINGS, ...value };
  }
  getSnapshot(): SettingsScopeSnapshot {
    return {
      status: this.status,
      value: this.value,
      base: { ...DEFAULT_SETTINGS },
      user: this.user,
      revision: this.revision,
      writable: this.writable,
      mode: "host",
    };
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async set(field: string, value: unknown): Promise<boolean> {
    return this.mutate([{ op: "set", path: [field], value }]);
  }
  async unset(field: string): Promise<boolean> {
    return this.mutate([{ op: "unset", path: [field] }]);
  }
  async mutate(ops: SettingsOp[]): Promise<boolean> {
    this.writes.push(ops);
    for (const op of ops) {
      if (op.op === "set" && op.path.length === 1) this.value[op.path[0]!] = op.value;
      if (op.op === "unset" && op.path.length === 1) delete this.value[op.path[0]!];
    }
    this.revision += 1;
    return true;
  }
}

function controllerFor(scope: FakeScope) {
  const description = {
    getSnapshot: () => ({ view: { namespaces: [{ ns: NAMESPACE, secrets: [{ path: [SECRET_FIELD], set: false }] }] } }),
    subscribe: () => () => {},
  };
  const card = new HindsightCardController(scope, {
    configForms: { get: () => scope, describe: () => description },
  } as never);
  return { card, face: card.inject() as { save(): Promise<void> } };
}

/** The effective payload a healthy host answers with. */
const READY = {
  ok: true,
  source: "file",
  serverMode: "self-hosted",
  enabled: true,
  apiUrl: "http://127.0.0.1:8888",
  bankId: "demo",
  bankIdTemplate: "",
  autoInject: "recall",
  autoInjectEveryTurn: false,
  injectTimeoutMs: 7000,
  autoRecallTypes: "world",
  autoRecallBudget: "high",
  autoRecallMaxTokens: 4096,
  recallOptions: { types: ["world"], budget: "high", max_tokens: 4096 },
  recallToolBudget: "low",
  recallToolMaxTokens: 0,
  recallChannelsConfigured: false,
  syncRecallDepth: "low",
  syncRecallMaxTokens: 4096,
  backgroundPromptDepth: "off",
  backgroundPromptMaxTokens: 0,
  backgroundAssistantDepth: "off",
  backgroundAssistantMaxTokens: 0,
  retainSessions: true,
  compactionAware: true,
  autoSeed: true,
  optInOnly: false,
  codeFactEnabled: false,
  rehydrateMode: "handle",
  logLevel: "info",
  apiPort: 9077,
};

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => vi.unstubAllGlobals());

describe("a recall save while the effective config could not be read", () => {
  it("claims nothing it never saw in force", async () => {
    // The config route does not answer at all: the read fails at the network layer.
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const scope = new FakeScope();
    const { card, face } = controllerFor(scope);
    await settle();
    card.stage("autoRecallTypes", "world");
    await face.save();
    const ops = scope.writes.flat();
    const setOf = (field: string) => ops.find((op) => op.op === "set" && op.path[0] === field);
    // The user's own edit is what they asked for and still travels.
    expect(setOf("autoRecallTypes")?.value).toBe("world");
    // ...but the untouched siblings are not claimed at schema defaults nobody reported.
    expect(setOf("autoRecallBudget")).toBeUndefined();
    expect(setOf("autoRecallMaxTokens")).toBeUndefined();
    const owned = JSON.parse(String(setOf("ownedFields")?.value ?? "[]")) as string[];
    expect(owned).toContain("autoRecallTypes");
    expect(owned).not.toContain("autoRecallBudget");
    expect(owned).not.toContain("autoRecallMaxTokens");
  });

  // CONTROL: with the config in force, the group is still claimed at exactly those values.
  it("claims the group at the values in force when the read succeeded", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(READY), { status: 200 }));
    const scope = new FakeScope();
    const { card, face } = controllerFor(scope);
    await settle();
    await settle();
    card.stage("autoRecallTypes", "observation");
    await face.save();
    const ops = scope.writes.flat();
    const setOf = (field: string) => ops.find((op) => op.op === "set" && op.path[0] === field);
    expect(setOf("autoRecallTypes")?.value).toBe("observation");
    expect(setOf("autoRecallBudget")?.value).toBe("high");
    expect(setOf("autoRecallMaxTokens")?.value).toBe(4096);
  });

  // CONTROL: an edit that does not touch recall plans no recall claim either way.
  it("claims nothing for an unrelated save", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const scope = new FakeScope();
    const { card, face } = controllerFor(scope);
    await settle();
    card.stage("logLevel", "debug");
    await face.save();
    const ops = scope.writes.flat();
    const touched = (field: string) => ops.some((op) => op.path[0] === field);
    expect(touched("logLevel")).toBe(true);
    expect(touched("autoRecallBudget")).toBe(false);
    expect(touched("autoRecallMaxTokens")).toBe(false);
    expect(touched("autoRecallTypes")).toBe(false);
  });
});
