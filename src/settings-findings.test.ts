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
      autoInject: "pages",
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
    });
    const previous = process.env[HOST_OVERRIDES_ENV];
    process.env[HOST_OVERRIDES_ENV] = JSON.stringify({ recallOptions: { types: null } });
    try {
      // The inherited layer wins over the file — this is why the guard has to exist.
      expect(loadConfig({ harness: "dsh", path }).recallOptions.types).toBeNull();
      // With an explicit layer, the environment is not consulted at all.
      const eff = effectiveConfigOf(loadConfig({ harness: "dsh", path, overrides: {} }), "file");
      expect(eff.autoInject).toBe("pages");
      expect(loadConfig({ harness: "dsh", path, overrides: {} }).recallOptions.types).toEqual(["observation"]);
    } finally {
      if (previous === undefined) delete process.env[HOST_OVERRIDES_ENV];
      else process.env[HOST_OVERRIDES_ENV] = previous;
    }
  });
});
