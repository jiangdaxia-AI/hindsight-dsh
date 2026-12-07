/**
 * The three independent recall channels: their depths, their caps, and the per-turn fact ledger.
 *
 * WHY THIS FILE EXISTS. Recall used to be one flat `recallOptions` object plus two background
 * booleans, so "deeper synchronous recall, cheaper background recall" was not expressible: raising
 * the automatic depth raised every path, and the assistant path could only mirror the prompt path.
 * This module makes the depth and the cap of each delivery path a value of its own.
 *
 * The invariants pinned here:
 *  - all six keys absent resolves to exactly the pre-channel policy, so a 0.3.1 config is untouched;
 *  - an absent individual key inherits the legacy policy for ITS channel only — setting one channel
 *    never moves another;
 *  - `off` is a choice, distinct from absence, and all three off is "no automatic memory";
 *  - a cap of 0 omits `max_tokens` rather than sending a zero;
 *  - fact identity for dedup is trim + collapse-whitespace + NFC, per session AND turn.
 */
import { describe, expect, it } from "vitest";
import {
  DeliveredFactLedger,
  channelRecallOptions,
  legacyRecallPolicyOf,
  normalizeFactText,
  resolveRecallChannels,
} from "./recall-channels";

describe("resolveRecallChannels", () => {
  it("resolves the legacy policy when none of the six keys is present", () => {
    const channels = resolveRecallChannels({
      recallOptions: { budget: "mid", max_tokens: 4096 },
      backgroundRecall: true,
      backgroundRecallFromAssistant: false,
    } as never);
    expect(channels.configured).toBe(false);
    expect(channels.allOff).toBe(false);
    expect(channels.sync).toEqual({ depth: "mid", maxTokens: 4096, explicit: false, depthExplicit: false, capExplicit: false });
    expect(channels.backgroundPrompt).toEqual({
      depth: "low",
      maxTokens: 4096,
      explicit: false,
      depthExplicit: false,
      capExplicit: false,
    });
    expect(channels.backgroundAssistant).toEqual({
      depth: "off",
      maxTokens: 4096,
      explicit: false,
      depthExplicit: false,
      capExplicit: false,
    });
  });

  it("keeps the legacy v0.3.1 defaults when nothing at all is configured", () => {
    const channels = resolveRecallChannels({} as never);
    expect(channels.configured).toBe(false);
    expect(channels.sync).toEqual({ depth: "low", maxTokens: 2000, explicit: false, depthExplicit: false, capExplicit: false });
    // Both background transports are opt-in in 0.3.1.
    expect(channels.backgroundPrompt.depth).toBe("off");
    expect(channels.backgroundAssistant.depth).toBe("off");
  });

  it("treats the assistant boolean as the legacy selector between B and C", () => {
    const promptOnly = resolveRecallChannels({ backgroundRecall: true } as never);
    expect(promptOnly.backgroundPrompt.depth).toBe("low");
    expect(promptOnly.backgroundAssistant.depth).toBe("off");
    const assistant = resolveRecallChannels({ backgroundRecall: true, backgroundRecallFromAssistant: true } as never);
    expect(assistant.backgroundPrompt.depth).toBe("off");
    expect(assistant.backgroundAssistant.depth).toBe("low");
  });

  it("keeps the three channels independent — no forcing one level from another", () => {
    const channels = resolveRecallChannels({
      syncRecallDepth: "high",
      backgroundPromptDepth: "off",
      backgroundAssistantDepth: "mid",
    } as never);
    expect(channels.configured).toBe(true);
    expect(channels.sync.depth).toBe("high");
    expect(channels.backgroundPrompt.depth).toBe("off");
    expect(channels.backgroundAssistant.depth).toBe("mid");
  });

  it("reads explicit all-off as disabled automatic memory", () => {
    const channels = resolveRecallChannels({
      syncRecallDepth: "off",
      backgroundPromptDepth: "off",
      backgroundAssistantDepth: "off",
      // The legacy flags must NOT resurrect a channel the user turned off.
      backgroundRecall: true,
      backgroundRecallFromAssistant: true,
    } as never);
    expect(channels.configured).toBe(true);
    expect(channels.allOff).toBe(true);
  });

  it("lets one channel be set while the others keep their legacy policy", () => {
    const channels = resolveRecallChannels({
      syncRecallDepth: "high",
      recallOptions: { budget: "mid", max_tokens: 3000 },
      backgroundRecall: true,
    } as never);
    expect(channels.sync).toEqual({
      depth: "high",
      maxTokens: 3000,
      explicit: true,
      depthExplicit: true,
      capExplicit: false,
    });
    expect(channels.backgroundPrompt).toEqual({
      depth: "low",
      maxTokens: 3000,
      explicit: false,
      depthExplicit: false,
      capExplicit: false,
    });
  });

  it("omits max_tokens at 0 and inherits the legacy cap when absent", () => {
    const zero = resolveRecallChannels({
      syncRecallDepth: "high",
      syncRecallMaxTokens: 0,
      recallOptions: { max_tokens: 2000 },
    } as never);
    expect(zero.sync.maxTokens).toBeUndefined();
    const absent = resolveRecallChannels({ syncRecallDepth: "high" } as never);
    expect(absent.sync.maxTokens).toBe(2000);
    const explicitCap = resolveRecallChannels({ syncRecallMaxTokens: 512 } as never);
    expect(explicitCap.sync.maxTokens).toBe(512);
    // A cap alone never turns a channel ON.
    expect(explicitCap.backgroundPrompt.depth).toBe("off");
  });

  it("ignores an unreadable depth or cap instead of forwarding it", () => {
    const channels = resolveRecallChannels({
      syncRecallDepth: "deep",
      syncRecallMaxTokens: -5,
      recallOptions: { budget: "high", max_tokens: 1234 },
    } as never);
    expect(channels.sync.depth).toBe("high");
    expect(channels.sync.maxTokens).toBe(1234);
    const fractional = resolveRecallChannels({ syncRecallMaxTokens: 1.5 } as never);
    expect(fractional.sync.maxTokens).toBe(2000);
  });
});

describe("channelRecallOptions", () => {
  it("replaces the depth and the cap while keeping every key the page does not render", () => {
    const base = { types: ["observation"], budget: "low", max_tokens: 2000, include: { entities: null } };
    expect(channelRecallOptions(base, { depth: "high", maxTokens: 4096 })).toEqual({
      types: ["observation"],
      budget: "high",
      max_tokens: 4096,
      include: { entities: null },
    });
  });

  it("removes max_tokens when the channel chose to omit it", () => {
    const options = channelRecallOptions({ types: ["world"], max_tokens: 2000 }, { depth: "mid" });
    expect(options).toEqual({ types: ["world"], budget: "mid" });
    expect("max_tokens" in options).toBe(false);
  });

  it("does not mutate the shared base object", () => {
    const base = { budget: "low", max_tokens: 2000 };
    channelRecallOptions(base, { depth: "high", maxTokens: 10 });
    expect(base).toEqual({ budget: "low", max_tokens: 2000 });
  });
});

describe("legacyRecallPolicyOf", () => {
  it("reads a null types value without inventing a depth", () => {
    expect(legacyRecallPolicyOf({ recallOptions: { types: null } } as never).budget).toBe("low");
  });
});

describe("normalizeFactText", () => {
  it("trims, collapses whitespace and composes canonically", () => {
    expect(normalizeFactText("  the\tbank\n\nholds   backups ")).toBe("the bank holds backups");
    // "e" + combining acute composes to a single NFC scalar, so the two spellings match.
    expect(normalizeFactText("cafe\u0301")).toBe(normalizeFactText("caf\u00e9"));
    expect(normalizeFactText("cafe\u0301")).toBe("caf\u00e9");
  });
});

describe("DeliveredFactLedger", () => {
  it("treats differently formatted copies of one fact as the same fact", () => {
    const ledger = new DeliveredFactLedger();
    const first = ledger.take("s", 1, ["  backups\tlive in s3 "]);
    expect(first).toEqual({ fresh: ["  backups\tlive in s3 "], duplicates: 0, allDuplicate: false });
    const second = ledger.take("s", 1, ["backups live   in s3"]);
    expect(second).toEqual({ fresh: [], duplicates: 1, allDuplicate: true });
  });

  it("dedupes within one answer as well as across channels", () => {
    const ledger = new DeliveredFactLedger();
    const first = ledger.take("s", 1, ["a", "a"]);
    expect(first.fresh).toHaveLength(1);
    expect(first.duplicates).toBe(1);
  });

  it("forgets a previous turn: the same fact may be delivered on a new one", () => {
    const ledger = new DeliveredFactLedger();
    ledger.take("s", 1, ["a fact"]);
    const next = ledger.take("s", 2, ["a fact"]);
    expect(next.fresh).toEqual(["a fact"]);
  });

  it("keeps sessions apart", () => {
    const ledger = new DeliveredFactLedger();
    ledger.take("s1", 1, ["a fact"]);
    expect(ledger.take("s2", 1, ["a fact"]).fresh).toEqual(["a fact"]);
  });

  it("returns only the fresh tail of a partially duplicated answer", () => {
    const ledger = new DeliveredFactLedger();
    ledger.take("s", 1, ["one"]);
    const partial = ledger.take("s", 1, ["one", "two"]);
    expect(partial).toEqual({ fresh: ["two"], duplicates: 1, allDuplicate: false });
  });

  it("forgets a session on request", () => {
    const ledger = new DeliveredFactLedger();
    ledger.take("s", 1, ["one"]);
    ledger.forget("s");
    expect(ledger.take("s", 1, ["one"]).fresh).toEqual(["one"]);
  });
});
