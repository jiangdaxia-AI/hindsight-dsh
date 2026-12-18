import { ATTENTION_DEFAULTS, ATTENTION_KEYS, type AttentionSettings } from "../vendor/coding-agents/src/core/session-attention-config";
import type { ToolDefaults } from "../vendor/coding-agents/src/core/tool-defaults";
import type { HindsightToolId } from "./tool-settings";
import { AUTORECALL_DEFAULTS, AUTORECALL_KEYS, AUTORECALL_NUMBERS, AUTORECALL_SWITCHES, AUTORECALL_TRIGGERS, AUTORECALL_DEPTHS, type AutorecallSettings } from "./autorecall-fields";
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
export const AUTO_INJECT_MODES = ["reflect", "pages", "none"] as const;
export type AutoInjectMode = (typeof AUTO_INJECT_MODES)[number];

/** How detail removed by a context compaction is offered back. */
export const REHYDRATE_MODES = ["off", "handle", "auto"] as const;
export type RehydrateMode = (typeof REHYDRATE_MODES)[number];

/** Plugin log verbosity. */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** Depth of a recall search. Both the automatic and the explicit policy use this enum. */
export const RECALL_BUDGETS = ["low", "mid", "high"] as const;
export type RecallBudget = (typeof RECALL_BUDGETS)[number];

/** Engineering ceiling on the explicit cap — mirrors `MAX_RECALL_TOOL_TOKENS` in the runtime. */
export const MAX_RECALL_TOOL_TOKENS = 1_000_000;
/** Every value the settings page can write, as the page and the host schema both see it. */
export interface DshSettings extends AutorecallSettings, AttentionSettings {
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
  /** Individual advertised tools to omit; empty keeps every existing tool enabled. */
  disabledTools: HindsightToolId[];
  /** Optional per-tool preferences; absent arguments only, never required content. */
  toolDefaults: ToolDefaults;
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
   * How long one step may wait for retrieval, in milliseconds.
   *
   * The same budget the runtime holds pages+recall to. A populated bank can take tens of seconds to
   * answer, so this is the knob that decides whether a slow bank returns memory or an empty block —
   * and, like the two above, a page that does not carry it would replace the file's value.
   */
  injectTimeoutMs: number;
  /** Explicit `hindsight_recall_facts` depth — the runtime's `recallToolBudget`. */
  recallToolBudget: RecallBudget;
  /** Explicit cap in tokens — the runtime's `recallToolMaxTokens`. `0` = send none. */
  recallToolMaxTokens: number;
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
  ...AUTORECALL_DEFAULTS,
  ...ATTENTION_DEFAULTS,
  adopted: false,
  ownedFields: "",
  enabled: true,
  disabledTools: [],
  toolDefaults: {},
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
  injectTimeoutMs: 7000,
  recallToolBudget: "mid",
  recallToolMaxTokens: 0,
  // The channel defaults ARE 0.3.1: the synchronous recall low with the automatic 2000-token cap,
  // and both background transports off (they were opt-in booleans). A document that never carries
  // these keys projects none of them; these values describe what "inherit" means in the page.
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
export const TEXT_FIELDS = ["contextualAttentionEndpoint", "contextualAttentionModel", "apiUrl", "uvDir", "bankId", "bankIdTemplate"] as const;
/** Fields the page reads and writes as numbers. */
export const NUMBER_FIELDS = [
  "contextualAttentionMaxEntries",
  "contextualAttentionFocusEntries",
  "contextualAttentionSelectedEntries",
  "contextualAttentionTimeoutMs",
  ...AUTORECALL_NUMBERS,
  "apiPort",
  "injectTimeoutMs",
  "recallToolMaxTokens",
] as const;
/** Fields written through a select control, with the members they offer. */
export const SELECT_FIELDS = {
  ...Object.fromEntries(Object.keys(AUTORECALL_TRIGGERS).map(key => [key, AUTORECALL_DEPTHS])) as Record<keyof typeof AUTORECALL_TRIGGERS, typeof AUTORECALL_DEPTHS>,
  serverMode: SERVER_MODES,
  autoInject: AUTO_INJECT_MODES,
  rehydrateMode: REHYDRATE_MODES,
  logLevel: LOG_LEVELS,
  recallToolBudget: RECALL_BUDGETS,
} as const;
/** Fields written through a switch. */
export const SWITCH_FIELDS = [
  "contextualAttentionEnabled",
  ...AUTORECALL_SWITCHES,
  "enabled",
  "autoInjectEveryTurn",
  "retainSessions",
  "compactionAware",
  "codeFactEnabled",
  "autoSeed",
  "optInOnly",
] as const;
/** The Hindsight bearer token, written through a secret control. */
export const SECRET_FIELD = "apiToken";
/** Embedding credential, staged and redacted through the same secret-field mechanism. */
export const ATTENTION_SECRET_FIELD = "contextualAttentionApiKey";
export const SECRET_FIELDS = [SECRET_FIELD, ATTENTION_SECRET_FIELD] as const;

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
  ...ATTENTION_KEYS,
  ...AUTORECALL_KEYS,
  "enabled",
  "disabledTools",
  "toolDefaults",
  "serverMode",
  "apiUrl",
  "apiToken",
  "apiPort",
  "bankId",
  "bankIdTemplate",
  "autoInject",
  "autoInjectEveryTurn",
  "injectTimeoutMs",
  "recallToolBudget",
  "recallToolMaxTokens",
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
