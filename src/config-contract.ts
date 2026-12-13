/**
 * The wire between the settings page and the values memory is ACTUALLY using.
 *
 * WHY THIS EXISTS. The settings document holds what the page has SAVED — often nothing, because the
 * user configured `~/.hindsight/coding-agent.json` by hand and never touched this page. Before the
 * first save every field of that document reads as its schema default, and the defaults describe a
 * local daemon (`serverMode: "daemon"`, port 9077, no bank) while the effective configuration may be
 * a shared self-hosted server on another URL and a named bank. A page that renders those defaults
 * does not describe the running system; it proposes to replace it.
 *
 * So the host half answers one exact GET with the RESOLVED values — the same `loadConfig` the
 * runtime uses, file and overrides included — and the page shows those. It is a read: opening the
 * page must not write a profile, and this route only serializes what the plugin already believes.
 *
 * WHAT IT NEVER CARRIES: the API token, the spawn-credential file, a filesystem path. Only the
 * settings this page already renders.
 *
 * Kept free of runtime imports because both halves read it (the same rule as library-contract.ts).
 */

/** The path the host registers on the connection service. */
export const CONFIG_ROUTE = "/api/hindsight/config";

/** The same route as the browser spells it: document-relative, no leading slash. */
export const CONFIG_CLIENT_ROUTE = CONFIG_ROUTE.slice(1);

/** Which layer the values came from. */
export type ConfigSource = "file" | "page";

/** The resolved settings, as the page renders them. */
export interface TargetFallback {
  apiUrl: string;
  bankId: string;
  bankIdTemplate: string;
  dynamicBankId?: boolean;
}

export interface EffectiveConfig {
  recallMode?: "legacy" | "contextual";
  contextualWindow?: number;
  contextualQueryChars?: number;
  contextualBudget?: "low" | "mid" | "high";
  contextualSources?: string;
  /** Values this build cannot faithfully represent; controls must not claim these on save. */
  missing?: string[];
  source: ConfigSource;
  /** Keys supplied by the actual settings projection, not by comparing values to defaults. */
  pageFields?: string[];
  serverMode: string;
  /** Master switch: false means memory is off for this process (`disabled` in the runtime config). */
  enabled: boolean;
  /** Non-empty in self-hosted/cloud mode: the server a session would talk to. */
  apiUrl: string;
  /**
   * Whether some layer NAMED `apiUrl`, as opposed to the value being the mode's built-in default.
   *
   * `apiUrl` alone cannot answer this: with nothing naming one, the resolved value IS the Cloud
   * default (or the daemon's derived URL), so a page that treats a non-empty string as "the user
   * has an endpoint" lets a "self-hosted" save fall through to Cloud. Optional: an older host half
   * omits it, and the page then keeps its previous behaviour.
   */
  apiUrlExplicit?: boolean;
  /** Empty when the bank is derived per repository. */
  bankId: string;
  bankIdTemplate: string;
  autoInject: string;
  /** Repeat the configured retrieval source on every user turn. */
  autoInjectEveryTurn: boolean;
  /** Raw recall deferred to a later step of the same turn (off: the synchronous path). */
  backgroundRecall: boolean;
  targetFallback?: TargetFallback;
  /** How long one step may wait for retrieval, in milliseconds. */
  injectTimeoutMs: number;
  /** Automatic recall: the fact-class combination, as the page's Select spells it ("all" = null). */
  autoRecallTypes: string;
  /** Automatic recall depth — `recallOptions.budget`. */
  autoRecallBudget: string;
  /** Automatic recall fact-text cap in tokens; 0 = no `max_tokens` sent. */
  autoRecallMaxTokens: number;
  /**
   * The resolved `recallOptions` object, so the page can carry keys it does not render through a
   * save instead of deleting them. Never contains a credential.
   */
  recallOptions: Record<string, unknown>;
  /** Explicit `hindsight_recall_facts` depth — `recallToolBudget`. */
  recallToolBudget: string;
  /** Explicit fact-text cap in tokens; 0 = no `max_tokens` sent. */
  recallToolMaxTokens: number;
  /** True when at least one of the six channel keys is present in the effective config. */
  recallChannelsConfigured: boolean;
  /** Synchronous channel (A) depth: off | low | mid | high. */
  syncRecallDepth: string;
  /** Synchronous channel cap in tokens; 0 = no `max_tokens` sent. */
  syncRecallMaxTokens: number;
  /** Background prompt channel (B) depth. */
  backgroundPromptDepth: string;
  /** Background prompt cap in tokens; 0 = no `max_tokens` sent. */
  backgroundPromptMaxTokens: number;
  /** Background assistant channel (C) depth. */
  backgroundAssistantDepth: string;
  /** Background assistant cap in tokens; 0 = no `max_tokens` sent. */
  backgroundAssistantMaxTokens: number;
  /**
   * Legacy keys whose value is PRESERVED but no longer governs its channel, because an explicit
   * channel key now does. The page shows their value with a "superseded" note instead of hiding it.
   */
  supersededRecallKeys?: string[];
  retainSessions: boolean;
  compactionAware: boolean;
  autoSeed: boolean;
  optInOnly: boolean;
  codeFactEnabled: boolean;
  rehydrateMode: string;
  logLevel: string;
  apiPort: number;
}

/** The answer the route returns. */
export interface EffectiveConfigPayload extends EffectiveConfig {
  ok: true;
  /**
   * Keys the payload did not carry.
   *
   * "No key" and "0"/"off" are different facts, and rendering the second for the first is how a
   * page claims a value the runtime never resolved (G-21). The page names these as unknown instead.
   */
  missing?: string[];
}

/** The GET's failure, which the page treats as "keep showing the document". */
export interface EffectiveConfigFailure {
  ok: false;
  error: string;
}

/** Number that a page can render; anything else is the caller's business, not the wire's. */
function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** A channel depth, or `""` for "this host did not say" — never a guessed level. */
function channelDepth(value: string): string {
  return ["off", "low", "mid", "high"].includes(value) ? value : "";
}

/**
 * Parse the route's answer.
 *
 * Tolerant on purpose: an older host half that never registered the route answers 404 with HTML, and
 * a page from this build must read that as "no answer" rather than throw inside a render.
 *
 * @param body - the decoded JSON body, of unknown shape.
 * @returns the values, or undefined when the body is not this route's answer.
 */
export function parseEffectiveConfig(body: unknown): EffectiveConfigPayload | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const raw = body as Record<string, unknown>;
  if (raw.ok !== true) return undefined;
  const text = (key: string): string => (typeof raw[key] === "string" ? (raw[key] as string) : "");
  const candidate = raw.targetFallback as Partial<TargetFallback> | undefined;
  const targetFallback = candidate && typeof candidate.apiUrl === "string" &&
    typeof candidate.bankId === "string" && typeof candidate.bankIdTemplate === "string"
      ? { apiUrl: candidate.apiUrl, bankId: candidate.bankId, bankIdTemplate: candidate.bankIdTemplate,
          dynamicBankId: typeof candidate.dynamicBankId === "boolean" ? candidate.dynamicBankId : undefined }
      : undefined;
  const bool = (key: string): boolean => raw[key] === true;
  const known = (key: string): boolean => raw[key] !== undefined && raw[key] !== null;
  const missing = [
    "serverMode",
    "enabled",
    "apiUrl",
    "bankId",
    "bankIdTemplate",
    "autoInject",
    "autoInjectEveryTurn",
    "backgroundRecall",
    "autoRecallTypes",
    "autoRecallBudget",
    "autoRecallMaxTokens",
    "recallToolBudget",
    "recallToolMaxTokens",
    "recallChannelsConfigured",
    "syncRecallDepth",
    "syncRecallMaxTokens",
    "backgroundPromptDepth",
    "backgroundPromptMaxTokens",
    "backgroundAssistantDepth",
    "backgroundAssistantMaxTokens",
    "injectTimeoutMs",
    "retainSessions",
    "compactionAware",
    "autoSeed",
    "optInOnly",
    "codeFactEnabled",
    "rehydrateMode",
    "logLevel",
    "apiPort",
  ].filter((key) => !known(key));
  return {
    ok: true,
    ...(targetFallback && { targetFallback }),
    missing: [...new Set([...missing, ...(Array.isArray(raw.missing)
      ? raw.missing.filter((key): key is string => typeof key === "string") : [])])],
    ...(typeof raw.apiUrlExplicit === "boolean" ? { apiUrlExplicit: raw.apiUrlExplicit } : {}),
    ...(Array.isArray(raw.pageFields) && { pageFields: raw.pageFields.filter((key): key is string => typeof key === "string") }),
    source: raw.source === "page" ? "page" : "file",
    serverMode: text("serverMode") || "daemon",
    enabled: raw.enabled !== false,
    apiUrl: text("apiUrl"),
    bankId: text("bankId"),
    bankIdTemplate: text("bankIdTemplate"),
    autoInject: text("autoInject") || "reflect",
    autoInjectEveryTurn: bool("autoInjectEveryTurn"),
    backgroundRecall: bool("backgroundRecall"),
    injectTimeoutMs: finite(raw.injectTimeoutMs, 0),
    autoRecallTypes: text("autoRecallTypes") || "observation",
    autoRecallBudget: text("autoRecallBudget") || "low",
    autoRecallMaxTokens: finite(raw.autoRecallMaxTokens, 2000),
    recallOptions:
      typeof raw.recallOptions === "object" && raw.recallOptions !== null && !Array.isArray(raw.recallOptions)
        ? { ...(raw.recallOptions as Record<string, unknown>) }
        : {},
    recallToolBudget: text("recallToolBudget") || "mid",
    recallToolMaxTokens: finite(raw.recallToolMaxTokens, 0),
    recallMode: raw.recallMode === "contextual" ? "contextual" : "legacy",
    contextualWindow: typeof raw.contextualWindow === "number" ? raw.contextualWindow : 12,
    contextualQueryChars: typeof raw.contextualQueryChars === "number" ? raw.contextualQueryChars : 2000,
    contextualBudget: raw.contextualBudget === "mid" || raw.contextualBudget === "high" ? raw.contextualBudget : "low",
    contextualSources: typeof raw.contextualSources === "string" ? raw.contextualSources : "user_text+assistant_text+tool_title",
    recallChannelsConfigured: raw.recallChannelsConfigured === true,
    syncRecallDepth: channelDepth(text("syncRecallDepth")),
    syncRecallMaxTokens: finite(raw.syncRecallMaxTokens, 0),
    backgroundPromptDepth: channelDepth(text("backgroundPromptDepth")),
    backgroundPromptMaxTokens: finite(raw.backgroundPromptMaxTokens, 0),
    backgroundAssistantDepth: channelDepth(text("backgroundAssistantDepth")),
    backgroundAssistantMaxTokens: finite(raw.backgroundAssistantMaxTokens, 0),
    ...(Array.isArray(raw.supersededRecallKeys)
      ? { supersededRecallKeys: raw.supersededRecallKeys.filter((key): key is string => typeof key === "string") }
      : {}),
    retainSessions: bool("retainSessions"),
    compactionAware: bool("compactionAware"),
    autoSeed: bool("autoSeed"),
    optInOnly: bool("optInOnly"),
    codeFactEnabled: bool("codeFactEnabled"),
    rehydrateMode: text("rehydrateMode") || "handle",
    logLevel: text("logLevel") || "info",
    apiPort: finite(raw.apiPort, 9077),
  };
}
