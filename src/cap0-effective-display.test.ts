/**
 * REGRESSION (a cleared cap) — the effective-config card shows the same "no cap" the status does.
 *
 * THE CONTRACT. A cap of 0 is this plugin's documented "send no `max_tokens`, the server decides"
 * (fields.ts, README, the settings schema). The page's save writes it as an ABSENT key plus
 * `recallOmit: ["max_tokens"]`, and `statusPolicyOf` prints that deliberate 0 as `cap none`. The
 * comment there requires the two front doors to agree: "The same rule the settings page's
 * projection uses, so the two front doors cannot disagree about a deliberate 0."
 *
 * THE BUG. `effectiveConfigOf` read `legacyRecall.maxTokens`, and `legacyRecallPolicyOf` maps an
 * ABSENT `max_tokens` to DEFAULT_CHANNEL_MAX_TOKENS (2000). A cleared cap therefore displayed
 * "2000" on the card while `hindsight status` printed "cap none" for the same config, and the card
 * claimed a cap the runtime does not send. PR #22 fixed the wire; this is the display projection.
 */
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { effectiveConfigOf } from "./config-view";
import { statusPolicyOf } from "./inspect";
import { toRuntimeConfig } from "./settings";

const BANK = "coding-agent::cap-display";
const OWNED = JSON.stringify(["autoRecallTypes", "autoRecallBudget", "autoRecallMaxTokens"]);

/** The document the page writes when the user clears the automatic cap. */
function saved(cap: number) {
  const raw = toRuntimeConfig({
    ownedFields: OWNED,
    autoRecallTypes: "observation",
    autoRecallBudget: "low",
    autoRecallMaxTokens: cap,
    recallOptionsBase: "",
  });
  return resolveConfig({ ...raw, serverMode: "self-hosted", apiUrl: "http://127.0.0.1:9", bankId: BANK });
}

describe("a cap the user cleared to 0", () => {
  it("shows 0 (no cap) on the effective-config card", () => {
    const cfg = saved(0);
    // The wire is already right: no max_tokens is sent and the omission is stated.
    expect("max_tokens" in (cfg.recallOptions ?? {})).toBe(false);
    expect(cfg.recallOmit).toContain("max_tokens");
    expect(effectiveConfigOf(cfg, "page").autoRecallMaxTokens).toBe(0);
    // ...and the sibling report already calls the same config "no cap".
    expect(statusPolicyOf(cfg).maxTokens).toBeNull();
  });

  // CONTROL: a positive cap shows the same value on both surfaces.
  it("shows a positive cap unchanged", () => {
    const cfg = saved(4096);
    expect(effectiveConfigOf(cfg, "page").autoRecallMaxTokens).toBe(4096);
    expect(statusPolicyOf(cfg).maxTokens).toBe(4096);
  });

  // CONTROL: a cap nobody configured is still the runtime default, not "none".
  it("keeps the runtime default when the omission was not chosen", () => {
    const cfg = resolveConfig({ serverMode: "self-hosted", apiUrl: "http://127.0.0.1:9", bankId: BANK });
    expect(effectiveConfigOf(cfg, "page").autoRecallMaxTokens).toBe(2000);
  });
});
