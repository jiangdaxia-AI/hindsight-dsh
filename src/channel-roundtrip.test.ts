/**
 * One end-to-end trace of the channel settings, through every layer they cross.
 *
 * THIS IS THE TEST THAT WOULD HAVE CAUGHT A DISAGREEMENT. Each layer is covered on its own
 * elsewhere; what none of those can see is whether the VALUE the page writes is the value the
 * runtime resolves and the value the page reads back. So this file walks the real path:
 *
 *   settings document → `toRuntimeConfig` (the page's layer) → `loadConfig` (file + layer)
 *   → `effectiveConfigOf` (the host's answer) → `parseEffectiveConfig` (the page's read-back)
 *
 * and asserts the same three channels at each end, including the two cases that must NOT move:
 * a document that never carried the keys, and an explicit all-off.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../vendor/coding-agents/src/core/config";
import { effectiveConfigOf } from "./config-view";
import { parseEffectiveConfig } from "./config-contract";
import { toRuntimeConfig } from "./settings";

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A shared config file that already carries the 0.3.1 recall policy. */
function fileWithHarness(body: Record<string, unknown>): string {
  dir = mkdtempSync(join(tmpdir(), "hindsight-channels-roundtrip-"));
  const path = join(dir, "coding-agent.json");
  writeFileSync(path, JSON.stringify({ harnesses: { dsh: body } }));
  return path;
}

function roundTrip(document: Record<string, unknown>, fileBody: Record<string, unknown> = {}) {
  const path = fileWithHarness({
    autoInject: "recall",
    recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
    ...fileBody,
  });
  const resolved = loadConfig({ harness: "dsh", path, overrides: toRuntimeConfig(document) });
  const parsed = parseEffectiveConfig({ ok: true, ...effectiveConfigOf(resolved, "page") });
  return { resolved, parsed };
}

describe("the channel settings round trip", () => {
  it("carries three independent depths and caps from the page to the page", () => {
    const { resolved, parsed } = roundTrip({
      ownedFields: JSON.stringify([
        "syncRecallDepth",
        "syncRecallMaxTokens",
        "backgroundPromptDepth",
        "backgroundPromptMaxTokens",
        "backgroundAssistantDepth",
        "backgroundAssistantMaxTokens",
      ]),
      syncRecallDepth: "high",
      syncRecallMaxTokens: 4096,
      backgroundPromptDepth: "mid",
      backgroundPromptMaxTokens: 1024,
      backgroundAssistantDepth: "low",
      backgroundAssistantMaxTokens: 0,
    });
    expect(resolved.recallChannels.sync.depth).toBe("high");
    expect(resolved.recallChannels.sync.maxTokens).toBe(4096);
    expect(resolved.recallChannels.backgroundPrompt.depth).toBe("mid");
    expect(resolved.recallChannels.backgroundAssistant.maxTokens).toBeUndefined();
    expect(parsed?.syncRecallDepth).toBe("high");
    expect(parsed?.syncRecallMaxTokens).toBe(4096);
    expect(parsed?.backgroundPromptDepth).toBe("mid");
    expect(parsed?.backgroundPromptMaxTokens).toBe(1024);
    expect(parsed?.backgroundAssistantDepth).toBe("low");
    // 0 on the wire means "omit max_tokens", which the page shows as 0 rather than a fabricated cap.
    expect(parsed?.backgroundAssistantMaxTokens).toBe(0);
    // The synchronous depth rewrote the automatic body, so channel A really sends `high`.
    expect(resolved.recallOptions.budget).toBe("high");
  });

  it("leaves a 0.3.1 document exactly as the file configured it", () => {
    const { resolved, parsed } = roundTrip({}, { backgroundRecall: true });
    expect(resolved.recallChannels.configured).toBe(false);
    expect(resolved.recallOptions.budget).toBe("low");
    expect(resolved.recallOptions.max_tokens).toBe(2000);
    expect(parsed?.recallChannelsConfigured).toBe(false);
    // The legacy gates still decide B, and A keeps the file's depth/cap.
    expect(resolved.recallChannels.backgroundPrompt.depth).toBe("low");
    expect(parsed?.syncRecallDepth).toBe("low");
    expect(parsed?.syncRecallMaxTokens).toBe(2000);
  });

  it("carries an explicit all-off through as disabled automatic memory", () => {
    const { resolved, parsed } = roundTrip({
      ownedFields: JSON.stringify(["syncRecallDepth", "backgroundPromptDepth", "backgroundAssistantDepth"]),
      syncRecallDepth: "off",
      backgroundPromptDepth: "off",
      backgroundAssistantDepth: "off",
      // A stale legacy opt-in in the file must not resurrect a channel the page turned off.
      backgroundRecall: true,
      backgroundRecallFromAssistant: true,
    });
    expect(resolved.recallChannels.allOff).toBe(true);
    expect(parsed?.syncRecallDepth).toBe("off");
    expect(parsed?.backgroundPromptDepth).toBe("off");
    expect(parsed?.backgroundAssistantDepth).toBe("off");
    expect(parsed?.supersededRecallKeys).toContain("backgroundRecall");
  });

  it("reports only the legacy key an explicit synchronous depth really took over", () => {
    const { parsed } = roundTrip({
      ownedFields: JSON.stringify(["syncRecallDepth"]),
      syncRecallDepth: "mid",
    });
    expect(parsed?.recallChannelsConfigured).toBe(true);
    expect(parsed?.supersededRecallKeys).toContain("autoRecallBudget");
    // The CAP is not superseded: the file's 2000 still supplies A's and both background caps.
    expect(parsed?.supersededRecallKeys).not.toContain("autoRecallMaxTokens");
    // The legacy value is still reported: superseded is not deleted.
    expect(parsed?.autoRecallMaxTokens).toBe(2000);
  });

  it("keeps the file's own legacy budget/cap in the effective view after a channel changes", () => {
    const { parsed } = roundTrip(
      {
        ownedFields: JSON.stringify(["syncRecallDepth", "syncRecallMaxTokens"]),
        syncRecallDepth: "high",
        syncRecallMaxTokens: 8000,
      },
      { recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 } }
    );
    expect(parsed?.syncRecallDepth).toBe("high");
    expect(parsed?.syncRecallMaxTokens).toBe(8000);
    // What the file says is what the page keeps showing where the legacy controls are concerned,
    // and what a later save of `autoRecallTypes` would write back.
    expect(parsed?.autoRecallBudget).toBe("low");
    expect(parsed?.autoRecallMaxTokens).toBe(2000);
  });
});
