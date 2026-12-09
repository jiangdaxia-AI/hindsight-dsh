/**
 * The Save contract: one mutation, fresh revisions, no false "Saved".
 *
 * WHY THIS FILE EXISTS NEXT TO `controller.test.ts`. That file drives the page against a scope that
 * accepts every write, so it cannot see the defect this one is about: the old Save wrote twice, and
 * the second write carried the revision captured before the first — the host refused it, half the
 * page landed, and every retry repeated the same conflict. The double here FENCES REVISIONS the way
 * `dsh-settings` does (`expectedRevision` must equal the live revision), so a second stale write is
 * rejected exactly as it would be in the browser.
 *
 * It also pins the two honesty fixes in the same code path: a Save that plans no write must not say
 * "Saved", and a value outside the schema's bounds must be refused before anything is written.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { HindsightCardController } from "./controller";
import type { EffectiveConfigPayload } from "../config-contract";
import { Config, toRuntimeConfig } from "../settings";
import { readSettings } from "../host";
import { DEFAULT_SETTINGS, NAMESPACE, SECRET_FIELD } from "../fields";

/**
 * A settings document with the host's revision fence.
 *
 * `mutate(ops, expectedRevision)` refuses when the caller names a revision that is no longer live —
 * the behaviour `SettingsConflictError` enforces server-side, reproduced as a boolean because that
 * is the shape `SettingsScope.mutate` returns.
 */
class RevisionScope implements SettingsScope {
  /** Every mutation ATTEMPTED, accepted or refused — the fence reads this. */
  readonly attempts: Array<{ ops: SettingsOp[]; expectedRevision: number | undefined }> = [];
  /** The attempts that landed. "One save, one mutation" is a claim about THIS list. */
  readonly accepted: SettingsOp[][] = [];
  value: Record<string, unknown>;
  user: Record<string, unknown> = {};
  writable = true;
  status: SettingsScopeSnapshot["status"] = "ready";
  revision = 1;
  /** Set by a test that wants the next write to be lost, like a momentarily unavailable host. */
  refuseNext = false;

  constructor(value: Record<string, unknown> = {}) {
    this.value = { ...value };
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

  subscribe(): () => void {
    return () => {};
  }

  async set(field: string, value: unknown): Promise<boolean> {
    return this.mutate([{ op: "set", path: [field], value }]);
  }

  async unset(field: string): Promise<boolean> {
    return this.mutate([{ op: "unset", path: [field] }]);
  }

  async mutate(ops: SettingsOp[], expectedRevision?: number): Promise<boolean> {
    this.attempts.push({ ops, expectedRevision });
    // The host's fence: a named revision that is no longer current is a conflict, not a merge.
    if (expectedRevision !== undefined && expectedRevision !== this.revision) return false;
    if (this.refuseNext) {
      this.refuseNext = false;
      return false;
    }
    for (const op of ops) {
      if (op.op === "set" && op.path.length === 1) this.value[op.path[0]!] = op.value;
      if (op.op === "unset" && op.path.length === 1) delete this.value[op.path[0]!];
    }
    this.revision += 1;
    this.accepted.push(ops);
    return true;
  }
}

/** The configuration the shared file supplies for this profile. */
const IN_FORCE: EffectiveConfigPayload = {
  ok: true,
  source: "file",
  serverMode: "self-hosted",
  enabled: true,
  apiUrl: "http://127.0.0.1:8888",
  bankId: "hermes-personal",
  bankIdTemplate: "coding-agent::{gitProject}",
  autoInject: "recall",
  autoInjectEveryTurn: true,
  backgroundRecall: false,
  autoRecallTypes: "observation",
  autoRecallBudget: "low",
  autoRecallMaxTokens: 2000,
  recallChannelsConfigured: false,
  syncRecallDepth: "low",
  syncRecallMaxTokens: 2000,
  backgroundPromptDepth: "off",
  backgroundPromptMaxTokens: 2000,
  backgroundAssistantDepth: "off",
  backgroundAssistantMaxTokens: 2000,
  supersededRecallKeys: [],
  recallOptions: {},
  recallToolBudget: "mid",
  recallToolMaxTokens: 0,
  injectTimeoutMs: 40000,
  retainSessions: true,
  compactionAware: true,
  autoSeed: false,
  optInOnly: false,
  codeFactEnabled: false,
  rehydrateMode: "handle",
  logLevel: "info",
  apiPort: 9077,
};

/** Serve one config answer, and let the fired-and-forgotten read land. */
function serveConfig(payload: unknown = IN_FORCE): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }))
  );
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function controllerFor(scope: RevisionScope, configured = false) {
  const mirror = {
    getSnapshot: () => ({ view: { namespaces: [{ ns: NAMESPACE, secrets: [{ path: [SECRET_FIELD], set: configured }] }] } }),
    subscribe: () => () => {},
  };
  const card = new HindsightCardController(scope, {
    configForms: { get: () => scope, describe: () => mirror },
  } as never);
  return { card, face: card.inject() };
}

afterEach(() => {
  vi.unstubAllGlobals();
  try {
    globalThis.sessionStorage?.clear();
  } catch {
    // Storage disabled: nothing was persisted.
  }
});

/** One schema-validated document, as the Loader hands it to the host half. */
function documentOf(value: Record<string, unknown>): Record<string, unknown> {
  return readSettings((Config as unknown as (input: unknown) => unknown)(value));
}

describe("recall cap save", () => {
  it.each([0, 1500, 1_000_000])("writes numeric caps (%i) readable by the host schema", async (cap) => {
    serveConfig();
    const scope = new RevisionScope();
    const { face } = controllerFor(scope);
    await settle();
    face.edit("autoRecallMaxTokens", String(cap));
    face.edit("recallToolMaxTokens", String(cap));
    await face.save();
    expect(documentOf(scope.value)).toMatchObject({ autoRecallMaxTokens: cap, recallToolMaxTokens: cap });
    expect(scope.accepted).toHaveLength(1);
  });

  it.each(["-1", "1.5", "not a number", "1000001"])("keeps invalid cap %s in the draft and refuses mutation", async (cap) => {
    serveConfig();
    const scope = new RevisionScope();
    const { face } = controllerFor(scope);
    await settle();
    face.edit("autoRecallMaxTokens", cap);
    face.edit("recallToolMaxTokens", cap);
    await face.save();
    expect(scope.attempts).toHaveLength(0);
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.invalidFields).toEqual(expect.arrayContaining(["autoRecallMaxTokens", "recallToolMaxTokens"]));
    expect(state.autoRecallMaxTokens.text).toBe(cap);
    expect(state.recallToolMaxTokens.text).toBe(cap);
  });

  it("unsets both caps without recopying the automatic cap when another recall knob changes", async () => {
    serveConfig();
    const scope = new RevisionScope({ autoRecallMaxTokens: 100, recallToolMaxTokens: 50,
      ownedFields: '["autoRecallMaxTokens","recallToolMaxTokens"]' });
    const { face, card } = controllerFor(scope);
    await settle();
    face.edit("autoRecallMaxTokens", "");
    face.edit("recallToolMaxTokens", "");
    card.stage("autoRecallBudget", "high");
    await face.save();
    expect(scope.accepted[0]).toEqual(expect.arrayContaining([
      { op: "unset", path: ["autoRecallMaxTokens"] }, { op: "unset", path: ["recallToolMaxTokens"] },
    ]));
    expect(scope.value).not.toHaveProperty("autoRecallMaxTokens");
    expect(scope.value).not.toHaveProperty("recallToolMaxTokens");
  });
});

describe("planned memory target", () => {
  it("confirms the fixed-to-template transaction and cancels both edits together", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true, bankId: IN_FORCE.bankId });
    const { face } = controllerFor(scope);
    await settle();
    face.edit("bankId", "");
    face.edit("bankIdTemplate", "fixture::{gitProject}");
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "bankId", from: IN_FORCE.bankId, to: "fixture::{gitProject}",
    });
    face.cancelPending();
    await face.save();
    expect(scope.attempts).toHaveLength(0);
  });

  it("requires consent when a template is replaced by a fixed bank", async () => {
    serveConfig({ ...IN_FORCE, bankId: "" });
    const scope = new RevisionScope();
    const { face } = controllerFor(scope);
    await settle();
    face.edit("bankId", "fixture-fixed");
    await face.save();
    expect(scope.attempts).toHaveLength(0);
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "bankId", from: IN_FORCE.bankIdTemplate, to: "fixture-fixed",
    });
    face.confirmPending();
    await face.save();
    expect(scope.value.bankId).toBe("fixture-fixed");
  });
});

describe("a cancelled move confirmation", () => {
  it("does not fence the next edit to the cancelled draft's revision", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true, bankId: IN_FORCE.bankId });
    const { face } = controllerFor(scope);
    await settle();

    // The whole draft is this one target change; cancelling it leaves nothing staged.
    face.edit("bankId", "typo-bank");
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({ field: "bankId" });
    face.cancelPending();
    expect(face.hooks.hindsightCard.getSnapshot().pending).toBeUndefined();

    // Another writer lands before the next deliberate edit. That edit is based on the revision it
    // was actually made against, so Save writes instead of surfacing a spurious conflict.
    scope.revision += 1;
    face.stage("logLevel", "debug");
    await face.save();

    expect(scope.attempts).toHaveLength(1);
    expect(scope.attempts[0]!.expectedRevision).toBe(2);
    expect(scope.accepted).toHaveLength(1);
    expect(scope.value.logLevel).toBe("debug");
    expect(face.hooks.hindsightCard.getSnapshot().saveConflict).toBeUndefined();
  });

  it("keeps a surviving draft's base revision when the confirmation is cancelled", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true, bankId: IN_FORCE.bankId });
    const { face } = controllerFor(scope);
    await settle();

    face.stage("logLevel", "debug");
    face.edit("bankId", "other-bank");
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({ field: "bankId" });
    face.cancelPending();

    // The unrelated edit survives — and still carries the revision its first edit was based on.
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.logLevel).toBe("debug");
    expect(state.bankId.text).toBe(IN_FORCE.bankId);
    await face.save();
    expect(scope.attempts).toHaveLength(1);
    expect(scope.attempts[0]!.expectedRevision).toBe(1);
    expect(scope.accepted).toHaveLength(1);
    expect(scope.value.logLevel).toBe("debug");
    expect(scope.value.bankId).toBe(IN_FORCE.bankId);
  });
});

describe("one Save, one mutation", () => {
  it("one save performs at most one successful mutation, and retries with a fresh revision", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true, bankId: "hermes-personal" });
    const { card, face } = controllerFor(scope);
    await settle();

    card.stage("retainSessions", false);
    face.edit("apiUrl", "http://10.0.0.5:8888");
    // The endpoint is a MOVE: the first Save asks, the confirmed retry is the one that writes.
    await face.save();
    face.confirmPending();
    await face.save();

    // Four things the user changed, ONE write that landed, and the write carries the revision the
    // first edit was based on — the base revision, not an absent one.
    expect(scope.accepted.length).toBe(1);
    expect(scope.attempts.length).toBe(1);
    const firstBase = scope.attempts[0]!.expectedRevision;
    expect(firstBase).toBe(1);
    const ops = scope.accepted[0]!;
    expect(ops.filter((op) => op.op === "set").length).toBeGreaterThanOrEqual(2);

    const revisionAfterFirst = scope.revision;
    card.stage("logLevel", "debug");
    await face.save();
    expect(scope.accepted.length).toBe(2);
    // The next edit is based on the revision the first save produced, so the second write names
    // that revision — a fresh one, never the stale one from before the first write.
    expect(scope.attempts[1]!.expectedRevision).toBe(revisionAfterFirst);
    expect(scope.revision).toBe(revisionAfterFirst + 1);
    expect(scope.value.logLevel).toBe("debug");
  });

  it("keeps the draft and shows a conflict only when the document really moved", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankIdTemplate", "custom::{gitProject}");
    expect(face.hooks.hindsightCard.getSnapshot().dirty).toBe(true);
    // Another writer lands a change between this page's edit and its Save. The host's revision
    // fence refuses the write; that is the ONLY signal the page has, and it must not be silently
    // relabeled as a generic failure.
    scope.revision += 1;
    await face.save();
    const conflicted = face.hooks.hindsightCard.getSnapshot();
    expect(conflicted.failed).toBe(true);
    expect(conflicted.saveBlocked).toBe("conflict");
    expect(conflicted.saveConflict?.baseRevision).toBe(1);
    expect(conflicted.saveConflict?.currentRevision).toBe(2);
    expect(conflicted.bankIdTemplate.text).toBe("custom::{gitProject}");
    expect(conflicted.dirty).toBe(true);

    // The review action is a read, not a write: the draft stays, consent starts empty, and the
    // next Save builds a fresh plan against the revision that is now live.
    face.reviewConflict();
    const reviewed = face.hooks.hindsightCard.getSnapshot();
    expect(reviewed.saveConflict).toBeUndefined();
    expect(reviewed.saveBlocked).toBeUndefined();
    expect(reviewed.bankIdTemplate.text).toBe("custom::{gitProject}");
    await face.save();
    expect(scope.attempts.at(-1)!.expectedRevision).toBe(2);
    expect(scope.value.bankIdTemplate).toBe("custom::{gitProject}");
  });

  it("the first save does not move the daemon port or bank template", async () => {
    // The strongest form of G-07: a first save does not write those two at all. The old baseline
    // copied them "at the value in force" to stop the schema's 9077/coding-agent defaults from
    // taking over — which still meant the page, not the file, supplied them from then on.
    serveConfig({ ...IN_FORCE, serverMode: "daemon", apiPort: 12345, bankIdTemplate: "custom::{gitProject}" });
    const scope = new RevisionScope();
    const { card, face } = controllerFor(scope);
    await settle();

    card.stage("retainSessions", false);
    await face.save();
    const ops = scope.accepted[0]!;
    expect(ops.some((op) => op.path[0] === "apiPort")).toBe(false);
    expect(ops.some((op) => op.path[0] === "bankIdTemplate")).toBe(false);
    // The projection agrees: neither key is in the page's layer, so a later edit of the file's port
    // or template still reaches memory.
    const projection = toRuntimeConfig(documentOf(scope.value));
    expect("apiPort" in projection).toBe(false);
    expect("bankIdTemplate" in projection).toBe(false);
    expect(projection).toEqual({ retainSessions: false });
  });

  it("keeps the draft when the host refuses the write, and lands it on the next Save", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankIdTemplate", "custom::{gitProject}");
    scope.refuseNext = true;
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().failed).toBe(true);
    // A refusal with no revision movement is NOT a conflict: the page says "the host did not
    // accept this" and keeps the draft; it does not accuse another writer.
    expect(face.hooks.hindsightCard.getSnapshot().saveConflict).toBeUndefined();
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBeUndefined();
    expect(scope.value.bankIdTemplate).toBeUndefined();

    await face.save();
    expect(scope.value.bankIdTemplate).toBe("custom::{gitProject}");
    expect(face.hooks.hindsightCard.getSnapshot().failed).toBe(false);
  });
});

describe("a save supplies only the fields it writes", () => {
  it("adoption is either advertised or not triggered by a factory reset", async () => {
    // The frozen contract name from plan §9 №14. A factory reset is one field's action: it writes
    // that field's value and nothing else. The old page wrote `adopted: true` plus the 13 values in
    // force, which pinned fields the user never touched (G-11).
    serveConfig();
    const scope = new RevisionScope();
    const { face } = controllerFor(scope);
    await settle();

    face.resetField("injectTimeoutMs");
    expect(face.hooks.hindsightCard.getSnapshot().injectTimeoutMs.text).toBe("7000");
    await face.save();

    expect(scope.accepted.length).toBe(1);
    const ops = scope.accepted[0]!;
    // Two ops, not the sixteen the critic measured (adopted + 13 pinned values + the target).
    expect(ops.length).toBe(2);
    const values = ops.filter((op) => op.path[0] !== "ownedFields");
    expect(values).toEqual([{ op: "set", path: ["injectTimeoutMs"], value: 7000 }]);
    // No whole-page marker, and no copy of the values in force.
    expect(ops.some((op) => op.path[0] === "adopted")).toBe(false);
    for (const untouched of [
      "serverMode",
      "autoInject",
      "autoInjectEveryTurn",
      "retainSessions",
      "autoSeed",
      "apiPort",
      "bankIdTemplate",
      "apiUrl",
      "bankId",
    ]) {
      expect({ untouched, written: ops.some((op) => op.path[0] === untouched) }).toEqual({ untouched, written: false });
    }
    // The page advertises exactly the one field it now supplies.
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.adoptedNow).toBe(true);
    expect(state.ownedFields).toEqual(["injectTimeoutMs"]);
    expect(scope.value.ownedFields).toBe(JSON.stringify(["injectTimeoutMs"]));
    // The projection applies the reset and nothing else; the fields the file supplies are untouched.
    expect(toRuntimeConfig(documentOf(scope.value))).toEqual({ injectTimeoutMs: 7000 });
  });

  it("a staged switch does not adopt the fields the page never named", async () => {
    // The critic's second probe: one staged select/switch used to write 16 ops. Saving it writes
    // the switch and its manifest entry, and leaves the rest to the file (G-11).
    serveConfig();
    const scope = new RevisionScope();
    const { card, face } = controllerFor(scope);
    await settle();

    card.stage("retainSessions", false);
    await face.save();
    const ops = scope.accepted[0]!;
    expect(ops.filter((op) => op.path[0] !== "ownedFields")).toEqual([
      { op: "set", path: ["retainSessions"], value: false },
    ]);
    expect(ops.some((op) => op.path[0] === "adopted")).toBe(false);
    expect(scope.value.ownedFields).toBe(JSON.stringify(["retainSessions"]));

    // The fields this page did not save still read the FILE's values: staging the file's own
    // `recall` is not a change, and writes nothing.
    card.stage("autoInject", "recall");
    expect(face.hooks.hindsightCard.getSnapshot().dirty).toBe(false);
    await face.save();
    expect(scope.accepted.length).toBe(1);

    // A later save adds the next field to the manifest and still does not pin the rest.
    card.stage("logLevel", "debug");
    await face.save();
    expect(scope.value.ownedFields).toBe(JSON.stringify(["logLevel", "retainSessions"]));
    const second = scope.accepted[1]!;
    expect(second.filter((op) => op.path[0] !== "ownedFields")).toEqual([
      { op: "set", path: ["logLevel"], value: "debug" },
    ]);
    expect(toRuntimeConfig(documentOf(scope.value))).toEqual({ logLevel: "debug", retainSessions: false });
  });

  it("clearing a field drops it from the manifest, so the file is in force again", async () => {
    // An `unset` must remove the key's ownership: the schema still resolves a default for it, and
    // a default the user cleared is not the page's choice.
    serveConfig();
    const scope = new RevisionScope({ ownedFields: JSON.stringify(["injectTimeoutMs"]), injectTimeoutMs: 9000 });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("injectTimeoutMs", "");
    await face.save();
    expect(scope.value.injectTimeoutMs).toBeUndefined();
    expect(scope.value.ownedFields).toBe("");
    expect(toRuntimeConfig(documentOf(scope.value))).toEqual({});
  });
});

describe("returning a control to the value in force", () => {
  it("returning a select to the value in force clears dirty", async () => {
    // The page shows the file's `recall`. Staging `pages` is a change; staging `recall` again is not,
    // even though the settings DOCUMENT still holds nothing for that key (G-15).
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { card, face } = controllerFor(scope);
    await settle();

    card.stage("autoInject", "pages");
    expect(face.hooks.hindsightCard.getSnapshot().dirty).toBe(true);

    card.stage("autoInject", "recall");
    expect(face.hooks.hindsightCard.getSnapshot().dirty).toBe(false);

    await face.save();
    expect(scope.accepted).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().saveNote).toBe("no-change");
  });
});

describe("a save that does nothing says so", () => {
  it("a save that writes nothing says no change, not saved", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();

    await face.save();
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(scope.accepted).toEqual([]);
    expect(state.savedAt).toBeUndefined();
    expect(state.saveNote).toBe("no-change");
  });

  it("a save blocked by an unanswered move says what is blocking it", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankId", "another-bank");
    await face.save();
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.pending).toMatchObject({ field: "bankId" });
    expect(state.saveBlocked).toBe("pending");
    expect(scope.accepted).toEqual([]);
  });

  it("resetting a blank factory value shows it will not move memory", async () => {
    // The page value is already empty and the FILE supplies the bank: a factory reset writes a blank
    // page value, which the projection omits, so memory does not move. The old page asked for a
    // confirmation, spent the click, and wrote an empty plan while claiming "Saved" (G-05).
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.resetField("bankId");
    await face.save();
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.pending).toBeUndefined();
    expect(scope.accepted).toEqual([]);
    expect(state.savedAt).toBeUndefined();
    expect(state.saveNote).toBe("no-change");
    // The reset itself is still visible: the chip says the page holds the factory value, and the
    // connection card names the bank that stays in force.
    expect(state.factoryResets).toContain("bankId");
    expect(state.bankId.text).toBe(DEFAULT_SETTINGS.bankId);
  });
});

describe("moves that are not a bank id still ask", () => {
  it("changing the bank template asks before moving memory", async () => {
    // With no shared bank set, the template IS the bank name for every session (G-12).
    serveConfig({ ...IN_FORCE, bankId: "", bankIdTemplate: "coding-agent::{gitProject}" });
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankIdTemplate", "other::{gitProject}");
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "bankIdTemplate",
      from: "coding-agent::{gitProject}",
      to: "other::{gitProject}",
    });
    expect(scope.accepted).toEqual([]);

    face.confirmPending();
    await face.save();
    expect(scope.value.bankIdTemplate).toBe("other::{gitProject}");
  });

  it("turning off opt-in says it will remember every repository", async () => {
    serveConfig({ ...IN_FORCE, optInOnly: true });
    const scope = new RevisionScope({ adopted: true, optInOnly: true });
    const { card, face } = controllerFor(scope);
    await settle();

    card.stage("optInOnly", false);
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({ field: "optInOnly", from: "on", to: "off" });
    expect(scope.accepted).toEqual([]);

    face.confirmPending();
    await face.save();
    expect(scope.value.optInOnly).toBe(false);
  });

  it("does not ask for the template when a shared bank already decides the bank", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankIdTemplate", "irrelevant::{gitProject}");
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().pending).toBeUndefined();
    expect(scope.value.bankIdTemplate).toBe("irrelevant::{gitProject}");
  });
});

describe("values are checked before they are written", () => {
  it("refuses self-hosted without an endpoint (or says blank means Cloud)", async () => {
    serveConfig({ ...IN_FORCE, apiUrl: "" });
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.stage("retainSessions", false);
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBe("endpoint");
    expect(scope.accepted).toEqual([]);
  });

  it("writes a self-hosted endpoint when one is given", async () => {
    serveConfig({ ...IN_FORCE, apiUrl: "" });
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("apiUrl", "http://127.0.0.1:9999");
    await face.save();
    face.confirmPending();
    await face.save();
    expect(scope.value.apiUrl).toBe("http://127.0.0.1:9999");
  });

  it("marks a port outside 1..65535 invalid before save, and names the field", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("apiPort", "70000");
    await face.save();
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.invalidFields).toEqual(["apiPort"]);
    expect(state.saveBlocked).toBe("invalid");
    expect(state.failed).toBe(true);
    expect(scope.accepted).toEqual([]);
    expect(scope.value.apiPort).toBeUndefined();
  });

  it("refuses a timeout below 500 without writing", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("injectTimeoutMs", "100");
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().invalidFields).toEqual(["injectTimeoutMs"]);
    expect(scope.accepted).toEqual([]);
    expect(scope.value.injectTimeoutMs).toBeUndefined();
  });

  it("writes a value that is inside its bounds", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("apiPort", "9123");
    face.edit("injectTimeoutMs", "20000");
    await face.save();
    expect(scope.value.apiPort).toBe(9123);
    expect(scope.value.injectTimeoutMs).toBe(20000);
  });
});

describe("what a save must never destroy", () => {
  it("adoption and setup keep hidden config keys", async () => {
    // A real profile's document carries keys this page does not render: the shared runtime's own
    // metadata, a namespace another harness wrote, recall options. They are not the page's to drop,
    // and a write that replaced the document instead of merging would (G-33).
    serveConfig();
    const hidden = {
      retainMetadata: { keep: true },
      recallOptions: { limit: 12 },
      "other-harness": { note: "do not touch" },
    };
    const saveScope = new RevisionScope({ ...hidden });
    const savePage = controllerFor(saveScope);
    await settle();
    savePage.card.stage("retainSessions", false);
    await savePage.face.save();
    expect(saveScope.value).toMatchObject(hidden);
    expect(saveScope.value.retainSessions).toBe(false);
    // The save names only what it wrote: no whole-page adoption, so the hidden keys keep the
    // document's shape and `toRuntimeConfig` never sees them.
    expect(saveScope.value.adopted).toBeUndefined();
    expect(saveScope.value.ownedFields).toBe(JSON.stringify(["retainSessions"]));

    // One-click setup is the other path that used to write `adopted`; it must merge the same way.
    const setupScope = new RevisionScope({ ...hidden, serverMode: "self-hosted" });
    const setupPage = controllerFor(setupScope);
    await settle();
    await setupPage.face.runSetup(true);
    expect(setupScope.value).toMatchObject(hidden);
    expect(setupScope.value.serverMode).toBe("daemon");
    expect(setupScope.value.adopted).toBeUndefined();
    // `enabled` was already true in force, so the run wrote no switch and claims none.
    expect(setupScope.value.ownedFields).toBe(JSON.stringify(["serverMode"]));
  });

  it("removes a stored token when the user clears it", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope, true);
    await settle();
    expect(face.hooks.hindsightCard.getSnapshot().apiTokenConfigured).toBe(true);

    await face.removeToken();
    expect(scope.value[SECRET_FIELD]).toBeUndefined();
    expect(scope.accepted.some((ops) => ops.some((op) => op.op === "unset" && op.path[0] === SECRET_FIELD))).toBe(true);
    expect(face.hooks.hindsightCard.getSnapshot().apiTokenConfigured).toBe(false);
  });

  it("never removes the token because a blank field was saved", async () => {
    // Blank has always meant "leave the stored one alone". Only the explicit action unsets it.
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope, true);
    await settle();

    face.edit(SECRET_FIELD, "   ");
    face.edit("uvDir", "/opt/uv/bin");
    await face.save();
    expect(scope.accepted.some((ops) => ops.some((op) => op.path[0] === SECRET_FIELD))).toBe(false);
  });

  it("saves the token the user typed as a field of this page, and drops it on removal", async () => {
    // A token the page writes has to reach the runtime, so it is owned like any other value —
    // without the manifest entry the projection would ignore it (G-11). Removing it drops both.
    serveConfig();
    const scope = new RevisionScope();
    const { face } = controllerFor(scope);
    await settle();

    face.edit(SECRET_FIELD, "tok_123");
    await face.save();
    expect(scope.value[SECRET_FIELD]).toBe("tok_123");
    expect(scope.value.ownedFields).toBe(JSON.stringify(["apiToken"]));
    expect(toRuntimeConfig(documentOf(scope.value))).toEqual({ apiToken: "tok_123" });

    await face.removeToken();
    expect(scope.value[SECRET_FIELD]).toBeUndefined();
    expect(scope.value.ownedFields).toBe("");
    expect(toRuntimeConfig(documentOf(scope.value))).toEqual({});
  });
});

describe("the effective read has honest states", () => {
  it("stays quiet while the effective read is in flight", () => {
    // A pending promise: the first frame is a LOADING frame, not "could not read" (G-25).
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const scope = new RevisionScope();
    const { face } = controllerFor(scope);
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.effectiveRead).toBe("loading");
    expect(state.effective).toBeUndefined();
  });

  it("words an older host half differently from a failed read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    const older = controllerFor(new RevisionScope());
    await settle();
    expect(older.face.hooks.hindsightCard.getSnapshot().effectiveRead).toBe("older-host");

    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })));
    const broken = controllerFor(new RevisionScope());
    await settle();
    // One failure is retried; the state stays loading until the budget is spent. Drive the retries.
    expect(broken.face.hooks.hindsightCard.getSnapshot().effectiveRead).toBe("loading");
    await vi.waitFor(() => {
      expect(broken.face.hooks.hindsightCard.getSnapshot().effectiveRead).toBe("unreadable");
    }, { timeout: 8_000 });
  }, 12_000);

  it("keeps the values on screen when a refresh after a save fails", async () => {
    serveConfig();
    const scope = new RevisionScope({ adopted: true });
    const { face } = controllerFor(scope);
    await settle();
    expect(face.hooks.hindsightCard.getSnapshot().effectiveRead).toBe("ready");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })));
    face.stage("retainSessions", false);
    await face.save();
    // The read is retried, but the value that was already read is not thrown away.
    expect(face.hooks.hindsightCard.getSnapshot().effective).toBeDefined();
  });
});
