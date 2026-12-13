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
  parseRecallOptionsBase,
  RECALL_BUDGETS,
  RECALL_CHANNEL_DEPTHS,
  RECALL_TYPE_COMBOS,
  recallTypesOf,
  REHYDRATE_MODES,
  type RuntimeKey,
  SERVER_MODES,
} from "./fields";

/** `z.union([z.const(a), z.const(b), ...])` — Schemastery's spelling of a closed string enum. */
function enumOf<T extends string>(members: readonly T[]) {
  return z.union(members.map((member) => z.const(member)));
}

const Config = z.object({
  recallMode: enumOf(["legacy", "contextual"]).default(DEFAULT_SETTINGS.recallMode).volatile(),
  contextualWindow: z.number().min(1).max(1000).default(DEFAULT_SETTINGS.contextualWindow).volatile(),
  contextualQueryChars: z.number().min(1).max(100000).default(DEFAULT_SETTINGS.contextualQueryChars).volatile(),
  contextualBudget: enumOf(["low", "mid", "high"]).default(DEFAULT_SETTINGS.contextualBudget).volatile(),
  contextualSources: enumOf(["user_text", "assistant_text", "tool_title", "user_text+assistant_text", "user_text+tool_title", "assistant_text+tool_title", "user_text+assistant_text+tool_title"]).default(DEFAULT_SETTINGS.contextualSources).volatile(),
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
  backgroundRecall: z
    .boolean()
    .default(DEFAULT_SETTINGS.backgroundRecall)
    .volatile()
    .description(
      "With raw recall, ask the bank without holding the first step and deliver the answer on a later step of the same turn. A one-step answer may get no memory; nothing carries into the next turn."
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
  autoRecallTypes: enumOf(RECALL_TYPE_COMBOS)
    .default(DEFAULT_SETTINGS.autoRecallTypes)
    .volatile()
    .description(
      "Which fact classes automatic recall asks for: observation (consolidated beliefs), world (objective facts), experience (what was done) — one, a combination, or all three."
    ),
  autoRecallBudget: enumOf(RECALL_BUDGETS)
    .default(DEFAULT_SETTINGS.autoRecallBudget)
    .volatile()
    .description(
      "Automatic recall depth. low is the hook-safe default; raise it on a large bank that returns too little."
    ),
  autoRecallMaxTokens: z
    .number()
    // `.step(1)` over a 0 floor is Schemastery's integer check (a fractional cap is a typo, not a
    // preference). `.int()` does not exist on this schema type.
    .step(1)
    .min(0)
    .max(MAX_RECALL_TOOL_TOKENS)
    .default(DEFAULT_SETTINGS.autoRecallMaxTokens)
    .volatile()
    .description(
      "Cap on the fact text automatic recall injects, in tokens (2000 by default; 0 sends no cap and lets the server decide)."
    ),
  recallOptionsBase: z
    .string()
    .default(DEFAULT_SETTINGS.recallOptionsBase)
    .volatile()
    .description(
      "The rest of the file's recall options, as JSON. Written by this page at adoption so a save keeps keys it does not render. Not a user preference."
    ),
  recallPolicyOwned: z
    .boolean()
    .default(DEFAULT_SETTINGS.recallPolicyOwned)
    .volatile()
    .description(
      "Whether this page owns automatic recall selection. Written at adoption together with the values then in force; until then the file stays authoritative."
    ),
  recallToolBudget: enumOf(RECALL_BUDGETS)
    .default(DEFAULT_SETTINGS.recallToolBudget)
    .volatile()
    .description(
      "Depth of an explicit hindsight_recall_facts call (mid by default). Independent of automatic recall: a deliberate search may go deeper than a hook can afford."
    ),
  syncRecallDepth: enumOf(RECALL_CHANNEL_DEPTHS)
    .default(DEFAULT_SETTINGS.syncRecallDepth)
    .volatile()
    .description(
      "Depth of the synchronous recall before a step's first model call, or off to leave that step to the background channels. Independent of both background depths."
    ),
  syncRecallMaxTokens: z
    .number()
    .step(1)
    .min(0)
    .max(MAX_RECALL_TOOL_TOKENS)
    .default(DEFAULT_SETTINGS.syncRecallMaxTokens)
    .volatile()
    .description("Cap on the synchronous channel's fact text, in tokens (0 sends no cap; the server default applies)."),
  backgroundPromptDepth: enumOf(RECALL_CHANNEL_DEPTHS)
    .default(DEFAULT_SETTINGS.backgroundPromptDepth)
    .volatile()
    .description(
      "Depth of the background prompt channel — the same user prompt asked without holding the step, delivered on a later step of that turn. Independent of the synchronous depth."
    ),
  backgroundPromptMaxTokens: z
    .number()
    .step(1)
    .min(0)
    .max(MAX_RECALL_TOOL_TOKENS)
    .default(DEFAULT_SETTINGS.backgroundPromptMaxTokens)
    .volatile()
    .description("Cap on the background prompt channel's fact text, in tokens (0 sends no cap)."),
  backgroundAssistantDepth: enumOf(RECALL_CHANNEL_DEPTHS)
    .default(DEFAULT_SETTINGS.backgroundAssistantDepth)
    .volatile()
    .description(
      "Depth of the background assistant channel — committed intermediate tool-call text of the same turn, delivered on a later step. Independent of the other two."
    ),
  backgroundAssistantMaxTokens: z
    .number()
    .step(1)
    .min(0)
    .max(MAX_RECALL_TOOL_TOKENS)
    .default(DEFAULT_SETTINGS.backgroundAssistantMaxTokens)
    .volatile()
    .description("Cap on the background assistant channel's fact text, in tokens (0 sends no cap)."),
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
  if (supplies("recallMode") && value.recallMode !== undefined) raw.recallMode = value.recallMode;
  if (supplies("contextualBudget") && value.contextualBudget !== undefined) raw.contextualBudget = value.contextualBudget;
  if (supplies("contextualSources") && value.contextualSources !== undefined) raw.contextualSources = value.contextualSources;
  if (supplies("contextualWindow") && Number.isSafeInteger(value.contextualWindow) && value.contextualWindow! > 0 && value.contextualWindow! <= 1000) raw.contextualWindow = value.contextualWindow;
  if (supplies("contextualQueryChars") && Number.isSafeInteger(value.contextualQueryChars) && value.contextualQueryChars! > 0 && value.contextualQueryChars! <= 100000) raw.contextualQueryChars = value.contextualQueryChars;
  // Presence, not truthiness: `false` and `0` are real choices, and `enabled: false` has to be able
  // to turn memory off.
  if (supplies("enabled") && value.enabled !== undefined) raw.disabled = value.enabled === false;
  if (supplies("serverMode") && value.serverMode !== undefined) raw.serverMode = value.serverMode;
  if (supplies("apiPort") && value.apiPort !== undefined) raw.apiPort = value.apiPort;
  if (supplies("bankIdTemplate") && value.bankIdTemplate !== undefined) raw.bankIdTemplate = value.bankIdTemplate;
  if (supplies("autoInject") && value.autoInject !== undefined) raw.autoInject = value.autoInject;
  if (supplies("autoInjectEveryTurn") && value.autoInjectEveryTurn !== undefined) {
    raw.autoInjectEveryTurn = value.autoInjectEveryTurn === true;
  }
  if (supplies("backgroundRecall") && value.backgroundRecall !== undefined) {
    raw.backgroundRecall = value.backgroundRecall === true;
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

  // ── recall selection ─────────────────────────────────────────────────────────
  // A document written before these fields existed carries their SCHEMA DEFAULTS, so neither
  // `adopted` (a pre-recall whole-page document) nor a manifest-less document may claim them:
  // projecting those defaults would reset a hand-configured `recallOptions` on the first unrelated
  // save. Two things may claim them, and both are explicit:
  //   - `recallPolicyOwned` — a document written by the build that used its own marker;
  //   - this build's per-field manifest naming any of the three rendered keys.
  //
  // The three are ONE claim, because `recallOptions` is a single object on the wire: projecting it
  // sends the whole object, and sending only the key the user touched would drop the file's values
  // for the other two. The controller therefore writes all three (with the values in force at that
  // moment) whenever it claims the group, so the claim alone never changes behaviour.
  const legacyRecallOwned = value.recallPolicyOwned === true;
  const ownsAutoRecall =
    legacyRecallOwned ||
    owned.has("autoRecallTypes") ||
    owned.has("autoRecallBudget") ||
    owned.has("autoRecallMaxTokens");
  // The explicit tool's policy is two independent scalars, claimed one at a time.
  const claimsTool = (key: "recallToolBudget" | "recallToolMaxTokens"): boolean =>
    legacyRecallOwned || owned.has(key);

  // ...and only when the document actually carries an automatic-recall value. Projecting an empty
  // object would REPLACE the file's `recallOptions` with nothing, which is the failure this whole
  // gate exists to prevent. The controller always writes the three when it claims the group, so a
  // manifest claim always satisfies this; a legacy marker written without them does not.
  const carriesAuto =
    value.autoRecallTypes !== undefined ||
    value.autoRecallBudget !== undefined ||
    typeof value.autoRecallMaxTokens === "number";
  if (ownsAutoRecall && carriesAuto) {
    const options: Record<string, unknown> = parseRecallOptionsBase(value.recallOptionsBase);
    delete options.max_tokens;
    // Inside an explicitly owned automatic group, the manifest makes a control authoritative.
    // An adopted document may supply readable siblings only when no opaque passthrough exists;
    // `adopted` alone never opens the group above. The passthrough can carry an array this
    // build's closed combo list cannot spell (a fact class a newer server added), and rewriting it
    // from the control replaced real classes with the list's approximation — the one member inside
    // a rendered key that `recallOptionsBaseOf` did not protect. The controller claims the key only
    // when the user picks a combo, and that save also strips `types` from the passthrough.
    if ((owned.has("autoRecallTypes") || (adopted && !Object.hasOwn(options, "types"))) && value.autoRecallTypes !== undefined) {
      options.types = recallTypesOf(value.autoRecallTypes);
    }
    if ((owned.has("autoRecallBudget") || ((adopted || legacyRecallOwned) && !Object.hasOwn(options, "budget"))) &&
      value.autoRecallBudget !== undefined) {
      options.budget = value.autoRecallBudget;
    }
    // 0 is this page's explicit "send no max_tokens" — the server's own default then applies.
    if (
      typeof value.autoRecallMaxTokens === "number" &&
      Number.isInteger(value.autoRecallMaxTokens) &&
      value.autoRecallMaxTokens > 0
    ) {
      options.max_tokens = value.autoRecallMaxTokens;
    }
    raw.recallOptions = options;
    // ...and the cap of 0 has to be STATED, because it is written as an ABSENT key: a sentinel 0
    // would be a zero-token recall, which the API does not have. Absence alone is not enough —
    // a file that never configured a cap keeps sending the default 2000 — so the page names the
    // omission and the runtime keeps the client from merging its own 2000 back over it. Without
    // this, "0 sends no cap" held only where a channel key happened to rewrite the body.
    if (value.autoRecallMaxTokens === 0) raw.recallOmit = ["max_tokens"];
  }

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
  // ── the three independent channels ───────────────────────────────────────────
  // Each key is its own scalar on the wire (`syncRecallDepth`, …), so the group-claim machinery
  // above is deliberately NOT reused here: naming one channel must never claim or carry another.
  //
  // `adopted` CANNOT claim these. That marker means "a document an OLDER build saved as a whole",
  // and a document written before these keys existed carries their SCHEMA DEFAULTS — the Loader
  // fills every default in, so presence proves nothing. Projecting those defaults would switch a
  // legacy profile into channel mode on an unrelated save: A reset to `low`, B/C off, every cap
  // 2000, and a file that opted into a background channel silently losing it. The per-field
  // manifest is the only honest claim, because it records what THIS build's page wrote.
  //
  // `off` travels as the value it is. `0` on a cap ALSO travels: the runtime reads it as "omit
  // max_tokens", not as "not set", and dropping it would silently restore the legacy cap.
  const channelDepths = [
    ["syncRecallDepth", value.syncRecallDepth],
    ["backgroundPromptDepth", value.backgroundPromptDepth],
    ["backgroundAssistantDepth", value.backgroundAssistantDepth],
  ] as const;
  for (const [key, depth] of channelDepths) {
    if (
      owned.has(key) &&
      typeof depth === "string" &&
      (RECALL_CHANNEL_DEPTHS as readonly string[]).includes(depth)
    ) {
      raw[key] = depth as DshSettings[typeof key];
    }
  }
  const channelCaps = [
    ["syncRecallMaxTokens", value.syncRecallMaxTokens],
    ["backgroundPromptMaxTokens", value.backgroundPromptMaxTokens],
    ["backgroundAssistantMaxTokens", value.backgroundAssistantMaxTokens],
  ] as const;
  for (const [key, cap] of channelCaps) {
    if (
      owned.has(key) &&
      typeof cap === "number" &&
      Number.isInteger(cap) &&
      cap >= 0 &&
      cap <= MAX_RECALL_TOOL_TOKENS
    ) {
      raw[key] = cap;
    }
  }
  return raw;
}
