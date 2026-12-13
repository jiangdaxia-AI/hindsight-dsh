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
  DEFAULT_AUTO_RECALL,
  RUNTIME_KEYS,
  RECALL_BUDGETS,
  recallComboOf,
  recallTypesExpressible,
  type RecallBudget,
  type RecallTypeCombo,
} from "./fields";
import { type ConfigSource, type EffectiveConfig, type EffectiveConfigPayload, type TargetFallback } from "./config-contract";

/** The resolved values, as the page reads them. */
export type ConfigView = Pick<
  Config,
  | "recallMode" | "contextualWindow" | "contextualQueryChars" | "contextualBudget" | "contextualSources"
  | "serverMode"
  | "disabled"
  | "apiUrl"
  | "bankId"
  | "bankIdTemplate"
  | "autoInject"
  | "autoInjectEveryTurn"
  | "backgroundRecall"
  | "injectTimeoutMs"
  | "recallOptions"
  | "recallOmit"
  | "recallToolBudget"
  | "recallToolMaxTokens"
  | "recallChannels"
  | "legacyRecall"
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
  const recall = recallViewOf(cfg.recallOptions ?? {});
  // An unreadable recall value is not a default. The status report spells the same file
  // "unknown" (`inspect.statusPolicyOf`), and the page cannot write back a class its Select does
  // not name (`fields.ts`); coercing to "observation"/"low" here made the card claim a fact class
  // and depth the file never held, contradicting the report beside it.
  const rawRecall = cfg.recallOptions ?? {};
  const typesUnreadable = rawRecall.types !== undefined && !recallTypesExpressible(rawRecall.types);
  // The request body's budget may already be the synchronous channel's value. Read the
  // original legacy value, including opaque values, from its pre-channel provenance instead.
  const rawBudget = cfg.legacyRecall?.rawBudget === undefined ? rawRecall.budget : cfg.legacyRecall.rawBudget;
  const budgetUnreadable = rawBudget !== undefined &&
    !(typeof rawBudget === "string" && (RECALL_BUDGETS as readonly string[]).includes(rawBudget));
  // Defensive: a caller holding only the fields an older view carried (or a test's partial object)
  // gets the legacy policy derived from `recallOptions`/`backgroundRecall`, never a throw inside a
  // render. The real host always supplies `recallChannels` and `legacyRecall`.
  const channels = cfg.recallChannels ?? {
    configured: false,
    allOff: false,
    sync: { depth: recall.budget, maxTokens: recall.maxTokens, explicit: false, depthExplicit: false, capExplicit: false },
    backgroundPrompt: {
      depth: cfg.backgroundRecall === true ? ("low" as const) : ("off" as const),
      maxTokens: recall.maxTokens,
      explicit: false,
      depthExplicit: false,
      capExplicit: false,
    },
    backgroundAssistant: {
      depth: "off" as const,
      maxTokens: recall.maxTokens,
      explicit: false,
      depthExplicit: false,
      capExplicit: false,
    },
  };
  // The PRE-channel values the file still describes. `cfg.recallOptions` is NOT that: resolving
  // the synchronous channel rewrites it, which is why the runtime keeps `legacyRecall` beside it.
  const legacy = cfg.legacyRecall ?? {
    budget: recall.budget,
    ...(recall.maxTokens === undefined ? {} : { maxTokens: recall.maxTokens }),
  };
  // The legacy keys an explicit channel key has taken over. Values are still reported (the page
  // keeps showing them); this list only says which ones no longer decide anything.
  //
  // PER KEY, not per channel: the legacy cap is what an unset channel still INHERITS, so it stays
  // in force until every channel has its own cap. Marking it superseded on a sync-depth change
  // told the page a cap was dead while three channels were still reading it.
  const superseded: string[] = [];
  if (channels.sync.depthExplicit) superseded.push("autoRecallBudget");
  if (channels.sync.capExplicit && channels.backgroundPrompt.capExplicit && channels.backgroundAssistant.capExplicit) {
    superseded.push("autoRecallMaxTokens");
  }
  if (channels.backgroundPrompt.depthExplicit && channels.backgroundAssistant.depthExplicit) {
    superseded.push("backgroundRecall");
  }
  // What the page carries through a save: the body's non-rendered keys. The rendered three are
  // written from the controls, and the RESOLVED budget/cap must not be copied back as if the file
  // had chosen them.
  const baseOptions: Record<string, unknown> = { ...(cfg.recallOptions ?? {}) };
  delete baseOptions.budget;
  if (budgetUnreadable) baseOptions.budget = rawBudget;
  delete baseOptions.max_tokens;
  return {
    source,
    recallMode: cfg.recallMode, contextualWindow: cfg.contextualWindow, contextualQueryChars: cfg.contextualQueryChars, contextualBudget: cfg.contextualBudget, contextualSources: cfg.contextualSources,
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
    backgroundRecall: cfg.backgroundRecall === true,
    injectTimeoutMs: cfg.injectTimeoutMs,
    missing: [
      ...(typesUnreadable ? ["autoRecallTypes"] : []),
      ...(budgetUnreadable ? ["autoRecallBudget"] : []),
    ],
    autoRecallTypes: recall.types,
    autoRecallBudget: legacy.budget,
    // A cap the page cleared to 0 is written as an ABSENT key plus `recallOmit` (fields.ts), which
    // is exactly what `statusPolicyOf` reads as `cap none`. `legacy.maxTokens` maps that same
    // absence to the runtime's 2000 default, so the card must consult the stated omission or the
    // two front doors disagree about a deliberate 0. The omission counts as the LEGACY knob's own
    // only while no channel key owns the cap: a channel cap (`capExplicit`) that removes
    // `max_tokens` from the body leaves the legacy value as the file's, which the card keeps
    // reporting (a scoped `recallOptions` replacement must survive a save).
    autoRecallMaxTokens:
      cfg.recallOptions?.max_tokens === undefined &&
      cfg.recallOmit?.includes("max_tokens") === true &&
      cfg.recallChannels?.sync.capExplicit !== true
        ? 0
        : (legacy.maxTokens ?? 0),
    recallOptions: baseOptions,
    recallToolBudget: cfg.recallToolBudget,
    recallToolMaxTokens: cfg.recallToolMaxTokens ?? 0,
    recallChannelsConfigured: channels.configured,
    syncRecallDepth: channels.sync.depth,
    syncRecallMaxTokens: channels.sync.maxTokens ?? 0,
    backgroundPromptDepth: channels.backgroundPrompt.depth,
    backgroundPromptMaxTokens: channels.backgroundPrompt.maxTokens ?? 0,
    backgroundAssistantDepth: channels.backgroundAssistant.depth,
    backgroundAssistantMaxTokens: channels.backgroundAssistant.maxTokens ?? 0,
    supersededRecallKeys: superseded,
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

/**
 * The automatic recall body as the page renders it, WITHOUT inventing values the config does not
 * carry.
 *
 * The page needs all three knobs to seed its controls, so an absent key falls back to the runtime's
 * documented default — the same object the client merges over. `types: null` is preserved as the
 * "all" combo, so opening the page cannot narrow a bank that deliberately asks for every class.
 * `recallOptions` itself is passed through for the page to round-trip the keys it does not render;
 * it holds no credential (the token lives at the top level and never travels this route).
 */
function recallViewOf(raw: Record<string, unknown>): {
  types: RecallTypeCombo;
  budget: RecallBudget;
  maxTokens: number;
  options: Record<string, unknown>;
} {
  const budget =
    typeof raw.budget === "string" && (RECALL_BUDGETS as readonly string[]).includes(raw.budget)
      ? (raw.budget as RecallBudget)
      : DEFAULT_AUTO_RECALL.budget;
  const maxTokens =
    typeof raw.max_tokens === "number" && Number.isInteger(raw.max_tokens) && raw.max_tokens >= 0
      ? raw.max_tokens
      : DEFAULT_AUTO_RECALL.maxTokens;
  return {
    types: recallComboOf(raw.types === undefined ? DEFAULT_AUTO_RECALL.types : raw.types),
    budget,
    maxTokens,
    options: { ...raw },
  };
}

/** URL credentials can appear in userinfo, path, query or fragment. Expose only the origin. */
function publicEndpoint(value: string): string {
  try { return new URL(value).origin; } catch { return ""; }
}

/** Name resolved page-owned values from the actual projected layer, never from defaults or truthiness. */
export function pageFieldsOf(raw: RawConfig): string[] {
  const recallKeys = { autoRecallTypes: "types", autoRecallBudget: "budget", autoRecallMaxTokens: "max_tokens" };
  return RUNTIME_KEYS.filter((key) => {
    if (key === "apiToken") return false;
    if (key === "apiUrl" && raw.serverMode === "daemon") return false;
    if (key === "enabled") return Object.hasOwn(raw, "disabled");
    if (key in recallKeys) {
      // All three rendered knobs can be affected by the single automatic body override.
      return Object.hasOwn(raw, "recallOptions");
    }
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
