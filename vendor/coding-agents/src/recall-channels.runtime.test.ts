/**
 * The channel gates and request bodies as `RuntimeCore` exposes them.
 *
 * dsh calls three getters and two request methods; every scheduling decision and every wire body
 * comes from here. Pinned because a wrong default is invisible: the legacy booleans must keep
 * meaning what they meant, and an explicit depth must be the ONLY thing that turns its channel on.
 */
import { describe, expect, it } from "vitest";
import { resolveConfig, type RawConfig } from "./core/config";
import type { HindsightClient } from "./core/hindsight";
import { RuntimeCore } from "./core/runtime";

function coreOf(raw: RawConfig) {
  const calls: Array<{ query: string; body: Record<string, unknown> }> = [];
  const client = {
    recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000, include: { entities: null } },
    async recallRaw(query: string, body: Record<string, unknown>) {
      calls.push({ query, body });
      return ["a fact"];
    },
  } as unknown as HindsightClient;
  const cfg = resolveConfig(raw);
  return { core: new RuntimeCore(client, "coding-agent::test", cfg, "dsh", "/tmp"), calls };
}

describe("RuntimeCore recall channels", () => {
  it("keeps the legacy gates when the six keys are absent", () => {
    const { core } = coreOf({ autoInject: "recall", backgroundRecall: true });
    expect(core.recallChannelMode).toBe(false);
    expect(core.backgroundRecallEnabled).toBe(true);
    expect(core.assistantRecallEnabled).toBe(false);
  });

  it("keeps the legacy assistant substitution when only the old boolean is set", () => {
    const { core } = coreOf({
      autoInject: "recall",
      backgroundRecall: true,
      backgroundRecallFromAssistant: true,
    });
    expect(core.assistantRecallEnabled).toBe(true);
    // v0.3.1 ran C INSTEAD of B; channel mode is what allows both.
    expect(core.backgroundRecallEnabled).toBe(true);
  });

  it("turns each background channel on from its own depth, with no forcing", () => {
    const { core } = coreOf({
      autoInject: "recall",
      backgroundPromptDepth: "mid",
      backgroundAssistantDepth: "high",
    });
    expect(core.recallChannelMode).toBe(true);
    expect(core.backgroundRecallEnabled).toBe(true);
    expect(core.assistantRecallEnabled).toBe(true);
  });

  it("honours an explicit off over the legacy boolean", () => {
    const { core } = coreOf({
      autoInject: "recall",
      backgroundRecall: true,
      backgroundPromptDepth: "off",
      backgroundAssistantDepth: "off",
    });
    expect(core.backgroundRecallEnabled).toBe(false);
    expect(core.assistantRecallEnabled).toBe(false);
  });

  it("reports all-off as disabled automatic memory", () => {
    const { core } = coreOf({
      autoInject: "reflect",
      syncRecallDepth: "off",
      backgroundPromptDepth: "off",
      backgroundAssistantDepth: "off",
    });
    expect(core.autoMemoryDisabled).toBe(true);
  });

  it("keeps autoInject none authoritative even when a depth is set", () => {
    const { core } = coreOf({ autoInject: "none", backgroundPromptDepth: "high" });
    expect(core.backgroundRecallEnabled).toBe(false);
    expect(core.assistantRecallEnabled).toBe(false);
  });

  it("asks the prompt channel with its OWN depth and cap, not the synchronous ones", async () => {
    const { core, calls } = coreOf({
      autoInject: "recall",
      syncRecallDepth: "high",
      syncRecallMaxTokens: 8000,
      backgroundPromptDepth: "low",
      backgroundPromptMaxTokens: 512,
    });
    await core.recallBackground("where are backups", new AbortController().signal);
    expect(calls[0]?.body).toEqual({
      types: ["observation"],
      budget: "low",
      max_tokens: 512,
      include: { entities: null },
    });
  });

  it("asks the assistant channel with its own depth, omitting a zero cap", async () => {
    const { core, calls } = coreOf({
      autoInject: "recall",
      syncRecallDepth: "high",
      backgroundAssistantDepth: "mid",
      backgroundAssistantMaxTokens: 0,
    });
    await core.recallBackgroundAssistant("what the tool found", new AbortController().signal);
    expect(calls[0]?.body).toEqual({
      types: ["observation"],
      budget: "mid",
      include: { entities: null },
    });
    expect("max_tokens" in (calls[0]?.body ?? {})).toBe(false);
  });

  it("refuses to send a request for a channel that is off", async () => {
    const { core, calls } = coreOf({
      autoInject: "recall",
      syncRecallDepth: "low",
      backgroundPromptDepth: "off",
    });
    expect(await core.recallBackground("q", new AbortController().signal)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});
