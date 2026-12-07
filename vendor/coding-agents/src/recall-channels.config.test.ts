/**
 * The channel keys through `resolveConfig` — the layer every runtime path reads.
 *
 * What this pins, in one place:
 *  - a config that never carried the six keys resolves byte-identically to 0.3.1 (`configured` is
 *    false and `recallOptions` keeps its own budget/cap);
 *  - an explicit depth rewrites the SYNCHRONOUS body only, and each background channel gets its own
 *    options object rather than inheriting the sync depth;
 *  - `0` removes `max_tokens` from the wire instead of sending zero;
 *  - the env fallbacks exist and are a fallback, not an override.
 */
import { describe, expect, it } from "vitest";
import { readEnvConfig, resolveConfig, type RawConfig } from "./core/config";
import { channelRecallOptions } from "./core/recall-channels";

describe("channel keys in resolveConfig", () => {
  it("leaves a 0.3.1 config exactly as it was", () => {
    const cfg = resolveConfig({} as RawConfig);
    expect(cfg.recallChannels.configured).toBe(false);
    expect(cfg.recallChannels.allOff).toBe(false);
    expect(cfg.recallChannels.sync.depth).toBe("low");
    expect(cfg.recallChannels.sync.maxTokens).toBe(2000);
    expect(cfg.recallOptions.budget).toBeUndefined();
    expect(cfg.recallOptions.max_tokens).toBeUndefined();
  });

  it("keeps a hand-configured recallOptions body untouched when no channel key is present", () => {
    const cfg = resolveConfig({ recallOptions: { types: ["world"], budget: "mid", max_tokens: 4096 } } as RawConfig);
    expect(cfg.recallChannels.configured).toBe(false);
    expect(cfg.recallOptions).toEqual({ types: ["world"], budget: "mid", max_tokens: 4096 });
  });

  it("projects the sync depth and cap onto the automatic body once present", () => {
    const cfg = resolveConfig({ syncRecallDepth: "high", syncRecallMaxTokens: 4096 } as RawConfig);
    expect(cfg.recallChannels.configured).toBe(true);
    expect(cfg.recallOptions.budget).toBe("high");
    expect(cfg.recallOptions.max_tokens).toBe(4096);
  });

  it("omits max_tokens on the wire when the sync cap is 0", () => {
    const cfg = resolveConfig({ syncRecallDepth: "mid", syncRecallMaxTokens: 0 } as RawConfig);
    expect(cfg.recallOptions.budget).toBe("mid");
    expect("max_tokens" in cfg.recallOptions).toBe(false);
  });

  it("gives each background channel its own options, never the synchronous depth", () => {
    const cfg = resolveConfig({
      syncRecallDepth: "high",
      backgroundPromptDepth: "low",
      backgroundAssistantDepth: "mid",
      backgroundAssistantMaxTokens: 512,
    } as RawConfig);
    const base = cfg.recallOptions;
    expect(channelRecallOptions(base, cfg.recallChannels.backgroundPrompt).budget).toBe("low");
    expect(channelRecallOptions(base, cfg.recallChannels.backgroundAssistant).budget).toBe("mid");
    expect(channelRecallOptions(base, cfg.recallChannels.backgroundAssistant).max_tokens).toBe(512);
  });

  it("reads the env fallback as a fallback", () => {
    const env = readEnvConfig({ HINDSIGHT_SYNC_RECALL_DEPTH: "high", HINDSIGHT_BACKGROUND_PROMPT_DEPTH: "mid" });
    const cfg = resolveConfig(env);
    expect(cfg.recallChannels.configured).toBe(true);
    expect(cfg.recallChannels.sync.depth).toBe("high");
    expect(cfg.recallChannels.backgroundPrompt.depth).toBe("mid");
  });
});
