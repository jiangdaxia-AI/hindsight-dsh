import { describe, expect, it } from "vitest";
import { Config, toRuntimeConfig } from "./settings";
import { readSettings } from "./host";
import { DEFAULT_SETTINGS, NAMESPACE, SECRET_FIELD } from "./fields";

/** The schema's fields, as the settings service reads them. */
function schemaFields(): Array<{ name: string; volatile: boolean; role?: string; default?: unknown }> {
  const dict = (Config as unknown as { dict: Record<string, unknown> }).dict;
  return Object.entries(dict).map(([name, schema]) => {
    const typed = schema as { meta?: { volatile?: boolean; role?: string; default?: unknown } };
    return { name, volatile: typed.meta?.volatile === true, role: typed.meta?.role, default: typed.meta?.default };
  });
}

describe("Config schema", () => {
  it("exposes every field as volatile, which is what makes it writable from the page", () => {
    const fields = schemaFields();
    // The settings service serves a namespace only when at least one field is volatile, and it
    // refuses a write to any path outside a volatile node. A field without it would be invisible
    // to the page that exists to write it.
    expect(fields.length).toBeGreaterThan(8);
    expect(fields.filter((field) => !field.volatile).map((field) => field.name)).toEqual([]);
  });

  it("marks the token as a secret and default-protects it", () => {
    const token = schemaFields().find((field) => field.name === SECRET_FIELD);
    expect(token?.role).toBe("secret");
    // A secret's default is stripped before a value reaches a browser; a non-empty default would
    // only ever be a placeholder that looks like a credential.
    expect(token?.default).toBe("");
  });

  it("defaults to something that works without an account", () => {
    expect(DEFAULT_SETTINGS.serverMode).toBe("daemon");
    expect(DEFAULT_SETTINGS.enabled).toBe(true);
  });

  it("accepts its own defaults through the schema, so the entry activates", () => {
    // The Loader validates the profile's config against this schema BEFORE `apply` runs, and a
    // field that rejects its own default fails the whole entry: memory went off on this host once
    // because `injectTimeoutMs` had a `.step()` that the 7000 default did not satisfy.
    const validate = Config as unknown as (value: unknown) => Record<string, unknown>;
    expect(() => validate({})).not.toThrow();
    // Volatile fields arrive as live references; `readSettings` is the host's own unwrapping.
    expect(readSettings(validate({}))).toMatchObject({ injectTimeoutMs: 7000, autoInjectEveryTurn: false, backgroundRecall: false });
    expect(readSettings(validate({ injectTimeoutMs: 40000 }))).toMatchObject({ injectTimeoutMs: 40000 });
    expect(() => validate({ injectTimeoutMs: -1 })).toThrow();
  });

  it("names the settings namespace after the Loader entry id", () => {
    // The page writes `ctx.configForms.get(NAMESPACE)`; the host serves forms under the entry id.
    expect(NAMESPACE).toBe("hindsight");
  });
});

describe("toRuntimeConfig", () => {
  it("projects nothing before the first save, so the file stays the single source of truth", () => {
    // A volatile field reads as its default until the user saves — indistinguishable from a
    // deliberate choice of that default. An unadopted page must therefore project NOTHING:
    // otherwise the defaults (serverMode: "daemon" first among them) override the shared
    // config file of a user who never opened this page.
    const unadopted = toRuntimeConfig({
      ...DEFAULT_SETTINGS,
      enabled: false,
      serverMode: "self-hosted",
      apiPort: 9999,
      autoInject: "pages",
    });
    expect(unadopted).toEqual({});
  });

  it("projects every switch and enum once adopted, so the page is authoritative for what it renders", () => {
    const raw = toRuntimeConfig({
      ...DEFAULT_SETTINGS,
      adopted: true,
      enabled: false,
      serverMode: "self-hosted",
      autoInject: "pages",
      retainSessions: false,
      compactionAware: false,
      rehydrateMode: "auto",
      codeFactEnabled: true,
      autoSeed: false,
      optInOnly: true,
      logLevel: "debug",
      apiPort: 9999,
    });
    expect(raw).toMatchObject({
      disabled: true,
      serverMode: "self-hosted",
      apiPort: 9999,
      autoInject: "pages",
      retainSessions: false,
      compactionAware: false,
      rehydrateMode: "auto",
      codeFactEnabled: true,
      autoSeed: false,
      optInOnly: true,
      logLevel: "debug",
    });
  });

  it("omits blank text fields instead of erasing the shared config file", () => {
    // `mergeRaw` overwrites with whatever the layer holds, an empty string included: sending ""
    // would wipe a URL, a token, or an explicit bank id the user set in their own config file.
    const raw = toRuntimeConfig({ ...DEFAULT_SETTINGS, adopted: true, apiUrl: "  ", apiToken: "", bankId: "" });
    expect("apiUrl" in raw).toBe(false);
    expect("apiToken" in raw).toBe(false);
    expect("bankId" in raw).toBe(false);
  });

  it("sends trimmed values when the page names them", () => {
    const raw = toRuntimeConfig({
      ...DEFAULT_SETTINGS,
      adopted: true,
      serverMode: "self-hosted",
      apiUrl: "  http://localhost:8888  ",
      apiToken: "  tok  ",
      bankId: " team  ",
    });
    expect(raw.apiUrl).toBe("http://localhost:8888");
    expect(raw.apiToken).toBe("tok");
    expect(raw.bankId).toBe("team");
  });

  it("projects only the keys the document carries, so an adopted page keeps the file's other settings", () => {
    // The regression this exists for: adoption used to fill every field from DEFAULT_SETTINGS
    // (`serverMode: "daemon"`, `autoInject: "reflect"`, `injectTimeoutMs: 7000` …) and those
    // defaults outrank the shared config file. A page that saved one switch must not silently move
    // memory to a local daemon or stop recalling per turn.
    expect(toRuntimeConfig({ adopted: true, retainSessions: false })).toEqual({ retainSessions: false });
    expect(toRuntimeConfig({ adopted: true, autoInjectEveryTurn: true, injectTimeoutMs: 40000 })).toEqual({
      autoInjectEveryTurn: true,
      injectTimeoutMs: 40000,
    });
    // A nonsense deadline is omitted rather than forwarded as a choice.
    expect(toRuntimeConfig({ adopted: true, injectTimeoutMs: 0 })).toEqual({});
    expect(toRuntimeConfig({ adopted: true, injectTimeoutMs: Number.NaN })).toEqual({});
  });

  it("projects nothing at all for a config the Loader has not filled in", () => {
    // Undefined settings mean the plugin never saw a config; the defaults do NOT flow into the
    // overrides layer — the file (and the runtime's own defaults below it) stay in force.
    expect(toRuntimeConfig(undefined)).toEqual({});
  });

  it("projects only the settings the page names in its manifest, never the schema's fill", () => {
    // The Loader resolves every schema default into the config this function receives, so presence
    // cannot tell a value the user chose from one the schema filled in. The manifest is that
    // distinction: without it, either the untouched defaults are pinned or a saved field is inert
    // (G-11).
    const raw = toRuntimeConfig({
      ...DEFAULT_SETTINGS,
      ownedFields: JSON.stringify(["injectTimeoutMs"]),
      injectTimeoutMs: 7000,
    });
    expect(raw).toEqual({ injectTimeoutMs: 7000 });
  });

  it("keeps a document adopted by an older build a whole-page layer", () => {
    // Backward compatibility with the documents the previous build wrote: `adopted: true` plus the
    // fields it showed. Such a document must keep projecting its keys, not silently become inert.
    expect(toRuntimeConfig({ ...DEFAULT_SETTINGS, adopted: true })).toMatchObject({
      serverMode: "daemon",
      autoInject: "reflect",
      injectTimeoutMs: 7000,
      retainSessions: true,
    });
  });

  it("ignores manifest entries the projection cannot carry, and an unreadable manifest", () => {
    const raw = toRuntimeConfig({
      ...DEFAULT_SETTINGS,
      ownedFields: JSON.stringify(["adopted", "setupRequest", "nonsense", "retainSessions"]),
      retainSessions: false,
    });
    expect(raw).toEqual({ retainSessions: false });
    expect(toRuntimeConfig({ ...DEFAULT_SETTINGS, ownedFields: "{not json" })).toEqual({});
  });
});

/**
 * Automatic and explicit recall policy, projected through the settings document.
 *
 * Two properties matter more than the mapping itself:
 *  - an UNOWNED document projects nothing, so a page written before these fields existed cannot
 *    reset a hand-configured `recallOptions` by saving some unrelated switch;
 *  - the keys the page does not render survive, because `recallOptions` is a raw passthrough object.
 */
describe("recall policy in toRuntimeConfig", () => {
  it("projects nothing before the page owns the policy", () => {
    expect(toRuntimeConfig({ adopted: true, autoRecallBudget: "high" })).toEqual({});
    expect(
      toRuntimeConfig({ adopted: true, autoRecallTypes: "world", recallToolBudget: "high" })
    ).toEqual({});
  });

  it("projects types, depth and cap once owned, keeping the keys the page does not render", () => {
    const raw = toRuntimeConfig({
      adopted: true,
      recallPolicyOwned: true,
      autoRecallTypes: "world+experience",
      autoRecallBudget: "mid",
      autoRecallMaxTokens: 4096,
      recallOptionsBase: JSON.stringify({ include: { entities: null }, prefer_observations: true }),
    });
    expect(raw.recallOptions).toEqual({
      include: { entities: null },
      prefer_observations: true,
      types: ["world", "experience"],
      budget: "mid",
      max_tokens: 4096,
    });
  });

  it("sends `types: null` for the 'all classes' pick", () => {
    const raw = toRuntimeConfig({
      adopted: true,
      recallPolicyOwned: true,
      autoRecallTypes: "all",
      autoRecallBudget: "low",
      autoRecallMaxTokens: 2000,
    });
    expect(raw.recallOptions).toEqual({ types: null, budget: "low", max_tokens: 2000 });
  });

  it("omits max_tokens at 0 instead of sending a sentinel", () => {
    const raw = toRuntimeConfig({
      adopted: true,
      recallPolicyOwned: true,
      autoRecallTypes: "observation",
      autoRecallBudget: "low",
      autoRecallMaxTokens: 0,
      recallOptionsBase: JSON.stringify({ include: { entities: null } }),
    });
    expect(raw.recallOptions).toEqual({ include: { entities: null }, types: ["observation"], budget: "low" });
    expect("max_tokens" in (raw.recallOptions ?? {})).toBe(false);
  });

  it("ignores an unreadable base instead of dropping the policy with it", () => {
    const raw = toRuntimeConfig({
      adopted: true,
      recallPolicyOwned: true,
      autoRecallTypes: "observation",
      autoRecallBudget: "low",
      autoRecallMaxTokens: 1000,
      recallOptionsBase: "{not json",
    });
    expect(raw.recallOptions).toEqual({ types: ["observation"], budget: "low", max_tokens: 1000 });
  });

  it("projects the explicit tool policy, and omits a zero or oversized cap", () => {
    expect(
      toRuntimeConfig({ adopted: true, recallPolicyOwned: true, recallToolBudget: "high", recallToolMaxTokens: 9000 })
    ).toEqual({ recallToolBudget: "high", recallToolMaxTokens: 9000 });
    expect(
      toRuntimeConfig({ adopted: true, recallPolicyOwned: true, recallToolBudget: "low", recallToolMaxTokens: 0 })
    ).toEqual({ recallToolBudget: "low" });
    expect(toRuntimeConfig({ adopted: true, recallPolicyOwned: true, recallToolMaxTokens: 1_000_001 })).toEqual({});
    expect(toRuntimeConfig({ adopted: true, recallPolicyOwned: true, recallToolMaxTokens: 1.5 })).toEqual({});
  });

  it("keeps an untouched page's exact projection — no recall keys appear by default", () => {
    expect(toRuntimeConfig({ adopted: true, retainSessions: false })).toEqual({ retainSessions: false });
  });
});

/**
 * The three channel keys through the settings projection.
 *
 * Two properties, because both are ways this could go wrong silently:
 *  - each key is projected INDEPENDENTLY: naming one channel must not carry (or claim) another;
 *  - a document that never carried them projects NONE of them, so a 0.3.1 profile is untouched —
 *    while an explicit `off` IS sent, because absence and "off" are different decisions.
 */
describe("recall channels in toRuntimeConfig", () => {
  it("projects nothing when the six keys are absent", () => {
    expect(toRuntimeConfig({ adopted: true, recallPolicyOwned: true, autoRecallBudget: "mid" })).toEqual({
      recallOptions: { budget: "mid" },
    });
    expect(toRuntimeConfig({ ownedFields: JSON.stringify(["retainSessions"]), retainSessions: false })).toEqual({
      retainSessions: false,
    });
  });

  it("projects one channel without claiming the others", () => {
    const raw = toRuntimeConfig({
      ownedFields: JSON.stringify(["syncRecallDepth"]),
      syncRecallDepth: "high",
    });
    expect(raw.syncRecallDepth).toBe("high");
    expect("backgroundPromptDepth" in raw).toBe(false);
    expect("backgroundAssistantDepth" in raw).toBe(false);
    expect("recallOptions" in raw).toBe(false);
  });

  it("sends an explicit off instead of dropping it", () => {
    const raw = toRuntimeConfig({
      ownedFields: JSON.stringify(["syncRecallDepth", "backgroundPromptDepth"]),
      syncRecallDepth: "off",
      backgroundPromptDepth: "off",
    });
    expect(raw.syncRecallDepth).toBe("off");
    expect(raw.backgroundPromptDepth).toBe("off");
  });

  it("projects each cap, keeping 0 as 'omit max_tokens'", () => {
    const raw = toRuntimeConfig({
      ownedFields: JSON.stringify(["syncRecallMaxTokens", "backgroundAssistantMaxTokens"]),
      syncRecallMaxTokens: 0,
      backgroundAssistantMaxTokens: 512,
    });
    expect(raw.syncRecallMaxTokens).toBe(0);
    expect(raw.backgroundAssistantMaxTokens).toBe(512);
  });

  it("refuses a cap the wire cannot carry", () => {
    for (const value of [-1, 1.5, 1_000_001, Number.NaN]) {
      expect(
        toRuntimeConfig({
          ownedFields: JSON.stringify(["backgroundPromptMaxTokens"]),
          backgroundPromptMaxTokens: value,
        })
      ).toEqual({});
    }
  });

  it("keeps the legacy automatic-recall projection while the sync channel is unowned", () => {
    const raw = toRuntimeConfig({
      adopted: true,
      recallPolicyOwned: true,
      autoRecallBudget: "mid",
      autoRecallMaxTokens: 4096,
    });
    expect(raw.recallOptions).toEqual({ budget: "mid", max_tokens: 4096 });
    expect("syncRecallDepth" in raw).toBe(false);
  });
});
