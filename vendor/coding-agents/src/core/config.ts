/**
 * ONE config file: ~/.hindsight/coding-agent.json.
 *
 * Layering, later wins per field:
 *   1. built-in defaults
 *   2. environment variables (ENV_KEYS below) — a FALLBACK for containers, CI and secret managers
 *   3. the config file's top level
 *   4. its `harnesses.<name>` section for the asking harness
 *
 * There is deliberately NO project-local config: a second, repo-carried file was both a security
 * surface (untrusted repos influencing memory behavior) and a second place to look. Per-repo bank
 * routing is `mapPathToBank`; per-agent differences are `harnesses.<name>`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SEED_LIMIT } from "./seed";
import { isOptedIn, pathSection } from "./bank";
import { log } from "./log";
import { setKeptToolInputs, type KeptToolInput } from "./transcript-util";
import { parseSessionContext, type SessionContextRef } from "./session-context";
import {
  DEFAULT_OBSERVATION_SCOPES,
  DEFAULT_PAGE_SEARCH_LIMIT,
  type ObservationScopes,
} from "./hindsight";
import {
  type CustomPagesConfig,
  DEFAULT_PAGE_TRIGGER_CRON,
  DEFAULT_RETAIN_EXTRACTION_MODE,
  isHashedCron,
  PAGE_NAMES,
  type PagesConfig,
  parseHashedCron,
  PLUGIN_GOVERNED_BANK_FIELDS,
  RETAIN_EXTRACTION_MODES,
  type RetainExtractionMode,
} from "./missions";
import {
  channelRecallOptions,
  legacyRecallPolicyOf,
  resolveRecallChannels,
  RECALL_CHANNEL_CONFIG_KEYS,
  RECALL_CHANNEL_KEYS,
  RECALL_CHANNEL_NAMES,
  type LegacyRecallPolicy,
  type RecallChannelDepth,
  type RecallChannelName,
  type RecallChannelRaw,
  type RecallChannels,
} from "./recall-channels";

/** Default config-file path: ~/.hindsight/coding-agent.json */
export // HINDSIGHT_CONFIG joins the two env exceptions (diag/log files): it points at THE config file,
// for containers and test harnesses where $HOME isn't the right anchor. Still one file.
const CONFIG_PATH =
  process.env.HINDSIGHT_CONFIG || join(homedir(), ".hindsight", "coding-agent.json");

/** Daemon-mode defaults. The port matches the old per-agent Claude Code plugin so a machine that
 *  already ran that daemon keeps using the same one. */
export const DEFAULT_DAEMON_PORT = 9077;
export const DEFAULT_DAEMON_PROFILE = "coding-agent";

/** Incremental git-sync settings (see core/sync.ts). */
/** The config file's shape — every field optional; omitted fields take the documented default. */
export interface RawConfig {
  recallMode?: "legacy" | "contextual";
  contextualWindow?: number;
  contextualQueryChars?: number;
  contextualBudget?: "low" | "mid" | "high";
  contextualSources?: string;
  /** Where memory lives. All three modes speak the same HTTP API; they differ only in who runs it:
   *   "cloud"       — Hindsight Cloud (the default `apiUrl`)
   *   "self-hosted" — a Hindsight server you run; set `apiUrl` to it
   *   "daemon"      — a local `hindsight-embed` daemon this plugin starts on demand, at
   *                   127.0.0.1:{apiPort}. `apiUrl` is ignored in this mode.
   * Omitted, it is inferred: "daemon" is never assumed, so an existing config keeps talking to
   * whatever `apiUrl` it already names. */
  serverMode?: "cloud" | "self-hosted" | "daemon";
  apiUrl?: string; // Hindsight API base URL (default https://api.hindsight.vectorize.io — Cloud; set to http://localhost:8888 for a local server)
  apiToken?: string;
  apiHeaders?: Record<string, string>;
  writeTools?: boolean;
  injectQueryMaxChars?: number;
  autoInjectEveryTurns?: number;
  toolGuideMoments?: string;
  pageScope?: string;
  recallTags?: string[];
  recallTagsMatch?: "all" | "any" | "all_strict" | "any_strict";
  keepToolInputs?: Record<string, KeptToolInput>;
  sessionContext?: string[]; // standing stored page/mental-model references (optional)
  /** Daemon mode: port the local daemon listens on (default 9077).
   *  NOT 8888 — that is the conventional port for a server you run yourself, and a daemon must
   *  never squat on it. A healthy server already on this port is adopted rather than restarted. */
  apiPort?: number;
  /** Daemon mode: seconds of inactivity before the daemon exits. Unset means it never exits on
   *  its own — `hindsight-embed`'s own default, which every other Hindsight integration also
   *  ships. This used to default to 300 here, which made the plugin the only thing on the machine
   *  opting a shared daemon into an auto-exit nobody asked for. There is deliberately no
   *  stop-on-session-end either: one daemon is shared by every agent and repo on the machine, so
   *  ending one session must not cut memory out from under another. */
  daemonIdleTimeout?: number;
  /** Daemon mode: `hindsight-embed` profile name, i.e. which local database is used (default
   *  "coding-agent"). Separate profiles keep unrelated setups from sharing memory. */
  daemonProfile?: string;
  /** Daemon mode: which `hindsight-embed` release to run via uvx (default "latest"). */
  embedVersion?: string;
  /** Daemon mode: local `hindsight-embed` checkout to run instead of a published release (dev). */
  embedPackagePath?: string;
  bankId?: string; // EXPLICIT memory bank id — set = static bank; unset = per-repo dynamic (core/bank.ts)
  dynamicBankId?: boolean; // force dynamic resolution even when bankId is set (default: dynamic iff no bankId)
  bankIdTemplate?: string; // dynamic bank id format (default "coding-agent::{gitProject}" — harness-neutral) —
  //   placeholders: {gitProject} {project} {harness} {channel} {user} (see core/bank.ts)
  mapPathToBank?: Record<string, string>; // absolute path -> bank; longest prefix wins; overrides everything
  resolveWorktrees?: boolean; // {gitProject}: worktrees share the main repo's bank (default true)
  /** Run memory ONLY in projects that were opted in (default false: every project gets memory,
   *  which is what makes the plugin zero-setup). With it on, an unlisted project is inert — no
   *  bank is created, nothing is retained, no seed runs — so unrelated work leaves no trace. */
  optInOnly?: boolean;
  /** Directories opted in, matched as PREFIXES with `~` expanded: approving a directory approves
   *  the repos beneath it, and each still gets its own dynamic bank. A `mapPathToBank` entry counts
   *  as opted in too, since routing a path to a named bank already declares that project. */
  optInPaths?: string[];
  harness?: string; // runtime adapter (default "opencode")
  disabled?: boolean; // hard off-switch — inert plugin, for a no-memory baseline (default false)
  /** Session transcript write-back (default true; set false to opt out). Honored by every
   *  harness: the hook harnesses' Stop write-back and the persistent plugins' per-turn
   *  cadence alike. Gates ONLY the transcript — recall, git ingest, seeding and the memory
   *  tools keep working (that is `disabled`'s job). */
  retainSessions?: boolean;
  /** Context-compaction awareness (default true). dsh replaces spans of the model's SURFACE as the
   *  window fills; this records what it removed and offers it back, so a detail that fell out of
   *  context is recoverable rather than gone. Only dsh emits the `compaction/*` session events this
   *  reads, so it is inert on every other harness. */
  compactionAware?: boolean;
  /** Retain each compacted span into the bank (default true). Turned off, the span is still tracked
   *  and a handle still names it, but only the live session can still produce its text. */
  compactionRetain?: boolean;
  /** Character cap on one retained span document (default 32000). A compaction can shadow a very
   *  large span, and one document must not be allowed to dominate the bank. */
  compactionMaxChars?: number;
  /** How removed detail is offered back (default "handle"). "off" injects nothing; "handle" injects
   *  one short pointer naming the span and how to read it; "auto" additionally injects the recovered
   *  text when a span looks relevant to the current step AND the character budget allows. Whether a
   *  span is TRACKED at all is `compactionAware`, not this setting: turning injection off must not
   *  also throw away what was already captured. */
  rehydrateMode?: "off" | "handle" | "auto";
  /** Character cap on one injected rehydration block (default 4000). */
  rehydrateMaxChars?: number;
  /** Total characters of recovered span text one session may re-inject (default 20000). Past it,
   *  rehydration degrades to a handle: the point is to survive a compaction, not to undo it. */
  rehydrateSessionMaxChars?: number;
  /** How many handle notes one session may receive (default 3). A handle is appended to the durable
   *  history and never removed, so an uncapped handle is itself a way to re-fill the window it is
   *  describing. */
  rehydrateMaxHandles?: number;
  /** Retain a code-grounded fact document per turn that changed files (default false). The
   *  transcript records WHAT was said and which files were touched; this records the CHANGE itself,
   *  read from the working tree, so "what does this code actually do now" is answerable from memory
   *  rather than only from the source. Off by default: it adds an extraction per changed turn, and
   *  it changes what the bank contains, so it is opt-in rather than imposed. */
  codeFactEnabled?: boolean;
  /** Character cap on one code-fact diff (default 24000). A large refactor is truncated rather than
   *  allowed to dominate extraction budget. */
  codeFactMaxChars?: number;
  /** Cap on concurrent retain-related requests the client sends to the API (default 10):
   *  drain()'s per-operation polls and deepen's chat/git retain pools. A single request returning
   *  200 while bursts get 429s means the server is rate-limiting concurrency, not total volume —
   *  lower this rather than raising it. */
  maxParallelRetains?: number;
  /** Automatic session-reflect timeout (default 20000). The default, with the fallback chain after
   *  it, fits the 30s prompt-hook timeout the installer registers on hook harnesses; going higher
   *  there needs that host timeout raised too, or the host kills the hook mid-reflect. */
  reflectTimeoutMs?: number;
  /**
   * How long ONE step waits for that session's automatic synthesis before it injects the cheap
   * retrieval instead and lets the synthesis finish in the background (default 5000).
   *
   * Deliberately a different question from `reflectTimeoutMs`, and the two used to be one knob.
   * `reflectTimeoutMs` says how long the synthesis may take to SUCCEED — on a slow model route that
   * has to be minutes, or no synthesis ever lands. This one says how long the USER is made to wait
   * for it, which is a per-turn cost and has to be seconds. Sharing one value meant that raising it
   * so a slow synthesis could succeed also made every FAILING synthesis cost the user those same
   * minutes: in this repo's own diag trail that was 471s of a 657s total spent waiting, while 95%
   * of the successful syntheses returned in under a second.
   *
   * 0 = never wait: the step gets the retrieval source immediately, and the synthesis is delivered
   * on a later step of the same turn (or a later turn) if it succeeds. Applies to hosts that can
   * deliver later — this plugin, and the persistent-plugin hosts. Hook harnesses exit WITH the turn,
   * so nothing could deliver a late synthesis to them and they keep waiting the whole
   * `reflectTimeoutMs`; see core/synthesis.ts.
   */
  reflectPatienceMs?: number;
  /** Timeout for the agent-invoked `hindsight_reflect` tool (default 330000). Deliberately its own
   *  knob and much larger than `reflectTimeoutMs`: that one bounds an automatic hook that must fit
   *  the host's hook window, whereas this one bounds a call the agent made on purpose and waits on,
   *  whose `budget: "high"` synthesis on a populated bank can run for minutes. The default sits
   *  ABOVE the server's own reflect wall timeout (HINDSIGHT_API_REFLECT_WALL_TIMEOUT, 300s) so the
   *  server decides when to give up, not an arbitrary client deadline (#3590). Unset, it inherits
   *  an explicitly-raised `reflectTimeoutMs` — a user who raised that meant "let reflect run". */
  reflectToolTimeoutMs?: number;
  /**
   * Timeout for the agent-invoked `hindsight_recall_facts` tool (default 120000).
   *
   * Deliberately its own knob, and NOT the 20s this tool used to hard-code. A recall is retrieval
   * with no LLM in the path, so it is cheap, but it is not fast on a populated bank: the server's
   * own `budget: "mid"` search over a large bank measures 21–25s, which made the tool abort on
   * every call there — the shared search the tool exists for simply did not work, with no setting
   * to raise. The default is now wide enough for that latency, and this knob is how a slower bank
   * raises it further. Keep it BELOW `reflectToolTimeoutMs`: a recall that has to wait as long as
   * a synthesis is a symptom, not a budget.
   */
  recallTimeoutMs?: number;
  /** Retrieval timeout for autoInject "pages"/"recall" (default 7000), the shared budget for the
   *  page-search -> recall fallback after a reflect timeout/5xx, and the budget for the per-turn
   *  knowledge-page roster fetch — everything the automatic injection pulls from the server, so one
   *  number bounds how long a stalled endpoint can hold a turn. On hook harnesses, the full reflect
   *  + fallback must fit the host's prompt-hook timeout (30s by default). */
  injectTimeoutMs?: number;
  /** Reflect budget for the `hindsight_reflect` tool: "low" | "mid" | "high" (default "high").
   *  Drop to "mid"/"low" on a large bank where high-budget synthesis exceeds the server's wall
   *  timeout. The automatic session-start reflect is NOT affected — it always uses "low" to fit
   *  its hook window. */
  reflectBudget?: "low" | "mid" | "high";
  /** Depth of the EXPLICIT `hindsight_recall_facts` search: "low" | "mid" | "high" (default "mid").
   *
   *  Deliberately separate from `recallOptions.budget`, which shapes the AUTOMATIC recall (and the
   *  reflect fallback) and must stay cheap enough to fit a hook window. A caller of the tool is
   *  waiting on purpose and may want the deeper search; a per-call `budget` argument still wins.
   *  Resolved through the same file/harness/path/bank layers as every other scalar. */
  recallToolBudget?: "low" | "mid" | "high";
  /** Cap on the fact text the EXPLICIT `hindsight_recall_facts` call returns, in tokens.
   *
   *  Separate from `recallOptions.max_tokens` for the same reason. Unset (the default) means NO
   *  `max_tokens` field is sent at all, so the server's own default applies — not a fabricated
   *  number. A per-call `max_tokens` argument still wins. Engineering bound 1..1,000,000 rejects
   *  typo-sized values; it is not a server guarantee. */
  recallToolMaxTokens?: number;
  /** What to inject on the session's first prompt (default "reflect"):
   *    "reflect" — one low-budget reflect synthesis (falls back to pages, then recall, on timeout/5xx)
   *    "pages"   — the knowledge pages matching the prompt by search (retrieval only, no LLM)
   *    "recall"  — the bank's memories recalled for the prompt (`recallOptions`; no LLM)
   *    "none"    — nothing; the tool guide routes new goals through pages before optional reflection */
  autoInject?: AutoInject;
  /** Repeat the configured retrieval source (`autoInject: "pages"`/`"recall"`) on EVERY user turn
   *  instead of once per session (default false).
   *
   *  Retrieval only, by construction: a synthesis is an LLM call and stays one-per-session, so this
   *  flag is ignored when `autoInject` is `"reflect"`. Nothing is cached and no
   *  synthesis slot is spent: each turn is retrieved for ITS OWN prompt, so a turn that times out
   *  costs that turn alone and is retried by the next one, and a body is never reused for a prompt
   *  it was not retrieved for. Budget is unchanged — one retrieval per turn, still held to
   *  `injectTimeoutMs`, which is therefore the knob to raise if a bank cannot answer inside it.
   *
   *  Pays off only on a bank that answers within that budget: a source that always times out turns
   *  "one empty block per session" into one per turn. Deliberately NOT content-truncating to fit. */
  autoInjectEveryTurn?: boolean;
  /**
   * Ask the bank for the turn's raw recall WITHOUT holding the first step, and inject the answer on
   * a later step of the SAME turn (default false).
   *
   * Opt-in and DSH-only, because it needs a lifecycle a one-shot hook harness does not have: a
   * current-turn coordinate and a cancellable step signal. Active only with `autoInject: "recall"`
   * — the raw source — and only when the host supplies `{turn, step, signal}`; otherwise the
   * synchronous path runs exactly as before.
   *
   * The honest cost: an answer that never gets a continuation (a one-step turn) is simply not
   * delivered. Nothing is carried into the next turn, and the status reports `skipped`/`pending`
   * rather than pretending memory arrived.
   */
  backgroundRecall?: boolean;
  /** DSH only: query completed assistant continuation text instead of the user prompt. */
  backgroundRecallFromAssistant?: boolean;
  /**
   * Depth of the SYNCHRONOUS channel (A) — the retrieval awaited before a step's first model call:
   * "off" | "low" | "mid" | "high". Absent keeps the pre-channel policy (`recallOptions.budget`).
   *
   * `off` does not mean "no memory": it means this channel never runs, so a turn can still receive
   * the background prompt (B) or assistant (C) channel. All three channels off is the explicit
   * "no automatic memory" choice, and `autoInject: "none"` still means the same thing it always did.
   */
  syncRecallDepth?: RecallChannelDepth;
  /** Cap on the fact text channel A may inject, in tokens; 0 = send no `max_tokens` at all. */
  syncRecallMaxTokens?: number;
  /**
   * Depth of the BACKGROUND PROMPT channel (B): the same user prompt asked without holding the
   * step, delivered on a later step of that turn. Absent keeps the `backgroundRecall` boolean's
   * behaviour, so a config that never carried this key cannot change.
   */
  backgroundPromptDepth?: RecallChannelDepth;
  /** Cap for channel B, in tokens; 0 = send no `max_tokens` at all. */
  backgroundPromptMaxTokens?: number;
  /**
   * Depth of the BACKGROUND ASSISTANT channel (C): committed intermediate assistant tool-call text
   * of the same turn. Absent keeps `backgroundRecall`/`backgroundRecallFromAssistant`.
   *
   * Independent of B on purpose: a turn may run both, they are scheduled against one per-session
   * flight, and neither derives its depth from the other.
   */
  backgroundAssistantDepth?: RecallChannelDepth;
  /** Cap for channel C, in tokens; 0 = send no `max_tokens` at all. */
  backgroundAssistantMaxTokens?: number;
  /** @deprecated Use `autoInject`. Still honoured: false = `autoInject: "none"`, true = "reflect";
   *  ignored when `autoInject` is set. Setting it logs a deprecation warning. */
  autoReflect?: boolean;
  /** Knowledge pages ONE search returns (default 3). Applies wherever the bank is searched: the
   *  `autoInject: "pages"` injection, the reflect fallback, and the agent's
   *  `hindsight_search_knowledge_pages` tool — the limit lives on the client so they can't drift. */
  pageSearchLimit?: number;
  /** Recall-request overrides, merged key-by-key into the body every recall sends (the
   *  `autoInject: "recall"` source and the reflect fallback) — `{"types": ["world",
   *  "experience"], "max_tokens": 4000}`. Keys are the API's own recall parameters, passed
   *  through unchanged, so a parameter the API gains needs no new setting here; `query` is the
   *  one field a config cannot replace. Defaults to `{"types": ["observation"], "budget": "low",
   *  "max_tokens": 2000, "include": {"entities": null}}`.
   *
   *  A bank with consolidation disabled never grows observations, and the default recall comes
   *  back empty on it: those set `{"types": ["world", "experience"]}`, or `{"types": null}` for
   *  every type. */
  recallOptions?: Record<string, unknown>;
  /**
   * Keys this LAYER's automatic recall body deliberately does NOT carry — the same fact the
   * resolved `Config.recallOmit` records, stated by the layer that made the choice.
   *
   * WHY IT HAS TO EXIST. A cap of 0 is this plugin's "send no `max_tokens`, let the server
   * decide" (fields.ts, README, the settings schema). It cannot travel as a value — the recall API
   * has no zero-token request — and it must not travel as a sentinel 0 either: the settings page
   * writes an ABSENT key for it, deliberately (see `toRuntimeConfig`). But absence on its own is
   * ambiguous: a file that never configured a cap must still send the default 2000. Only the layer
   * that cleared the cap can tell the two apart, and this is where it says so.
   *
   * Honored only for keys the resolved body actually omits: a value that IS present wins, so a
   * stale declaration can never delete a cap the body carries.
   */
  recallOmit?: string[];
  /** Your own guidance for how the agent should treat memory, added AFTER the built-in tool guide
   *  (SessionStart and every refresh) and after the crediting note that comes back with
   *  `hindsight_search_knowledge_pages` results. It adds to the built-in text, never replaces it,
   *  so the plugin's call triggers and crediting rule keep up with releases (#4791). */
  toolGuideExtra?: string;
  pageRefreshEveryTurns?: number; // knowledge-page refresh cadence in user turns (default 1; 0 also means 1)
  /** What it COSTS to keep this project's knowledge pages current — the trigger stamped on every
   *  page this plugin creates (the seeded taxonomy and each captured initiative):
   *    "cron" (default)         — refresh on `pageTriggerCron` only, and only when actually stale
   *    "auto-refresh"           — refresh after every consolidation that produced new material
   *    "manual"                 — never refresh on its own; the tools and control plane still can
   *  Auto-refresh is both the most current and the most expensive: one LLM synthesis per page per
   *  consolidation, which adds up fast across auto-surveyed repos (#3506) — hence the hourly
   *  staggered schedule as the default. Existing pages keep the trigger they were created with —
   *  this changes what NEW pages get. */
  pageTriggerType?: "auto-refresh" | "cron" | "manual";
  /** Schedule for `pageTriggerType: "cron"` — UTC, standard 5-field cron, e.g. "0 3 * * *".
   *  Defaults to DEFAULT_PAGE_TRIGGER_CRON ("H * * * *": hourly, on each page's own minute).
   *  A field written `H` ("0 3 * * *" -> "H H * * *") is replaced per page by a value hashed from
   *  bank + page name, so pages spread across the period instead of all firing on the one minute
   *  this shared setting names. See `expandCronHash` in core/missions.ts. */
  pageTriggerCron?: string;
  /** Per-page configuration for the seeded knowledge pages, keyed by page name (case-insensitive):
   *    "Component map": false                                   — don't seed this page at all
   *    "Key decisions and rationale": {"source_query": "..."}   — seed it, asking your question
   *  Omitted (the default) seeds every taxonomy page with its built-in query.
   *
   *  This is the supported way to own a page's query. The plugin re-syncs a page whose live query
   *  differs from the one it is configured to have, so a query edited through the API or the
   *  control plane is replaced on the next session (#4460); setting it here makes your wording the
   *  configured one, and the re-sync then keeps it.
   *
   *  A disabled page is NOT deleted — one already seeded keeps its content and simply stops being
   *  re-synced. The subject-scoping clause is appended to a custom query too, so a reworded page
   *  cannot start reporting a dependency's decisions as this project's own (#3476).
   *
   *  File-only, like `recallOptions` — a nested object does not flatten into an env var. In a
   *  `banks.<id>` section it REPLACES the global map rather than merging into it. */
  pages?: PagesConfig;
  /** Knowledge pages of your OWN, seeded alongside the taxonomy and keyed by the name they get:
   *    "Security posture": {"source_query": "...", "tags": ["knowledge:decision"]}
   *  `source_query` is the question the page answers. `tags` picks which facts feed it and is
   *  optional — the trigger matches tags with `all`, so omitting them means no tag constraint and
   *  the page synthesizes from everything the bank holds, rather than from nothing.
   *
   *  Deliberately a SEPARATE key from `pages`, not another shape inside it: `pages` rejects a name
   *  that matches no seeded page, which is what turns a typo into a warning instead of silence. If
   *  an unknown key there meant "create a page", `"Componnet map"` would quietly create an empty
   *  second page instead of rewording the one that was meant.
   *
   *  These are re-synced like the seeded ones — the config is the source of truth for the query —
   *  so rewording one here reaches the live page on the next session. A page you create yourself
   *  in the control plane is a different thing entirely and is never touched.
   *
   *  File-only, and replaced (not merged) by a `banks.<id>` section, exactly like `pages`. */
  customPages?: CustomPagesConfig;
  autoSeed?: boolean; // SessionStart: auto-seed a cold repo's bank from git history (default true)
  seedLimit?: number; // SessionStart auto-seed: most-recent-N-commits cap (default 300)
  codebaseSurvey?: boolean; // SessionStart: spawn a headless claude to survey a cold repo's structure (default true)
  surveyModel?: string; // model passed to the headless survey's `claude -p --model` (default "haiku")
  surveyBudgetUsd?: number; // spend cap passed to the headless survey's `claude -p --max-budget-usd` (default 2)
  /** Plugin log verbosity ("debug" | "info" | "warn" | "error", default "info");
   *  HINDSIGHT_LOG_LEVEL overrides for ad-hoc debugging. */
  logLevel?: "debug" | "info" | "warn" | "error";
  /** Keep the installed runtime current by itself (default true). Once a day a session start asks
   *  npm for the published version and, when it is newer, re-stages ~/.hindsight/coding-agents in
   *  the background — the copy every wired agent's hooks already point at. It rewires no host
   *  config, so a release that adds a NEW hook entry point still needs a manual `install`.
   *  Set false to pin the installed version (air-gapped machines, or a deliberate downgrade);
   *  updating is then `npx @vectorize-io/hindsight-coding-agents install` again, as before. */
  autoUpdate?: boolean;
  surveyRefreshCommits?: number; // re-run the survey at SessionStart once this many commits have accrued since the last one, so structural pages track an evolving architecture (default 20; 0 = cold-seed only)
  /** How git history feeds memory — seeding AND keeping current use the same engine:
   *  "message" = commit messages only (cheap aggregated doc, re-upserted when HEAD moves);
   *  "full"    = messages + every recent commit's full diff (progressive batches, newest first);
   *  "none"    = git ingestion off entirely. Default "message" (cheap by default; opt into depth). */
  gitIngest?: "message" | "full" | "none";
  /** Extra tags stamped on every session write-back, e.g. ["project:{gitProject}", "env:work"].
   *  Placeholders: {gitProject} {project} {harness} {bankId} {sessionId} {timestamp} {channel}
   *  {user} (see core/retain-stamp.ts). Mainly for a SHARED bank, where the bank id no longer says
   *  which repo a memory came from. Built-in tags win on conflict. */
  retainTags?: string[];
  /** Extra metadata stamped on every session write-back, e.g. {"repo": "{gitProject}"}. Same
   *  placeholders as retainTags; built-in metadata (harness attribution) wins on conflict. */
  retainMetadata?: Record<string, string>;
  /** The `context` sent with every session write-back (default: DEFAULT_RETAIN_CONTEXT in
   *  core/chat.ts, which names the user and the agent as the two speakers). Same placeholders as
   *  retainTags. Extraction reads this to decide WHOSE claim a sentence is. */
  retainContext?: string;
  /** Let the plugin shape the bank's own configuration — the retain strategies it writes under,
   *  the `knowledge` entity-label group, and (on a bank that has none) the missions (default true).
   *
   *  Writing is ADDITIVE: the plugin adds what the bank does not already define and never
   *  overwrites an existing value, so an edit made in the control plane survives (#3927) — except
   *  the extraction mode of its own strategies, which follows `retainExtractionMode`. Set false
   *  to keep it out of the bank's configuration entirely — for a bank you shape yourself, or share
   *  with non-coding work. That bank should then define the strategies this plugin retains under
   *  (`git`, `gitlog`, `conversation`, `document`, `survey`): the server does not reject a retain
   *  naming a strategy the bank lacks, it logs a warning and extracts with the bank's own config
   *  instead — so a diff, a transcript and a survey marker all get the same generic treatment.
   *  Knowledge pages are seeded either way (see `pageTriggerType`). */
  manageBankConfig?: boolean;
  /**
   * Bank ids, besides the one this session resolves to, that the LOCAL ADMIN surfaces may read —
   * `/hindsight banks`, `/hindsight bank <id>`, `/hindsight documents <id>` and the settings page's
   * library card. Default: none, which means exactly the configured bank.
   *
   * WHY THIS IS A LIST AND WHY IT DEFAULTS TO EMPTY. Those surfaces used to reach every bank on the
   * server: `banks --all` listed them, any id could be read, and the library route could delete any
   * bank outright. The bank a session writes to is a private namespace like any other, so the default
   * is now the smallest set that still answers "what does THIS project remember": the resolved bank,
   * and nothing else. An operator who deliberately shares several banks between projects names them
   * here, one id per entry; nothing outside the union is reachable, and the deletion guard (see
   * `src/bank-policy.ts`) still accepts only a bank the process is actually configured for.
   *
   * File-only by default (`HINDSIGHT_MANAGE_BANKS` accepts a comma-separated list), like
   * `retainTags`.
   */
  manageBanks?: string[];
  /** How the server extracts memories from what this plugin retains — sessions, commits, documents
   *  (default "concise"). One of "concise", "verbose", "verbatim", "chunks" (store the text with no
   *  extraction). Every Stop writes the session back, so this is what each turn costs: "verbose"
   *  extracts more detail at several times the tokens. Kept in sync on the plugin's own retain
   *  strategies on every session start, so changing it reaches an existing bank too (unless
   *  `manageBankConfig` is false). Anything else falls back to the default. */
  retainExtractionMode?: RetainExtractionMode;
  /** Bank-config fields of your own for the banks this plugin shapes, e.g.
   *    {"enable_observations": false, "enable_auto_consolidation": false,
   *     "mental_model_min_refresh_interval_seconds": 21600}
   *  Keys are the bank-config API's own field names, passed straight through, so anything the
   *  bank-config accepts is settable here. Written under the same rule as the rest of the
   *  template — only where the bank does not already define the field — so a bank the plugin
   *  creates is born with these instead of the server's defaults, while a value you set in the
   *  control plane is never overwritten (#4725). Wins over the template on a key both name
   *  (`enable_observations`). The fields the plugin governs itself (`retain_strategies`,
   *  `entity_labels`, `retain_extraction_mode`) are refused with a warning: the first two are
   *  merged per entry, the last follows `retainExtractionMode`. Ignored when `manageBankConfig`
   *  is false.
   *
   *  File-only, like `recallOptions` — a nested object does not flatten into an env var. In a
   *  `banks.<id>` section it REPLACES the global map rather than merging into it. */
  defaultBankConfig?: Record<string, unknown>;
  /** How consolidation groups the observations this plugin's memories feed (default "shared" — one
   *  global scope per bank, so every agent working a repo builds ONE set of beliefs; see
   *  DEFAULT_OBSERVATION_SCOPES). "combined" restores the server default of one scope per distinct
   *  tag set, "per_tag" one per tag, "all_combinations" one per subset; a string[][] declares the
   *  scopes literally. Anything else falls back to the default. */
  observationScopes?: ObservationScopes;
  /** Per-harness overrides of any of the fields above, keyed by harness name ("opencode",
   *  "claude-code", ...). Lets one config file give each agent its own bank/settings. */
  harnesses?: Record<string, Omit<RawConfig, "harnesses">>;
  /** Per-BANK overrides, applied AFTER bank resolution — the per-repo opt-in/out surface, keyed
   *  by the RESOLVED bank id (run a session once or check the banner to see it). Any behavioral
   *  field, plus `bank` to RENAME the destination (single hop: the section is selected by the
   *  resolved id, the rename is literal — several ids may converge on one shared bank).
   *  Bank-resolution fields (bankId/template/map/...) are ignored here. Example:
   *    "banks": { "coding-agent::secret-client": { "disabled": true },
   *               "coding-agent::old-name": { "bank": "team::shared" },
   *               "coding-agent::big-mono": { "gitIngest": "full", "retainSessions": false } } */
  banks?: Record<string, Omit<RawConfig, "banks" | "harnesses"> & { bank?: string }>;
  /** Per-DIRECTORY overrides, keyed by absolute path prefix (`~` allowed; longest prefix wins;
   *  a linked worktree uses its main checkout's entry). Applied after bank resolution and before
   *  the `banks.<id>` section, so one entry can send every repo under a directory to another
   *  server or tenant while each repo keeps its own bank. Bank-resolution fields are ignored here,
   *  as in `banks`. Example:
   *    "paths": { "~/work/client-x": { "apiToken": "client-x-key" } } */
  paths?: Record<string, Omit<RawConfig, "banks" | "harnesses" | "paths">>;
}

/** Fully-resolved config: every field present. */
export interface Config {
  recallMode: "legacy" | "contextual";
  contextualWindow: number;
  contextualQueryChars: number;
  contextualBudget: "low" | "mid" | "high";
  contextualSources: string;
  serverMode: "cloud" | "self-hosted" | "daemon";
  /** The EFFECTIVE base URL. In daemon mode this is already 127.0.0.1:{apiPort}, so every caller
   *  that builds a client keeps working without knowing which mode is active. */
  apiUrl: string;
  apiToken?: string;
  apiHeaders: Record<string, string>;
  writeTools: boolean;
  injectQueryMaxChars?: number;
  autoInjectEveryTurns: number;
  toolGuideMoments?: string;
  pageScope?: string;
  recallTags: string[];
  recallTagsMatch: "all" | "any" | "all_strict" | "any_strict";
  keepToolInputs: Record<string, KeptToolInput>;
  sessionContext: SessionContextRef[];
  apiPort: number;
  /** Undefined = never told the daemon to auto-exit; see RawConfig above. */
  daemonIdleTimeout?: number;
  daemonProfile: string;
  embedVersion?: string;
  embedPackagePath?: string;
  bankId?: string; // resolved per-directory via deriveBankIdOrSkip — see core/bank.ts
  dynamicBankId?: boolean;
  bankIdTemplate?: string;
  mapPathToBank?: Record<string, string>;
  resolveWorktrees?: boolean;
  optInOnly: boolean;
  optInPaths: string[];
  harness: string;
  disabled: boolean;
  retainSessions: boolean;
  compactionAware: boolean;
  compactionRetain: boolean;
  compactionMaxChars: number;
  rehydrateMode: RehydrateMode;
  rehydrateMaxChars: number;
  rehydrateSessionMaxChars: number;
  rehydrateMaxHandles: number;
  codeFactEnabled: boolean;
  codeFactMaxChars: number;
  maxParallelRetains: number;
  reflectTimeoutMs: number;
  reflectPatienceMs: number;
  reflectToolTimeoutMs: number;
  /** Timeout for `hindsight_recall_facts` — see RawConfig.recallTimeoutMs. */
  recallTimeoutMs: number;
  injectTimeoutMs: number;
  reflectBudget: "low" | "mid" | "high";
  /** Depth of the explicit `hindsight_recall_facts` search — see RawConfig.recallToolBudget. */
  recallToolBudget: "low" | "mid" | "high";
  /** Token cap for that call's returned facts; undefined = send no `max_tokens` field. */
  recallToolMaxTokens?: number;
  autoInject: AutoInject;
  /** Re-ask the configured retrieval source on every user turn — see RawConfig.autoInjectEveryTurn. */
  autoInjectEveryTurn: boolean;
  /** Opt-in background raw recall — see RawConfig.backgroundRecall. */
  backgroundRecall: boolean;
  backgroundRecallFromAssistant: boolean;
  /** The three channels' resolved depths and caps — see RawConfig.syncRecallDepth. */
  recallChannels: RecallChannels;
  /**
   * The PRE-channel policy the file/environment still describes: `recallOptions.budget`,
   * `recallOptions.max_tokens` and the two opt-in booleans.
   *
   * Kept because resolving a channel REWRITES `recallOptions` (the synchronous channel IS that
   * body), which would otherwise destroy the values the background channels inherit and the ones
   * the settings page must keep showing as still-in-force. Never mutated by a channel.
   */
  legacyRecall: LegacyRecallPolicy;
  /**
   * Keys `recallOptions` deliberately omits, applied by the client AFTER it merges its defaults.
   * `["max_tokens"]` when the synchronous channel's cap is 0: the body carries no cap and the
   * server's own default applies, which absence inside `recallOptions` alone cannot express.
   */
  recallOmit: string[];
  pageSearchLimit: number;
  recallOptions: Record<string, unknown>;
  toolGuideExtra?: string;
  pageRefreshEveryTurns: number;
  pageTriggerType: "auto-refresh" | "cron" | "manual";
  pageTriggerCron?: string;
  pages: PagesConfig;
  customPages: CustomPagesConfig;
  autoSeed: boolean;
  seedLimit: number;
  codebaseSurvey: boolean;
  surveyModel: string;
  surveyBudgetUsd: number;
  surveyRefreshCommits: number;
  gitIngest: "message" | "full" | "none";
  retainTags: string[];
  retainMetadata: Record<string, string>;
  retainContext?: string;
  manageBankConfig: boolean;
  /** Bank ids the local admin surfaces may read besides `bankId` — see RawConfig.manageBanks. */
  manageBanks: string[];
  retainExtractionMode: RetainExtractionMode;
  defaultBankConfig: Record<string, unknown>;
  observationScopes: ObservationScopes;
  banks: Record<string, Omit<RawConfig, "banks" | "harnesses"> & { bank?: string }>;
  paths: Record<string, Omit<RawConfig, "banks" | "harnesses" | "paths">>;
  logLevel: "debug" | "info" | "warn" | "error";
  autoUpdate: boolean;
}

/**
 * The page-refresh trigger a raw config asks for: the schedule kind, and the expression it fires on.
 *
 * `"cron"` is the default and needs no `pageTriggerCron`: an omitted expression takes
 * DEFAULT_PAGE_TRIGGER_CRON, so the common config — none of these fields at all — is an hourly
 * staggered refresh. A user who wants pages to stop refreshing on their own writes "manual".
 *
 * A malformed `H` is refused here and not one step later: `expandCronHash` leaves an expression it
 * cannot read alone, so an unchecked `"H(9-3) * * * *"` would reach the server verbatim and fail
 * page creation with a cron parse error naming syntax this package invented. Such an expression
 * takes the default schedule, with a warning — the same as writing none. Ordinary cron syntax
 * stays unvalidated: the server owns that, and duplicating its parser here would only disagree
 * with it.
 */
function resolvePageTrigger(raw: RawConfig): {
  type: "auto-refresh" | "cron" | "manual";
  cron?: string;
} {
  if (raw.pageTriggerType === "manual") return { type: "manual" };
  if (raw.pageTriggerType === "auto-refresh") return { type: "auto-refresh" };
  if (raw.pageTriggerType !== undefined && raw.pageTriggerType !== "cron")
    log.warn(
      "config",
      `ignoring pageTriggerType=${JSON.stringify(raw.pageTriggerType)} — ` +
        "expected cron|auto-refresh|manual"
    );
  const cron = raw.pageTriggerCron?.trim();
  if (!cron) return { type: "cron", cron: DEFAULT_PAGE_TRIGGER_CRON };
  if (!isHashedCron(cron) || parseHashedCron(cron)) return { type: "cron", cron };
  log.warn(
    "config",
    `pageTriggerCron ${JSON.stringify(cron)} has a malformed hashed field — ` +
      'write `H` or `H(<lo>-<hi>)` within the field\'s own range, e.g. "H H(0-5) * * *" — ' +
      `falling back to ${JSON.stringify(DEFAULT_PAGE_TRIGGER_CRON)}`
  );
  return { type: "cron", cron: DEFAULT_PAGE_TRIGGER_CRON };
}

/**
 * Validate `pages`, dropping anything unusable with a warning.
 *
 * A key matching no seeded page is the mistake worth catching loudly: it reads as having disabled
 * or reworded something and silently does nothing, so the warning names it alongside the set that
 * would have worked. Values are checked for the same reason — `{"source_query": 5}` would
 * otherwise travel and become a page whose description is `5`.
 */
function resolvePages(raw: RawConfig["pages"]): PagesConfig {
  // Widened deliberately: this arrives from a hand-edited JSON file, so the declared type says
  // what is meant, not what is there.
  const value: unknown = raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: PagesConfig = {};
  for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!PAGE_NAMES.some((known) => known.toLowerCase() === name.trim().toLowerCase())) {
      log.warn(
        "config",
        `ignoring pages[${JSON.stringify(name)}] — no seeded page has that name; ` +
          `expected one of: ${PAGE_NAMES.join(", ")}`
      );
      continue;
    }
    if (entry === false) {
      out[name] = false;
      continue;
    }
    const query: unknown =
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? (entry as { source_query?: unknown }).source_query
        : undefined;
    if (typeof query === "string" && query.trim()) {
      out[name] = { source_query: query };
      continue;
    }
    log.warn(
      "config",
      `ignoring pages[${JSON.stringify(name)}]=${JSON.stringify(entry)} — ` +
        'expected false, or {"source_query": "<your question>"}'
    );
  }
  return out;
}

/**
 * Validate `customPages` — the pages a user defines, as opposed to the taxonomy that `pages` reworks.
 *
 * A name colliding with a seeded page is refused rather than merged: the two keys mean different
 * things (rework the plugin's page vs. create your own), and picking one for the user would be a
 * guess. `tags` is optional and an absent one is not an empty page — see CustomPage.
 */
function resolveCustomPages(raw: RawConfig["customPages"]): CustomPagesConfig {
  // Widened deliberately, like resolvePages: a hand-edited JSON file says what is meant, not what
  // is there.
  const value: unknown = raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: CustomPagesConfig = {};
  for (const [rawName, entry] of Object.entries(value as Record<string, unknown>)) {
    const name = rawName.trim();
    if (!name) continue;
    if (PAGE_NAMES.some((known) => known.toLowerCase() === name.toLowerCase())) {
      log.warn(
        "config",
        `ignoring customPages[${JSON.stringify(rawName)}] — that is a seeded page; ` +
          "reword it under `pages` instead"
      );
      continue;
    }
    const query: unknown =
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? (entry as { source_query?: unknown }).source_query
        : undefined;
    if (typeof query !== "string" || !query.trim()) {
      log.warn(
        "config",
        `ignoring customPages[${JSON.stringify(rawName)}]=${JSON.stringify(entry)} — ` +
          'expected {"source_query": "<your question>"}'
      );
      continue;
    }
    const rawTags: unknown = (entry as { tags?: unknown }).tags;
    // A stray number or nested object would reach the API as a tag and fail page creation.
    const tags = Array.isArray(rawTags)
      ? rawTags.filter((t): t is string => typeof t === "string" && t.trim() !== "")
      : [];
    out[name] = tags.length ? { source_query: query, tags } : { source_query: query };
  }
  return out;
}

/** Default timeout for the automatic hook reflect — see RawConfig.reflectTimeoutMs. */
export const DEFAULT_REFLECT_TIMEOUT_MS = 20_000;
/** Default per-step wait for that reflect — see RawConfig.reflectPatienceMs. 5s keeps ~95% of
 *  successful syntheses on the step that asked for them (measured: 38 of 40 in this repo's own diag
 *  trail returned in under a second) while capping a failing one at 5s instead of its whole timeout. */
export const DEFAULT_REFLECT_PATIENCE_MS = 5_000;
/** Default timeout for the agent-invoked `hindsight_reflect` tool — see RawConfig.reflectToolTimeoutMs. */
export const DEFAULT_REFLECT_TOOL_TIMEOUT_MS = 330_000;
/**
 * Default timeout for the agent-invoked `hindsight_recall_facts` tool — see RawConfig.recallTimeoutMs.
 *
 * 120s, not the 20s this used to be. The tool is a retrieval, so it does not need reflect's 330s;
 * but 20s was below the measured latency of `budget: "mid"` recall on a populated bank (21–25s), so
 * the tool aborted on every call there and no setting could raise it. Wide enough to be useful,
 * still short enough that a hung server is not mistaken for a slow one.
 */
export const DEFAULT_RECALL_TOOL_TIMEOUT_MS = 120_000;
/** Default retrieval budget for automatic injection — see RawConfig.injectTimeoutMs. */
export const DEFAULT_INJECT_TIMEOUT_MS = 7_000;
/** Character cap on one retained compacted-span document — see RawConfig.compactionMaxChars. */
export const DEFAULT_COMPACTION_MAX_CHARS = 32_000;
/** Character cap on one injected rehydration block — see RawConfig.rehydrateMaxChars. */
export const DEFAULT_REHYDRATE_MAX_CHARS = 4_000;
/** Per-session cap on re-injected span text — see RawConfig.rehydrateSessionMaxChars. */
export const DEFAULT_REHYDRATE_SESSION_MAX_CHARS = 20_000;
/** Per-session cap on handle notes — see RawConfig.rehydrateMaxHandles. */
export const DEFAULT_REHYDRATE_MAX_HANDLES = 3;
/** Character cap on one code-fact diff — see RawConfig.codeFactMaxChars. */
export const DEFAULT_CODE_FACT_MAX_CHARS = 24_000;

/**
 * Validate `manageBanks`: ids only, trimmed, de-duplicated, empty removed.
 *
 * A malformed entry is dropped with a warning rather than widened into "everything": this list is
 * the ONLY way the local admin surfaces reach a bank other than the configured one, so a value that
 * cannot be read as an id must shrink access, not grow it.
 */
function resolveManageBanks(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    log.warn("config", `ignoring manageBanks=${JSON.stringify(raw)} — expected a list of bank ids`);
    return [];
  }
  const out: string[] = [];
  for (const entry of raw) {
    const id = typeof entry === "string" ? entry.trim() : "";
    if (id === "") {
      log.warn("config", `ignoring manageBanks entry ${JSON.stringify(entry)} — expected a bank id`);
      continue;
    }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

const REFLECT_BUDGETS = ["low", "mid", "high"] as const;

/** Engineering ceiling on `recallToolMaxTokens` — a typo guard, not a server guarantee. */
export const MAX_RECALL_TOOL_TOKENS = 1_000_000;
/** The depth the explicit recall tool asks for when nothing configures one. */
export const DEFAULT_RECALL_TOOL_BUDGET = "mid" as const;

/** Which budget the explicit `hindsight_recall_facts` search should ask for — see
 *  RawConfig.recallToolBudget. An unreadable value keeps the default and says so, like
 *  `reflectBudget`: the API rejects an unknown budget outright, which would turn a typo into a
 *  hard tool failure on every call. */
function resolveRecallToolBudget(raw: RawConfig): "low" | "mid" | "high" {
  const value: unknown = raw.recallToolBudget;
  if (value === undefined) return DEFAULT_RECALL_TOOL_BUDGET;
  if (typeof value === "string" && (REFLECT_BUDGETS as readonly string[]).includes(value))
    return value as "low" | "mid" | "high";
  log.warn("config", `ignoring recallToolBudget=${JSON.stringify(value)} — expected low|mid|high`);
  return DEFAULT_RECALL_TOOL_BUDGET;
}

/** The explicit tool's token cap, or undefined for "send no max_tokens at all".
 *
 *  Validation, not coercion: a fractional, zero, negative, oversized or non-numeric value is
 *  dropped with a warning, so the wire keeps the server's own default instead of carrying a number
 *  nobody chose. `0` is NOT a sentinel here — unlike `reflectPatienceMs`, this cap has no
 *  meaningful "never" value on a tool that exists to return facts. */
function resolveRecallToolMaxTokens(raw: RawConfig): number | undefined {
  const value: unknown = raw.recallToolMaxTokens;
  if (value === undefined) return undefined;
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_RECALL_TOOL_TOKENS
  )
    return value;
  log.warn(
    "config",
    `ignoring recallToolMaxTokens=${JSON.stringify(value)} — expected an integer 1..${MAX_RECALL_TOOL_TOKENS}`
  );
  return undefined;
}

/**
 * Which reflect budget the `hindsight_reflect` tool should ask for.
 *
 * An unrecognized value takes the default rather than travelling: the API rejects an unknown budget
 * outright, which would turn a typo here into a hard tool failure on every call.
 */
function resolveReflectBudget(raw: RawConfig): "low" | "mid" | "high" {
  const value: unknown = raw.reflectBudget;
  if (value === undefined) return "high";
  if (typeof value === "string" && (REFLECT_BUDGETS as readonly string[]).includes(value))
    return value as "low" | "mid" | "high";
  log.warn("config", `ignoring reflectBudget=${JSON.stringify(value)} — expected low|mid|high`);
  return "high";
}

/** The server's scalar scoping modes; anything else in this field has to be an explicit scope list. */
// `per_source` is this plugin's own mode, resolved per document in `resolveRetainScopes` and never
// sent to the server; the rest are the server's.
const OBSERVATION_SCOPE_MODES = [
  "shared",
  "combined",
  "per_tag",
  "all_combinations",
  "per_source",
] as const;

/**
 * Validate `observationScopes`, falling back to the default on anything unrecognized.
 *
 * A typo here would otherwise reach the API as an unknown scoping mode and change how a whole
 * bank's observations are grouped, so an unusable value takes the default rather than travelling.
 * An empty list is unusable too, and specifically so: `[]` declares ZERO scopes, which the server
 * reads as "no spec" and silently treats as `combined` — the opposite of what writing this field
 * at all was meant to express.
 */
function resolveObservationScopes(raw: RawConfig["observationScopes"]): ObservationScopes {
  // Widened deliberately: this arrives from a hand-edited JSON file, so the declared type says what
  // is meant, not what is there.
  const value: unknown = raw;
  if (typeof value === "string")
    return (OBSERVATION_SCOPE_MODES as readonly string[]).includes(value)
      ? (value as ObservationScopes)
      : DEFAULT_OBSERVATION_SCOPES;
  if (Array.isArray(value)) {
    const scopes = (value as unknown[])
      .filter((scope): scope is unknown[] => Array.isArray(scope))
      .map((scope) => scope.filter((t): t is string => typeof t === "string" && t.trim() !== ""));
    if (scopes.length) return scopes;
  }
  return DEFAULT_OBSERVATION_SCOPES;
}

/**
 * Validate `defaultBankConfig`: an object, minus the fields the plugin governs itself.
 *
 * Same shape rule as `recallOptions` — an array would spread into numeric keys and reach the
 * import as garbage, so anything but a plain object contributes nothing. A governed key is dropped
 * here, with a warning naming the setting that owns it, rather than silently in the manifest: a
 * user who wrote `retain_strategies` there would otherwise watch it do nothing every session.
 */
function resolveDefaultBankConfig(raw: RawConfig["defaultBankConfig"]): Record<string, unknown> {
  const value: unknown = raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (PLUGIN_GOVERNED_BANK_FIELDS.includes(key)) {
      log.warn(
        "config",
        `ignoring defaultBankConfig.${key} — the plugin manages this field itself` +
          (key === "retain_extraction_mode" ? " (set retainExtractionMode instead)" : "")
      );
      continue;
    }
    out[key] = v;
  }
  return out;
}

/** Apply defaults to a raw (file) config. Pure — the single place the defaults live. */
export type AutoInject = "reflect" | "pages" | "recall" | "none";
const AUTO_INJECT_MODES: readonly AutoInject[] = ["reflect", "pages", "recall", "none"];

/**
 * How a compacted span is offered back to the model.
 *
 * `off`     — nothing is tracked or injected.
 * `handle`  — one short pointer per span, naming it and the tool that reads it. Default: detail
 *             stays reachable without paying context to keep it resident.
 * `auto`    — additionally inject the recovered text when a span looks relevant to the current
 *             step and the session's character budget allows it.
 */
export type RehydrateMode = "off" | "handle" | "auto";
const REHYDRATE_MODES: readonly RehydrateMode[] = ["off", "handle", "auto"];

/** `autoInject` wins; otherwise the deprecated `autoReflect: false` means "none". */
function resolveAutoInject(raw: RawConfig): AutoInject {
  if (raw.autoReflect !== undefined) {
    const replacement = raw.autoReflect === false ? "none" : "reflect";
    log.warn("config", `autoReflect is deprecated — use autoInject: "${replacement}" instead`);
  }
  if (AUTO_INJECT_MODES.includes(raw.autoInject as AutoInject)) return raw.autoInject as AutoInject;
  return raw.autoReflect === false ? "none" : "reflect";
}

/**
 * A millisecond deadline, or the default when the value cannot be one.
 *
 * `AbortSignal.timeout()` throws on a negative or non-finite delay, which would turn a typo in a
 * config file into a failed tool call instead of a usable default. Applies to `recallTimeoutMs`
 * (the field this PR introduces).
 */
function positiveMs(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** A positive whole count, or the default — the same typo rule, for a number that is not a delay. */
function positiveCount(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function resolveConfig(raw: RawConfig = {}): Config {
  const serverMode = ["cloud", "self-hosted", "daemon"].includes(raw.serverMode as string)
    ? (raw.serverMode as "cloud" | "self-hosted" | "daemon")
    : "cloud";
  const apiPort = raw.apiPort || DEFAULT_DAEMON_PORT;
  const pageTrigger = resolvePageTrigger(raw);
  // The same guard `recallTimeoutMs` already has: `AbortSignal.timeout()` throws on a negative or
  // non-finite delay, so a typo must resolve to a usable default instead of a reflect that fails on
  // every call. Resolved once because the tool deadline inherits it.
  const reflectTimeoutMs = positiveMs(raw.reflectTimeoutMs, DEFAULT_REFLECT_TIMEOUT_MS);
  // The three channels are resolved ONCE, before the body, because the synchronous channel's depth
  // and cap ARE the automatic `recallOptions` body. `off` leaves the body untouched rather than
  // writing `budget: "off"` into a wire object the API would reject; every call site skips the
  // request instead (see core/auto-inject.ts and RuntimeCore.recallBackground).
  const recallChannels = resolveRecallChannels(raw);
  const legacyRecall = legacyRecallPolicyOf(raw);
  const baseRecallOptions: Record<string, unknown> =
    raw.recallOptions && typeof raw.recallOptions === "object" && !Array.isArray(raw.recallOptions)
      ? { ...raw.recallOptions }
      : {};
  // A cap of 0 is this plugin's documented "send no `max_tokens`, the server decides" (fields.ts,
  // README, the settings schema) — and the recall API has no zero-token request, so the VALUE must
  // not travel either. It is dropped from the body; an explicit 0 otherwise reached the wire as a
  // literal `"max_tokens": 0`.
  const zeroCap = baseRecallOptions.max_tokens === 0;
  if (zeroCap) delete baseRecallOptions.max_tokens;
  const recallOptions =
    recallChannels.configured && recallChannels.sync.depth !== "off"
      ? channelRecallOptions(baseRecallOptions, recallChannels.sync)
      : baseRecallOptions;
  // A key the body does not carry is only "no cap" when something CHOSE that: a 0 in this layer, a
  // layer that states the omission (the settings page, whose "no cap" is an absent key and nothing
  // else), or the synchronous channel's own cap of 0. An absent key nobody cleared is the
  // documented default — the client's 2000 — and must keep sending it.
  //
  // The old condition was the channel branch alone, where the synchronous channel happened to
  // rewrite the body. Every profile WITHOUT a channel key — every profile that predates 0.4.0 —
  // therefore sent the client's 2000 for a cap the settings page had deliberately cleared, so the
  // changelog's "0 survives the client constructor" held in exactly one mode.
  const declaredOmit = Array.isArray(raw.recallOmit)
    ? raw.recallOmit.filter((key): key is string => typeof key === "string")
    : [];
  const omitsCap =
    !("max_tokens" in recallOptions) &&
    (zeroCap || declaredOmit.includes("max_tokens") || (recallChannels.configured && recallChannels.sync.depth !== "off"));
  const recallOmit = omitsCap ? ["max_tokens"] : [];
  return {
    serverMode,
    // Daemon mode resolves the URL HERE rather than at each call site: every entry point already
    // builds its client from cfg.apiUrl, so collapsing the mode into that one field means the
    // daemon needs no plumbing through eight separate constructors.
    apiUrl:
      serverMode === "daemon"
        ? `http://127.0.0.1:${apiPort}`
        : (raw.apiUrl ?? "https://api.hindsight.vectorize.io"),
    apiToken: raw.apiToken || undefined,
    apiHeaders: resolveApiHeaders(raw.apiHeaders),
    writeTools: raw.writeTools !== false,
    injectQueryMaxChars: typeof raw.injectQueryMaxChars === "number" && Number.isFinite(raw.injectQueryMaxChars) && raw.injectQueryMaxChars >= 1 ? Math.floor(raw.injectQueryMaxChars) : undefined,
    autoInjectEveryTurns: typeof raw.autoInjectEveryTurns === "number" && Number.isFinite(raw.autoInjectEveryTurns) && raw.autoInjectEveryTurns >= 1 ? Math.floor(raw.autoInjectEveryTurns) : 0,
    toolGuideMoments: typeof raw.toolGuideMoments === "string" ? raw.toolGuideMoments : undefined,
    pageScope: typeof raw.pageScope === "string" ? raw.pageScope : undefined,
    recallTags: Array.isArray(raw.recallTags) ? raw.recallTags.filter((t): t is string => typeof t === "string" && !!t.trim()).map(t => t.trim()) : [],
    recallTagsMatch: ["all", "any", "all_strict", "any_strict"].includes(raw.recallTagsMatch ?? "") ? raw.recallTagsMatch! : "all",
    keepToolInputs: keptToolRules(raw.keepToolInputs),
    sessionContext: parseSessionContext(raw.sessionContext),
    apiPort,
    daemonIdleTimeout: raw.daemonIdleTimeout,
    daemonProfile: raw.daemonProfile || DEFAULT_DAEMON_PROFILE,
    embedVersion: raw.embedVersion || undefined,
    embedPackagePath: raw.embedPackagePath || undefined,
    bankId: raw.bankId,
    dynamicBankId: raw.dynamicBankId,
    bankIdTemplate: raw.bankIdTemplate,
    mapPathToBank: raw.mapPathToBank,
    resolveWorktrees: raw.resolveWorktrees,
    optInOnly: raw.optInOnly ?? false,
    // Same shape as retainTags: a config typo must not become a path that silently approves nothing.
    optInPaths: Array.isArray(raw.optInPaths)
      ? raw.optInPaths.filter((p): p is string => typeof p === "string" && p.trim() !== "")
      : [],
    harness: raw.harness ?? "opencode",
    disabled: raw.disabled ?? false,
    retainSessions: raw.retainSessions ?? true, // write sessions back by default, every harness
    compactionAware: raw.compactionAware ?? true,
    compactionRetain: raw.compactionRetain ?? true,
    compactionMaxChars: raw.compactionMaxChars || DEFAULT_COMPACTION_MAX_CHARS,
    // An unrecognised mode is a typo, not a request for "auto": fall back to the default rather than
    // to the most expensive behaviour.
    rehydrateMode: REHYDRATE_MODES.includes(raw.rehydrateMode as RehydrateMode)
      ? (raw.rehydrateMode as RehydrateMode)
      : "handle",
    rehydrateMaxChars: raw.rehydrateMaxChars || DEFAULT_REHYDRATE_MAX_CHARS,
    rehydrateSessionMaxChars: raw.rehydrateSessionMaxChars || DEFAULT_REHYDRATE_SESSION_MAX_CHARS,
    rehydrateMaxHandles: raw.rehydrateMaxHandles ?? DEFAULT_REHYDRATE_MAX_HANDLES,
    codeFactEnabled: raw.codeFactEnabled ?? false,
    codeFactMaxChars: raw.codeFactMaxChars || DEFAULT_CODE_FACT_MAX_CHARS,
    manageBankConfig: raw.manageBankConfig ?? true,
    manageBanks: resolveManageBanks(raw.manageBanks),
    retainExtractionMode: RETAIN_EXTRACTION_MODES.includes(raw.retainExtractionMode!)
      ? raw.retainExtractionMode!
      : DEFAULT_RETAIN_EXTRACTION_MODE,
    defaultBankConfig: resolveDefaultBankConfig(raw.defaultBankConfig),
    maxParallelRetains: raw.maxParallelRetains || 10,
    reflectTimeoutMs,
    // `??`, not `||`: 0 is a meaningful value here ("never make the user wait"), not an absent one.
    reflectPatienceMs: raw.reflectPatienceMs ?? DEFAULT_REFLECT_PATIENCE_MS,
    // Inherit an explicitly-raised reflectTimeoutMs (that is what users reaching for a longer
    // reflect already set), but never let it LOWER the tool below the default — a short window is
    // set to bound the automatic hook, not to cut off a call the agent is waiting on.
    // Same guard on the tool's own value: an invalid one inherits the resolved hook deadline
    // (raised or not) instead of reaching `AbortSignal.timeout`.
    reflectToolTimeoutMs: positiveMs(
      raw.reflectToolTimeoutMs,
      Math.max(reflectTimeoutMs, DEFAULT_REFLECT_TOOL_TIMEOUT_MS)
    ),
    recallTimeoutMs: positiveMs(raw.recallTimeoutMs, DEFAULT_RECALL_TOOL_TIMEOUT_MS),
    // The SAME guard the two sibling deadlines use (see `positiveMs`): this is the deadline every
    // automatic retrieval takes, and `AbortSignal.timeout()` throws on a negative or non-finite
    // value — one hand-edited key turned every step's memory into "retrieve failed" instead of
    // falling back. The settings schema's own floor is 500ms; the shared file bypasses that schema.
    injectTimeoutMs: Math.max(500, positiveMs(raw.injectTimeoutMs, DEFAULT_INJECT_TIMEOUT_MS)),
    reflectBudget: resolveReflectBudget(raw),
    recallToolBudget: resolveRecallToolBudget(raw),
    recallToolMaxTokens: resolveRecallToolMaxTokens(raw),
    autoInject: resolveAutoInject(raw),
    autoInjectEveryTurn: raw.autoInjectEveryTurn === true,
    backgroundRecall: raw.backgroundRecall === true,
    backgroundRecallFromAssistant: raw.backgroundRecallFromAssistant === true,
    recallMode: raw.recallMode === "contextual" ? "contextual" : "legacy",
    contextualWindow: Number.isSafeInteger(raw.contextualWindow) && raw.contextualWindow! > 0 && raw.contextualWindow! <= 1000 ? raw.contextualWindow! : 12,
    contextualQueryChars: Number.isSafeInteger(raw.contextualQueryChars) && raw.contextualQueryChars! > 0 && raw.contextualQueryChars! <= 100000 ? raw.contextualQueryChars! : 2000,
    contextualBudget: raw.contextualBudget === "mid" || raw.contextualBudget === "high" ? raw.contextualBudget : "low",
    contextualSources: ["user_text", "assistant_text", "tool_title"].filter(k => (raw.contextualSources ?? "user_text+assistant_text+tool_title").split("+").includes(k)).join("+"),
    recallChannels,
    legacyRecall,
    recallOmit,
    pageSearchLimit: raw.pageSearchLimit || DEFAULT_PAGE_SEARCH_LIMIT,
    // Same shape as retainMetadata: an object, or nothing. An array would spread into numeric
    // keys and reach the API as garbage, so it is rejected like any other non-object.
    recallOptions,
    toolGuideExtra:
      typeof raw.toolGuideExtra === "string" && raw.toolGuideExtra.trim()
        ? raw.toolGuideExtra
        : undefined,
    // Every turn, not every tenth. The guide is what tells the agent WHEN to reach for memory, and
    // at a cadence of 10 a normal session is told once, on turn 1, and never again. Measured over
    // 40 real Claude Code turns, moving this from 10 to 1 took searches from 15% of turns to 32.5%
    // with no wording change at all. The cost is the guide's ~2KB re-sent per turn, which caches.
    pageRefreshEveryTurns: raw.pageRefreshEveryTurns || 1,
    pageTriggerType: pageTrigger.type,
    pageTriggerCron: pageTrigger.cron,
    pages: resolvePages(raw.pages),
    customPages: resolveCustomPages(raw.customPages),
    autoSeed: raw.autoSeed ?? true,
    // Same unguarded-number family as `injectTimeoutMs`: a negative reaches `git log -n <negative>`,
    // throws inside the seed's own try and makes the session-start seed silently never run.
    seedLimit: positiveCount(raw.seedLimit, DEFAULT_SEED_LIMIT),
    codebaseSurvey: raw.codebaseSurvey ?? true,
    surveyModel: raw.surveyModel || "haiku",
    surveyBudgetUsd: raw.surveyBudgetUsd || 2,
    surveyRefreshCommits: raw.surveyRefreshCommits ?? 20,
    gitIngest: ["message", "full", "none"].includes(raw.gitIngest as string)
      ? (raw.gitIngest as "message" | "full" | "none")
      : "message",
    // Hostile input is a config typo, not an attack: keep only string entries so a stray number or
    // nested object cannot reach the API as a tag and fail the whole retain.
    retainTags: Array.isArray(raw.retainTags)
      ? raw.retainTags.filter((t): t is string => typeof t === "string" && t.trim() !== "")
      : [],
    // Undefined, not "", when unset or blank: the retain call distinguishes "not configured" (use
    // the built-in default) from a configured value, and an empty context would strip the default.
    retainContext:
      typeof raw.retainContext === "string" && raw.retainContext.trim() !== ""
        ? raw.retainContext
        : undefined,
    retainMetadata:
      raw.retainMetadata && typeof raw.retainMetadata === "object"
        ? Object.fromEntries(
            Object.entries(raw.retainMetadata).filter(([, v]) => typeof v === "string")
          )
        : {},
    observationScopes: resolveObservationScopes(raw.observationScopes),
    banks: raw.banks && typeof raw.banks === "object" ? raw.banks : {},
    paths: raw.paths && typeof raw.paths === "object" ? raw.paths : {},
    logLevel: ["debug", "info", "warn", "error"].includes(raw.logLevel as string)
      ? (raw.logLevel as "debug" | "info" | "warn" | "error")
      : "info",
    autoUpdate: raw.autoUpdate ?? true,
  };
}

function readRaw(path: string): RawConfig {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as RawConfig;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") {
      console.error(`hindsight: ignoring invalid config at ${path}: ${(e as Error)?.message || e}`);
    }
    return {};
  }
}

/** Shallow-merge b over a; `harnesses` never survives into a layer; `banks` merges by bank id and
 *  `paths` by prefix. */
function mergeRaw(a: RawConfig, b: RawConfig): RawConfig {
  const { harnesses: _drop, ...flat } = b;
  return {
    ...a,
    ...flat,
    banks: { ...(a.banks ?? {}), ...(b.banks ?? {}) },
    paths: { ...(a.paths ?? {}), ...(b.paths ?? {}) },
  };
}

/**
 * Keys a PROJECT-LOCAL (untrusted, repo-supplied) config may NOT set. These control where the user's
 * credential + prompts/transcripts are sent (`apiUrl`, `apiToken`) or remap banks globally
 * (`mapPathToBank`, which "overrides everything"). A repo can still set its own per-repo bank via
 * `bankId`/`bankIdTemplate` — just not the network endpoint, token, or global path→bank map. The
 * user-global config is trusted and unrestricted.
 */
export interface LoadOptions {
  /** Which harness is asking ("opencode", "claude-code", ...) — applies its `harnesses.<name>` overrides. */
  harness?: string;
  /** Explicit global-config path (default ~/.hindsight/coding-agent.json). */
  path?: string;
  /**
   * The HIGHEST-priority layer, applied after the environment and the file.
   *
   * A host that owns its own configuration surface — the dsh plugin's in-app settings page — passes
   * the user's choices here, so that surface is authoritative for exactly the fields it sets. Omit a
   * key to leave the file's (or the environment's) value in force: `mergeRaw` overwrites with
   * whatever the layer holds, `undefined` included, so callers must build this object by omission
   * rather than by assigning `undefined`.
   */
  overrides?: RawConfig;
}

/** Apply one config layer (its top level, then its `harnesses.<name>` override) over `raw`. */
function applyLayer(raw: RawConfig, layer: RawConfig, harness?: string): RawConfig {
  let out = mergeRaw(raw, layer);
  const perHarness = harness ? layer.harnesses?.[harness] : undefined;
  if (perHarness) out = mergeRaw(out, perHarness);
  return out;
}

/**
 * Env var backing each scalar setting: `HINDSIGHT_` + the field in SCREAMING_SNAKE.
 *
 * These are a FALLBACK, not an override — the config file still wins wherever it sets a value, so
 * an existing file behaves exactly as before. They exist for the places a file is awkward:
 * containers, CI, and secret managers that inject `HINDSIGHT_API_TOKEN` rather than writing a
 * credential to disk.
 *
 * The map-valued settings (mapPathToBank, harnesses, banks, retainMetadata, recallOptions, pages,
 * customPages, defaultBankConfig) are deliberately
 * absent: they are structures whose whole point is per-repo/per-harness/per-key branching, which
 * does not survive flattening into one env var. They stay file-only.
 */
const ENV_KEYS = {
  apiHeaders: "HINDSIGHT_API_HEADERS",
  recallTagsMatch: "HINDSIGHT_RECALL_TAGS_MATCH",
  recallTags: "HINDSIGHT_RECALL_TAGS",
  pageScope: "HINDSIGHT_PAGE_SCOPE",
  toolGuideMoments: "HINDSIGHT_TOOL_GUIDE_MOMENTS",
  autoInjectEveryTurns: "HINDSIGHT_AUTO_INJECT_EVERY_TURNS",
  injectQueryMaxChars: "HINDSIGHT_INJECT_QUERY_MAX_CHARS",
  serverMode: "HINDSIGHT_SERVER_MODE",
  apiUrl: "HINDSIGHT_API_URL",
  apiToken: "HINDSIGHT_API_TOKEN",
  // These four keep the names the old per-agent Claude Code plugin used, so a user migrating from
  // it can carry their existing environment over unchanged.
  apiPort: "HINDSIGHT_API_PORT",
  daemonIdleTimeout: "HINDSIGHT_DAEMON_IDLE_TIMEOUT",
  embedVersion: "HINDSIGHT_EMBED_VERSION",
  embedPackagePath: "HINDSIGHT_EMBED_PACKAGE_PATH",
  daemonProfile: "HINDSIGHT_DAEMON_PROFILE",
  bankId: "HINDSIGHT_BANK_ID",
  dynamicBankId: "HINDSIGHT_DYNAMIC_BANK_ID",
  bankIdTemplate: "HINDSIGHT_BANK_ID_TEMPLATE",
  resolveWorktrees: "HINDSIGHT_RESOLVE_WORKTREES",
  optInOnly: "HINDSIGHT_OPT_IN_ONLY",
  optInPaths: "HINDSIGHT_OPT_IN_PATHS",
  harness: "HINDSIGHT_HARNESS",
  disabled: "HINDSIGHT_DISABLED",
  retainSessions: "HINDSIGHT_RETAIN_SESSIONS",
  writeTools: "HINDSIGHT_WRITE_TOOLS",
  sessionContext: "HINDSIGHT_SESSION_CONTEXT",
  compactionAware: "HINDSIGHT_COMPACTION_AWARE",
  compactionRetain: "HINDSIGHT_COMPACTION_RETAIN",
  compactionMaxChars: "HINDSIGHT_COMPACTION_MAX_CHARS",
  rehydrateMode: "HINDSIGHT_REHYDRATE_MODE",
  rehydrateMaxChars: "HINDSIGHT_REHYDRATE_MAX_CHARS",
  rehydrateSessionMaxChars: "HINDSIGHT_REHYDRATE_SESSION_MAX_CHARS",
  rehydrateMaxHandles: "HINDSIGHT_REHYDRATE_MAX_HANDLES",
  codeFactEnabled: "HINDSIGHT_CODE_FACT_ENABLED",
  codeFactMaxChars: "HINDSIGHT_CODE_FACT_MAX_CHARS",
  maxParallelRetains: "HINDSIGHT_MAX_PARALLEL_RETAINS",
  reflectTimeoutMs: "HINDSIGHT_REFLECT_TIMEOUT_MS",
  reflectPatienceMs: "HINDSIGHT_REFLECT_PATIENCE_MS",
  reflectToolTimeoutMs: "HINDSIGHT_REFLECT_TOOL_TIMEOUT_MS",
  recallTimeoutMs: "HINDSIGHT_RECALL_TIMEOUT_MS",
  injectTimeoutMs: "HINDSIGHT_INJECT_TIMEOUT_MS",
  reflectBudget: "HINDSIGHT_REFLECT_BUDGET",
  recallToolBudget: "HINDSIGHT_RECALL_TOOL_BUDGET",
  recallToolMaxTokens: "HINDSIGHT_RECALL_TOOL_MAX_TOKENS",
  autoInject: "HINDSIGHT_AUTO_INJECT",
  backgroundRecall: "HINDSIGHT_BACKGROUND_RECALL",
  backgroundRecallFromAssistant: "HINDSIGHT_BACKGROUND_RECALL_FROM_ASSISTANT",
  syncRecallDepth: "HINDSIGHT_SYNC_RECALL_DEPTH",
  syncRecallMaxTokens: "HINDSIGHT_SYNC_RECALL_MAX_TOKENS",
  backgroundPromptDepth: "HINDSIGHT_BACKGROUND_PROMPT_DEPTH",
  backgroundPromptMaxTokens: "HINDSIGHT_BACKGROUND_PROMPT_MAX_TOKENS",
  backgroundAssistantDepth: "HINDSIGHT_BACKGROUND_ASSISTANT_DEPTH",
  backgroundAssistantMaxTokens: "HINDSIGHT_BACKGROUND_ASSISTANT_MAX_TOKENS",
  pageSearchLimit: "HINDSIGHT_PAGE_SEARCH_LIMIT",
  toolGuideExtra: "HINDSIGHT_TOOL_GUIDE_EXTRA",
  autoReflect: "HINDSIGHT_AUTO_REFLECT",
  pageRefreshEveryTurns: "HINDSIGHT_PAGE_REFRESH_EVERY_TURNS",
  pageTriggerType: "HINDSIGHT_PAGE_TRIGGER_TYPE",
  pageTriggerCron: "HINDSIGHT_PAGE_TRIGGER_CRON",
  autoSeed: "HINDSIGHT_AUTO_SEED",
  seedLimit: "HINDSIGHT_SEED_LIMIT",
  codebaseSurvey: "HINDSIGHT_CODEBASE_SURVEY",
  surveyModel: "HINDSIGHT_SURVEY_MODEL",
  surveyBudgetUsd: "HINDSIGHT_SURVEY_BUDGET_USD",
  surveyRefreshCommits: "HINDSIGHT_SURVEY_REFRESH_COMMITS",
  logLevel: "HINDSIGHT_LOG_LEVEL",
  autoUpdate: "HINDSIGHT_AUTO_UPDATE",
  gitIngest: "HINDSIGHT_GIT_INGEST",
  // Scalar modes only ("shared", "combined", "per_tag", "all_combinations"). An explicit scope
  // list is a list OF lists, which does not survive flattening into one variable — file-only.
  observationScopes: "HINDSIGHT_OBSERVATION_SCOPES",
  // Comma-separated, e.g. HINDSIGHT_RETAIN_TAGS="project:{gitProject},env:work". A LIST rather than
  // a map, so it flattens cleanly; its sibling retainMetadata stays file-only for the reason above.
  retainTags: "HINDSIGHT_RETAIN_TAGS",
  manageBankConfig: "HINDSIGHT_MANAGE_BANK_CONFIG",
  manageBanks: "HINDSIGHT_MANAGE_BANKS",
  retainExtractionMode: "HINDSIGHT_RETAIN_EXTRACTION_MODE",
} as const satisfies Partial<Record<keyof RawConfig, string>>;

/** Fields parsed as booleans/numbers/comma-separated lists; everything else is taken as a string. */
const ENV_BOOLEANS = new Set<keyof RawConfig>([
  "writeTools",
  "dynamicBankId",
  "resolveWorktrees",
  "optInOnly",
  "disabled",
  "retainSessions",
  "compactionAware",
  "compactionRetain",
  "codeFactEnabled",
  "autoReflect",
  "backgroundRecall",
  "backgroundRecallFromAssistant",
  "autoSeed",
  "codebaseSurvey",
  "autoUpdate",
  "manageBankConfig",
]);
const ENV_LISTS = new Set<keyof RawConfig>(["retainTags", "optInPaths", "manageBanks", "sessionContext", "recallTags"]);
const ENV_NUMBERS = new Set<keyof RawConfig>([
  "injectQueryMaxChars", "autoInjectEveryTurns",
  "apiPort",
  "daemonIdleTimeout",
  "maxParallelRetains",
  "reflectTimeoutMs",
  "reflectPatienceMs",
  "reflectToolTimeoutMs",
  "recallTimeoutMs",
  "recallToolMaxTokens",
  "syncRecallMaxTokens",
  "backgroundPromptMaxTokens",
  "backgroundAssistantMaxTokens",
  "injectTimeoutMs",
  "pageSearchLimit",
  "pageRefreshEveryTurns",
  "compactionMaxChars",
  "rehydrateMaxChars",
  "rehydrateSessionMaxChars",
  "rehydrateMaxHandles",
  "codeFactMaxChars",
  "seedLimit",
  "surveyBudgetUsd",
  "surveyRefreshCommits",
]);

/**
 * Read the env fallback layer. An unset or empty var contributes nothing (so it can't mask a file
 * value), and a malformed number is ignored with a warning rather than silently becoming NaN —
 * which would otherwise disable a timeout or cadence in a way that is very hard to trace.
 */
export function readEnvConfig(env: NodeJS.ProcessEnv = process.env): RawConfig {
  const out: Record<string, unknown> = {};
  for (const [key, name] of Object.entries(ENV_KEYS) as [keyof RawConfig, string][]) {
    const value = env[name];
    if (value === undefined || value.trim() === "") continue;
    if (key === "apiHeaders") {
      try { out[key] = resolveApiHeaders(JSON.parse(value)); } catch { console.error(`hindsight: ignoring ${name} — invalid header JSON`); }
    } else if (ENV_BOOLEANS.has(key)) {
      out[key] = ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
    } else if (ENV_LISTS.has(key)) {
      // Empty entries dropped, so a trailing comma or "a,,b" is a typo rather than an empty tag.
      const items = value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
      if (items.length) out[key] = items;
    } else if (ENV_NUMBERS.has(key)) {
      const n = Number(value);
      if (Number.isFinite(n)) out[key] = n;
      else console.error(`hindsight: ignoring ${name}=${value} — not a number`);
    } else {
      out[key] = value;
    }
  }
  return out as RawConfig;
}

/**
 * Environment variable carrying a host-owned config layer to the detached children that host spawns.
 *
 * A long-lived plugin host does not always resolve its connection facts from the shared file: dsh's
 * settings page lives in the host process, and the `LoadOptions.overrides` layer reaches only the code
 * running inside that process. Every child spawned from it — the deepen engine, the survey supervisor
 * and the MCP server that supervisor's agent starts — re-reads configuration from scratch, so without
 * this the child silently falls back to the Cloud default and 401s every request while the parent
 * talks to the local daemon. `startDaemonDetached` hand-patches exactly this for the daemon starter
 * (HINDSIGHT_SERVER_MODE / HINDSIGHT_API_PORT); carrying the whole layer fixes it for every child at
 * once, including hosts that never call `loadConfig` in-process at all.
 *
 * The value is a JSON `RawConfig` — the same shape as `LoadOptions.overrides` — so a child resolves
 * what its parent resolved. It deliberately ranks BELOW an explicit argument (see `loadConfig`): a
 * child handed its own overrides keeps them.
 *
 * It travels by INHERITANCE, so it reaches every descendant of the host, not only the Hindsight
 * children it was meant for: a process the agent spawns under that host (a test runner, a script)
 * resolves this layer too. That is harmless for anything that does not read this config, but a
 * suite asserting on resolution must neutralize it — this package's vitest config blanks it, for
 * exactly that reason.
 */
export const HOST_OVERRIDES_ENV = "HINDSIGHT_HOST_OVERRIDES";

/**
 * Parse the host-owned layer above, if one was passed down.
 *
 * An absent or blank value contributes nothing, so a host that exports an empty string cannot mask
 * the file, and a malformed one is ignored rather than fatal: configuration loading must never be
 * the reason an agent loses its memory.
 */
function readHostOverrides(env: NodeJS.ProcessEnv = process.env): RawConfig | undefined {
  const value = env[HOST_OVERRIDES_ENV];
  if (value === undefined || value.trim() === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null ? (parsed as RawConfig) : undefined;
  } catch {
    console.error(`hindsight: ignoring malformed ${HOST_OVERRIDES_ENV}`);
    return undefined;
  }
}

/** Load + resolve config from THE config file, with env as a fallback. Missing file -> defaults. */
export function loadConfig(opts: LoadOptions | string = {}): Config {
  const o: LoadOptions = typeof opts === "string" ? { path: opts } : opts; // legacy: loadConfig(path)
  // Env first so the FILE wins on any field it sets.
  const withEnv = applyLayer({}, readEnvConfig(), o.harness);
  const withFile = applyLayer(withEnv, readRaw(o.path ?? CONFIG_PATH), o.harness);
  // A host-owned surface (the dsh plugin's settings page) wins over both: it is the user speaking
  // most recently and most directly, and a page that showed one endpoint while the plugin used
  // another would be a lie. Absent keys leave the lower layers in force.
  //
  // A detached child cannot see that surface, so its host also exports the same layer through
  // HOST_OVERRIDES_ENV; an explicit argument is the child speaking, and wins over the inherited copy.
  const hostOwned = o.overrides ?? readHostOverrides();
  const raw = hostOwned ? applyLayer(withFile, hostOwned, o.harness) : withFile;
  // The harness that ASKED is the correct fallback for an unset `harness` field — not a hardcoded
  // "opencode", whose silent default misfiled every other harness's background seed into an
  // `opencode::<project>` bank (#3247). An explicit `harness:` in the config file still wins.
  if (!raw.harness && o.harness) raw.harness = o.harness;
  // Local-first is a DSH fallback only. Explicit URL/token/mode from any layer wins.
  if (o.harness === "dsh" && raw.serverMode === undefined && raw.apiUrl === undefined && !raw.apiToken)
    raw.serverMode = "daemon";
  const cfg = resolveConfig(raw);
  setKeptToolInputs(cfg.keepToolInputs);
  return cfg;
}

/** Bank-resolution fields are meaningless inside a `banks.<id>` section (they can't change the id
 *  that selected it) — strip them so a typo there can't silently re-route memory. */
const BANK_OVERRIDE_EXCLUDED = [
  "bankId",
  "bankIdTemplate",
  "mapPathToBank",
  "dynamicBankId",
  "resolveWorktrees",
  // Approval is decided BEFORE the bank is resolved, so a `banks.<id>` section naming these could
  // only ever arrive too late to matter — strip them rather than let them read as effective.
  "optInOnly",
  "optInPaths",
  "harness",
] as const;

/**
 * Apply the `banks.<bankId>` override section (if any) to an already-resolved config — the step
 * that runs AFTER bank resolution, giving per-repo opt-in/out (disable, retainSessions, gitIngest,
 * survey settings, ...) from the ONE global config file.
 */
export function applyBankConfig(
  cfg: Config,
  resolvedId: string,
  /** The directory the bank was resolved FROM. Supplying it enforces `optInOnly`; every entry
   *  point already has it to hand, having just passed it to bank resolution. */
  directory?: string
): { cfg: Config; bankId: string } {
  // Rides the `disabled` gate every entry point already checks after bank resolution, rather than
  // adding a second thing eight call sites must remember — and that gate is known to stop the run
  // before anything creates a bank.
  if (directory !== undefined && !isOptedIn(cfg, directory))
    return { cfg: { ...cfg, disabled: true }, bankId: resolvedId };
  const byPath = directory === undefined ? undefined : pathSection(cfg, cfg.paths, directory);
  if (byPath) {
    // A path entry never renames the bank: only `banks.<id>` may, below.
    const { bank: _rename, ...rest } = overrideFields(byPath);
    cfg = { ...cfg, ...resolvePartial(cfg, rest as RawConfig) };
  }
  const section = cfg.banks[resolvedId];
  if (!section) return { cfg, bankId: resolvedId };
  const safe = overrideFields(section);
  // `bank` renames the destination — single hop, selected by the ORIGINAL resolved id (the
  // target's own banks section, if any, is deliberately NOT consulted: no chaining).
  const bankId = typeof safe.bank === "string" && safe.bank ? (safe.bank as string) : resolvedId;
  delete safe.bank;
  return { cfg: { ...cfg, ...resolvePartial(cfg, safe as RawConfig) }, bankId };
}

/** An override section minus what it may not set: the resolution/approval fields and the nested
 *  maps (a section cannot carry sections of its own). */
function overrideFields(section: object): Record<string, unknown> {
  const safe: Record<string, unknown> = { ...section };
  for (const k of BANK_OVERRIDE_EXCLUDED) delete safe[k];
  delete safe.banks;
  delete safe.paths;
  return safe;
}

/** Resolve just the fields present in `patch`, defaulting against the CURRENT cfg (not the global
 *  defaults) so an override only changes what it names. */
function resolvePartial(cfg: Config, patch: RawConfig): Partial<Config> {
  const full = resolveConfig(patch);
  const out: Partial<Config> = {};
  const touched = RECALL_CHANNEL_CONFIG_KEYS.filter((key) => key in patch);
  for (const key of Object.keys(patch) as (keyof RawConfig)[]) {
    // The six channel keys have no same-named resolved field: they resolve into `recallChannels`
    // and rewrite `recallOptions`, so the generic copy below can only ever carry the defaults a
    // patch-alone resolve invented. They are handled as one derived group after the loop.
    if ((RECALL_CHANNEL_CONFIG_KEYS as readonly string[]).includes(key)) continue;
    if (key === "recallOptions" && touched.length > 0) continue;
    if (key in full)
      (out as Record<string, unknown>)[key] = (full as unknown as Record<string, unknown>)[key];
  }
  // A patch that names a channel, the automatic body, or one of the two legacy background booleans
  // re-derives the whole channel group. The booleans belong here because they are the LEGACY input
  // the background channels inherit: `banks.<id>: { backgroundRecall: true }` is a real opt-in for
  // that bank, and recomputing only on channel/body patches left B (and C) `off` while
  // `cfg.backgroundRecall` said `true` — the runtime gate reads the channel depth, so the bank was
  // silently memory-less.
  if (
    touched.length > 0 ||
    "recallOptions" in patch ||
    // A layer that states an omission (the settings page's "no cap") has to re-derive the body too,
    // or the generic copy below would carry the omission alone and leave the outer cap in place.
    "recallOmit" in patch ||
    "backgroundRecall" in patch ||
    "backgroundRecallFromAssistant" in patch
  ) {
    const patched = (key: string): unknown => (key in patch ? (patch as Record<string, unknown>)[key] : undefined);
    // A channel the patch does not name keeps what it had — but only the parts that were EXPLICIT
    // are fed back as raw keys. An inherited depth/cap must stay inherited, or a bank section that
    // names one channel would silently freeze the others' legacy values as if the section chose
    // them (and would also claim them in the effective-view superseded report).
    const carried = (name: (typeof RECALL_CHANNEL_NAMES)[number]): {
      depth: unknown;
      cap: unknown;
    } => {
      const policy = cfg.recallChannels[name];
      return {
        depth: policy.depthExplicit ? policy.depth : undefined,
        cap: policy.capExplicit ? (policy.maxTokens === undefined ? 0 : policy.maxTokens) : undefined,
      };
    };
    const rawChannel = (name: (typeof RECALL_CHANNEL_NAMES)[number]): RecallChannelRaw => {
      const keys = RECALL_CHANNEL_KEYS[name];
      const had = carried(name);
      const depth = keys.depth in patch ? patched(keys.depth) : had.depth;
      const cap = keys.maxTokens in patch ? patched(keys.maxTokens) : had.cap;
      return { [keys.depth]: depth, [keys.maxTokens]: cap } as RecallChannelRaw;
    };
    const patchOptions =
      patch.recallOptions && typeof patch.recallOptions === "object" && !Array.isArray(patch.recallOptions)
        ? (patch.recallOptions as Record<string, unknown>)
        : undefined;
    // The legacy base this bank resolves against: the patch's own automatic body when it names
    // one (a bank section REPLACES that object, as it always has), otherwise the file's pre-channel
    // values — the only place they survive, because resolving A rewrote `cfg.recallOptions`.
    // `undefined` in the record means the file or the page DELIBERATELY cleared the cap (a raw 0),
    // and it is carried as that 0: `legacyRecallPolicyOf` reads 0 as "no cap", while an ABSENT key
    // means the default 2000. Omitting the key here rebuilt the section's inherited cap as 2000,
    // which is the merge path's own version of "the cleared cap comes back" — every channel that
    // did not name its own cap then sent it.
    const legacyOptions: Record<string, unknown> = patchOptions
      ? { ...patchOptions }
      : {
          budget: cfg.legacyRecall.rawBudget === undefined ? cfg.legacyRecall.budget : cfg.legacyRecall.rawBudget,
          max_tokens: cfg.legacyRecall.maxTokens ?? 0,
        };
    // The two legacy booleans are part of the SAME legacy layer as the automatic body: a section may
    // switch its own background channel on (or off) and that choice is what its inherited channel
    // depths must come from. Only a boolean the patch NAMES wins; an absent one stays global.
    const legacyBooleans = {
      backgroundRecall: "backgroundRecall" in patch ? patch.backgroundRecall === true : cfg.backgroundRecall,
      backgroundRecallFromAssistant:
        "backgroundRecallFromAssistant" in patch
          ? patch.backgroundRecallFromAssistant === true
          : cfg.backgroundRecallFromAssistant,
    };
    const merged = resolveRecallChannels({
      recallOptions: legacyOptions,
      ...legacyBooleans,
      ...rawChannel("sync"),
      ...rawChannel("backgroundPrompt"),
      ...rawChannel("backgroundAssistant"),
    });
    out.recallChannels = merged;
    // `legacyRecallPolicyOf` reads the raw ENVELOPE (`{ recallOptions, backgroundRecall, ... }`), not
    // the body: passing the body made it fall back to the defaults, so a replaced `recallOptions`
    // lost the very budget/cap it had just set. The next partial resolve then rebuilt every
    // inherited channel from the false record — a bank naming one channel moved the others.
    if (patchOptions || "backgroundRecall" in patch || "backgroundRecallFromAssistant" in patch) {
      out.legacyRecall = legacyRecallPolicyOf({ recallOptions: legacyOptions, ...legacyBooleans });
    }
    // A's body: the base minus its legacy budget/cap, plus the resolved sync policy. `undefined`
    // cap means the key is absent and `recallOmit` tells the client not to re-add its default.
    // With no channel configured the body is exactly what the patch/file says, including a
    // patch-level `budget`/`max_tokens` — nothing here may quietly drop it.
    const body: Record<string, unknown> = patchOptions
      ? { ...patchOptions }
      : { ...cfg.recallOptions };
    // A cap of 0 means the same thing in a section as in the file: send none. The API has no
    // zero-token request, so the value is dropped here exactly as `resolveConfig` drops it — a
    // section that only re-derived a channel must not put a literal 0 on the wire.
    const zeroCap = body.max_tokens === 0;
    if (zeroCap) delete body.max_tokens;
    if (merged.configured) {
      delete body.budget;
      delete body.max_tokens;
    }
    const recallOptions =
      merged.configured && merged.sync.depth !== "off" ? channelRecallOptions(body, merged.sync) : body;
    out.recallOptions = recallOptions;
    // The same rule as `resolveConfig`, and it has to be stated here too: a section whose body
    // carries no cap must not fall back to the client's default 2000 when the omission was a
    // choice. That choice is either this section's own (`max_tokens: 0`, or a stated omission) or
    // the outer config's, which a section that does NOT replace the body inherits — the body it
    // inherits already lost the key, so its absence is all this merge can see.
    const declaredOmit = Array.isArray(patch.recallOmit)
      ? patch.recallOmit.filter((key): key is string => typeof key === "string")
      : [];
    const inheritedOmit = patchOptions === undefined && cfg.recallOmit.includes("max_tokens");
    const omitsCap =
      !("max_tokens" in recallOptions) &&
      (zeroCap ||
        declaredOmit.includes("max_tokens") ||
        inheritedOmit ||
        (merged.configured && merged.sync.depth !== "off"));
    out.recallOmit = omitsCap ? ["max_tokens"] : [];
  }
  // The legacy key resolves into a differently-named field, so the loop above can't carry it.
  if ("autoReflect" in patch && !("autoInject" in patch)) out.autoInject = full.autoInject;
  // `apiUrl` is derived from `serverMode` + `apiPort`, so an override naming any of the three
  // re-derives all three against the current cfg: `{ serverMode: "daemon" }` alone must also move
  // the URL to the local daemon, and `{ apiUrl }` under a global daemon mode stays ignored.
  //
  // The fallback for `apiUrl` keys on the PATCH's mode, not the global cfg's: the effective URL
  // (derived or not) is the service the process talks to TODAY, and only a patch that moves to
  // daemon mode has a better answer (the port). Keying on the global mode instead — dropping
  // cfg.apiUrl whenever the GLOBAL was daemon — resolved a bank section saying only
  // `{ "serverMode": "self-hosted" }` onto the CLOUD default, silently repointing that bank's
  // memory at a different service.
  if ("serverMode" in patch || "apiUrl" in patch || "apiPort" in patch) {
    const conn = resolveConfig({
      serverMode: patch.serverMode ?? cfg.serverMode,
      apiPort: patch.apiPort ?? cfg.apiPort,
      apiUrl: patch.apiUrl ?? (patch.serverMode === "daemon" ? undefined : cfg.apiUrl),
    });
    out.serverMode = conn.serverMode;
    out.apiUrl = conn.apiUrl;
    out.apiPort = conn.apiPort;
  }
  return out;
}

/** The valid `keepToolInputs` rules; each bad one is dropped on its own, with a warning. */
function keptToolRules(value: unknown): Record<string, KeptToolInput> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, KeptToolInput> = {};
  for (const [tool, rule] of Object.entries(value)) {
    if (typeof rule === "string" && rule) {
      out[tool] = rule;
      continue;
    }
    const r = rule as { field?: unknown; match?: unknown } | null;
    const field = r && typeof r === "object" && typeof r.field === "string" ? r.field : "";
    const match = r && typeof r === "object" && typeof r.match === "string" ? r.match : undefined;
    try {
      if (match !== undefined) new RegExp(match);
    } catch {
      log.warn(
        "config",
        `keepToolInputs.${tool}: invalid regex ${JSON.stringify(match)}, rule ignored`
      );
      continue;
    }
    if (!field) {
      log.warn("config", `keepToolInputs.${tool}: needs a field name, rule ignored`);
      continue;
    }
    out[tool] = match === undefined ? field : { field, match };
  }
  return out;
}


function resolveApiHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (!/^[!#$%&\'*+.^_`|~0-9A-Za-z-]+$/.test(key) || typeof val !== "string" || /[\r\n]/.test(val)) {
      log.warn("config", "ignoring invalid apiHeaders entry"); continue;
    }
    out[key] = val;
  }
  return out;
}
