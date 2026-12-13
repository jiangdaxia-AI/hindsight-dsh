/**
 * The one description of what this plugin lets a user configure.
 *
 * Kept free of every runtime import — no Schemastery, no memory engine — because BOTH halves read
 * it: the host half builds its Config schema from these names, and the browser half builds its form
 * from the same names and enum members. A second copy in the client is how a page starts showing a
 * field the host no longer has.
 */

/** The settings namespace, which is also the Loader entry id this package's patch row inserts. */
export const NAMESPACE = "hindsight";

/** How memory reaches a Hindsight API. */
export const SERVER_MODES = ["daemon", "self-hosted", "cloud"] as const;
export type ServerMode = (typeof SERVER_MODES)[number];

/** What the first prompt of a session receives. */
export const AUTO_INJECT_MODES = ["reflect", "pages", "recall", "none"] as const;
export type AutoInjectMode = (typeof AUTO_INJECT_MODES)[number];

/** How detail removed by a context compaction is offered back. */
export const REHYDRATE_MODES = ["off", "handle", "auto"] as const;
export type RehydrateMode = (typeof REHYDRATE_MODES)[number];

/** Plugin log verbosity. */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * The canonical fact classes a recall may select, in the API's own spelling.
 *
 * Shared with the runtime (`RECALL_FACT_TYPES`) through the value, not through an import: the
 * browser bundle must not pull the memory engine in.
 */
export const RECALL_FACT_TYPES = ["observation", "world", "experience"] as const;
export type RecallFactType = (typeof RECALL_FACT_TYPES)[number];

/**
 * The seven non-empty combinations, spelled as one value so a Select can carry them.
 *
 * A multi-select is not part of the settings library, and three independent switches would need
 * cross-field validation the page has no seam for. One closed list keeps the write atomic and
 * impossible to leave empty.
 */
export const RECALL_TYPE_COMBOS = [
  // `null` on the wire: every fact type, including ones this build does not name.
  "all",
  "observation",
  "world",
  "experience",
  "observation+world",
  "observation+experience",
  "world+experience",
  "observation+world+experience",
] as const;
export type RecallTypeCombo = (typeof RECALL_TYPE_COMBOS)[number];

/** Parse a combo into the request's `types`: an array, or `null` for every class. Unknown members
 *  are dropped, never guessed; an empty or unreadable value falls back to the default class. */
export function recallTypesOf(combo: string | undefined): RecallFactType[] | null {
  if ((combo ?? "").trim() === "all") return null;
  const parts = (combo ?? "").split("+").map((part) => part.trim());
  const types = parts.filter((part): part is RecallFactType =>
    (RECALL_FACT_TYPES as readonly string[]).includes(part)
  );
  return types.length ? [...new Set(types)] : ["observation"];
}

/** Spell a `types` value the way the page's Select needs it; anything unreadable → the default. */
export function recallComboOf(types: unknown): RecallTypeCombo {
  if (types === null) return "all";
  const list = Array.isArray(types)
    ? types.filter((value): value is RecallFactType => (RECALL_FACT_TYPES as readonly string[]).includes(value))
    : [];
  const unique = [...new Set(list)];
  if (unique.length === 0) return "observation";
  const combo = RECALL_FACT_TYPES.filter((type) => unique.includes(type)).join("+");
  return (RECALL_TYPE_COMBOS as readonly string[]).includes(combo)
    ? (combo as RecallTypeCombo)
    : "observation";
}

/** Depth of a recall search. Both the automatic and the explicit policy use this enum. */
export const RECALL_MODES = ["legacy", "contextual"] as const;
export const CONTEXTUAL_SOURCES = ["user_text", "assistant_text", "tool_title", "user_text+assistant_text", "user_text+tool_title", "assistant_text+tool_title", "user_text+assistant_text+tool_title"] as const;
export const RECALL_BUDGETS = ["low", "mid", "high"] as const;
export type RecallBudget = (typeof RECALL_BUDGETS)[number];

/**
 * The three-channel depth scale.
 *
 * `off` is a member and not a missing value: turning ONE channel off is a choice, and all three off
 * is the explicit "no automatic memory". `RECALL_BUDGETS` deliberately keeps its three members,
 * because the explicit tool and the legacy automatic body still use it.
 */
export const RECALL_CHANNEL_DEPTHS = ["off", "low", "mid", "high"] as const;
export type RecallChannelDepth = (typeof RECALL_CHANNEL_DEPTHS)[number];

/** The three channels the page renders, in the order a turn reaches them. */
export const RECALL_CHANNELS = ["sync", "backgroundPrompt", "backgroundAssistant"] as const;
export type RecallChannel = (typeof RECALL_CHANNELS)[number];

/** Engineering ceiling on the explicit cap — mirrors `MAX_RECALL_TOOL_TOKENS` in the runtime. */
export const MAX_RECALL_TOOL_TOKENS = 1_000_000;
/** The automatic recall defaults, mirroring `DEFAULT_RECALL_OPTIONS` in the runtime. */
export const DEFAULT_AUTO_RECALL = {
  types: "observation" as RecallTypeCombo,
  budget: "low" as RecallBudget,
  maxTokens: 2000,
};

/** The recall keys this page renders. The rest of a file's `recallOptions` is carried verbatim. */
const RENDERED_RECALL_KEYS = ["types", "budget", "max_tokens"] as const;

/**
 * Whether this page's combo list can spell a `types` value EXACTLY.
 *
 * WHY THIS IS A QUESTION AT ALL. `types` is rendered as one closed Select ("observation+world", …),
 * and a closed list can only ever spell its own members. A server (or a newer build, or a hand
 * edit) may put classes in `types` this build has never named — `procedure` today — and a set the
 * list cannot spell is not a set the control may write back: `recallComboOf` drops what it does not
 * know, so saving would silently DELETE those classes; a single unreadable class would be written
 * back as `observation`, a value the file never asked for.
 *
 * `null` is expressible: it is the list's own "all", and the page writes it back unchanged. Order
 * and duplicates are not meaning: `["world","observation"]` is `observation+world`.
 */
export function recallTypesExpressible(types: unknown): boolean {
  if (types === null) return true;
  if (!Array.isArray(types) || types.length === 0) return false;
  const unique = [...new Set(types)];
  const known = unique.filter(
    (value): value is RecallFactType => typeof value === "string" && (RECALL_FACT_TYPES as readonly string[]).includes(value)
  );
  // A repeated member, a non-string, or a class this build does not name: the Select cannot carry it.
  if (unique.length !== types.length || known.length !== unique.length) return false;
  const roundTrip = recallTypesOf(recallComboOf(types));
  return (
    roundTrip !== null &&
    roundTrip.length === known.length &&
    RECALL_FACT_TYPES.every((type) => roundTrip.includes(type) === known.includes(type))
  );
}

/**
 * The non-rendered half of a resolved `recallOptions`, as the JSON the settings document carries.
 *
 * Round-trips through the page so a save cannot drop a key it does not show (`include`, a parameter
 * a newer server added). An unreadable object yields `""`, which projects nothing.
 *
 * `types` rides through here ONLY when the combo list cannot spell it (see
 * {@link recallTypesExpressible}): the page then does not claim the key, and the projection leaves
 * the original array in force. `opts.claimTypes` is the opposite — the user picked a combo in this
 * save, so the control is authoritative and the passthrough must not carry the old array back.
 * An opaque `budget` follows the same rule, until `claimBudget` records a deliberate depth pick.
 */
export function recallOptionsBaseOf(
  options: Record<string, unknown> | undefined,
  opts: { claimTypes?: boolean; claimBudget?: boolean } = {}
): string {
  if (!options || typeof options !== "object" || Array.isArray(options)) return "";
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (!(RENDERED_RECALL_KEYS as readonly string[]).includes(key)) rest[key] = value;
    else if (key === "types" && opts.claimTypes !== true && !recallTypesExpressible(value)) rest[key] = value;
    else if (key === "budget" && opts.claimBudget !== true &&
      !(typeof value === "string" && (RECALL_BUDGETS as readonly string[]).includes(value))) rest[key] = value;
  }
  return Object.keys(rest).length ? JSON.stringify(rest) : "";
}

/** Parse {@link recallOptionsBaseOf}'s JSON back into an object; anything unusable is empty. */
export function parseRecallOptionsBase(text: unknown): Record<string, unknown> {
  if (typeof text !== "string" || text.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return { ...(parsed as Record<string, unknown>) };
  } catch {
    return {};
  }
}

/** Every value the settings page can write, as the page and the host schema both see it. */
export interface DshSettings {
  recallMode: "legacy" | "contextual";
  contextualWindow: number;
  contextualQueryChars: number;
  contextualBudget: RecallBudget;
  contextualSources: (typeof CONTEXTUAL_SOURCES)[number];
  /**
   * Whether an OLDER build of this page saved the whole page at once.
   *
   * Kept for documents written before per-field ownership: such a document is read as a layer that
   * supplies every field it carries, which is what the old projection did. Nothing writes `true`
   * here any more — one Save is not consent for the fields the user did not touch (G-11); the page
   * names exactly what it supplies in `ownedFields`.
   */
  adopted: boolean;
  /**
   * The settings this page supplies, as a JSON array of runtime keys (see {@link RUNTIME_KEYS}).
   *
   * Why it exists: the Loader resolves every schema default into the config the host half reads, so
   * a field's presence cannot tell a value the user chose from one the schema filled in. Without
   * that distinction, either every untouched field is pinned on the first save, or (if the page
   * merely stops writing `adopted`) a saved field never takes effect. This manifest is the
   * per-field consent: `toRuntimeConfig` projects exactly these keys and leaves the rest to the
   * shared config file. It is written by the page, never rendered, and not a preference.
   */
  ownedFields: string;
  enabled: boolean;
  serverMode: ServerMode;
  apiUrl: string;
  apiToken: string;
  apiPort: number;
  uvDir: string;
  /**
   * Which of dsh's configured models the local server extracts facts with.
   *
   * The value is "<route>::<model>" — one entry of the list the host half publishes as
   * modelChoices. Blank means "whatever dsh itself is currently using", which is also what the
   * one-click setup resolves when nothing is picked. There is deliberately no way to hand-type a
   * provider, an endpoint or a key here: the local service may only spend a model dsh is already
   * configured with.
   */
  llmChoice: string;
  /**
   * The models dsh currently offers, as JSON ("[{ \"route\": ..., \"model\": ... }]"), written by
   * this plugin's host half and read by its page to populate the choice above. Not a preference.
   */
  modelChoices: string;
  bankId: string;
  bankIdTemplate: string;
  /**
   * A nonce the page writes to ask the host half to prepare the local service.
   *
   * It rides the settings document because the request and its answer ARE configuration — the run
   * resolves the very fields around them, and an unchanged value is not a new request, which is what
   * keeps the nonce from surviving as a preference. The host clears it once the run is accepted.
   *
   * This is NOT the only channel a client plugin has into its own host half, and it is not the right
   * one for everything: the settings page's library list and its delete travel an exact Fetch route
   * on the Host's connection service instead, because a list is not configuration and a refresh must
   * not rewrite the profile's config file. See `src/bank-admin.ts`.
   */
  setupRequest: string;
  /** The host's answer to {@link DshSettings.setupRequest}: one JSON `SetupStatus`, or "". */
  setupStatus: string;
  autoInject: AutoInjectMode;
  /**
   * Repeat the configured retrieval source (`autoInject: "recall"`/`"pages"`) on EVERY user turn.
   *
   * This is the runtime knob of the same name: retrieval only, no LLM, nothing cached. Presented
   * because it is the setting that decides whether a conversation is remembered mid-flight or only
   * on its first prompt; a page that cannot see it would silently save over it.
   */
  autoInjectEveryTurn: boolean;
  /**
   * Ask the bank for the turn's raw recall WITHOUT holding the first step, and deliver the answer
   * on a later step of the same turn. Off by default; only active with `autoInject: "recall"`.
   */
  backgroundRecall: boolean;
  /**
   * How long one step may wait for retrieval, in milliseconds.
   *
   * The same budget the runtime holds pages+recall to. A populated bank can take tens of seconds to
   * answer, so this is the knob that decides whether a slow bank returns memory or an empty block —
   * and, like the two above, a page that does not carry it would replace the file's value.
   */
  injectTimeoutMs: number;
  /**
   * Automatic recall: which fact classes `recallOptions.types` selects.
   *
   * Stored as the one closed combo value the Select offers; projected onto `recallOptions.types` as
   * an array. `null` (every class) is a legitimate FILE override the page does not offer, and a
   * report of it reads as "all" rather than being rewritten by merely opening the page.
   */
  autoRecallTypes: RecallTypeCombo;
  /** Automatic recall depth — `recallOptions.budget`. */
  autoRecallBudget: RecallBudget;
  /**
   * Automatic recall cap in fact-text tokens — `recallOptions.max_tokens`.
   *
   * `0` means "send no max_tokens" (the server's own default). The runtime's default is 2000.
   */
  autoRecallMaxTokens: number;
  /**
   * The rest of the file's `recallOptions`, as JSON, written by the page at adoption.
   *
   * `recallOptions` is a raw passthrough object: keys this page does not render (`include`,
   * future parameters) must survive a save instead of being replaced by the three knobs above.
   * Host/page-written, not a preference — the same pattern as `modelChoices`.
   */
  recallOptionsBase: string;
  /**
   * Marks that THIS page owns automatic recall selection.
   *
   * A document written by a build before these fields carries schema defaults, and projecting those
   * would silently reset a hand-configured `recallOptions`. The marker is written at adoption (with
   * the values in force at that moment), so an upgrade cannot change behavior on its own.
   */
  recallPolicyOwned: boolean;
  /** Explicit `hindsight_recall_facts` depth — the runtime's `recallToolBudget`. */
  recallToolBudget: RecallBudget;
  /** Explicit cap in tokens — the runtime's `recallToolMaxTokens`. `0` = send none. */
  recallToolMaxTokens: number;
  /**
   * The SYNCHRONOUS channel's depth. Absent (never saved by this page) keeps `autoRecallBudget`.
   *
   * The three depths are independent by construction: each is its own settings key and its own raw
   * config key, so no page interaction can move two at once.
   */
  syncRecallDepth: RecallChannelDepth;
  /** Synchronous channel cap in tokens; `0` = send no `max_tokens` (the server default applies). */
  syncRecallMaxTokens: number;
  /** The background PROMPT channel's depth (the same user prompt, asked without holding the step). */
  backgroundPromptDepth: RecallChannelDepth;
  /** Background prompt cap in tokens; `0` = send no `max_tokens`. */
  backgroundPromptMaxTokens: number;
  /** The background ASSISTANT channel's depth (committed intermediate tool-call text). */
  backgroundAssistantDepth: RecallChannelDepth;
  /** Background assistant cap in tokens; `0` = send no `max_tokens`. */
  backgroundAssistantMaxTokens: number;
  retainSessions: boolean;
  compactionAware: boolean;
  rehydrateMode: RehydrateMode;
  codeFactEnabled: boolean;
  autoSeed: boolean;
  optInOnly: boolean;
  logLevel: LogLevel;
}

/**
 * The defaults, which are ALSO the values written into the profile by a fresh install.
 *
 * `serverMode: "daemon"` is the one deliberate departure from the shared config file's default:
 * this plugin is meant to be installed and used without an account, so it starts by talking to the
 * local Hindsight daemon (which needs `uv`/`uvx` on PATH) rather than to Hindsight Cloud, which
 * cannot answer a single request without a token.
 */
export const DEFAULT_SETTINGS: DshSettings = {
  recallMode: "legacy", contextualWindow: 12, contextualQueryChars: 2000,
  contextualBudget: "low", contextualSources: "user_text+assistant_text+tool_title",
  adopted: false,
  ownedFields: "",
  enabled: true,
  serverMode: "daemon",
  apiUrl: "",
  apiToken: "",
  apiPort: 9077,
  uvDir: "",
  llmChoice: "",
  modelChoices: "",
  bankId: "",
  bankIdTemplate: "coding-agent::{gitProject}",
  setupRequest: "",
  setupStatus: "",
  autoInject: "reflect",
  autoInjectEveryTurn: false,
  backgroundRecall: false,
  injectTimeoutMs: 7000,
  autoRecallTypes: DEFAULT_AUTO_RECALL.types,
  autoRecallBudget: DEFAULT_AUTO_RECALL.budget,
  autoRecallMaxTokens: DEFAULT_AUTO_RECALL.maxTokens,
  recallOptionsBase: "",
  recallPolicyOwned: false,
  recallToolBudget: "mid",
  recallToolMaxTokens: 0,
  // The channel defaults ARE 0.3.1: the synchronous recall low with the automatic 2000-token cap,
  // and both background transports off (they were opt-in booleans). A document that never carries
  // these keys projects none of them; these values describe what "inherit" means in the page.
  syncRecallDepth: "low",
  syncRecallMaxTokens: DEFAULT_AUTO_RECALL.maxTokens,
  backgroundPromptDepth: "off",
  backgroundPromptMaxTokens: DEFAULT_AUTO_RECALL.maxTokens,
  backgroundAssistantDepth: "off",
  backgroundAssistantMaxTokens: DEFAULT_AUTO_RECALL.maxTokens,
  retainSessions: true,
  compactionAware: true,
  rehydrateMode: "handle",
  codeFactEnabled: false,
  autoSeed: true,
  optInOnly: false,
  logLevel: "info",
};

/** Hard bounds next to the schema, so the page can refuse a value before it is written. */
export const FIELD_LIMITS = {
  /** A listening port: an integer in the TCP range. */
  apiPort: { min: 1, max: 65_535, integer: true },
  /** The schema's own floor (`settings.ts`): below it every retrieval would time out. */
  injectTimeoutMs: { min: 500, max: Number.MAX_SAFE_INTEGER, integer: false },
} as const;

/** Fields the page reads and writes as free text. */
export const TEXT_FIELDS = ["apiUrl", "uvDir", "bankId", "bankIdTemplate"] as const;
/** Fields the page reads and writes as numbers. */
export const NUMBER_FIELDS = [
  "contextualWindow", "contextualQueryChars",
  "apiPort",
  "injectTimeoutMs",
  "autoRecallMaxTokens",
  "recallToolMaxTokens",
  "syncRecallMaxTokens",
  "backgroundPromptMaxTokens",
  "backgroundAssistantMaxTokens",
] as const;
/** Fields written through a select control, with the members they offer. */
export const SELECT_FIELDS = {
  recallMode: RECALL_MODES, contextualBudget: RECALL_BUDGETS, contextualSources: CONTEXTUAL_SOURCES,
  serverMode: SERVER_MODES,
  autoInject: AUTO_INJECT_MODES,
  rehydrateMode: REHYDRATE_MODES,
  logLevel: LOG_LEVELS,
  autoRecallTypes: RECALL_TYPE_COMBOS,
  autoRecallBudget: RECALL_BUDGETS,
  recallToolBudget: RECALL_BUDGETS,
  syncRecallDepth: RECALL_CHANNEL_DEPTHS,
  backgroundPromptDepth: RECALL_CHANNEL_DEPTHS,
  backgroundAssistantDepth: RECALL_CHANNEL_DEPTHS,
} as const;
/** Fields written through a switch. */
export const SWITCH_FIELDS = [
  "enabled",
  "autoInjectEveryTurn",
  "backgroundRecall",
  "retainSessions",
  "compactionAware",
  "codeFactEnabled",
  "autoSeed",
  "optInOnly",
] as const;
/** The Hindsight bearer token, written through a secret control. */
export const SECRET_FIELD = "apiToken";

/**
 * The six recall-channel keys, as one list.
 *
 * Shared because three places must agree that these are the keys an `adopted` legacy document may
 * NOT claim: the host projection, the page's "who supplies this" check, and the controller that
 * writes the manifest. A channel key is the page's only when the manifest names it.
 */
export const RECALL_CHANNEL_FIELDS = [
  "syncRecallDepth",
  "syncRecallMaxTokens",
  "backgroundPromptDepth",
  "backgroundPromptMaxTokens",
  "backgroundAssistantDepth",
  "backgroundAssistantMaxTokens",
] as const;

/** Serialize one offered model the way llmChoice spells it. */
export function llmChoiceKey(choice: { route: string; model?: string }): string {
  return `${choice.route}::${choice.model ?? ""}`;
}

/**
 * The provenance label a resolved model carries when it came from the page's own pick.
 *
 * Shared because two halves read it: the host builds the label when it resolves a choice, and the
 * page parses it back out of the last status to tell whether the RUNNING service is still on the
 * model this page is showing.
 */
export const CHOICE_SOURCE_PREFIX = "choice: ";

/** The `route::model` a status's `source` says was applied, or undefined when the model came from
 *  somewhere else (dsh's current model, an explicit environment). */
export function appliedChoice(source: string | undefined): string | undefined {
  const raw = source?.trim();
  if (!raw?.startsWith(CHOICE_SOURCE_PREFIX)) return undefined;
  const value = raw.slice(CHOICE_SOURCE_PREFIX.length).trim();
  return value === "" ? undefined : value;
}

/** Parse an llmChoice value; undefined for blank or malformed values. */
export function parseLlmChoice(value: string | undefined): { route: string; model?: string } | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const split = raw.indexOf("::");
  if (split <= 0) return undefined;
  const route = raw.slice(0, split);
  const model = raw.slice(split + 2);
  return { route, ...(model ? { model } : {}) };
}

/**
 * The setting keys the runtime's overrides layer can carry (see `toRuntimeConfig`).
 *
 * Exactly the fields where "the page supplies this" changes what a session uses. Deliberately not
 * here: `adopted`/`ownedFields` (markers, not values), `uvDir`/`llmChoice`/`modelChoices` (read by
 * the host half, not forwarded to the memory runtime), and `setupRequest`/`setupStatus` (a request
 * and its answer). `bankId`, `apiUrl` and `apiToken` ARE here: a non-blank value the user saved has
 * to reach the runtime, so it is owned like any other — a blank one is omitted by the projection
 * rather than written as "".
 */
export const RUNTIME_KEYS = [
  "recallMode", "contextualWindow", "contextualQueryChars", "contextualBudget", "contextualSources",
  "enabled",
  "serverMode",
  "apiUrl",
  "apiToken",
  "apiPort",
  "bankId",
  "bankIdTemplate",
  "autoInject",
  "autoInjectEveryTurn",
  "backgroundRecall",
  "injectTimeoutMs",
  "autoRecallTypes",
  "autoRecallBudget",
  "autoRecallMaxTokens",
  "recallToolBudget",
  "recallToolMaxTokens",
  "syncRecallDepth",
  "syncRecallMaxTokens",
  "backgroundPromptDepth",
  "backgroundPromptMaxTokens",
  "backgroundAssistantDepth",
  "backgroundAssistantMaxTokens",
  "retainSessions",
  "compactionAware",
  "rehydrateMode",
  "codeFactEnabled",
  "autoSeed",
  "optInOnly",
  "logLevel",
] as const;
export type RuntimeKey = (typeof RUNTIME_KEYS)[number];

/** Whether a settings key is one the runtime layer can carry. */
export function isRuntimeKey(key: string): key is RuntimeKey {
  return (RUNTIME_KEYS as readonly string[]).includes(key);
}

/**
 * Read an `ownedFields` manifest; anything unparsable is "the page supplies nothing".
 *
 * Entries are filtered to {@link RUNTIME_KEYS}: a manifest is a consent list, and a name the
 * projection cannot carry is not consent to anything. Tolerant on purpose — the value crosses a
 * settings document an older build or a hand edit may have shaped.
 */
export function parseOwnedFields(raw: unknown): Set<RuntimeKey> {
  if (typeof raw !== "string" || raw.trim() === "") return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((key): key is RuntimeKey => typeof key === "string" && isRuntimeKey(key)));
  } catch {
    return new Set();
  }
}

/**
 * Serialize a manifest: sorted, deduplicated, runtime keys only; `""` for "nothing".
 *
 * Sorted so two pages that saved the same fields produce the same bytes, and empty as `""` so a
 * page that supplies nothing carries the schema's own default rather than `"[]"`.
 */
export function serializeOwnedFields(keys: Iterable<string>): string {
  const kept = [...new Set(keys)].filter(isRuntimeKey).sort();
  return kept.length === 0 ? "" : JSON.stringify(kept);
}
