/**
 * The factory / effective / page matrix, and the two adoption paths that must not move memory.
 *
 * WHY THIS FILE EXISTS. The defaults bug was never one wrong number: it was three different "default"
 * meanings meeting in one page — the schema's value (`DEFAULT_SETTINGS`), the value the shared file
 * supplies (the resolved `Config`), and what the page had saved. A test per field can pass while the
 * matrix is wrong, so this file drives every key through all three sources at once.
 *
 * The two adoption tests are projections, not op lists: an op list says what the page WROTE, and the
 * defect was that the projection of the schema's defaults moved the daemon port and the bank
 * template (G-07, G-08). Since the per-field manifest (G-11) the stronger statement is the one here:
 * a save projects only the keys it names, so an untouched field's schema default cannot leak into
 * the layer at all.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config, toRuntimeConfig } from "../settings";
import { loadConfig } from "../../vendor/coding-agents/src/core/config";
import { readSettings } from "../host";
import { effectiveConfigOf } from "../config-view";
import { parseEffectiveConfig } from "../config-contract";
import { DEFAULT_SETTINGS, FIELD_LIMITS } from "../fields";

/** One schema-validated document, as the Loader hands it to `apply`. */
function documentOf(value: Record<string, unknown>): Record<string, unknown> {
  return readSettings((Config as unknown as (input: unknown) => unknown)(value));
}

/** Keys `toRuntimeConfig` projects once the page is adopted. */
const PROJECTED = [
  "enabled",
  "serverMode",
  "apiPort",
  "bankIdTemplate",
  "autoInject",
  "autoInjectEveryTurn",
  "injectTimeoutMs",
  "retainSessions",
  "compactionAware",
  "rehydrateMode",
  "codeFactEnabled",
  "autoSeed",
  "optInOnly",
  "logLevel",
] as const;

/** Keys the layer deliberately never carries (see `toRuntimeConfig`'s doc comment). */
const NOT_PROJECTED = ["adopted", "ownedFields", "uvDir", "llmChoice", "modelChoices", "setupRequest", "setupStatus", "apiToken", "bankId", "apiUrl"];

/** A directory per test, so a file the test writes cannot leak into the next one. */
let dir: string | undefined;
function scratchFile(name: string, body: Record<string, unknown>): string {
  dir ??= mkdtempSync(join(tmpdir(), "hindsight-defaults-"));
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(body));
  return path;
}
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("every key resolves factory, effective and page state consistently", () => {
  it("the schema's default IS the factory default, for every key", () => {
    const schema = documentOf({});
    const keys = Object.keys(DEFAULT_SETTINGS).sort();
    expect(Object.keys(schema).sort()).toEqual(keys);
    for (const key of keys) {
      expect({ key, value: schema[key] }).toEqual({ key, value: (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[key] });
    }
  });

  it("the page layer projects exactly the keys it owns, at the factory values", () => {
    const adopted = { ...DEFAULT_SETTINGS, adopted: true };
    const projection = toRuntimeConfig(adopted) as Record<string, unknown>;
    for (const key of PROJECTED) {
      // `enabled` rides the runtime's inverted `disabled` flag; every other key is itself.
      const actual = key === "enabled" ? projection.disabled : projection[key];
      const expected = key === "enabled" ? DEFAULT_SETTINGS.enabled === false : (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[key];
      expect({ key, value: actual }).toEqual({ key, value: expected });
    }
    for (const key of NOT_PROJECTED) {
      // A blank text field is omitted rather than written as "", because `mergeRaw` overwrites: an
      // empty apiUrl would erase the file's URL. Non-blank values are covered in settings.test.ts.
      expect({ key, present: Object.hasOwn(projection, key) }).toEqual({ key, present: false });
    }
  });

  it("the effective payload reads back to the same values, key for key", () => {
    const resolved = documentOf({});
    const payload = {
      ok: true as const,
      ...effectiveConfigOf(resolved as never, "file"),
      // Host-only tool preferences are supplied separately from the memory runtime projection.
      disabledTools: [],
    };
    const parsed = parseEffectiveConfig(payload);
    expect(parsed).toBeDefined();
    for (const key of PROJECTED) {
      const expected = key === "enabled" ? true : (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[key];
      expect({ key, value: (parsed as unknown as Record<string, unknown>)[key] }).toEqual({ key, value: expected });
    }
    // Nothing was missing, so nothing may be claimed unknown.
    expect(parsed?.missing).toEqual([]);
  });

  it("an absent key is reported as unknown instead of being invented", () => {
    // A host half that serializes an older, smaller payload: the page must not read "no key" as
    // "0 ms" / "off" — those are different facts (G-21).
    const parsed = parseEffectiveConfig({ ok: true, serverMode: "daemon", apiPort: 9077 });
    expect(parsed?.missing).toEqual(
      expect.arrayContaining(["injectTimeoutMs", "autoInject", "retainSessions", "bankId", "apiUrl", "disabledTools", "toolDefaults"])
    );
    // An older host has not stated a tool preference; absence must not claim all tools enabled.
    expect(parsed?.disabledTools).toBeUndefined();
    expect(parsed?.toolDefaults).toBeUndefined();
    const full = parseEffectiveConfig({
      ok: true,
      serverMode: "daemon",
      apiPort: 9077,
      apiUrl: "",
      bankId: "",
      bankIdTemplate: "t",
      autoInject: "reflect",
      autoInjectEveryTurn: false,
      backgroundRecall: false,
      autoRecallTypes: "observation",
      autoRecallBudget: "low",
      autoRecallMaxTokens: 2000,
      recallToolBudget: "mid",
      recallToolMaxTokens: 0,
      recallChannelsConfigured: false,
      syncRecallDepth: "low",
      syncRecallMaxTokens: 2000,
      backgroundPromptDepth: "off",
      backgroundPromptMaxTokens: 2000,
      backgroundAssistantDepth: "off",
      backgroundAssistantMaxTokens: 2000,
      supersededRecallKeys: [],
      injectTimeoutMs: 7000,
      retainSessions: true,
      compactionAware: true,
      autoSeed: true,
      optInOnly: false,
      codeFactEnabled: false,
      rehydrateMode: "handle",
      logLevel: "info",
      enabled: true,
      disabledTools: [],
      toolDefaults: {},
    });
    expect(full?.missing).toEqual([]);
    expect(full?.disabledTools).toEqual([]);
  });

  it("names the bounds the page validates against, next to the schema's own", () => {
    expect(FIELD_LIMITS.apiPort).toMatchObject({ min: 1, max: 65535, integer: true });
    // The schema's `.min(500)` is the same number, so the page and the Loader cannot disagree.
    expect(() => (Config as unknown as (input: unknown) => unknown)({ injectTimeoutMs: FIELD_LIMITS.injectTimeoutMs.min - 1 })).toThrow();
    expect(() => (Config as unknown as (input: unknown) => unknown)({ injectTimeoutMs: FIELD_LIMITS.injectTimeoutMs.min })).not.toThrow();
  });
});

describe("the first save does not move the daemon port or bank template", () => {
  it("leaves both out of the page's layer, so the file keeps supplying them", () => {
    // The file a user configured by hand: a daemon on 12345 with a custom template. The first save
    // here saved one switch. The old page carried a keep-list so the schema's 9077/coding-agent
    // defaults would not take over — still a copy of the file's values into the page's layer, so a
    // later edit of the file never landed. Now the two keys are simply absent (G-07).
    const file = scratchFile("coding-agent.json", {
      serverMode: "daemon",
      apiPort: 12345,
      bankIdTemplate: "custom::{gitProject}",
      autoInject: "pages",
    });
    const projection = toRuntimeConfig(
      documentOf({ ownedFields: JSON.stringify(["retainSessions"]), retainSessions: false })
    );
    expect(projection).toEqual({ retainSessions: false });
    const cfg = loadConfig({ path: file, harness: "dsh", overrides: projection });
    expect(cfg.apiPort).toBe(12345);
    expect(cfg.bankIdTemplate).toBe("custom::{gitProject}");
    // And the runtime defaults agree with the schema on what must NOT have been written instead.
    expect(DEFAULT_SETTINGS.apiPort).toBe(9077);
    expect(DEFAULT_SETTINGS.bankIdTemplate).toBe("coding-agent::{gitProject}");
  });
});

describe("one-click setup preserves file-supplied recall settings", () => {
  it("projects only the fields the click intends, never the schema's recall defaults", () => {
    // The setup click writes the mode and the master switch. Without a per-field gate the schema's
    // recall values — autoInject "reflect", every-turn false, 7000 ms — rode along over a file that
    // had recall/true/40000 (G-08). This is the document the click leaves behind, projected the way
    // the host projects it.
    const file = scratchFile("coding-agent.json", {
      serverMode: "self-hosted",
      apiUrl: "http://127.0.0.1:8888",
      autoInject: "pages",
      autoInjectEveryTurn: true,
      injectTimeoutMs: 40000,
      retainSessions: true,
      autoSeed: false,
      apiPort: 12345,
      bankIdTemplate: "custom::{gitProject}",
    });
    const projection = toRuntimeConfig(
      documentOf({
        ownedFields: JSON.stringify(["enabled", "serverMode"]),
        enabled: true,
        serverMode: "daemon",
        setupRequest: "abc",
      })
    );
    expect(projection).toEqual({ disabled: false, serverMode: "daemon" });
    const cfg = loadConfig({ path: file, harness: "dsh", overrides: projection });
    expect(cfg.serverMode).toBe("daemon");
    expect(cfg.autoInject).toBe("pages");
    expect(cfg.autoInjectEveryTurn).toBe(true);
    expect(cfg.injectTimeoutMs).toBe(40000);
    expect(cfg.retainSessions).toBe(true);
    expect(cfg.autoSeed).toBe(false);
    expect(cfg.apiPort).toBe(12345);
  });
});

describe("the page supplies only the settings it saved", () => {
  it("projects exactly the manifest's keys, even though the schema fills every field", () => {
    // The Loader resolves every schema default into the document the host half reads, so presence
    // cannot separate a chosen value from a filled-in one. The manifest is that separation (G-11).
    const projection = toRuntimeConfig(
      documentOf({ ownedFields: JSON.stringify(["injectTimeoutMs"]), injectTimeoutMs: 7000 })
    );
    expect(projection).toEqual({ injectTimeoutMs: 7000 });
  });

  it("applies a reset while the file keeps every untouched field, before and after a file edit", () => {
    // The exact shape the blocker was about: a factory reset of the timeout on a page that never
    // saved anything, over a file that supplies 40000. The reset must reach the runtime, the other
    // fields must stay the file's, and a later edit of the file must still land on them.
    const body = {
      serverMode: "self-hosted",
      apiUrl: "http://127.0.0.1:8888",
      bankId: "hermes-personal",
      injectTimeoutMs: 40000,
      retainSessions: false,
      autoSeed: true,
      autoInject: "pages",
      autoInjectEveryTurn: true,
      apiPort: 12345,
      bankIdTemplate: "custom::{gitProject}",
    };
    const file = scratchFile("coding-agent.json", body);
    const overrides = toRuntimeConfig(
      documentOf({ ownedFields: JSON.stringify(["injectTimeoutMs"]), injectTimeoutMs: 7000 })
    );
    expect(overrides).toEqual({ injectTimeoutMs: 7000 });

    const first = loadConfig({ path: file, harness: "dsh", overrides });
    expect(first.injectTimeoutMs).toBe(7000); // the page's reset
    expect(first.autoInject).toBe("pages"); // the file's
    expect(first.autoInjectEveryTurn).toBe(true);
    expect(first.retainSessions).toBe(false);
    expect(first.autoSeed).toBe(true);
    expect(first.apiPort).toBe(12345);
    expect(first.bankIdTemplate).toBe("custom::{gitProject}");
    expect(first.bankId).toBe("hermes-personal");

    // Someone edits the shared file afterwards: every field the page did NOT save follows it…
    writeFileSync(
      file,
      JSON.stringify({
        ...body,
        injectTimeoutMs: 25000,
        retainSessions: true,
        autoSeed: false,
        autoInject: "pages",
        apiPort: 4321,
        bankIdTemplate: "edited::{gitProject}",
      })
    );
    const later = loadConfig({ path: file, harness: "dsh", overrides });
    expect(later.injectTimeoutMs).toBe(7000); // …except the one the page supplies.
    expect(later.autoInject).toBe("pages");
    expect(later.retainSessions).toBe(true);
    expect(later.autoSeed).toBe(false);
    expect(later.apiPort).toBe(4321);
    expect(later.bankIdTemplate).toBe("edited::{gitProject}");
  });

  it("keeps a document adopted by an older build a whole-page layer", () => {
    // Backward compatibility: the previous build wrote `adopted: true` plus every field it showed.
    // That document must keep projecting its keys, not silently become inert.
    const projection = toRuntimeConfig({
      adopted: true,
      serverMode: "self-hosted",
      apiUrl: "http://127.0.0.1:8888",
      retainSessions: false,
      injectTimeoutMs: 40000,
    });
    expect(projection).toEqual({
      serverMode: "self-hosted",
      apiUrl: "http://127.0.0.1:8888",
      retainSessions: false,
      injectTimeoutMs: 40000,
    });
  });
});

describe("the copy does not call an inherited value a default", () => {
  it("no hint says \"leave blank\" next to \"default\" unless it is the factory default", () => {
    // `Leave blank to use this mode's default endpoint` was the worst of them: blank means "keep the
    // value in force", and the file's endpoint is not a default (G-18). One exception is allowed,
    // and it is the phrase that is actually true: "factory default".
    const source = readFileSync(new URL("./locales.ts", import.meta.url), "utf8");
    const suspicious = source
      .split("\n")
      .filter((line) => /default/i.test(line))
      .filter((line) => /leave blank|leaves this page|keep the value in force|留空/i.test(line))
      .filter((line) => !/factory default|出厂默认/i.test(line));
    expect(suspicious).toEqual([]);
  });
});
