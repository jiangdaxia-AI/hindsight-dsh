/**
 * A `recallOptions.types` array the settings page cannot spell must SURVIVE a save.
 *
 * WHY THIS FILE EXISTS. The page renders `types` as one closed Select of seven combos. The runtime
 * accepts any subset of the fact classes, and a newer server (or a hand edit) may name classes this
 * build has never heard of. Two failures followed from projecting the control over the file on
 * every save that touched the automatic-recall group:
 *
 *   ["observation","world","procedure"] → shown "observation+world" → saved ["observation","world"]
 *                                         (a real class silently DELETED)
 *   ["procedure"]                       → shown "observation"        → saved ["observation"]
 *                                         (a class the file never asked for, INVENTED)
 *
 * `recallOptions` is one object on the wire, so a save that touches only the budget still rewrote
 * `types` — an unrelated edit could narrow a bank. The module's own rule already says keys it
 * cannot render are carried through; a member INSIDE a rendered key was the hole.
 *
 * The fix keeps the minimal lossless shape: the page does not claim `types` when the combo list
 * cannot spell it, the original array rides `recallOptionsBase`, and the projection leaves it alone
 * — until the user deliberately picks a combo, which is what makes the control authoritative.
 */
import { describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { HindsightCardController } from "./client/controller";
import {
  DEFAULT_SETTINGS,
  NAMESPACE,
  RECALL_TYPE_COMBOS,
  SECRET_FIELD,
  recallOptionsBaseOf,
  recallTypesExpressible,
} from "./fields";
import { effectiveConfigOf } from "./config-view";
import { Config, toRuntimeConfig } from "./settings";
import { readSettings } from "./host";
import { resolveConfig, type RawConfig } from "../vendor/coding-agents/src/core/config";

/** An in-memory stand-in for the shared settings form (the browser's own scope). */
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
    const next = { ...this.value };
    for (const op of ops) {
      if (op.op === "set") next[op.path[0]!] = op.value;
      if (op.op === "unset") delete next[op.path[0]!];
    }
    // Real Loader validation: unlike a permissive fake this rejects an unknown enum sentinel.
    const validate = Config as unknown as (value: unknown) => Record<string, unknown>;
    readSettings(validate(next));
    this.writes.push(ops);
    for (const op of ops) {
      if (op.op === "set" && op.path.length === 1) this.value[op.path[0]!] = op.value;
      if (op.op === "unset" && op.path.length === 1) delete this.value[op.path[0]!];
    }
    this.revision += 1;
    return true;
  }
}

function mirror() {
  const view = { namespaces: [{ ns: NAMESPACE, secrets: [{ path: [SECRET_FIELD], set: true }] }] };
  return { getSnapshot: () => ({ view }), subscribe: () => () => {} };
}

function controllerFor(scope: FakeScope) {
  const card = new HindsightCardController(scope, {
    configForms: { get: () => scope, describe: () => mirror() },
  } as never);
  return { card, face: card.inject() };
}

/** The resolved file this page is looking at: three classes, one of which the page cannot name. */
const FILE: RawConfig = {
  apiUrl: "http://127.0.0.1:8888",
  bankId: "demo",
  autoInject: "recall",
  recallOptions: { types: ["observation", "world", "procedure"], budget: "high", max_tokens: 4096, include: { entities: null } },
};

/** The host's GET answer, built by the real projection rather than hand-written. */
function payload(): Record<string, unknown> {
  const cfg = resolveConfig(FILE as never);
  return { ok: true, ...effectiveConfigOf(cfg, "file") };
}

/** Apply one save's ops to a settings document, as the Loader would. */
function documentAfter(scope: FakeScope): Record<string, unknown> {
  const doc: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const op of scope.writes.flat()) {
    if (op.op === "set" && op.path.length === 1) doc[op.path[0]!] = op.value;
    if (op.op === "unset" && op.path.length === 1) delete doc[op.path[0]!];
  }
  return doc;
}

/** What a session would resolve after that save: the file, with the page's layer over it. */
function resolvedAfter(scope: FakeScope) {
  const overrides = toRuntimeConfig(documentAfter(scope));
  return resolveConfig({ ...FILE, ...overrides } as never);
}

async function loaded() {
  const scope = new FakeScope();
  const { card, face } = controllerFor(scope);
  // The effective read is fire-and-forget: two macrotasks let its fetch → json chain land.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { scope, card, face };
}

describe("recallTypesExpressible", () => {
  it("accepts what the closed combo list can spell", () => {
    for (const combo of RECALL_TYPE_COMBOS) {
      const types = combo === "all" ? null : combo.split("+");
      expect(recallTypesExpressible(types), combo).toBe(true);
    }
    // Order is not meaning: this is the same set, spelled in another order.
    expect(recallTypesExpressible(["world", "observation"])).toBe(true);
  });

  it("rejects a class this build does not name, an empty set, and a repeated member", () => {
    expect(recallTypesExpressible(["observation", "world", "procedure"])).toBe(false);
    expect(recallTypesExpressible(["procedure"])).toBe(false);
    expect(recallTypesExpressible([])).toBe(false);
    expect(recallTypesExpressible(["observation", "observation"])).toBe(false);
    expect(recallTypesExpressible(["world", 7])).toBe(false);
    expect(recallTypesExpressible(undefined)).toBe(false);
  });
});

describe("the passthrough carries a types array the control cannot spell", () => {
  it("keeps it in recallOptionsBase, and keeps budget/max_tokens out", () => {
    const base = JSON.parse(
      recallOptionsBaseOf({ types: ["observation", "world", "procedure"], budget: "high", max_tokens: 4096, include: { entities: null } })
    );
    expect(base).toEqual({ types: ["observation", "world", "procedure"], include: { entities: null } });
  });

  it("strips an expressible types, which the control owns", () => {
    const base = recallOptionsBaseOf({ types: ["observation"], budget: "high", include: { entities: null } });
    expect(JSON.parse(base)).toEqual({ include: { entities: null } });
  });

  it("strips it again once the user claims the key", () => {
    const base = recallOptionsBaseOf({ types: ["observation", "procedure"] }, { claimTypes: true });
    expect(base).toBe("");
  });
});

describe("saving a page that cannot spell the classes in force", () => {
  it("does not claim types when an unrelated recall control is edited", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(payload()), { status: 200 }));
    const { scope, card, face } = await loaded();
    card.stage("autoRecallBudget", "low");
    await face.save();
    const ops = scope.writes.flat();
    const setOf = (field: string) => ops.find((op) => op.op === "set" && op.path[0] === field);
    // THE DEFECT: this used to write "observation+world" over the file's three classes.
    expect(setOf("autoRecallTypes")).toBeUndefined();
    const owned = JSON.parse(String(setOf("ownedFields")?.value ?? "[]")) as string[];
    expect(owned).not.toContain("autoRecallTypes");
    expect(owned).toContain("autoRecallBudget");
    expect(owned).toContain("autoRecallMaxTokens");
    // The array rides the passthrough, keys the page does not render beside it.
    expect(JSON.parse(String(setOf("recallOptionsBase")?.value))).toEqual({
      types: ["observation", "world", "procedure"],
      include: { entities: null },
    });
    vi.unstubAllGlobals();
  });

  it("resolves to the same three classes after that save", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(payload()), { status: 200 }));
    const { scope, card, face } = await loaded();
    card.stage("autoRecallBudget", "low");
    await face.save();
    const cfg = resolvedAfter(scope);
    expect(cfg.recallOptions.types).toEqual(["observation", "world", "procedure"]);
    // ...and the edit the user actually made is in force.
    expect(cfg.recallOptions.budget).toBe("low");
    vi.unstubAllGlobals();
  });

  it("keeps EVERY class when the types are the only thing the file names", async () => {
    // `["procedure"]` used to come back as `["observation"]`: the control did not merely narrow
    // the set, it invented the one class the page offers as a fallback.
    const only: RawConfig = { ...FILE, recallOptions: { types: ["procedure"], include: { entities: null } } };
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ ok: true, ...effectiveConfigOf(resolveConfig(only as never), "file") }), {
          status: 200,
        })
    );
    const { scope, card, face } = await loaded();
    face.edit("autoRecallMaxTokens", "1000");
    await face.save();
    const cfg = resolveConfig({ ...only, ...toRuntimeConfig(documentAfter(scope)) } as never);
    expect(cfg.recallOptions.types).toEqual(["procedure"]);
    expect(cfg.recallOptions.max_tokens).toBe(1000);
    vi.unstubAllGlobals();
  });

  it("lets a deliberate combo pick replace the array it could not spell", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(payload()), { status: 200 }));
    const { scope, card, face } = await loaded();
    card.stage("autoRecallTypes", "world");
    await face.save();
    const ops = scope.writes.flat();
    const setOf = (field: string) => ops.find((op) => op.op === "set" && op.path[0] === field);
    expect(setOf("autoRecallTypes")).toEqual({ op: "set", path: ["autoRecallTypes"], value: "world" });
    const owned = JSON.parse(String(setOf("ownedFields")?.value ?? "[]")) as string[];
    expect(owned).toContain("autoRecallTypes");
    // The passthrough must not carry the old array back over the user's pick.
    expect(JSON.parse(String(setOf("recallOptionsBase")?.value))).toEqual({ include: { entities: null } });
    const cfg = resolvedAfter(scope);
    expect(cfg.recallOptions.types).toEqual(["world"]);
    vi.unstubAllGlobals();
  });

  it("still writes the in-force values when the page CAN spell them", async () => {
    // The behaviour the group claim exists for: an upgrade must not change what a save means.
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            ...effectiveConfigOf(
              resolveConfig({ ...FILE, recallOptions: { types: ["observation", "world"], budget: "high", max_tokens: 4096 } } as never),
              "file"
            ),
          }),
          { status: 200 }
        )
    );
    const { scope, card, face } = await loaded();
    card.stage("autoRecallBudget", "low");
    await face.save();
    const ops = scope.writes.flat();
    const setOf = (field: string) => ops.find((op) => op.op === "set" && op.path[0] === field);
    expect(setOf("autoRecallTypes")).toEqual({ op: "set", path: ["autoRecallTypes"], value: "observation+world" });
    vi.unstubAllGlobals();
  });
});

describe("opaque budgets survive schema-validated saves", () => {
  it.each([false, true])("keeps a readable budget in an adopted=%s document", async (adopted) => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(payload())));
    const scope = new FakeScope({ adopted, autoRecallBudget: "high" });
    const { card, face } = controllerFor(scope);
    await new Promise((resolve) => setTimeout(resolve, 0));
    face.edit("autoRecallMaxTokens", "1000");
    await face.save();
    expect(toRuntimeConfig(scope.value).recallOptions?.budget).toBe("high");
    card.dispose();
    vi.unstubAllGlobals();
  });

  it("leaves recall unclaimed on an unrelated adopted-document save", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(payload())));
    const scope = new FakeScope({ adopted: true });
    const { card, face } = controllerFor(scope);
    await new Promise((resolve) => setTimeout(resolve, 0));
    card.stage("logLevel", "debug");
    await face.save();
    expect(toRuntimeConfig(scope.value).recallOptions).toBeUndefined();
    card.dispose();
    vi.unstubAllGlobals();
  });

  it.each([undefined, "mid", "off"])("keeps legacy values with sync depth %s", async (depth) => {
    const file = { ...FILE, ...(depth === undefined ? {} : { syncRecallDepth: depth }),
      recallOptions: { types: ["hypothesis"], budget: "maximum", max_tokens: 4096 } };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: true,
      ...effectiveConfigOf(resolveConfig(file as never), "file") })));
    const { scope, card, face } = await loaded();
    expect(face.hooks.hindsightCard.getSnapshot().unknownEffective).toEqual(
      expect.arrayContaining(["autoRecallTypes", "autoRecallBudget"]));
    face.edit("autoRecallMaxTokens", "1000");
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().saveNote).toBe("saved");
    const doc = documentAfter(scope);
    expect(JSON.parse(String(doc.ownedFields))).not.toContain("autoRecallBudget");
    expect(JSON.parse(String(doc.ownedFields))).not.toContain("autoRecallTypes");
    const projected = toRuntimeConfig(doc);
    expect(projected.recallOptions).toMatchObject({ types: ["hypothesis"], budget: "maximum", max_tokens: 1000 });
    const cfg = resolveConfig({ ...file, ...projected } as never);
    expect(cfg.legacyRecall.rawBudget).toBe("maximum");
    expect(cfg.recallOptions.budget).toBe(depth === "mid" ? "mid" : "maximum");
    card.stage("autoRecallTypes", "world");
    await face.save();
    expect(toRuntimeConfig(documentAfter(scope)).recallOptions).toMatchObject({ types: ["world"], budget: "maximum" });
    // Deliberately choosing even the fallback depth is a real edit, not an inert no-op.
    card.stage("autoRecallBudget", "low");
    await face.save();
    expect(toRuntimeConfig(documentAfter(scope)).recallOptions?.budget).toBe("low");
    card.dispose();
    vi.unstubAllGlobals();
  });
});

describe("no channel or tool key is dragged into the claim", () => {
  it("claims only the three automatic keys plus the passthrough", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(payload()), { status: 200 }));
    const { scope, card, face } = await loaded();
    card.stage("autoRecallBudget", "mid");
    await face.save();
    const owned = JSON.parse(
      String(scope.writes.flat().find((op) => op.op === "set" && op.path[0] === "ownedFields")?.value ?? "[]")
    ) as string[];
    for (const key of ["syncRecallDepth", "syncRecallMaxTokens", "backgroundPromptDepth", "recallToolBudget"]) {
      expect(owned).not.toContain(key);
    }
    vi.unstubAllGlobals();
  });
});
