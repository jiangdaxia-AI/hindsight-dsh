import type { AttentionSettings } from "../vendor/coding-agents/src/core/session-attention-config";
import { publicAttentionOf } from "./config-contract";
import { normalizeToolDefaults, normalizeDisabledTools } from "./tool-settings";
import { autorecallOf, type AutorecallSettings } from "./autorecall-fields";
/**
 * The settings page's read-only view of the EFFECTIVE configuration.
 *
 * See `config-contract.ts` for why the page needs one. This module is the host half: it turns the
 * runtime's own resolved `Config` into the wire payload, so the page can say "memory is using the
 * shared config file: self-hosted, http://127.0.0.1:8888, bank hermes-personal" instead of showing
 * the schema defaults of a settings document that was never saved.
 *
 * The values come from `loadConfig`, i.e. the same resolution a session uses — file, environment,
 * and the page's own layer for the fields the page supplies (a per-field manifest; `source` is
 * `page` only for a document an older build adopted as a whole). Nothing here mutates state.
 */
import { resolveConfig, type Config, type RawConfig } from "../vendor/coding-agents/src/core/config";
import {
  RUNTIME_KEYS,
  RECALL_BUDGETS,
  type RecallBudget,
} from "./fields";
import { type ConfigSource, type EffectiveConfig, type EffectiveConfigPayload, type TargetFallback } from "./config-contract";

/** The resolved values, as the page reads them. */
export type ConfigView = AutorecallSettings & Partial<AttentionSettings> & Pick<
  Config,
  | "toolDefaults"
  | "serverMode"
  | "disabled"
  | "apiUrl"
  | "bankId"
  | "bankIdTemplate"
  | "autoInject"
  | "autoInjectEveryTurn"
  | "injectTimeoutMs"
  | "recallToolBudget"
  | "recallToolMaxTokens"
  | "retainSessions"
  | "compactionAware"
  | "autoSeed"
  | "optInOnly"
  | "codeFactEnabled"
  | "rehydrateMode"
  | "logLevel"
  | "apiPort"
>;

/** The failure text the page may show: the message unless it carries a filesystem path. */
function safeConfigError(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error)).trim();
  if (message === "" || /[\\/~]|\.json\b|\b[A-Za-z]:\\/.test(message)) return "config-unreadable";
  return message;
}

/**
 * Project the runtime config onto the page's payload.
 *
 * @param cfg - the config a session would actually use.
 * @param source - `page` when this plugin's saved settings are in force, `file` when they are not.
 * @param scope - the context `cfg` was resolved FOR: the directory this process serves and the bank
 *   it derives. Without it the card describes the global file, which is not what a session in that
 *   directory uses whenever a `banks.<id>`/`paths` section applies.
 */
export function effectiveConfigOf(
  cfg: ConfigView,
  source: ConfigSource,
  scope?: { bankId?: string; directory?: string },
): EffectiveConfig {
  return {
    source,
    toolDefaults: normalizeToolDefaults(cfg.toolDefaults),
    ...autorecallOf(cfg),
    ...publicAttentionOf(cfg),
    contextualAttentionApiKeyConfigured: !!cfg.contextualAttentionApiKey?.trim(),
    serverMode: cfg.serverMode,
    enabled: cfg.disabled !== true,
    apiUrl: publicEndpoint(cfg.apiUrl),
    // The RESOLVED id when the caller resolved one (a `banks.<id>.bank` rename included); the raw
    // field is only what the file names, and is empty for the per-repository default.
    bankId: scope?.bankId ?? cfg.bankId ?? "",
    // The same resolution with NO layer naming a URL: when the two agree, the value above is only
    // the mode's default and must not be read as an endpoint somebody chose. `cfg` here is the
    // SCOPED config (#24), so a `banks.<id>` / `paths` section that moves the endpoint counts as a
    // layer naming one — which is what #25 wants, since that is the URL the bank's sessions use.
    apiUrlExplicit:
      (cfg.apiUrl ?? "") !== resolveConfig({ serverMode: cfg.serverMode, apiPort: cfg.apiPort }).apiUrl,
    bankIdTemplate: cfg.bankIdTemplate ?? "",
    autoInject: cfg.autoInject,
    autoInjectEveryTurn: cfg.autoInjectEveryTurn === true,
    injectTimeoutMs: cfg.injectTimeoutMs,
    missing: [],
    recallToolBudget: cfg.recallToolBudget,
    recallToolMaxTokens: cfg.recallToolMaxTokens ?? 0,
    retainSessions: cfg.retainSessions,
    compactionAware: cfg.compactionAware,
    autoSeed: cfg.autoSeed,
    optInOnly: cfg.optInOnly,
    codeFactEnabled: cfg.codeFactEnabled,
    rehydrateMode: cfg.rehydrateMode,
    logLevel: cfg.logLevel,
    apiPort: cfg.apiPort,
  };
}

/** URL credentials can appear in userinfo, path, query or fragment. Expose only the origin. */
function publicEndpoint(value: string): string {
  try { return new URL(value).origin; } catch { return ""; }
}

/** Name resolved page-owned values from the actual projected layer, never from defaults or truthiness. */
export function pageFieldsOf(raw: RawConfig): string[] {
  return RUNTIME_KEYS.filter((key) => {
    if (key === "apiToken" || key === "contextualAttentionApiKey") return false;
    if (key === "apiUrl" && raw.serverMode === "daemon") return false;
    if (key === "enabled") return Object.hasOwn(raw, "disabled");
    return Object.hasOwn(raw, key);
  });
}

/** What the handler needs, resolved at CALL time so a save a second ago is the value in force. */
export interface ConfigViewDeps {
  /** The config a session started now would use. */
  cfg(): ConfigView;
  /** The directory that config was resolved for and the bank it derived, when the caller knows. */
  scope?(): { bankId?: string; directory?: string };
  /** Whether this plugin's own saved settings are the layer in force. */
  adopted(): boolean;
  /** Actual host registration preference, NOT the shared memory file config. */
  toolPreferences?(): unknown;
  targetFallback?(): TargetFallback;
  pageFields?(cfg: ConfigView): string[];
}

/**
 * Answer the page's GET.
 *
 * Read-only by construction: no settings write, no spawn, no bank request. A failure is still a
 * value the page can render (`ok: false`), because a page that cannot read the effective config
 * keeps whatever the settings document says rather than blanking its controls.
 *
 * @param request - the Fetch request the connection service routed here.
 * @param deps - the currently resolved configuration.
 */
export function handleConfigRequest(request: Request, deps: ConfigViewDeps): Response {
  const json = (body: EffectiveConfigPayload | { ok: false; error: string }, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  if (request.method !== "GET") return json({ ok: false, error: `unsupported method ${request.method}` }, 405);
  try {
    const adopted = deps.adopted();
    const cfg = deps.cfg();
    return json({
      ok: true,
      ...effectiveConfigOf(cfg, adopted ? "page" : "file", deps.scope?.()),
      ...(deps.toolPreferences === undefined ? { missing: ["disabledTools"] } : { disabledTools: normalizeDisabledTools(deps.toolPreferences()) }),
      // #14: what the target would be with the page's layer removed — the confirmation dialog's
      // "before" side. #16: which keys the page's projection actually supplies. Two independent
      // answers to two different questions, both optional so an older host half can omit them.
      ...(deps.targetFallback === undefined ? {} : { targetFallback: deps.targetFallback() }),
      ...(deps.pageFields === undefined ? {} : { pageFields: deps.pageFields(cfg) }),
    });
  } catch (error) {
    // A SHORT REASON, never a path: an exception from config resolution can name the file it failed
    // on, and this answer is rendered into the page and pasted into bug reports (G-31). A plain,
    // path-free message is passed through; anything path-shaped is replaced wholesale.
    return json({ ok: false, error: safeConfigError(error) });
  }
}
