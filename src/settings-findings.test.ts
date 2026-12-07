/**
 * The review's settings-page findings, through the real schema, projection and codec.
 *
 * F2: a document an OLDER build adopted (`adopted: true`) used to claim all six new channel keys —
 * the validated document always carries their schema defaults, so the channel mode switched itself
 * on and a hand-configured file lost its depths, caps and background opt-ins on an unrelated save.
 * Ownership of a key that did not exist when that document was written cannot be inferred from the
 * document; only this build's per-field manifest can claim it.
 *
 * F7: the effective view reported the RESOLVED synchronous body as if it were the legacy value, so
 * the page showed `high/8000` for a file that says `low/2000` and a later save could freeze the
 * rewritten values as the new legacy body.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HOST_OVERRIDES_ENV, applyBankConfig, loadConfig, resolveConfig, type RawConfig } from "../vendor/coding-agents/src/core/config";
import { RECALL_CHANNEL_CONFIG_KEYS } from "../vendor/coding-agents/src/core/recall-channels";
import { effectiveConfigOf } from "./config-view";
import { readSettings } from "./host";
import { Config, toRuntimeConfig } from "./settings";

const validate = Config as unknown as (value: unknown) => Record<string, unknown>;

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function fileWith(body: Record<string, unknown>): string {
  dir = mkdtempSync(join(tmpdir(), "hindsight-settings-findings-"));
  const path = join(dir, "coding-agent.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
}

/** A 0.3.1 doc: the page adopted the whole document before any channel key existed. */
function adoptedDocument(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return readSettings(validate({ adopted: true, ...extra }));
}

const channelKeysIn = (raw: object): string[] =>
  (RECALL_CHANNEL_CONFIG_KEYS as readonly string[]).filter((key) => key in raw);

describe("F2: an adopted 0.3.1 document claims none of the new channel keys", () => {
  it("projects no channel key at all", () => {
    const raw = toRuntimeConfig(adoptedDocument());
    expect(channelKeysIn(raw)).toEqual([]);
  });

  it("leaves the file's own channel-free recall policy in force", () => {
    const path = fileWith({
      autoInject: "recall",
      recallOptions: { types: ["observation"], budget: "high", max_tokens: 8000 },
      backgroundRecall: true,
      backgroundRecallFromAssistant: true,
    });
    const resolved = loadConfig({
      harness: "dsh",
      path,
      // The old document itself recorded the opt-in — that is the value that must survive. Only
      // the six NEW keys are the question here.
      overrides: toRuntimeConfig(adoptedDocument({ backgroundRecall: true, backgroundRecallFromAssistant: true })),
    });
    expect(resolved.recallChannels.configured).toBe(false);
    expect(resolved.recallOptions.budget).toBe("high");
    expect(resolved.recallOptions.max_tokens).toBe(8000);
    // The legacy opt-in still decides both background transports, exactly as 0.3.1 did.
    expect(resolved.recallChannels.backgroundPrompt.depth).toBe("off");
    expect(resolved.recallChannels.backgroundAssistant.depth).toBe("low");
  });

  it("still projects a channel key the document's OWN manifest names", () => {
    const raw = toRuntimeConfig(
      adoptedDocument({ ownedFields: JSON.stringify(["syncRecallDepth"]), syncRecallDepth: "off" })
    );
    expect(channelKeysIn(raw)).toEqual(["syncRecallDepth"]);
    expect(raw.syncRecallDepth).toBe("off");
  });

  it("does not treat a channel key carried by an unowned document as a choice", () => {
    // The Loader fills every schema default into the validated document, so mere presence of
    // `backgroundPromptDepth: "off"` proves nothing about who chose it.
    const raw = toRuntimeConfig(adoptedDocument({ backgroundPromptDepth: "high", backgroundAssistantDepth: "high" }));
    expect(channelKeysIn(raw)).toEqual([]);
  });
});

describe("F7: the effective view reports what the FILE still supplies", () => {
  it("reports the legacy budget and cap, not the rewritten synchronous body", () => {
    const path = fileWith({
      autoInject: "recall",
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
      syncRecallDepth: "high",
      syncRecallMaxTokens: 8000,
    });
    const resolved = loadConfig({ harness: "dsh", path, overrides: {} });
    const eff = effectiveConfigOf(resolved, "file");
    expect(eff.autoRecallBudget).toBe("low");
    expect(eff.autoRecallMaxTokens).toBe(2000);
    // The channel rows show the resolved values, which is where `high/8000` belongs.
    expect(eff.syncRecallDepth).toBe("high");
    expect(eff.syncRecallMaxTokens).toBe(8000);
    // The non-rendered part of the body survives, without a copy of the rewritten body.
    expect(eff.recallOptions).not.toHaveProperty("budget");
    expect(eff.recallOptions).not.toHaveProperty("max_tokens");
    expect(eff.recallOptions.types).toEqual(["observation"]);
  });

  it("marks only the legacy key a channel actually took over", () => {
    const path = fileWith({
      autoInject: "recall",
      recallOptions: { budget: "low", max_tokens: 2000 },
      syncRecallDepth: "mid",
    });
    const eff = effectiveConfigOf(loadConfig({ harness: "dsh", path, overrides: {} }), "file");
    // The depth is taken over; the cap is not — it still supplies A's and B's caps.
    expect(eff.supersededRecallKeys).toContain("autoRecallBudget");
    expect(eff.supersededRecallKeys).not.toContain("autoRecallMaxTokens");
  });

  it("does not claim the background boolean while an unset channel still inherits it", () => {
    const path = fileWith({
      autoInject: "recall",
      recallOptions: { budget: "low", max_tokens: 2000 },
      backgroundRecall: true,
      backgroundPromptDepth: "mid",
    });
    const eff = effectiveConfigOf(loadConfig({ harness: "dsh", path, overrides: {} }), "file");
    // B is explicit; C still inherits the boolean's legacy meaning, so the boolean decides C.
    expect(eff.backgroundAssistantDepth).toBe("off");
    expect(eff.supersededRecallKeys).not.toContain("backgroundRecall");
  });

  it("claims the boolean once BOTH background channels are explicit", () => {
    const path = fileWith({
      autoInject: "recall",
      recallOptions: { budget: "low", max_tokens: 2000 },
      backgroundRecall: true,
      backgroundPromptDepth: "mid",
      backgroundAssistantDepth: "low",
    });
    const eff = effectiveConfigOf(loadConfig({ harness: "dsh", path, overrides: {} }), "file");
    expect(eff.supersededRecallKeys).toContain("backgroundRecall");
  });
});

/**
 * N6: the file-only resolution must not read a HOST-INHERITED override layer.
 *
 * `loadConfig` deliberately falls back to `HINDSIGHT_HOST_OVERRIDES` for a detached child, and a
 * test runner under a DSH host inherits that variable. A test asserting what the FILE supplies
 * therefore has to pass `overrides: {}` (an explicit, empty layer): without it the suite is green or
 * red depending on the developer's environment, which is not a result. This test pins BOTH halves —
 * the variable really is consulted, and the guarded call really is immune — using a synthetic value
 * it sets and restores itself, never the live one.
 */
describe("N6: a file-only resolution ignores an inherited host override", () => {
  it("resolves the file when the caller supplies its own (empty) layer", () => {
    const path = fileWith({
      autoInject: "recall",
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
    });
    const previous = process.env[HOST_OVERRIDES_ENV];
    process.env[HOST_OVERRIDES_ENV] = JSON.stringify({ recallOptions: { types: null } });
    try {
      // The inherited layer wins over the file — this is why the guard has to exist.
      expect(loadConfig({ harness: "dsh", path }).recallOptions.types).toBeNull();
      // With an explicit layer, the environment is not consulted at all.
      const eff = effectiveConfigOf(loadConfig({ harness: "dsh", path, overrides: {} }), "file");
      expect(eff.autoRecallTypes).toBe("observation");
    } finally {
      if (previous === undefined) delete process.env[HOST_OVERRIDES_ENV];
      else process.env[HOST_OVERRIDES_ENV] = previous;
    }
  });
});

/**
 * N1 through the page: a scoped `recallOptions` replacement must reach the effective view, or the
 * next save freezes the values the bank is NOT using. The resolver records the replacement in
 * `legacyRecall` (core/config.ts); this test walks the page's half — the values it renders, and what
 * a save built from them projects back into `recallOptions`.
 */
describe("N1 through the effective view: the page shows what the bank uses", () => {
  it("reports a replaced bank body, and saves those values back", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
      syncRecallMaxTokens: 0,
      banks: { test: { recallOptions: { budget: "high", max_tokens: 9000 }, backgroundPromptDepth: "mid" } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    const eff = effectiveConfigOf(applied, "file");
    // The legacy knobs show the body the bank really resolves against.
    expect(eff.autoRecallBudget).toBe("high");
    expect(eff.autoRecallMaxTokens).toBe(9000);
    // A's channel row keeps its explicit "omit" cap; B inherits the replacement's cap.
    expect(eff.syncRecallDepth).toBe("high");
    expect(eff.syncRecallMaxTokens).toBe(0);
    expect(eff.backgroundPromptDepth).toBe("mid");
    expect(eff.backgroundPromptMaxTokens).toBe(9000);
    // What the page would SAVE for those two knobs: the same budget/cap, not the defaults.
    const saved = toRuntimeConfig(
      readSettings(
        validate({
          autoRecallBudget: eff.autoRecallBudget,
          autoRecallMaxTokens: eff.autoRecallMaxTokens,
          ownedFields: JSON.stringify(["autoRecallBudget", "autoRecallMaxTokens"]),
        })
      )
    );
    expect(saved.recallOptions).toMatchObject({ budget: "high", max_tokens: 9000 });
  });
});
