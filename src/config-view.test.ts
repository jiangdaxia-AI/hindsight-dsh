import { AUTORECALL_DEFAULTS } from "./autorecall-fields";
/**
 * The config route, and the round trip that matters: a page layer that names ONE field must not
 * disturb anything the shared config file supplies.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { handleConfigRequest, effectiveConfigOf, pageFieldsOf, type ConfigView } from "./config-view";
import { CONFIG_ROUTE, CONFIG_CLIENT_ROUTE, parseEffectiveConfig } from "./config-contract";
import { toRuntimeConfig } from "./settings";
import { loadConfig } from "../vendor/coding-agents/src/core/config";

/** A config a session would use, as the vendor's resolver produces it. */
function cfgOf(overrides: Partial<ConfigView> = {}): ConfigView {
  return {
    ...AUTORECALL_DEFAULTS,
    serverMode: "self-hosted",
    disabled: false,
    apiUrl: "http://127.0.0.1:8888",
    bankId: "hermes-personal",
    bankIdTemplate: "coding-agent::{gitProject}",
    autoInject: "pages",
    autoInjectEveryTurn: true,
    injectTimeoutMs: 40000,
    retainSessions: true,
    compactionAware: true,
    autoSeed: false,
    optInOnly: false,
    codeFactEnabled: false,
    rehydrateMode: "handle",
    logLevel: "info",
    apiPort: 9077,
    ...overrides,
  } as ConfigView;
}

/** The shared config file this machine actually uses, reduced to the fields under test. */
const FILE = {
  harnesses: {
    dsh: {
      serverMode: "self-hosted",
      apiUrl: "http://127.0.0.1:8888",
      bankId: "hermes-personal",
      retainSessions: true,
      autoSeed: false,
      codebaseSurvey: false,
      autoInject: "pages",
      autoInjectEveryTurn: true,
        injectTimeoutMs: 40000,
      recallTimeoutMs: 120000,
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
      retainMetadata: { agent_identity: "dsh" },
    },
  },
};

function writeConfig(body: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "hindsight-roundtrip-"));
  const path = join(dir, "coding-agent.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
}

describe("config route", () => {
  it("registers the same path the browser calls", () => {
    expect(CONFIG_CLIENT_ROUTE).toBe(CONFIG_ROUTE);
    expect(CONFIG_ROUTE).toBe("/api/hindsight/config");
  });

  it.each([
    "http://localhost/",
    "http://localhost/settings",
    "http://localhost/settings/",
    "http://localhost/session/example?panel=settings#hindsight",
    "http://localhost/session/example/?panel=settings#hindsight",
  ])("addresses the host route from nested Web navigation: %s", (documentUrl) => {
    const requestUrl = new URL(CONFIG_CLIENT_ROUTE, documentUrl);
    expect(requestUrl.origin).toBe("http://localhost");
    expect(requestUrl.pathname).toBe(CONFIG_ROUTE);
    expect(requestUrl.search).toBe("");
    expect(requestUrl.hash).toBe("");
  });

  it("answers a GET with the resolved values and where they came from", async () => {
    const answer = await handleConfigRequest(new Request(`http://x${CONFIG_ROUTE}`), {
      cfg: () => cfgOf(),
      adopted: () => false,
    });
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.source).toBe("file");
    expect(body.serverMode).toBe("self-hosted");
    expect(body.apiUrl).toBe("http://127.0.0.1:8888");
    expect(body.bankId).toBe("hermes-personal");
    expect(body.autoInjectEveryTurn).toBe(true);
    expect(body.contextualEnabled).toBe(false);
    expect(body.injectTimeoutMs).toBe(40000);
    // Never a credential, never a path. (`max_tokens` is a recall PARAMETER, not a credential —
    // the earlier `/token/` spelling would have banned the whole rendered recall policy with it.)
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("apiToken");
    expect(serialized).not.toMatch(/bearer|authorization|hindsight\/coding-agent\.json|\.hindsight\//i);
  });

  it("says `page` once the page's own layer is the one in force", async () => {
    const answer = await handleConfigRequest(new Request(`http://x${CONFIG_ROUTE}`), {
      cfg: () => cfgOf({ serverMode: "daemon" }),
      adopted: () => true,
    });
    expect(((await answer.json()) as Record<string, unknown>).source).toBe("page");
  });

  it.each([false, true])("names page projections separately from lower layers (adopted=%s)", async (adopted) => {
    const path = writeConfig({ autoSeed: true, compactionAware: true,
      apiUrl: "https://fixture-user:fixture-pass@memory.example/private?auth=fixture-query#fixture-fragment" });
    const overrides = toRuntimeConfig({ adopted, ownedFields: '["autoSeed"]', autoSeed: false,
      compactionAware: false, apiToken: "fixture-token" });
    const answer = handleConfigRequest(new Request(`http://x${CONFIG_ROUTE}`), {
      cfg: () => loadConfig({ path, overrides }), adopted: () => adopted, pageFields: () => pageFieldsOf(overrides),
    });
    const serialized = await answer.text();
    expect(serialized).not.toMatch(/fixture-|private/);
    expect(parseEffectiveConfig(JSON.parse(serialized))).toMatchObject({
      apiUrl: "https://memory.example", autoSeed: false, compactionAware: !adopted,
      pageFields: adopted ? ["compactionAware", "autoSeed"] : ["autoSeed"],
    });
  });

  it("does not equate older-host omissions with an explicit false", () => {
    expect(parseEffectiveConfig({ ok: true })?.contextualEnabled).toBe(false);
    expect(parseEffectiveConfig({ ok: true, contextualEnabled: true })?.contextualEnabled).toBe(true);
  });

  it("refuses a write: this route is read-only", async () => {
    const answer = await handleConfigRequest(
      new Request(`http://x${CONFIG_ROUTE}`, { method: "POST", body: "{}" }),
      { cfg: () => cfgOf(), adopted: () => false }
    );
    expect(answer.status).toBe(405);
  });

  it("answers a failure as a value, so the page keeps rendering", async () => {
    const answer = await handleConfigRequest(new Request(`http://x${CONFIG_ROUTE}`), {
      cfg: () => {
        throw new Error("config unreadable");
      },
      adopted: () => false,
    });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ ok: false, error: "config unreadable" });
  });

  it("parses what it serves, and treats a foreign body as no answer", async () => {
    const served = await handleConfigRequest(new Request(`http://x${CONFIG_ROUTE}`), {
      cfg: () => cfgOf(),
      adopted: () => false,
    });
    const parsed = parseEffectiveConfig(await served.json());
    expect(parsed?.serverMode).toBe("self-hosted");
    expect(parsed?.injectTimeoutMs).toBe(40000);
    expect(parseEffectiveConfig("<html>404</html>")).toBeUndefined();
    expect(parseEffectiveConfig({ ok: false })).toBeUndefined();
  });

  it("projects `enabled` from the runtime's `disabled`", () => {
    expect(effectiveConfigOf(cfgOf({ disabled: true }), "file").enabled).toBe(false);
    expect(effectiveConfigOf(cfgOf({ disabled: false }), "file").enabled).toBe(true);
  });
});

describe("page layer over the shared config file", () => {
  it("keeps every setting the page did not name — including the per-turn recall knobs", () => {
    const path = writeConfig(FILE);
    // What the page writes when the user flips ONE switch and adopts: no defaults, one field.
    const page = toRuntimeConfig({ adopted: true, retainSessions: false });
    expect(page).toEqual({ retainSessions: false });
    const cfg = loadConfig({ path, harness: "dsh", overrides: page });
    expect(cfg.retainSessions).toBe(false); // the user's edit
    expect(cfg.serverMode).toBe("self-hosted"); // everything else, from the file
    expect(cfg.apiUrl).toBe("http://127.0.0.1:8888");
    expect(cfg.bankId).toBe("hermes-personal");
    expect(cfg.autoInject).toBe("pages");
    expect(cfg.autoInjectEveryTurn).toBe(true);
    expect(cfg.injectTimeoutMs).toBe(40000);
    expect(cfg.autoSeed).toBe(false);
    expect(cfg.retainMetadata).toEqual({ agent_identity: "dsh" });
    expect(cfg.recallOptions).toEqual({ types: ["observation"], budget: "low", max_tokens: 2000 });
  });

  it("applies the page's value for a field it DID name, without touching the rest", () => {
    const path = writeConfig(FILE);
    const page = toRuntimeConfig({ adopted: true, autoInject: "reflect", injectTimeoutMs: 9000 });
    const cfg = loadConfig({ path, harness: "dsh", overrides: page });
    expect(cfg.autoInject).toBe("reflect");
    expect(cfg.injectTimeoutMs).toBe(9000);
    expect(cfg.autoInjectEveryTurn).toBe(true);
    expect(cfg.retainMetadata).toEqual({ agent_identity: "dsh" });
  });

  it("projects nothing at all before the page has saved", () => {
    const path = writeConfig(FILE);
    const cfg = loadConfig({ path, harness: "dsh", overrides: toRuntimeConfig({ autoInject: "none" }) });
    expect(cfg.autoInject).toBe("pages");
    expect(cfg.retainSessions).toBe(true);
  });
});

describe("the config route's failure carries no path", () => {
  it("keeps a path-free reason and replaces a path-shaped one with a code", async () => {
    const ask = (message: string) =>
      handleConfigRequest(new Request(`http://x${CONFIG_ROUTE}`), {
        cfg: () => {
          throw new Error(message);
        },
        adopted: () => false,
      });

    // A path-naming failure is what a file read throws; this answer is rendered and pasted into
    // bug reports, so the user's home directory must not ride along (G-31).
    const withPath = await ask("/home/user/.hindsight/coding-agent.json: EACCES");
    expect(((await withPath.json()) as Record<string, unknown>).error).toBe("config-unreadable");

    // A reason that already names no path is kept: the page words an unreadable route without it.
    const plain = await ask("config unreadable");
    expect(((await plain.json()) as Record<string, unknown>).error).toBe("config unreadable");
  });
});
