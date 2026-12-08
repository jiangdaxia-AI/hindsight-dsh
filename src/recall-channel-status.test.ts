/**
 * `hindsight status` must answer "is memory working?" from the CHANNELS, not from the legacy body.
 *
 * WHY THIS FILE EXISTS. 0.4.0 split automatic recall into three independent delivery paths, each
 * with its own depth (and each able to be `off`). The readiness report kept reading only
 * `recallOptions`/`autoInjectEveryTurn`, so:
 *
 *   - a profile with all three channels off and one with the background prompt channel on printed
 *     the BYTE-IDENTICAL policy line — the report could not tell "nothing automatic runs" from
 *     "a background lookup runs at low";
 *   - `--json` had no field that could carry `backgroundPrompt: "low"` or
 *     `backgroundAssistant: "high"` at all.
 *
 * The channels are therefore reported as data (`report.channels`) and printed as their own line.
 * The legacy body stays: with none of the six keys set it IS what A sends, and it is what an
 * unconfigured file still describes.
 *
 * The cap of 0 is the same honesty in miniature: `fields.ts` and the README define it as "send no
 * `max_tokens`" (the server decides), and the report used to print `cap unknown` for it — an
 * unreadable value where the user had made a deliberate choice.
 */
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import {
  collectInspect,
  collectStatus,
  createInspectApi,
  formatInspect,
  type InspectDeps,
  type InspectTransport,
} from "./inspect";
import { bankPolicyOf } from "./bank-policy";

function respond(status: number, body: unknown): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** The one-request transport the status report uses; every fixture answers 404 (no bank read). */
function transportOf(): InspectTransport {
  return {
    apiUrl: "http://127.0.0.1:9077",
    async req() {
      return respond(404, "");
    },
  };
}

function depsOf(over: Record<string, unknown> = {}): InspectDeps {
  const cfg = resolveConfig({
    apiUrl: "http://127.0.0.1:9077",
    bankId: "coding-agent::demo",
    ...over,
  });
  return {
    api: createInspectApi(transportOf()),
    policy: bankPolicyOf(cfg, "coding-agent::demo"),
    cfg,
    directory: "/work/demo",
    bankId: "coding-agent::demo",
  };
}

const ALL_OFF = {
  recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
  syncRecallDepth: "off",
  backgroundPromptDepth: "off",
  backgroundAssistantDepth: "off",
} as const;

const SYNC_OFF_BG_PROMPT_ON = {
  recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
  syncRecallDepth: "off",
  backgroundPromptDepth: "low",
  backgroundAssistantDepth: "off",
} as const;

describe("status reports the resolved recall channels", () => {
  it("says automatic memory is off when every channel is off", async () => {
    const report = await collectStatus(depsOf(ALL_OFF));
    expect(report.channels.configured).toBe(true);
    expect(report.channels.allOff).toBe(true);
    expect(report.channels.sync.depth).toBe("off");
    expect(report.channels.backgroundPrompt.depth).toBe("off");
    expect(report.channels.backgroundAssistant.depth).toBe("off");
    const text = formatInspect({ kind: "status", status: report });
    expect(text).toContain("all off");
    expect(text).toContain("automatic memory off");
    // The legacy body is a record of the file here, not a policy in force: nothing is sent.
    expect(text).toContain("channel A off, not sent");
  });

  it("distinguishes a background channel that is on from every channel being off", async () => {
    const off = await collectStatus(depsOf(ALL_OFF));
    const mixed = await collectStatus(depsOf(SYNC_OFF_BG_PROMPT_ON));
    expect(mixed.channels.allOff).toBe(false);
    expect(mixed.channels.sync.depth).toBe("off");
    expect(mixed.channels.backgroundPrompt.depth).toBe("low");
    expect(mixed.channels.backgroundPrompt.maxTokens).toBe(2000);
    expect(mixed.channels.backgroundAssistant.depth).toBe("off");
    const mixedText = formatInspect({ kind: "status", status: mixed });
    const offText = formatInspect({ kind: "status", status: off });
    expect(mixedText).toContain("background prompt low");
    // THE DEFECT: these two reports used to render byte-identically.
    expect(mixedText).not.toBe(offText);
  });

  it("carries each channel in --json, including the ones the legacy body cannot express", async () => {
    const report = await collectStatus(
      depsOf({
        recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
        syncRecallDepth: "off",
        backgroundPromptDepth: "low",
        backgroundAssistantDepth: "high",
        backgroundAssistantMaxTokens: 8000,
      })
    );
    expect(report.channels.backgroundAssistant).toEqual({ depth: "high", maxTokens: 8000 });
    const json = JSON.parse(JSON.stringify(report)) as { channels?: unknown };
    expect(json.channels).toEqual({
      configured: true,
      allOff: false,
      sync: { depth: "off", maxTokens: 2000 },
      backgroundPrompt: { depth: "low", maxTokens: 2000 },
      backgroundAssistant: { depth: "high", maxTokens: 8000 },
    });
  });

  it("keeps the legacy topology when no channel key is set, and says so", async () => {
    const report = await collectStatus(depsOf({ backgroundRecall: true }));
    expect(report.channels.configured).toBe(false);
    expect(report.channels.sync).toEqual({ depth: "low", maxTokens: 2000 });
    expect(report.channels.backgroundPrompt.depth).toBe("low");
    expect(report.channels.backgroundAssistant.depth).toBe("off");
    const text = formatInspect({ kind: "status", status: report });
    // No channel key: the body IS the policy, so the legacy sentence is still printed verbatim.
    expect(text).toContain("types observation · budget low · cap 2000 tokens");
    expect(text).not.toContain("channel A off, not sent");
  });

  it("reports a cap of 0 as no cap, not as an unreadable value", async () => {
    const report = await collectStatus(
      depsOf({ recallOptions: { types: ["observation"], budget: "low", max_tokens: 0 } })
    );
    expect(report.policy.maxTokens).toBeNull();
    const text = formatInspect({ kind: "status", status: report });
    expect(text).toContain("cap none");
    expect(text).not.toContain("cap unknown");
  });

  it("reports an omission the config chose as no cap, not as the runtime default", async () => {
    // A channel cap of 0 leaves the synchronous body with no `max_tokens` and arms `recallOmit`.
    // Falling back to the runtime's 2000 there is the same lie as printing a budget no channel
    // uses: the automatic recall deliberately sends no cap, so the report says `none`.
    const report = await collectStatus(
      depsOf({
        recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
        syncRecallDepth: "high",
        syncRecallMaxTokens: 0,
      })
    );
    expect(report.channels.sync).toEqual({ depth: "high", maxTokens: null });
    expect(report.policy.maxTokens).toBeNull();
    expect(formatInspect({ kind: "status", status: report })).toContain("cap none");
  });
});

describe("the status command still reports one request's worth", () => {
  it("prints the policy half even when the bank cannot be read", async () => {
    const data = await collectInspect(depsOf(ALL_OFF), { kind: "status" });
    const text = formatInspect(data!);
    expect(text).toContain("memory    unavailable (not-found)");
    expect(text).toContain("automatic memory off");
  });
});
