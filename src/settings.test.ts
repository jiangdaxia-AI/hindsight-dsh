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
    const validate = Config as unknown as (value: unknown) => Record<string, unknown>;
    expect(() => validate({})).not.toThrow();
    expect(readSettings(validate({}))).toMatchObject({ contextualEnabled: false });
    const fields = schemaFields().map(field => field.name);
    for (const removed of ["autoInject", "autoInjectEveryTurn", "injectTimeoutMs", "contextualAttentionEnabled", "contextualMinRerankerScoreEnabled", "contextualMinRerankerScore"]) {
      expect(fields).not.toContain(removed);
      expect(DEFAULT_SETTINGS).not.toHaveProperty(removed);
    }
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
    });
    expect(unadopted).toEqual({});
  });

  it("projects every switch and enum once adopted, so the page is authoritative for what it renders", () => {
    const raw = toRuntimeConfig({
      ...DEFAULT_SETTINGS,
      adopted: true,
      enabled: false,
      serverMode: "self-hosted",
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
    const legacy = { adopted: true, autoInject: "reflect", autoInjectEveryTurn: true, injectTimeoutMs: 40000,
      contextualAttentionEnabled: false, contextualMinRerankerScoreEnabled: true, contextualMinRerankerScore: 0.3,
      ownedFields: '["autoInject","autoInjectEveryTurn","injectTimeoutMs","contextualAttentionEnabled","contextualMinRerankerScore"]' };
    expect(toRuntimeConfig(legacy)).toEqual({});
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
      ownedFields: JSON.stringify(["contextualAttentionTimeoutMs"]),
      contextualAttentionTimeoutMs: 7000,
    });
    expect(raw).toEqual({ contextualAttentionTimeoutMs: 7000 });
  });

  it("keeps a document adopted by an older build a whole-page layer", () => {
    // Backward compatibility with the documents the previous build wrote: `adopted: true` plus the
    // fields it showed. Such a document must keep projecting its keys, not silently become inert.
    expect(toRuntimeConfig({ ...DEFAULT_SETTINGS, adopted: true })).toMatchObject({
      serverMode: "daemon",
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

describe("manual recall settings remain independent", () => {
  it("requires per-field ownership", () => {
    expect(toRuntimeConfig({ adopted: true, recallToolBudget: "high" })).toEqual({});
    expect(toRuntimeConfig({ ownedFields: '["recallToolBudget","recallToolMaxTokens"]', recallToolBudget: "high", recallToolMaxTokens: 9000 })).toEqual({ recallToolBudget: "high", recallToolMaxTokens: 9000 });
  });
  it("omits invalid or zero manual caps", () => {
    for (const recallToolMaxTokens of [0, -1, 1.5, 1_000_001, Number.NaN]) expect(toRuntimeConfig({ ownedFields: '["recallToolMaxTokens"]', recallToolMaxTokens })).toEqual({});
  });
});
