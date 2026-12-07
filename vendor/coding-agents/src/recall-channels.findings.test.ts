/**
 * The nine-finding review's config- and derivation-level defects, as regression tests.
 *
 * Each test here once failed against the reviewed tree:
 *  - F1: the REAL `HindsightClient` re-inserted `max_tokens: 2000` after a sync cap of 0, so the
 *    "0 = let the server decide" contract only held on `cfg.recallOptions`, not on the wire;
 *  - F3: a `banks.<id>`/`paths` section naming a channel key changed nothing, because
 *    `resolvePartial` carries only same-named raw fields and the channel keys are DERIVED;
 *  - F6: with none of the six keys present, the legacy background channels were forced to `low`
 *    instead of sending the configured `recallOptions` body;
 *  - F7: the ORIGINAL legacy budget/cap were overwritten in `cfg.recallOptions`, so the effective
 *    view could not report what the file still supplies to the background channels.
 *
 * Everything runs through the real constructors (`resolveConfig`, `HindsightClient`, `RuntimeCore`,
 * `applyBankConfig`); no asserted value is a stubbed constant.
 */
import { describe, expect, it } from "vitest";
import { applyBankConfig, resolveConfig, type RawConfig } from "./core/config";
import { HindsightClient } from "./core/hindsight";
import { RuntimeCore } from "./core/runtime";

function clientOf(cfg: ReturnType<typeof resolveConfig>): HindsightClient {
  return new HindsightClient({
    apiUrl: "http://unused.invalid",
    bank: "test",
    recallOptions: cfg.recallOptions,
    recallOmit: cfg.recallOmit,
  });
}

/** The body `recallObservations` would POST, as the transport sees it. */
function wireBody(client: HindsightClient): Record<string, unknown> {
  const body = JSON.parse(JSON.stringify({ ...client.recallOptions, query: "q" })) as Record<string, unknown>;
  delete body.query;
  return body;
}

describe("F1: a zero cap survives the real client constructor", () => {
  it("omits max_tokens from the wire body when the sync cap is 0", () => {
    const cfg = resolveConfig({ autoInject: "recall", syncRecallDepth: "mid", syncRecallMaxTokens: 0 } as RawConfig);
    const client = clientOf(cfg);
    expect(client.recallOptions.budget).toBe("mid");
    expect("max_tokens" in client.recallOptions).toBe(false);
    expect(wireBody(client)).not.toHaveProperty("max_tokens");
  });

  it("keeps a real sync cap on the wire", () => {
    const cfg = resolveConfig({ autoInject: "recall", syncRecallDepth: "high", syncRecallMaxTokens: 4096 } as RawConfig);
    expect(wireBody(clientOf(cfg)).max_tokens).toBe(4096);
  });

  it("still applies the default cap when no cap was configured at all", () => {
    const cfg = resolveConfig({ autoInject: "recall" } as RawConfig);
    expect(wireBody(clientOf(cfg)).max_tokens).toBe(2000);
  });
});

describe("F3: a bank/path channel override is actually applied", () => {
  const global = {
    autoInject: "recall",
    syncRecallDepth: "high",
    backgroundPromptDepth: "mid",
    backgroundAssistantDepth: "low",
  } as RawConfig;

  it("applies an explicit all-off in banks.<id>", () => {
    const cfg = resolveConfig({
      ...global,
      banks: { test: { syncRecallDepth: "off", backgroundPromptDepth: "off", backgroundAssistantDepth: "off" } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    expect(applied.recallChannels.sync.depth).toBe("off");
    expect(applied.recallChannels.backgroundPrompt.depth).toBe("off");
    expect(applied.recallChannels.backgroundAssistant.depth).toBe("off");
    expect(applied.recallChannels.allOff).toBe(true);
  });

  it("moves only the named channel, leaving the others and their inherited caps alone", () => {
    const cfg = resolveConfig({
      ...global,
      recallOptions: { budget: "high", max_tokens: 3000 },
      banks: { test: { backgroundPromptDepth: "off" } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    expect(applied.recallChannels.backgroundPrompt.depth).toBe("off");
    expect(applied.recallChannels.sync.depth).toBe("high");
    expect(applied.recallChannels.backgroundAssistant.depth).toBe("low");
    // The unpatched channels keep the legacy cap they inherited.
    expect(applied.recallChannels.backgroundAssistant.maxTokens).toBe(3000);
    expect(applied.recallChannels.sync.maxTokens).toBe(3000);
    // And A's own body follows the resolved sync policy.
    expect(applied.recallOptions.budget).toBe("high");
    expect(applied.recallOptions.max_tokens).toBe(3000);
  });

  it("applies a channel override from a paths section", () => {
    const cfg = resolveConfig({
      ...global,
      paths: { "/work/repo": { backgroundAssistantDepth: "off", backgroundAssistantMaxTokens: 0 } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test", "/work/repo");
    expect(applied.recallChannels.backgroundAssistant.depth).toBe("off");
    expect(applied.recallChannels.backgroundAssistant.maxTokens).toBeUndefined();
    expect(applied.recallChannels.sync.depth).toBe("high");
  });

  it("keeps a bank's own sync depth out of the other banks", () => {
    const cfg = resolveConfig({ ...global, banks: { other: { syncRecallDepth: "off" } } } as RawConfig);
    const { cfg: untouched } = applyBankConfig(cfg, "some-other-bank");
    expect(untouched.recallChannels.sync.depth).toBe("high");
  });
});

describe("F6: legacy background channels keep the configured budget", () => {
  function coreOf(raw: RawConfig) {
    const calls: Array<{ query: string; body: Record<string, unknown> }> = [];
    const cfg = resolveConfig(raw);
    const client = new HindsightClient({
      apiUrl: "http://unused.invalid",
      bank: "test",
      recallOptions: cfg.recallOptions,
    });
    // Capture the body at the client boundary rather than the socket: the runtime passes the body
    // it built, and the real constructor's merge is what F1 covers.
    (client as unknown as { recallRaw: unknown }).recallRaw = async (
      query: string,
      body: Record<string, unknown>
    ) => {
      calls.push({ query, body });
      return ["a fact"];
    };
    return { core: new RuntimeCore(client, "coding-agent::test", cfg, "dsh", "/tmp"), calls };
  }

  it("sends the configured legacy budget and cap for the prompt channel", async () => {
    const { core, calls } = coreOf({
      autoInject: "recall",
      backgroundRecall: true,
      recallOptions: { budget: "high", max_tokens: 8765 },
    } as RawConfig);
    expect(core.recallChannelMode).toBe(false);
    await core.recallBackground("q", new AbortController().signal);
    expect(calls[0]?.body.budget).toBe("high");
    expect(calls[0]?.body.max_tokens).toBe(8765);
  });

  it("sends the same legacy body for the assistant channel", async () => {
    const { core, calls } = coreOf({
      autoInject: "recall",
      backgroundRecall: true,
      backgroundRecallFromAssistant: true,
      recallOptions: { budget: "mid", max_tokens: 1234 },
    } as RawConfig);
    await core.recallBackgroundAssistant("q", new AbortController().signal);
    expect(calls[0]?.body.budget).toBe("mid");
    expect(calls[0]?.body.max_tokens).toBe(1234);
  });

  it("an unreadable legacy cap stays the client's own default", async () => {
    const { core, calls } = coreOf({
      autoInject: "recall",
      backgroundRecall: true,
      recallOptions: { budget: "high" },
    } as RawConfig);
    await core.recallBackground("q", new AbortController().signal);
    expect(calls[0]?.body.budget).toBe("high");
    expect(calls[0]?.body.max_tokens).toBe(2000);
  });
});

describe("F7: the original legacy values stay readable", () => {
  it("records the file's budget and cap separately from the resolved channel policy", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      recallOptions: { budget: "low", max_tokens: 2000 },
      syncRecallDepth: "high",
      syncRecallMaxTokens: 8000,
    } as RawConfig);
    expect(cfg.recallOptions.budget).toBe("high");
    expect(cfg.legacyRecall.budget).toBe("low");
    expect(cfg.legacyRecall.maxTokens).toBe(2000);
    // B/C still inherit the ORIGINAL cap, not the sync one.
    expect(cfg.recallChannels.backgroundPrompt.maxTokens).toBe(2000);
    expect(cfg.recallChannels.backgroundAssistant.maxTokens).toBe(2000);
  });

  it("keeps the legacy record when a bank section changes a channel", () => {
    const cfg = resolveConfig({
      recallOptions: { budget: "mid", max_tokens: 2500 },
      banks: { test: { syncRecallDepth: "off" } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    expect(applied.legacyRecall.budget).toBe("mid");
    expect(applied.legacyRecall.maxTokens).toBe(2500);
  });
});

describe("F3: a bank section that also names recallOptions", () => {
  it("keeps the patch's own legacy body when no channel is configured", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
      banks: { test: { recallOptions: { types: ["world"], budget: "high", max_tokens: 5000 } } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    expect(applied.recallChannels.configured).toBe(false);
    expect(applied.recallOptions).toEqual({ types: ["world"], budget: "high", max_tokens: 5000 });
  });

  it("overlays a channel patch on the patch's own body", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      banks: {
        test: {
          recallOptions: { types: ["world"], budget: "low", max_tokens: 2000 },
          syncRecallDepth: "mid",
          syncRecallMaxTokens: 0,
        },
      },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    expect(applied.recallOptions.types).toEqual(["world"]);
    expect(applied.recallOptions.budget).toBe("mid");
    expect("max_tokens" in applied.recallOptions).toBe(false);
    expect(applied.recallOmit).toEqual(["max_tokens"]);
  });
});

/**
 * N1: a scoped `recallOptions` REPLACEMENT must leave a legacy record that matches it.
 *
 * `resolvePartial` passed the replacement BODY to `legacyRecallPolicyOf`, which reads the raw
 * envelope (`raw.recallOptions`) — so it answered the defaults `low/2000` no matter what the section
 * said. The record is not cosmetic: the next partial resolve rebuilds every channel it does not name
 * from it, so a later `banks.<id>` naming ONE channel moved the depths and caps of the others, and
 * `effectiveConfigOf` showed the page values the bank was not using.
 */
describe("N1: a scoped recallOptions replacement keeps the policy it describes", () => {
  it("records a path section's replacement, so a later bank patch inherits it", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      recallOptions: { budget: "low", max_tokens: 2000 },
      paths: { "/review": { recallOptions: { budget: "high", max_tokens: 9000 } } },
      banks: { test: { backgroundPromptDepth: "mid", syncRecallMaxTokens: 0 } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test", "/review");
    // The path replacement is the legacy layer now — not the global `low/2000`.
    expect(applied.legacyRecall.budget).toBe("high");
    expect(applied.legacyRecall.maxTokens).toBe(9000);
    // The bank named B's depth and A's cap; A's DEPTH and B's CAP are inherited and must not move.
    expect(applied.recallChannels.sync.depth).toBe("high");
    expect(applied.recallChannels.sync.maxTokens).toBeUndefined();
    expect(applied.recallChannels.backgroundPrompt.depth).toBe("mid");
    expect(applied.recallChannels.backgroundPrompt.maxTokens).toBe(9000);
  });

  it("keeps a bank section's replacement body when the section names no channel", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
      banks: { test: { recallOptions: { types: ["world"], budget: "high", max_tokens: 9000 } } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    expect(applied.legacyRecall.budget).toBe("high");
    expect(applied.legacyRecall.maxTokens).toBe(9000);
    expect(applied.recallOptions).toEqual({ types: ["world"], budget: "high", max_tokens: 9000 });
  });

  it("does not let a replaced body zero the cap a later channel inherits", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      syncRecallMaxTokens: 0,
      banks: { test: { recallOptions: { budget: "high", max_tokens: 9000 } } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    // A's cap stays the explicitly configured 0 (omit); B/C inherit the replacement's 9000.
    expect(applied.recallChannels.sync.maxTokens).toBeUndefined();
    expect(applied.recallChannels.backgroundPrompt.maxTokens).toBe(9000);
    expect(applied.recallChannels.backgroundAssistant.maxTokens).toBe(9000);
  });
});

/**
 * N2: a scoped legacy background boolean is an input to the channel policy.
 *
 * The derived group used to be recomputed only for channel / `recallOptions` patches, and it always
 * read `cfg.backgroundRecall`. A `banks.<id>` section that switched its own background channel on
 * therefore changed `cfg.backgroundRecall` while the channel depth stayed `off` — and the runtime
 * gate is the DEPTH, so the bank the section opted in stayed memory-less.
 */
describe("N2: a scoped legacy boolean re-derives its channel", () => {
  it("honours a bank's own backgroundRecall opt-in beside a cap", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      backgroundRecall: false,
      banks: { test: { backgroundRecall: true, backgroundPromptMaxTokens: 333 } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    expect(applied.backgroundRecall).toBe(true);
    expect(applied.recallChannels.configured).toBe(true);
    expect(applied.recallChannels.backgroundPrompt.depth).toBe("low");
    expect(applied.recallChannels.backgroundPrompt.maxTokens).toBe(333);
  });

  it("lets a scoped boolean turn its channel on when only a global cap was configured", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      backgroundPromptMaxTokens: 700,
      banks: { test: { backgroundRecall: true } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    expect(applied.recallChannels.backgroundPrompt.depth).toBe("low");
    expect(applied.recallChannels.backgroundPrompt.maxTokens).toBe(700);
  });

  it("lets a scoped assistant opt-in move the legacy pair, without touching an explicit depth", () => {
    const cfg = resolveConfig({
      autoInject: "recall",
      backgroundRecall: true,
      backgroundPromptDepth: "high",
      banks: { test: { backgroundRecallFromAssistant: true } },
    } as RawConfig);
    const { cfg: applied } = applyBankConfig(cfg, "test");
    // The legacy pair: C replaces B. B's DEPTH is explicit, so the explicit depth still wins.
    expect(applied.recallChannels.backgroundPrompt.depth).toBe("high");
    expect(applied.recallChannels.backgroundAssistant.depth).toBe("low");
  });
});
