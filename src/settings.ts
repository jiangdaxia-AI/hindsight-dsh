import { ATTENTION_DEFAULTS, ATTENTION_KEYS, ATTENTION_LIMITS, attentionSettingsOf } from "../vendor/coding-agents/src/core/session-attention-config";
import { TOOL_DEFAULT_FIELDS, normalizeToolDefaults, type ToolDefaultField } from "./tool-settings";
import { HINDSIGHT_TOOL_IDS, normalizeDisabledTools } from "./tool-settings";
import { AUTORECALL_DEFAULTS, AUTORECALL_KEYS, AUTORECALL_NUMBERS, AUTORECALL_SWITCHES, AUTORECALL_TRIGGERS, AUTORECALL_DEPTHS, autorecallOf } from "./autorecall-fields";
/**
 * The host half's configuration surface: one Schemastery schema, and the projection of its values
 * onto the shared memory runtime's own config shape.
 *
 * WHY THIS EXISTS. The packaged plugin configures itself from `~/.hindsight/coding-agent.json`, the
 * file every other Hindsight harness shares. A plugin the user installs inside dsh should not require
 * them to find and hand-edit that file, so this package declares a Config schema instead: the Loader
 * validates it, the Settings service exposes its `.volatile()` fields, and the browser half renders
 * them. `loadConfig`'s `overrides` layer then makes the saved values authoritative for exactly the
 * fields the page names, with the file still supplying everything it does not.
 *
 * EVERY field is `.volatile()`. That is what makes a settings write land in the running fiber's
 * config references instead of remounting the plugin — a remount would tear down live sessions'
 * memory cores, and `host.ts` turns the volatile update into a cache drop instead, which is the
 * cheap, correct reaction to "the endpoint moved".
 */
import z from "@deepseek-ai/schemastery";
import type { RawConfig } from "../vendor/coding-agents/src/core/config";
import {
  AUTO_INJECT_MODES,
  DEFAULT_SETTINGS,
  type DshSettings,
  FIELD_LIMITS,
  LOG_LEVELS,
  MAX_RECALL_TOOL_TOKENS,
  parseOwnedFields,
  RECALL_BUDGETS,
  REHYDRATE_MODES,
  type RuntimeKey,
  SERVER_MODES,
} from "./fields";

/** `z.union([z.const(a), z.const(b), ...])` — Schemastery's spelling of a closed string enum. */
function enumOf<T extends string>(members: readonly T[]) {
  return z.union(members.map((member) => z.const(member)));
}

/** Native JSON-safe schema: no callback transforms survive the Settings wire. */
function toolDefaultField(field: ToolDefaultField): any {
  if (field.type === "boolean") return z.boolean();
  if (field.type === "enum") return enumOf(field.values!);
  if (field.type === "enum-array") return z.array(enumOf(field.values!)).min(field.min!).max(field.max!).default(undefined as never);
  // Schemastery step is relative to min; all these integer floors are integers.
  return z.number().step(1).min(field.min!).max(field.max!);
}
export const ToolDefaultsSchema = z.object(Object.fromEntries(
  Object.entries(TOOL_DEFAULT_FIELDS).map(([tool, fields]) => [tool,
    z.object(Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, toolDefaultField(field)]))).default(undefined as never),
  ]),
));

const Config = z.object({
  contextualAttentionEnabled: z.boolean().default(false).volatile(),
  contextualAttentionEndpoint: z.string().default(ATTENTION_DEFAULTS.contextualAttentionEndpoint).volatile(),
  contextualAttentionModel: z.string().default(ATTENTION_DEFAULTS.contextualAttentionModel).volatile(),
  contextualAttentionApiKey: z.string().role("secret").default("").volatile(),
  ...Object.fromEntries(Object.entries(ATTENTION_LIMITS).map(([key, bounds]) => [key,
    z.number().step(1).min(bounds.min).max(bounds.max).default(ATTENTION_DEFAULTS[key as keyof typeof ATTENTION_LIMITS]).volatile()])),
  ...Object.fromEntries(AUTORECALL_SWITCHES.map(key => [key, z.boolean().default(AUTORECALL_DEFAULTS[key]).volatile()])),
  ...Object.fromEntries(Object.keys(AUTORECALL_TRIGGERS).map(key => [key, enumOf(AUTORECALL_DEPTHS).default("off").volatile()])),
  // Settings schemas cross JSON to the browser: transform callbacks serialize as strings and
  // cannot be rehydrated there. autorecallOf validates finiteness at the runtime boundary.
  contextualMinRerankerScore: z.number().min(0).max(1).default(0).volatile(),
  contextualMinFinalScore: z.number().min(0).default(0).volatile(),
  contextualWindow: z.number().step(1).min(1).max(1000).default(12).volatile(),
  contextualQueryChars: z.number().step(1).min(18).max(100000).default(2000).volatile(),
  contextualRenewalPercent: z.number().min(1).max(100).default(100).volatile(),
  contextualNewEntries: z.number().step(1).min(1).max(1000).default(3).volatile(),
  adopted: z
    .boolean()
    .default(DEFAULT_SETTINGS.adopted)
    .volatile()
    .description(
      "Written by builds that saved the whole page at once. A document that carries it true is read as a layer over every field it holds; the page no longer sets it."
    ),
  ownedFields: z
    .string()
    .default(DEFAULT_SETTINGS.ownedFields)
    .volatile()
    .description(
      "The setting keys this page has saved, as JSON. The page is authoritative for exactly these fields; every other field stays the shared config file's. Written by the page, not a user preference."
    ),
  toolDefaults: ToolDefaultsSchema.default({}).volatile()
    .description("Optional safe defaults per tool. Explicit call arguments win. Empty inherits runtime behavior."),
  disabledTools: z.array(enumOf(HINDSIGHT_TOOL_IDS)).default([]).volatile()
    .description("Individual Hindsight tool ids to hide from the agent. Empty enables every tool; this does not run tools or change automatic recall."),
  enabled: z
    .boolean()
    .default(DEFAULT_SETTINGS.enabled)
    .volatile()
    .description(
      "Memory on or off for this dsh process. Off leaves every session unmemoried and registers no hindsight_* tools."
    ),
  serverMode: enumOf(SERVER_MODES)
    .default(DEFAULT_SETTINGS.serverMode)
    .volatile()
    .description(
      "daemon: a local Hindsight this plugin starts on demand (needs uv/uvx on PATH). self-hosted: a server you run — set the URL. cloud: Hindsight Cloud — set a token."
    ),
  apiUrl: z
    .string()
    .default(DEFAULT_SETTINGS.apiUrl)
    .volatile()
    .description("Hindsight API base URL. Ignored in daemon mode. Empty uses the mode's default."),
  apiToken: z
    .string()
    .role("secret")
    .default(DEFAULT_SETTINGS.apiToken)
    .volatile()
    .description("Bearer token, when the server wants one. Stored in this profile's config, and never sent back to a browser."),
  apiPort: z
    .number()
    .step(1)
    .min(FIELD_LIMITS.apiPort.min)
    // The page refuses a hand-typed port above this before it is written (FIELD_LIMITS is documented
    // as the schema's own bounds). Without the same maximum here, the only validation a hand-edited
    // profile passes accepted 70001 and resolved an endpoint `fetch` cannot even parse.
    .max(FIELD_LIMITS.apiPort.max)
    .default(DEFAULT_SETTINGS.apiPort)
    .volatile()
    .description("Daemon mode: the port the local daemon listens on (9077 by default; a healthy server there is adopted)."),
  uvDir: z
    .string()
    .default(DEFAULT_SETTINGS.uvDir)
    .volatile()
    .description(
      "Directory holding uv/uvx, when they are not on dsh's PATH. Blank searches the standard install locations (~/.local/bin, ~/.cargo/bin)."
    ),
  llmChoice: z
    .string()
    .default(DEFAULT_SETTINGS.llmChoice)
    .volatile()
    .description(
      'Daemon mode: which of dsh\'s configured models the local server extracts facts with, as "<route>::<model>". Blank follows whatever dsh itself is using.'
    ),
  modelChoices: z
    .string()
    .default(DEFAULT_SETTINGS.modelChoices)
    .volatile()
    .description(
      "The models dsh currently offers, as JSON. Written by this plugin's host half, read by its page. Not a user preference."
    ),
  bankId: z
    .string()
    .default(DEFAULT_SETTINGS.bankId)
    .volatile()
    .description("One shared bank for every repository. Empty = one bank per repository, derived from the session's workspace."),
  bankIdTemplate: z
    .string()
    .default(DEFAULT_SETTINGS.bankIdTemplate)
    .volatile()
    .description(
      "Per-repository bank name format. Placeholders: {gitProject} {project} {harness} {channel} {user}."
    ),
  setupRequest: z
    .string()
    .default(DEFAULT_SETTINGS.setupRequest)
    .volatile()
    .description(
      "Set by the settings page's one-click setup to ask this plugin to prepare the local service. Not a user preference; cleared once the request is accepted."
    ),
  setupStatus: z
    .string()
    .default(DEFAULT_SETTINGS.setupStatus)
    .volatile()
    .description(
      "The one-click setup's last result, as JSON: phase, steps, the service it started, and the reason it failed. Written by this plugin, read by its page."
    ),
  autoInject: enumOf(AUTO_INJECT_MODES)
    .default(DEFAULT_SETTINGS.autoInject)
    .volatile()
    .description("What the first prompt of a session receives: a reflect synthesis, knowledge pages, raw recall, or nothing."),
  autoInjectEveryTurn: z
    .boolean()
    .default(DEFAULT_SETTINGS.autoInjectEveryTurn)
    .volatile()
    .description(
      "Repeat the chosen retrieval source on every message instead of only a session's first prompt. Retrieval only — no model call, nothing cached. Ignored when the source is a synthesis."
    ),
  injectTimeoutMs: z
    .number()
    // No `.step()`: Schemastery validates a multiple of the step OFFSET BY `min`, so a 1000 step
    // with a 500 floor rejected the 7000 default itself. A budget is any positive number of ms.
    .min(500)
    .default(DEFAULT_SETTINGS.injectTimeoutMs)
    .volatile()
    .description(
      "How long one step waits for memory, in milliseconds. Raise it when a large bank answers slower than the default and the block would otherwise arrive empty."
    ),
  recallToolBudget: enumOf(RECALL_BUDGETS)
    .default(DEFAULT_SETTINGS.recallToolBudget)
    .volatile()
    .description(
      "Depth of an explicit hindsight_recall_facts call (mid by default). Independent of automatic recall: a deliberate search may go deeper than a hook can afford."
    ),
  recallToolMaxTokens: z
    .number()
    .step(1)
    .min(0)
    .max(MAX_RECALL_TOOL_TOKENS)
    .default(DEFAULT_SETTINGS.recallToolMaxTokens)
    .volatile()
    .description(
      "Cap on the fact text an explicit recall returns (0 = no max_tokens sent, the server default). Per-call arguments still win."
    ),
  retainSessions: z
    .boolean()
    .default(DEFAULT_SETTINGS.retainSessions)
    .volatile()
    .description("Write each completed exchange back into the bank. Off keeps recall, seeding and the tools working."),
  compactionAware: z
    .boolean()
    .default(DEFAULT_SETTINGS.compactionAware)
    .volatile()
    .description("Watch context compaction and keep what it removed recoverable, in this session and in the bank."),
  rehydrateMode: enumOf(REHYDRATE_MODES)
    .default(DEFAULT_SETTINGS.rehydrateMode)
    .volatile()
    .description("How removed detail is offered back: nothing, a short pointer naming the span, or the recovered text itself."),
  codeFactEnabled: z
    .boolean()
    .default(DEFAULT_SETTINGS.codeFactEnabled)
    .volatile()
    .description("Retain one code-grounded fact per turn that changed files, read from the working tree rather than the conversation."),
  autoSeed: z
    .boolean()
    .default(DEFAULT_SETTINGS.autoSeed)
    .volatile()
    .description("Seed a cold repository's bank from its git history when a session starts."),
  optInOnly: z
    .boolean()
    .default(DEFAULT_SETTINGS.optInOnly)
    .volatile()
    .description("Remember only repositories this plugin's config file opted in. Unknown directories stay inert."),
  logLevel: enumOf(LOG_LEVELS)
    .default(DEFAULT_SETTINGS.logLevel)
    .volatile()
    .description("Plugin log verbosity."),
});

export { Config };

/**
 * Project the page's values onto the shared runtime's config.
 *
 * GATED PER FIELD, by `ownedFields`. The overrides layer outranks the shared config file, and a
 * volatile field reads as its DEFAULT until the user saves — indistinguishable, from here, from a
 * deliberate choice of that same default. So the page names the fields it supplies in a manifest,
 * and only those are projected: a user who configured `~/.hindsight/coding-agent.json` by hand and
 * saved one switch on this page keeps the file's values for every field they did not touch, both
 * now and after a later edit of the file.
 *
 * Two ways a key counts as the page's:
 *   - it is named in `ownedFields` (the per-field save, written by this build's page);
 *   - `adopted` is true — a document an OLDER build saved as a whole page. That is read as a layer
 *     over every key it carries, which is exactly what the old gate did, so existing profiles keep
 *     working.
 * Nothing else is projected, so an untouched field's schema default never outranks the file.
 *
 * Within the page's layer, only a field the settings object actually carries is projected, and a
 * text field left empty is omitted rather than sent as `""`, because `mergeRaw` overwrites with
 * whatever the layer holds: writing an empty `apiUrl` would erase a URL from the user's own
 * config file, and writing an empty `bankId` would have to mean "dynamic" twice over.
 *
 * @param settings - the host's resolved Config, as the Loader validated it.
 * @returns the layer `loadConfig` applies above the file and the environment.
 */
export function toRuntimeConfig(settings: Partial<DshSettings> | undefined): RawConfig {
  // Deliberately NOT merged with DEFAULT_SETTINGS. This layer OVERWRITES the key it carries
  // (`mergeRaw`), so a default filled in here is indistinguishable from a value the user chose —
  // and every default this page has describes a local daemon, which is exactly what a page opened
  // but never saved must not impose on a hand-configured shared server. A key the settings object
  // does not carry therefore stays the file's (or the environment's).
  const value: Partial<DshSettings> = settings ?? {};
  const raw: RawConfig = {};
  const adopted = value.adopted === true;
  const owned = parseOwnedFields(value.ownedFields);
  /** Whether this document supplies `key` — the whole page for a legacy adopt, else the manifest. */
  const supplies = (key: RuntimeKey): boolean => adopted || owned.has(key);
  // Only explicitly owned keys enter validation/projection: untouched defaults cannot replace file values.
  const attentionLayer = Object.fromEntries(ATTENTION_KEYS.filter(key => owned.has(key) && value[key] !== undefined).map(key => [key, value[key]]));
  // This is a partial ownership layer; cross-field constraints are checked after
  // merging file/env/page values in resolveConfig, not against unrelated defaults.
  const attention = attentionSettingsOf(attentionLayer, false);
  for (const key of ATTENTION_KEYS) if (Object.hasOwn(attentionLayer, key)) (raw as Record<string, unknown>)[key] = attention[key];
  const contextual = autorecallOf(value);
  for (const key of AUTORECALL_KEYS) if (owned.has(key) && value[key] !== undefined) (raw as Record<string, unknown>)[key] = contextual[key];
  // Presence, not truthiness: `false` and `0` are real choices, and `enabled: false` has to be able
  // to turn memory off.
  // New fields are never implicitly owned by legacy whole-page adoption.
  if (owned.has("toolDefaults") && value.toolDefaults !== undefined) raw.toolDefaults = normalizeToolDefaults(value.toolDefaults);
  if (owned.has("disabledTools") && value.disabledTools !== undefined) raw.disabledTools = normalizeDisabledTools(value.disabledTools);
  if (supplies("enabled") && value.enabled !== undefined) raw.disabled = value.enabled === false;
  if (supplies("serverMode") && value.serverMode !== undefined) raw.serverMode = value.serverMode;
  if (supplies("apiPort") && value.apiPort !== undefined) raw.apiPort = value.apiPort;
  if (supplies("bankIdTemplate") && value.bankIdTemplate !== undefined) raw.bankIdTemplate = value.bankIdTemplate;
  if (supplies("autoInject") && value.autoInject !== undefined) raw.autoInject = value.autoInject;
  if (supplies("autoInjectEveryTurn") && value.autoInjectEveryTurn !== undefined) {
    raw.autoInjectEveryTurn = value.autoInjectEveryTurn === true;
  }
  // A nonsense deadline is not a choice to forward: a zero/negative/NaN budget would time every
  // retrieval out, so it is omitted and the file's (or the runtime's) value stays in force.
  if (
    supplies("injectTimeoutMs") &&
    typeof value.injectTimeoutMs === "number" &&
    Number.isFinite(value.injectTimeoutMs) &&
    value.injectTimeoutMs > 0
  ) {
    raw.injectTimeoutMs = value.injectTimeoutMs;
  }
  if (supplies("retainSessions") && value.retainSessions !== undefined) raw.retainSessions = value.retainSessions;
  if (supplies("compactionAware") && value.compactionAware !== undefined) raw.compactionAware = value.compactionAware;
  if (supplies("rehydrateMode") && value.rehydrateMode !== undefined) raw.rehydrateMode = value.rehydrateMode;
  if (supplies("codeFactEnabled") && value.codeFactEnabled !== undefined) raw.codeFactEnabled = value.codeFactEnabled;
  if (supplies("autoSeed") && value.autoSeed !== undefined) raw.autoSeed = value.autoSeed;
  if (supplies("optInOnly") && value.optInOnly !== undefined) raw.optInOnly = value.optInOnly;
  if (supplies("logLevel") && value.logLevel !== undefined) raw.logLevel = value.logLevel;
  const url = supplies("apiUrl") ? value.apiUrl?.trim() : "";
  if (url) raw.apiUrl = url;
  const token = supplies("apiToken") ? value.apiToken?.trim() : "";
  if (token) raw.apiToken = token;
  const bank = supplies("bankId") ? value.bankId?.trim() : "";
  if (bank) raw.bankId = bank;

  const claimsTool = (key: "recallToolBudget" | "recallToolMaxTokens") => owned.has(key);
  if (claimsTool("recallToolBudget") && value.recallToolBudget !== undefined) {
    raw.recallToolBudget = value.recallToolBudget;
  }
  // A nonsense cap is omitted rather than forwarded, exactly like `injectTimeoutMs`: 0/negative
  // are the page's "not set", and a fraction or an oversized number is not a choice to send.
  if (
    claimsTool("recallToolMaxTokens") &&
    typeof value.recallToolMaxTokens === "number" &&
    Number.isInteger(value.recallToolMaxTokens) &&
    value.recallToolMaxTokens > 0 &&
    value.recallToolMaxTokens <= MAX_RECALL_TOOL_TOKENS
  ) {
    raw.recallToolMaxTokens = value.recallToolMaxTokens;
  }
  return raw;
}
