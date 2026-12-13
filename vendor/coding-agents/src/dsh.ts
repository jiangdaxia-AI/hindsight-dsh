/**
 * DeepSeek Harness (`dsh`) entrypoint — a native Cordis plugin.
 *
 * dsh is plugin-first: its canonical extension surface is a set of typed lifecycle events, and its
 * Claude Code / Codex hook bridges are just translators onto that same surface. So this integration
 * binds the events directly instead of installing hook binaries — a bridge would cost the same
 * install (neither bridge ships in a default profile) while losing the transcript, the session id
 * and the awaited stop boundary.
 *
 *   agent/session-start  -> RuntimeCore.seedIfCold      (cold-check + background git/codebase seed)
 *   agent/pre-step       -> RuntimeCore.stepContext  (recall) + the injection as a sourced message
 *   agent/turn-stopping  -> RuntimeCore.onSessionIdle   (write-back of the completed exchange)
 *   ctx.tools            -> the hindsight_* knowledge suite, registered natively
 *
 * ONE dsh PROCESS SERVES MANY WORKSPACES. Unlike opencode/Kilo/Cline — one process, one project —
 * dsh's Web UI creates sessions in whatever directory the user picks, each with its own
 * `session.header.cwd`. Memory is per-repo, so a RuntimeCore (bank, client, seed) is built PER
 * WORKSPACE ROOT and cached, never once per process.
 *
 * The plugin imports NOTHING from dsh at all: every host shape is structurally typed here, and the
 * tool definitions are built in dsh's own registry shape rather than through its `defineTool`
 * builder (see `toDshParameters`). So there is no dsh package for pnpm to resolve inside a profile,
 * and no version to keep in step — any dsh whose event names still match can load this file.
 */
import { AssistantRecall, intermediateText } from "./core/assistant-recall";
import { randomUUID } from "node:crypto";
import type { RawConfig } from "./core/config";
import { resolveHostMemory } from "./core/host-client";
import {
  codeFactDocument,
  readWorkingTreeChange,
  sessionTouchedPaths,
  touchedPathsFromEvents,
} from "./core/code-facts";
import {
  createCompactionWatcher,
  spanDocumentId,
  type CompactionWatcher,
} from "./core/compaction-watcher";
import { diag } from "./core/diag";
import { BackgroundRecall } from "./core/background-recall";
import { formatRecallFallback, RECALL_INJECT_LEAD } from "./core/inject";
import { DeliveredFactLedger, filterRecallFragment } from "./core/recall-channels";
import { buildKnowledgeTools, type ToolSpec } from "./core/knowledge-tools";
import { HindsightClient } from "./core/hindsight";
import { describeError, log } from "./core/log";
import {
  planRehydration,
  renderSpanText,
  renderStoredSpanText,
  REHYDRATION_TAG,
  type RehydrateConfig,
} from "./core/rehydration";
import { buildRetainStamp, type RetainStamp } from "./core/retain-stamp";
import { RuntimeCore } from "./core/runtime";
import { withKeptToolInputs } from "./core/transcript-util";
import { HINDSIGHT_PLUGIN, readDshEvents, type DshSessionEvent } from "./core/transcript-dsh";

const HARNESS = "dsh";
export interface DshSessionPersistence {
  open(id: string, access: "read", opts?: {signal?: AbortSignal}): Promise<{ inheritedEventCount?: number; read(offset?: number, length?: number, opts?: {signal?: AbortSignal}): Promise<{ events: readonly DshSessionEvent[] }>; close(): Promise<void> }>;
}
const sessionStores: { store: DshSessionPersistence }[] = [];
let sessionStore: DshSessionPersistence | undefined;
export async function readPastSession(store: DshSessionPersistence, sessionId: string, signal?: AbortSignal): Promise<import("./core/chat").TransportTurn[]> {
  const handle = await store.open(sessionId, "read", {signal});
  try {
    const { events } = await handle.read(undefined, undefined, {signal});
    const prefix = handle.inheritedEventCount ?? 0;
    if (!Number.isSafeInteger(prefix) || prefix < 0 || prefix > events.length) throw new Error("Invalid inherited session prefix");
    return readDshEvents(events.slice(prefix));
  }
  finally { await handle.close(); }
}
export async function readStoredSession(sessionId: string, signal?: AbortSignal): Promise<import("./core/chat").TransportTurn[]> {
  return sessionStore ? readPastSession(sessionStore, sessionId, signal) : [];
}

/** Cordis plugin name (loader diagnostics, and the `source.plugin` on everything we inject). */
export const name = HINDSIGHT_PLUGIN;

/** The agent registry owns the lifecycle events below; without it there is nothing to bind. */
export const inject = ["agents"];

// ── host shapes (structural: this package must not depend on dsh's packages) ─────

interface DshSession {
  readonly header: { readonly id: string; readonly cwd?: string; readonly origin?: string };
  /**
   * Legacy in-memory event log. Present on DeepSeek Harness < alpha.4; removed in alpha.4+.
   * Prefer {@link snapshotEvents} when available.
   */
  readonly events?: readonly DshSessionEvent[];
  /** Public accessor on DeepSeek Harness alpha.4+ (replaces the removed `events` property). */
  snapshotEvents?(): readonly DshSessionEvent[];
  readonly inheritedEventCount?: number;
  /**
   * The ordered surface the model is actually sent (dsh's `Session.surface`): surface-event seqs in
   * model-visible order, with compacted ranges already removed. This is the authoritative answer to
   * "is my injected block still in effective context" — the append-only log still contains a
   * shadowed event, so presence in the log alone is NOT enough. Optional because older/other hosts
   * may not expose it; the adapter falls back to the compaction ledger or to the previous dedup.
   */
  readonly surface?: { readonly nodes?: readonly number[] };
}

interface DshAgent {
  readonly session: DshSession;
}

/** A `user/message` as dsh's pre-step decision carries it. */
interface DshUserMessage {
  role: "user";
  content: { type: string; text?: string }[];
  source: { kind: string; form?: string };
  id?: string;
}

type PreStepDecision =
  | { kind: "enter"; messages: DshUserMessage[] }
  | { kind: "reject"; [key: string]: unknown };

interface PreStepPayload {
  agent: DshAgent;
  signal: AbortSignal;
  /** The proposed step's coordinates. Absent on a host older than this contract: sync path then. */
  turn?: number;
  step?: number;
}

/** The Cordis context surface this plugin uses. */
interface DshContext {
  /**
   * Legacy session-start event. Present on DeepSeek Harness 0.1.x, ABSENT from 0.2.x — binding a
   * missing event is inert rather than an error, so it is kept for older hosts and paired with
   * `agent/created` below.
   */
  on(
    event: "agent/session-start",
    listener: (payload: { agent: DshAgent }) => void
  ): (() => void) | void;
  /**
   * The 0.2.x replacement for `agent/session-start`: an entered agent is ready for per-agent
   * initialization. `source` says why the session lifecycle began.
   *
   * `mode: serial` — listeners are AWAITED before creation resolves and AgentLoop holds queued
   * input until they finish ("A throw or rejection fails creation and skips later listeners"), so
   * this listener must return immediately and must never await a network round-trip.
   */
  on(
    event: "agent/created",
    listener: (payload: {
      agent: DshAgent;
      source: "startup" | "resume" | "clear" | "compact";
      signal?: AbortSignal;
    }) => undefined | Promise<undefined>
  ): (() => void) | void;
  on(
    event: "agent/pre-step",
    listener: (
      payload: PreStepPayload,
      next: () => Promise<PreStepDecision>
    ) => Promise<PreStepDecision>,
    options?: { prepend?: boolean }
  ): (() => void) | void;
  on(
    event: "agent/turn-stopping",
    listener: (payload: { agent: DshAgent }) => Promise<void> | void
  ): (() => void) | void;
  on(
    event: "agent/disposed",
    listener: (payload: { agent: DshAgent }) => void
  ): (() => void) | void;
  /**
   * The post-commit append feed, for EVERY session in the process. `compaction/*` are durable
   * session event types rather than Cordis events, so this is the only way to observe them — dsh's
   * own docs say to listen here and switch on `event.type`.
   *
   * A listener registered from the plugin's own context is untagged and therefore receives every
   * session, which is what one-process-many-workspaces requires.
   */
  on(
    event: "session/event",
    listener: (session: DshSession, event: DshSessionEvent) => void
  ): (() => void) | void;
  inject(names: string[], callback: (ctx: DshToolContext) => void): void;
  /**
   * Register a teardown that runs when this plugin unloads. Everything registered through `ctx` is
   * disposed automatically, so this exists only for work the framework cannot know about — an
   * in-flight network write-back, which nothing else would ever wait for.
   */
  effect(callback: () => (() => void) | void): (() => void) | void;
}

interface DshToolContext {
  tools: {
    register(definition: unknown): void;
    /** Registry introspection; used only to log what the host ended up exposing. */
    schemas?(): { name: string }[];
  };
}

/** `exec` as a dsh tool body receives it (only the caller matters to us). */
interface DshToolRunContext {
  readonly agent?: DshAgent;
}

// ── per-workspace runtime cache ─────────────────────────────────────────────────

export interface Workspace {
  core: RuntimeCore;
  root: string;
  /** Started by the first SESSION in this repo, then shared by every later one. */
  seeded?: Promise<void>;
  tools?: ToolSpec[];
  /**
   * Watches this workspace's sessions for context compactions. Built with the workspace so it
   * carries THIS repo's bank config and retain stamp, not the launch directory's.
   */
  watcher?: CompactionWatcher;
  /**
   * Rehydration limits, resolved once from this workspace's bank config. Held here rather than read
   * off `core` per step because `agent/pre-step` is an awaited waterfall and nothing on it should
   * re-derive config.
   */
  rehydrate: RehydrateConfig;
  /**
   * Code-grounded facts, resolved once from this workspace's bank config. Off by default: it adds
   * an extraction per changed turn and changes what the bank contains.
   */
  codeFacts: { enabled: boolean; maxChars: number };
  /**
   * The user's `retainTags`/`retainMetadata` for one session, resolved against this workspace's bank.
   * A factory because those templates can name the session, and the two document types written
   * outside the ordinary write-back (compacted spans, code facts) are the ones that used to miss the
   * user's provenance entirely.
   */
  stampFor: (sessionId: string) => RetainStamp;
}

/** `null` caches "memory is off for this repo" so a disabled bank isn't re-derived every turn. */
const workspaces = new Map<string, Workspace | null>();
/**
 * sessionId -> agent, so a core's transcript source (which only receives the id) can read the live
 * log back on stop. `agent/disposed` is what bounds it: an agent holds its whole session log, so
 * dropping the entry when the host disposes the agent is what keeps a long-lived Web server from
 * pinning every session it ever opened.
 */
const liveAgents = new Map<string, DshAgent>();
/**
 * Which sessions have had their one `seedFromLog` pass. Guards against the double bind below
 * (`agent/session-start` AND `agent/created` both firing on hosts that carry both events): the
 * by-key span dedupe keeps a second pass HARMLESS, but it is a full scan of a resumed session's
 * log for nothing. Dropped on disposal like every other per-session map.
 */
const sessionStarted = new Set<string>();
/**
 * sessionId -> the watcher that owns its compaction ledger.
 *
 * `session/event` fires for EVERY session in the process, including ones this plugin does not
 * track, so the handler needs an O(1) "do I care about this session" test that does not touch the
 * filesystem or derive a bank. This map is that test: it is populated when a session is entered
 * (when the workspace is already being resolved for other reasons) and dropped on disposal.
 *
 * A session that is absent is simply not tracked — a subagent, or a repo where memory is off — and
 * its events are ignored, which is the correct outcome rather than a miss.
 */
const sessionWatchers = new Map<string, CompactionWatcher>();

/** Opt-in background recalls for this process. One per host: its transport bound is host-wide. */
const automaticFlights = new Map<string, Set<Promise<unknown>>>();
function trackAutomatic<T>(id: string, start: () => Promise<T>): Promise<T> {
  const task = start(), flights = automaticFlights.get(id) ?? new Set<Promise<unknown>>();
  automaticFlights.set(id, flights); flights.add(task);
  void task.then(() => release(), () => release());
  function release() { flights.delete(task); if (!flights.size) automaticFlights.delete(id); }
  return task;
}
async function settleAutomaticFlights(id: string): Promise<void> {
  while (automaticFlights.get(id)?.size) await Promise.allSettled([...automaticFlights.get(id)!]);
}
const backgroundRecall: BackgroundRecall = new BackgroundRecall({
  otherFlights: () => assistantRecall.inFlight,
  // One PHYSICAL flight per session across B and C. A cancelled transport that has not settled
  // still owns the slot, so B waits for it instead of opening a second socket for the session.
  sessionBusy: (sessionId) => assistantRecall.busyFor(sessionId),
});
const assistantRecall: AssistantRecall = new AssistantRecall(
  () => backgroundRecall.inFlight,
  // C's slot just freed: a B that was coalesced behind it can start now.
  (sessionId) => backgroundRecall.drain(sessionId)
);
/**
 * What A, B and C have already delivered to a session's CURRENT turn.
 *
 * One ledger for all three channels, because the duplicate is a fact the model would otherwise read
 * twice. Reset per turn by construction (see `DeliveredFactLedger.take`), and dropped with the
 * session so a long-lived process keeps one entry per live session.
 */
const deliveredFacts = new DeliveredFactLedger();
let configGeneration = 0;

/**
 * The host's OWN configuration layer, when the host owns an in-app settings surface.
 *
 * `undefined` for the packaged plugin, which reads `~/.hindsight/coding-agent.json` — the file every
 * other Hindsight harness shares. A host that renders its own page (the standalone dsh plugin)
 * registers a thunk here instead, so the values the user just saved are the values this runtime
 * uses, and the config file stays the fallback for every field the page does not name.
 *
 * A thunk and not a value: a volatile settings write updates the running fiber's config references
 * in place, so a snapshot captured once at load would answer with the value from before the edit.
 */
let runtimeOverrides: (() => RawConfig | undefined) | undefined;

/**
 * Install (or clear) the host-owned configuration layer, dropping every cached workspace so the next
 * event re-derives against the new values.
 *
 * Cached workspaces are keyed by repo and close over their `Config`, so a setting that changes an
 * endpoint, a bank, or the opt-out cannot reach a workspace that already exists. Each one is flushed
 * before it is forgotten: `agent/disposed` looks its workspace up by root, and one dropped here would
 * never be drained by that path.
 *
 * @param source - returns the host's layer, or `undefined` to fall back to file + environment.
 */
const runtimeSources: { source: (() => RawConfig | undefined) | undefined }[] = [];
export function refreshRuntimeConfigSource(source: () => RawConfig | undefined): void {
  if (runtimeSources.at(-1)?.source === source) setRuntimeConfigSource(source);
}
export function ownRuntimeConfigSource(source: (() => RawConfig | undefined) | undefined): () => void {
  const owner = { source };
  runtimeSources.push(owner);
  setRuntimeConfigSource(source);
  return () => {
    const index = runtimeSources.indexOf(owner);
    if (index < 0) return;
    const wasTop = index === runtimeSources.length - 1;
    runtimeSources.splice(index, 1);
    if (wasTop) setRuntimeConfigSource(runtimeSources.at(-1)?.source);
  };
}
export function setRuntimeConfigSource(source: (() => RawConfig | undefined) | undefined): void {
  runtimeOverrides = source;
  configGeneration += 1;
  assistantRecall.detach();
  for (const workspace of workspaces.values()) { workspace?.core.stopReplay(); void workspace?.core.flush(); }
  workspaces.clear();
}


/**
 * Prefer `session.snapshotEvents()` (DeepSeek Harness alpha.4+); fall back to the legacy
 * `session.events` property so older hosts keep working. Missing both yields an empty log —
 * which is exactly the alpha.4 breakage when callers still read `events` alone.
 */
export function dshSessionEvents(
  session: Pick<DshSession, "snapshotEvents" | "events">
): readonly DshSessionEvent[] {
  return session.snapshotEvents?.() ?? session.events ?? [];
}

/** Where a session is working. dsh records it on the session header; a session without one is rare. */
function workspaceRoot(agent: DshAgent): string {
  return agent.session.header.cwd || process.cwd();
}

/**
 * The memory runtime for one workspace root, built on first use.
 *
 * Bank derivation and the per-bank opt-out live here rather than in `apply`, because the plugin
 * loads before any session exists and the process may end up serving several unrelated
 * repositories. Building one has NO side effect: the seed is started by `ensureSeeded` when a
 * session actually opens, so merely registering the tools never seeds the launch directory.
 */
function workspaceFor(root: string): Workspace | undefined {
  const cached = workspaces.get(root);
  if (cached !== undefined) return cached ?? undefined;

  // One shared builder for every long-lived host (core/host-client.ts): the global switch, the
  // per-bank opt-out and `optInOnly` all land in `cfg.disabled`.
  const { cfg, bankId, client } = resolveHostMemory(HARNESS, root, runtimeOverrides?.());
  if (cfg.disabled) {
    workspaces.set(root, null); // inert: same agent, no memory (baseline parity)
    return undefined;
  }
  // The 5th argument is this host's whole reason for existing here: RuntimeCore binds the
  // knowledge tools (and retain stamps) to the workspace it is given, and dsh's process cwd is the
  // launch directory, routinely a different repository from the session's.
  const core = new RuntimeCore(client, bankId, cfg, HARNESS, root);
  // The write-back path reads the log back off the live agent — dsh keeps the whole session in
  // memory, so unlike opencode there is nothing to refetch over HTTP.
  core.setPastSessionSource((id, signal) => withKeptToolInputs(cfg.keepToolInputs, () => readStoredSession(id, signal)));
  core.setTranscriptSource(async (sessionId) => {
    const agent = liveAgents.get(sessionId);
    // alpha.4+ removed Session.events; snapshotEvents() is the public accessor.
    return agent ? readDshEvents(dshSessionEvents(agent.session).slice(agent.session.inheritedEventCount ?? 0), cfg.keepToolInputs) : [];
  });
  const stampFor = (sessionId: string): RetainStamp =>
    buildRetainStamp(cfg, { directory: root, harness: HARNESS, bankId, sessionId });
  const workspace: Workspace = {
    core,
    root,
    stampFor,
    rehydrate: {
      mode: cfg.rehydrateMode,
      maxChars: cfg.rehydrateMaxChars,
      sessionMaxChars: cfg.rehydrateSessionMaxChars,
      maxHandles: cfg.rehydrateMaxHandles,
    },
    codeFacts: { enabled: cfg.codeFactEnabled, maxChars: cfg.codeFactMaxChars },
  };
  // Compaction awareness is built WITH the workspace so it inherits this repo's bank and retain
  // stamp. It is created even when `compactionAware` is off — an inert watcher costs one map — so
  // the `session/event` path has no branch to get wrong.
  if (cfg.compactionAware) {
    workspace.watcher = createCompactionWatcher({
      harness: HARNESS,
      maxChars: cfg.compactionMaxChars,
      stampFor: (sessionId) => {
        const stamp = stampFor(sessionId);
        return { tags: stamp.tags, metadata: stamp.metadata };
      },
      retain: (request) => {
        if (!cfg.compactionRetain) return;
        core.retainDocument(request);
      },
      diag: (event, fields) => diag(HARNESS, event, fields),
    });
  }
  workspaces.set(root, workspace);
  return workspace;
}

/**
 * Start this repo's cold-check + background seed once.
 *
 * Fire-and-forget by design: `agent/session-start` is an emit that no extension point awaits, and
 * the Web UI must not wait on a network round-trip to open a session. Nothing the first prompt
 * needs comes from here — it builds its own knowledge preamble from that session's page list.
 */
function ensureSeeded(workspace: Workspace): void {
  workspace.seeded ??= workspace.core.seedIfCold(workspace.root);
}

function workspaceForAgent(agent: DshAgent): Workspace | undefined {
  // A subagent session is a child of a conversation we already track: injecting into it would pay
  // for a second recall per delegation, and retaining it would file a fragment of a session that
  // the parent already stores in full.
  if (agent.session.header.origin === "subagent") return undefined;
  return workspaceFor(workspaceRoot(agent));
}

// ── message helpers ─────────────────────────────────────────────────────────────

/**
 * The human text in this step's claimed batch.
 *
 * `agent/pre-step` fires before EVERY step, including tool continuations that claimed no new input,
 * and other plugins contribute their own context messages to the same batch (V3 hosts tag them
 * `kind: 'plugin'`, V4 hosts use a producer-owned kind such as `time-context`). Only a
 * `kind: 'user'` message is a prompt worth recalling on.
 */
function promptOf(messages: readonly DshUserMessage[]): string {
  return (messages || [])
    .filter((message) => message?.source?.kind === "user")
    .flatMap((message) => message.content || [])
    .filter((block) => block?.type === "text" && block.text)
    .map((block) => block.text!)
    .join("\n")
    .trim();
}

/**
 * Build the injected memory message.
 *
 * `form: 'recall'` is dsh's own vocabulary for retrieved context, so its UI renders the block as
 * recalled material rather than as something the user typed. Session format V4 requires injected
 * messages to use a producer-owned source kind; `plugin:hindsight` is the canonical fallback name
 * for an unregistered plugin. The non-user source also keeps the block out of a write-back.
 */
function injectionMessage(text: string): DshUserMessage {
  return {
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text }],
    source: { kind: `plugin:${HINDSIGHT_PLUGIN}`, form: "recall" },
  };
}

/**
 * Build the rehydration message.
 *
 * Same source and `form` as {@link injectionMessage}, so dsh renders it as recalled material and
 * the write-back skips it for the same reason. The extra wrapper is for the SECOND half of that
 * guard: a span's recovered text can itself contain a previously injected block, and
 * `stripInjectedMemory` needs a tag to remove (`REHYDRATION_TAG` is in its allow-list).
 */
function rehydrationMessage(text: string): DshUserMessage {
  return {
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text: `<${REHYDRATION_TAG}>\n${text}\n</${REHYDRATION_TAG}>` }],
    source: { kind: `plugin:${HINDSIGHT_PLUGIN}`, form: "recall" },
  };
}

// ── the lifecycle, testable without a dsh host ──────────────────────────────────

/**
 * Remove the memory `fragment` from the step's joined `context`, keeping everything that was joined
 * around it (the knowledge-page preamble/roster).
 *
 * The join is `blocks.filter(Boolean).join("\n\n")` in `RuntimeCore.stepContext`, so the fragment is
 * an exact substring and the separator is the only debris to tidy.
 */
function withoutFragment(context: string, fragment: string): string | undefined {
  const at = context.lastIndexOf(fragment);
  const rest = (at < 0 ? context : `${context.slice(0, at)}${context.slice(at + fragment.length)}`)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return rest === "" ? undefined : rest;
}

/** Replace exactly one occurrence of the memory `fragment` with a filtered rendering of it. */
function replaceFragment(context: string, fragment: string, replacement: string): string {
  const at = context.lastIndexOf(fragment);
  if (at < 0) return context;
  return `${context.slice(0, at)}${replacement}${context.slice(at + fragment.length)}`;
}

/**
 * sessionId -> how many code facts this PROCESS has written for it, used only for ATTRIBUTION (the
 * "after turn N" wording and the diag record). It is deliberately not the document identity any
 * more: a resumed session restarts this count, so using it in the id both duplicated unchanged
 * diffs and overwrote an earlier process's first document. Identity is the diff digest. Bounded by
 * `agent/disposed`, like every other per-session map here.
 */
const codeFactTurns = new Map<string, number>();

/**
 * Retain this turn's implemented changes, read from the working tree.
 *
 * The paths come from the session's own tool calls and are used only to NARROW the diff; `git diff`
 * decides what actually changed, so a path that was merely read contributes nothing. Never throws —
 * this runs at a turn boundary, and a repo without git or without commits is an ordinary state, not
 * an error.
 */
async function retainCodeFacts(
  workspace: Workspace,
  sessionId: string,
  agent: DshAgent
): Promise<void> {
  const turn = (codeFactTurns.get(sessionId) ?? 0) + 1;
  codeFactTurns.set(sessionId, turn);
  try {
    // Paths narrow the diff; git decides what actually changed. The watcher is the cheap source, but
    // code facts do not depend on compaction awareness being on — without a watcher the session log
    // answers instead, so the two settings stay independent.
    const named = workspace.watcher
      ? workspace.watcher.recentToolPaths(sessionId, 400)
      : touchedPathsFromEvents(dshSessionEvents(agent.session));
    const paths = sessionTouchedPaths(named);
    // No named file means no evidence that THIS session touched anything, and the reader would fall
    // back to the whole dirty worktree — attributing the user's or another tool's uncommitted work
    // to this conversation. A missing document is the honest outcome.
    if (!paths.length) {
      diag(HARNESS, "codefact_no_paths", { session: sessionId, turn });
      return;
    }
    const diff = await readWorkingTreeChange(workspace.root, paths, workspace.codeFacts.maxChars);
    if (!diff) return; // nothing changed this turn: no document, no extraction paid for
    const stamp = workspace.stampFor(sessionId);
    workspace.core.retainDocument(
      codeFactDocument({
        sessionId,
        turn,
        diff,
        paths,
        harness: HARNESS,
        baseTags: stamp.tags,
        baseMetadata: stamp.metadata,
      })
    );
    diag(HARNESS, "codefact_ok", {
      session: sessionId,
      turn,
      chars: diff.length,
      paths: paths.length,
    });
  } catch (e) {
    diag(HARNESS, "codefact_failed", { session: sessionId, error: describeError(e) });
  }
}

/** One injected block's message id, kept so the surface can be asked whether that copy is live. */
interface InjectionRecord {
  readonly id: string;
}

/** Does this host expose any session log we can locate our own injected message in? */
function hasSessionLog(session: Pick<DshSession, "snapshotEvents" | "events">): boolean {
  return typeof session.snapshotEvents === "function" || Array.isArray(session.events);
}

/** The model-visible surface seqs, when the host exposes them; `undefined` when it does not. */
function surfaceNodes(session: DshSession): ReadonlySet<number> | undefined {
  try {
    const nodes = session.surface?.nodes;
    return Array.isArray(nodes) ? new Set(nodes) : undefined;
  } catch {
    return undefined;
  }
}

/** The log position of the message this plugin injected with `id`, if the host persisted it. */
function injectionSeq(session: DshSession, id: string): number | undefined {
  for (const event of dshSessionEvents(session)) {
    if (event?.type !== "user/message") continue;
    const data = event.data as { id?: unknown } | undefined;
    if (data?.id !== id) continue;
    return typeof event.seq === "number" ? event.seq : undefined;
  }
  return undefined;
}

/**
 * Is the last injected block still in the context the model will be sent?
 *
 * Three answers, deliberately distinct:
 *   - `true`  — its event is a live surface node (or, without a surface API, is not shadowed by any
 *               ledger span): a repeat is a duplicate and is skipped;
 *   - `false` — the host kept a log but the message is absent, or compaction shadowed it: the
 *               memory is gone from effective context and MUST be injected again;
 *   - `undefined` — this host exposes neither the surface nor a compaction ledger, so liveness is
 *               unknowable. The caller keeps the historical behaviour (skip an identical block):
 *               never invent "it is in context", and never switch to a session-long injected set,
 *               which would turn an occasional post-compaction miss into permanent memory loss.
 *
 * The expensive log scan runs only when the new block's text matches a remembered block.
 */
function injectionLiveness(
  session: DshSession,
  watcher: CompactionWatcher | undefined,
  sessionId: string,
  record: InjectionRecord
): boolean | undefined {
  if (!hasSessionLog(session)) return undefined;
  const seq = injectionSeq(session, record.id);
  if (seq === undefined) return false;
  const nodes = surfaceNodes(session);
  if (nodes) return nodes.has(seq);
  const ledger = watcher?.ledgerFor(sessionId);
  if (!ledger) return undefined;
  return !ledger.spans.some((span) => Array.isArray(span.seqs) && span.seqs.includes(seq));
}

/** How many distinct recall bodies one session keeps for liveness-checked dedupe. */
const MAX_REMEMBERED_BLOCKS = 8;

/**
 * The three lifecycle handlers, over an injectable workspace resolver. `apply` binds these to the
 * real Cordis events; the tests drive them with a stand-in agent and core.
 */
export function createDshHooks(resolve: (agent: DshAgent) => Workspace | undefined) {
  // sessionId -> (block text -> the message it was last injected as). Remembering MORE than the
  // single last block is what lets A-B-A be deduped: A returns after B, and its earlier copy is
  // still live. Memory stays bounded — the map keeps at most the most recent MAX_REMEMBERED_BLOCKS
  // distinct bodies, and an evicted body is simply re-injected the next time it appears (a possible
  // duplicate, never silent loss). Nothing here is a session-long "already injected" set: a skip
  // happens only when the SURFACE (or the compaction ledger) says the copy is still there.
  const injectedBlocks = new Map<string, Map<string, InjectionRecord>>();
  /** sessionId -> the turn that started its background request; `turn-stopping` carries no turn. */
  const backgroundTurns = new Map<string, number>();
  const assistantTurns = new Map<DshSession, { workspace: Workspace; generation: number; turn: number; step: number; lastSeq: number; signal: AbortSignal; cleanup(): void }>();
  const stopAssistant = (session: DshSession) => {
    assistantTurns.get(session)?.cleanup();
    assistantTurns.delete(session);
    assistantRecall.stop(session);
  };
  return {
    sessionStart({ agent, source }: { agent: DshAgent; source?: string }): void {
      const workspace = resolve(agent);
      if (!workspace) return;
      const sessionId = agent.session.header.id;
      liveAgents.set(sessionId, agent);
      // Claim this session's events for its workspace's watcher. Done here rather than in the
      // `session/event` handler because THIS is where the workspace is already resolved — the
      // handler runs on every append and must stay an O(1) map lookup.
      if (workspace.watcher) {
        sessionWatchers.set(sessionId, workspace.watcher);
        // A resumed session replays its log as a SEED and never re-emits it through
        // `session/event`, so everything before this process — including compactions that already
        // ran — would otherwise be invisible and unrecoverable. Seeding costs one pass over a log
        // this process already holds, and retains nothing (see `seedFromLog`).
        //
        // `sessionStarted` guards the DOUBLE BIND below: on a host that still fires 0.1's
        // `agent/session-start` AND 0.2's `agent/created`, the second firing used to run
        // seedFromLog again — by-key span dedupe kept it harmless, but a full log pass per
        // session per event is a real cost on long resumed sessions, and the legacy payload
        // carries no `source`, so a startup session was scanned too. The seed runs ONCE, and
        // the guard resets on `agent/disposed` like every other per-session map.
        if (source !== "startup" && sessionStarted.add(sessionId)) {
          workspace.watcher.seedFromLog(sessionId, dshSessionEvents(agent.session));
        }
      }
      ensureSeeded(workspace);
    },

    async preStep(
      { agent, signal, turn, step }: PreStepPayload,
      next: () => Promise<PreStepDecision>
    ): Promise<PreStepDecision> {
      const decision = await next();
      if (decision.kind !== "enter" || signal.aborted) return decision;
      const workspace = resolve(agent);
      if (!workspace) { stopAssistant(agent.session); return decision; }
      const sessionId = agent.session.header.id;
      liveAgents.set(sessionId, agent);
      // A resumed session gets no `agent/session-start` in some compositions; seeding here too
      // keeps the cold-check exactly-once without depending on which events a host fired.
      ensureSeeded(workspace);
      if (workspace.watcher) sessionWatchers.set(sessionId, workspace.watcher);

      const messages = [...decision.messages];

      // Memory answers "what does the bank know about this STEP". It runs on every step, not only on
      // the ones carrying a prompt: the whole point of a bounded wait is that a synthesis which
      // missed it is delivered later, and a later step is where that happens — this same turn's tool
      // continuation, if it landed in between, or the next turn. A prompt-only gate left the late
      // answer with nowhere to go, because on a continuation the block is NOT already in the history
      // being sent (see core/auto-inject.ts).
      const prompt = promptOf(decision.messages);
      const coords =
        typeof turn === "number" && typeof step === "number" ? { turn, step } : undefined;
      // Two modes, and the difference is the point of the feature:
      //  - legacy (no channel key): C SUBSTITUTES B, exactly as 0.3.1 did (#18);
      //  - channel mode: A, B and C are independent, so one turn may run both background channels.
      const channelMode = workspace.core.recallChannelMode === true;
      const assistantMode = workspace.core.assistantRecallEnabled === true && coords !== undefined;
      const generation = configGeneration;
      const previousAssistant = assistantTurns.get(agent.session);
      if (previousAssistant && (!assistantMode || previousAssistant.workspace !== workspace || previousAssistant.generation !== generation ||
          previousAssistant.turn !== turn || prompt !== "" || previousAssistant.signal.aborted)) {
        stopAssistant(agent.session);
      }
      // On legacy hosts with no coordinates, keep the synchronous fallback.
      const background =
        workspace.core.backgroundRecallEnabled && coords && prompt !== "" && (channelMode || !assistantMode)
          ? coords
          : undefined;
      /** Fire channel B. `onSettled` is what lets a coalesced C candidate start. */
      const startBackground = (): void => {
        if (!background || workspace.core.backgroundResolved(sessionId)) return;
        backgroundTurns.set(sessionId, background.turn);
        backgroundRecall.start({
          sessionId,
          turn: background.turn,
          step: background.step,
          query: prompt,
          everyTurn: workspace.core.autoInjectEveryTurn,
          // The host's step signal: a cancelled step must stop the request, not merely discard it.
          signal,
          execute: (query, flightSignal) => trackAutomatic(sessionId, () => workspace.core.recallBackground(query, flightSignal)),
          ...(channelMode ? { onSettled: () => assistantRecall.pump(agent.session) } : {}),
        });
      };
      // CHANNEL MODE FIRES B FIRST. B's whole purpose is not to wait for A, and the awaited step
      // context below is A — including a reflect's patience window. The cost is that a cold-bank
      // deferral is only known after it returns; the request is then cancelled rather than left to
      // land on a turn that deliberately asked for no memory.
      if (channelMode && background) startBackground();
      // A runs unless the SYNCHRONOUS channel is off. `withoutMemory` used to mean "the background
      // path owns memory", which was right when B REPLACED A; in channel mode they are independent,
      // so B is fired separately below and A still answers this step.
      const syncOff =
        channelMode && workspace.core.recallChannels?.sync.depth === "off";
      const injection = await trackAutomatic(sessionId, () => workspace.core.stepContext(
        sessionId,
        prompt || undefined,
        channelMode ? (syncOff ? { withoutMemory: true } : {}) : background || assistantMode ? { withoutMemory: true } : {}
      ));
      if (channelMode && background && injection.deferred) {
        backgroundRecall.skip(sessionId, background.turn, "deferred");
      }
      // What this step will inject, if anything: the step's own context, unless assistant mode
      // substitutes the completed assistant text this step is now able to claim (#18).
      let injected = injection.context;
      if (signal.aborted || (assistantMode && (generation !== configGeneration || resolve(agent) !== workspace))) {
        stopAssistant(agent.session);
        return decision;
      }
      // A's facts are recorded even though A is appended verbatim: A runs first in a turn, so its
      // job in the ledger is to stop B and C re-injecting what the model already read. Only facts
      // the turn has NOT seen are kept — the block is filtered, not dropped: a steering step asks A
      // again and its answer repeats the first step's facts beside new ones, and re-sending the
      // repeats is exactly the duplicate delivery this ledger exists to stop.
      //
      // The filter is the ledger's READ half; it records nothing yet. A step can still lose its
      // memory after this point (the surface refuses an unchanged block), and a fact marked
      // delivered but never shown is a fact no later channel can deliver.
      let aFacts: string[] = [];
      if (injection.facts?.length) {
        const intake = coords
          ? deliveredFacts.filter(sessionId, coords.turn, injection.facts)
          : deliveredFacts.filter(sessionId, 0, injection.facts);
        aFacts = intake.fresh;
        // Only the MEMORY fragment is filtered. `injection.context` is the whole step block, which
        // may also carry the knowledge-page preamble/roster — an all-duplicate answer must not take
        // that unrelated context with it.
        const fragment = injection.recall ?? injection.context;
        if (injected !== undefined && fragment !== undefined) {
          if (intake.fresh.length === 0) {
            injected = withoutFragment(injected, fragment);
          } else if (intake.fresh.length < injection.facts.length) {
            const filtered = filterRecallFragment(fragment, intake.fresh);
            injected =
              filtered === undefined
                ? withoutFragment(injected, fragment)
                : replaceFragment(injected, fragment, filtered);
          }
        } else if (intake.fresh.length === 0) {
          injected = undefined;
        }
      }
      if (assistantMode && coords && !injection.deferred) {
        const existing = assistantTurns.get(agent.session);
        existing?.cleanup();
        const stop = () => stopAssistant(agent.session);
        signal.addEventListener("abort", stop, { once: true });
        assistantTurns.set(agent.session, { workspace, generation, ...coords, signal, lastSeq: existing?.lastSeq ?? -1,
          cleanup: () => signal.removeEventListener("abort", stop) });
        let freshAssistant: string[] = [];
        const ready =
          prompt === ""
            ? assistantRecall.take(agent.session, coords.turn, coords.step, (texts) => {
                const intake = deliveredFacts.take(sessionId, coords.turn, texts);
                freshAssistant = intake.fresh;
                return intake.fresh.length > 0 ? "take" : "duplicate";
              })
            : undefined;
        // C ADDS to this step's memory, it does not replace it. A late synthesis has already been
        // marked delivered by AutoInject and will never be handed over again, so overwriting it
        // here was silent data loss for a channel the user explicitly enabled.
        if (ready && freshAssistant.length > 0) {
          const block = formatRecallFallback(freshAssistant, RECALL_INJECT_LEAD);
          injected = injected ? `${injected}\n\n${block}` : block;
        }
      }
      if (!channelMode && background && !injection.deferred) startBackground();
      const appendRecall = (block: string): "appended" | "duplicate" => {
        const remembered = injectedBlocks.get(sessionId);
        const previous = remembered?.get(block);
        // Only a repeated body pays for the surface check; every ordinary turn stays O(1).
        const live = previous
          ? injectionLiveness(agent.session, workspace.watcher, sessionId, previous)
          : false;
        if (previous && live !== false) {
          // `true`: the copy is still model-visible. `undefined`: this host exposes no way to tell,
          // so the historical skip stands (see `injectionLiveness` for why that is the safe fallback).
          diag(HARNESS, "inject_unchanged", {
            session: sessionId,
            evidence: live === true ? "surface" : "unknown",
          });
          return "duplicate";
        } else {
          // Different body, or the earlier copy is absent/shadowed/evicted: this turn needs it.
          const message = injectionMessage(block);
          const blocks = remembered ?? new Map<string, InjectionRecord>();
          // Refresh recency (Map keeps insertion order) and keep the remembered set bounded.
          blocks.delete(block);
          blocks.set(block, { id: message.id! });
          while (blocks.size > MAX_REMEMBERED_BLOCKS) {
            const oldest = blocks.keys().next().value;
            if (oldest === undefined) break;
            blocks.delete(oldest);
          }
          injectedBlocks.set(sessionId, blocks);
          diag(HARNESS, previous ? "inject_repeated" : "inject_ok", {
            session: sessionId,
            chars: block.length,
          });
          messages.push(message);
          return "appended";
        }
      };
      // A fresh user prompt (including steering) cannot claim the previous prompt's answer.
      // A step carries ONE memory block: the assistant text or the synchronous context wins this
      // step, and B's ready answer waits for the next natural step instead of being consumed and
      // dropped. (In legacy assistant mode A was never populated, so this is C-then-B as before.)
      let claimed: { texts: string[]; generation: number } | undefined;
      let backgroundDuplicate = false;
      if (!injected && workspace.core.backgroundRecallEnabled && coords && prompt === "") {
        claimed = backgroundRecall.claim({ sessionId, ...coords, signal, append: (texts) => {
          // The claim's append is also the cross-channel dedup point: B's answer is filtered against
          // what A and C already delivered on THIS session-turn, and an all-duplicate answer is
          // reported as `duplicate` rather than re-rendering facts the model just read.
          const intake = deliveredFacts.take(sessionId, coords.turn, texts);
          if (intake.fresh.length === 0) {
            backgroundDuplicate = true;
            diag(HARNESS, "inject_duplicate", { session: sessionId, channel: "backgroundPrompt" });
            return "duplicate";
          }
          return appendRecall(formatRecallFallback(intake.fresh, RECALL_INJECT_LEAD));
        } });
      }
      if (injected) appendRecall(injected);
      // The A facts enter the ledger only NOW: the block is either in this step's messages or an
      // identical copy is still model-visible, and both mean the model has the facts. Recording
      // them when they were merely FILTERED would have claimed a delivery that a dropped block never
      // made, and B/C would then stay silent about a fact nobody read.
      if (injected && aFacts.length > 0) deliveredFacts.note(sessionId, coords?.turn ?? 0, aFacts);
      // Either we appended it or an earlier copy still covers this context. Both consume the
      // once-per-session search, including after resume via the existing cache.
      if (claimed && !backgroundDuplicate) workspace.core.noteBackgroundInjected(sessionId, claimed.texts);
      else if (!injected && !claimed && prompt) {
        // Only a step that carried a prompt is a TURN with no memory; saying it on every tool
        // continuation would turn one memory-less session into a page of noise.
        diag(HARNESS, "inject_empty", { session: sessionId });
      }

      // Compaction recovery is deliberately NOT gated on a prompt. The steps that most need a
      // detail the window dropped are the TOOL CONTINUATIONS — where `messages` is empty, and where
      // the prompt-only guard this replaces meant memory was never consulted at all.
      //
      // Everything it reads is already in memory: the ledger the watcher filled, and the paths of
      // the session's recent tool calls. Nothing in THIS block may go to the network, because
      // `agent/pre-step` is an awaited waterfall and every millisecond is on the user's critical
      // path — the memory call above is the one thing on this path that talks to a server, and it is
      // held to its own budgets for exactly that reason (see core/auto-inject.ts).
      // The relevance signal costs a backward scan of the session log, and only `auto` reads it —
      // the default `handle` mode names spans without judging relevance — so a step that cannot use
      // it does not compute it.
      const toolTargets =
        workspace.rehydrate.mode === "auto"
          ? workspace.watcher?.recentToolPaths(sessionId)
          : undefined;
      const recovery = planRehydration({
        ledger: workspace.watcher?.ledgerFor(sessionId),
        cfg: workspace.rehydrate,
        toolTargets,
      });
      if (recovery && workspace.watcher) {
        workspace.watcher.noteDelivered({
          sessionId,
          keys: recovery.keys,
          // Only recovered TEXT spends the context budget; a pointer costs nothing to keep.
          chars: recovery.kind === "span" ? recovery.text.length : 0,
          kind: recovery.kind,
        });
        diag(HARNESS, "rehydrate_ok", {
          session: sessionId,
          kind: recovery.kind,
          chars: recovery.text.length,
        });
        messages.push(rehydrationMessage(recovery.text));
      }

      return messages.length === decision.messages.length ? decision : { kind: "enter", messages };
    },

    /**
     * Fold one appended event into its session's watcher.
     *
     * This fires for EVERY session in the process and for every append, so it does exactly one
     * cheap thing first: look the session up. A session that is not in the map is one we do not
     * track — a subagent, or a repo where memory is off — and its events are dropped.
     */
    onSessionEvent(session: DshSession, event: DshSessionEvent): void {
      const sessionId = session.header?.id;
      // A turn that ENDS — normally, or through an error/cancel path where `agent/turn-stopping`
      // is never reached — releases the prompt channel too. Otherwise an error turn leaves B
      // running until its deadline, holding one of the four host-wide transports for nobody.
      if (sessionId && event.type === "turn/end") {
        const data = event.data as { turn?: unknown } | undefined;
        const askedTurn = backgroundTurns.get(sessionId);
        if (askedTurn !== undefined && (data?.turn === undefined || data?.turn === askedTurn)) {
          backgroundRecall.endTurn(sessionId, askedTurn);
          backgroundTurns.delete(sessionId);
        }
      }
      const current = assistantTurns.get(session);
      if (current && (event.type === "assistant/message" || event.type === "turn/end")) {
        const data = event.data as { turn?: unknown; step?: unknown } | undefined;
        if (data?.turn === current.turn) {
          const agent = liveAgents.get(session.header.id);
          if (event.type === "turn/end" || current.generation !== configGeneration || !agent || agent.session !== session || current.signal.aborted ||
              resolve(agent) !== current.workspace) {
            stopAssistant(session);
          } else if (data.step === current.step && Number.isSafeInteger(event.seq) && event.seq! > current.lastSeq) {
            const query = intermediateText(event.data);
            if (query) {
              current.lastSeq = event.seq!;
              const channelMode = current.workspace.core.recallChannelMode === true;
              assistantRecall.offer(
                session,
                current.turn,
                current.step,
                query,
                (text, signal) => trackAutomatic(session.header.id, () =>
                  channelMode
                    ? current.workspace.core.recallBackgroundAssistant(text, signal)
                    : current.workspace.core.recallBackground(text, signal)),
                () => current.generation === configGeneration && !current.signal.aborted && resolve(agent) === current.workspace,
                // B priority: one flight per session, so a waiting prompt answer wins the slot.
                channelMode ? () => backgroundRecall.pending(session.header.id) : undefined,
                // Keyed so a B start can see that C owns this session's physical slot.
                session.header.id
              );
            }
          }
        }
      }
      if (!sessionId) return;
      const watcher = sessionWatchers.get(sessionId);
      if (!watcher) return;
      let log: Map<number, DshSessionEvent> | undefined;
      watcher.onSessionEvent({
        sessionId,
        event,
        // Only reached for a restored session's fork-inherited prefix, which dsh replays as a seed
        // and never re-emits here. Built lazily because the ordinary path never asks for it.
        inherited: (seq) => {
          log ??= new Map(
            dshSessionEvents(session)
              .filter((candidate) => typeof candidate.seq === "number")
              .map((candidate) => [candidate.seq as number, candidate])
          );
          return log.get(seq);
        },
      });
    },

    async turnStopping({ agent }: { agent: DshAgent }): Promise<void> {
      stopAssistant(agent.session);
      const workspace = resolve(agent);
      if (!workspace) return;
      const sessionId = agent.session.header.id;
      // Before the write-back wait: nothing from this turn may be delivered after it stops.
      const turn = backgroundTurns.get(sessionId);
      if (turn !== undefined) backgroundRecall.endTurn(sessionId, turn);
      backgroundTurns.delete(sessionId);
      deliveredFacts.forget(sessionId);
      liveAgents.set(sessionId, agent);
      // The stop boundary is the only moment the completed exchange is readable, so this bypasses
      // the turn cadence exactly like the opencode idle path it shares (`onSessionIdle`).
      await workspace.core.onSessionIdle(sessionId);
      if (workspace.codeFacts.enabled) await retainCodeFacts(workspace, sessionId, agent);
    },

    close(): void {
      for (const workspace of workspaces.values()) workspace?.core.stopReplay();
      for (const session of assistantTurns.keys()) stopAssistant(session);
      for (const sessionId of new Set([...backgroundTurns.keys(), ...liveAgents.keys()])) {
        backgroundRecall.dispose(sessionId);
        deliveredFacts.forget(sessionId);
        for (const workspace of workspaces.values()) workspace?.core.disposeSession(sessionId);
      }
      backgroundTurns.clear();
      liveAgents.clear();
      injectedBlocks.clear();
    },

    disposed({ agent }: { agent: DshAgent }): void {
      stopAssistant(agent.session);
      const sessionId = agent.session.header.id;
      // The prompt channel is this session's too: a transport still running for a disposed agent
      // has nobody to deliver to and must not hold one of the four host-wide slots.
      backgroundRecall.dispose(sessionId);
      backgroundTurns.delete(sessionId);
      // Lookup-only, deliberately never `workspaceFor`: that would CONSTRUCT a RuntimeCore while an
      // agent is being torn down, just to flush it.
      const workspace = workspaces.get(workspaceRoot(agent));
      if (workspace) {
        // The LAST write-back, taken synchronously while the live log is still attached: a host
        // can fire `agent/disposed` while `agent/turn-stopping`'s async refetch is still in
        // flight, and that fetch comes back empty the moment disposal drops the live-agent entry
        // — the session's final exchange was lost to exactly that race. Snapshotting here and
        // handing it to `retainIfGrown` closes it: the dedupe gate makes whichever path lands
        // first the winner and the other a no-op, so there is no double-write either.
        try {
          workspace.core.retainIfGrown(sessionId, readDshEvents(dshSessionEvents(agent.session).slice(agent.session.inheritedEventCount ?? 0), workspace.core.keptToolInputRules), "dispose");
        } catch {
          /* a snapshot that cannot be read is the pre-existing behaviour: flush only */
        }
        // Drain this workspace's in-flight write-backs. `agent/disposed` fires "after driver
        // quiescence and scoped-registration unwind, but before session detachment", so the live log
        // our transcript source reads is still attached here — this boundary is the last one where a
        // drain can still see the session.
        void workspace.core.flush();
        // Drop this session's local state with it: the turn counter, the write-back cursor, and the
        // injector's per-session entry — including a synthesis still in flight, which settles into
        // the session cache rather than into a map for a session nobody will ask about again.
        workspace.core.disposeSession(sessionId);
        // Drop the ledger with the session. A resumed session rebuilds it from its own log, so
        // nothing is lost by forgetting it here, and a long-lived server does not pin the event
        // buffer of every session it ever opened.
        workspace.watcher?.forget(sessionId);
      }
      sessionWatchers.delete(sessionId);
      sessionStarted.delete(sessionId);
      codeFactTurns.delete(sessionId);
      backgroundTurns.delete(sessionId);
      backgroundRecall.dispose(sessionId);
      deliveredFacts.forget(sessionId);
      liveAgents.delete(sessionId);
      injectedBlocks.delete(sessionId);
    },
  };
}

// ── native tools ────────────────────────────────────────────────────────────────

/**
 * Project one harness-agnostic ToolSpec's input onto the JSON Schema dsh's registry stores.
 *
 * dsh's own `defineTool` is a pure builder — it compiles this exact schema shape and wraps the
 * callbacks — and `ctx.tools.register` validates a definition structurally, not by module identity.
 * Building the schema here therefore keeps the plugin free of a `@deepseek-ai/dsh-tools` dependency
 * that pnpm would have to resolve inside the profile, at the cost of one small projection.
 *
 * Our specs state their input as a Zod raw shape (the MCP dialect every harness shares) and are
 * deliberately FLAT. This used to support strings only, which made the explicit recall tool's
 * canonical `types` array impossible to publish; the projection therefore carries the four flat
 * shapes the specs actually use — string, closed enum, array of closed enum (with its bounds), and
 * a bounded integer — and still throws loudly on anything else, rather than registering a tool
 * whose schema lies about its input. Optionality and the description are carried across; required
 * keys are those not marked optional.
 */
export function toDshParameters(spec: ToolSpec): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, schema] of Object.entries(spec.inputSchema)) {
    const zod = schema as ZodProjectable;
    const description = zod.description;
    const optional = typeof zod.isOptional === "function" && zod.isOptional();
    // `.optional()` wraps the real type, so unwrap before inspecting it — otherwise every optional
    // parameter would look like "optional" and pass whatever guard came next.
    const def = zod.def?.type === "optional" ? zod.def.innerType?.def : zod.def;
    const published = projectType(spec.name, key, def);
    properties[key] = { ...published, ...(description ? { description } : {}) };
    if (!optional) required.push(key);
  }
  return { type: "object", properties, ...(required.length ? { required } : {}) };
}

/** The slice of Zod v4's schema a flat parameter can be projected from. */
interface ZodProjectable {
  def?: {
    type?: string;
    innerType?: { def?: ZodProjectable["def"] };
    element?: { def?: ZodProjectable["def"] };
    entries?: Record<string, string>;
    checks?: Array<{ _zod?: { def?: ZodCheckDef } } & ZodCheckDef>;
  };
  description?: string;
  isOptional?: () => boolean;
}

/** One Zod v4 check, as its `_zod.def` carries it. */
interface ZodCheckDef {
  check?: string;
  minimum?: number;
  maximum?: number;
  value?: number;
  inclusive?: boolean;
  format?: string;
}

/** Zod v4 wraps each bound check in a schema object whose `_zod.def` is the check itself. */
function checksOf(def: ZodProjectable["def"]): ZodCheckDef[] {
  return (def?.checks ?? []).map((check) => check._zod?.def ?? check);
}

function projectType(
  tool: string,
  key: string,
  def: ZodProjectable["def"]
): Record<string, unknown> {
  const unsupported = (): never => {
    throw new Error(
      `hindsight tool ${tool}: dsh projection does not support parameter "${key}" (${def?.type ?? "unknown"})`
    );
  };
  if (def?.type === "string") return { type: "string" };
  if (def?.type === "enum") {
    const members = Object.keys(def.entries ?? {});
    if (members.length === 0) unsupported();
    return { type: "string", enum: members };
  }
  if (def?.type === "number") {
    const bounds: Record<string, unknown> = {};
    for (const check of checksOf(def)) {
      if (check.check === "greater_than" && typeof check.value === "number") {
        bounds[check.inclusive === false ? "exclusiveMinimum" : "minimum"] = check.value;
      }
      if (check.check === "less_than" && typeof check.value === "number") {
        bounds[check.inclusive === false ? "exclusiveMaximum" : "maximum"] = check.value;
      }
    }
    // `safeint` is Zod's `.int()`; every other numeric shape is published as a plain number.
    const integer = checksOf(def).some((check) => check.format === "safeint");
    return { type: integer ? "integer" : "number", ...bounds };
  }
  if (def?.type === "array") {
    const element = def.element?.def;
    if (element?.type !== "enum") unsupported();
    const members = Object.keys(element?.entries ?? {});
    if (members.length === 0) unsupported();
    const bounds: Record<string, unknown> = {};
    for (const check of checksOf(def)) {
      if (check.check === "min_length" && typeof check.minimum === "number") bounds.minItems = check.minimum;
      if (check.check === "max_length" && typeof check.maximum === "number") bounds.maxItems = check.maximum;
    }
    return { type: "array", items: { type: "string", enum: members }, ...bounds };
  }
  return unsupported();
}

/** The tool bodies return MCP-shaped results and never throw; dsh wants a value or a throw. */
async function runSpec(spec: ToolSpec, args: Record<string, unknown>): Promise<string> {
  const result = await spec.handler(args);
  const text = (result.content || []).map((block) => block.text).join("\n");
  // dsh normalizes a thrown tool body into an isError result with this message, which is exactly
  // what our isError:true means — mapping it any other way would report a failure as a success.
  if (result.isError) throw new Error(text || "hindsight tool failed");
  return text;
}

/**
 * The compaction-recovery tools, in dsh's own registry shape.
 *
 * Deliberately NOT built by the shared `knowledge-tools.ts` factory. They read a ledger only dsh
 * produces, so on the other harnesses that factory serves they would register tools that can never
 * return anything — and `toDshParameters`' string-only projection (see above) is the wrong
 * constraint for a schema written once, here. Every parameter is a string anyway.
 */
interface DshLocalTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  run(args: Record<string, string>, workspace: Workspace, sessionId: string): Promise<string>;
}

export function compactionToolDefinitions(): DshLocalTool[] {
  return [
    {
      name: "hindsight_list_compacted",
      description:
        "List the spans of THIS session that context compaction removed from your view, without " +
        "reading any of them. Each entry gives the span id, its size and the files it touched. " +
        "Call it when you need to know whether something was dropped before you tell the user a " +
        "detail is unavailable or re-decide something an earlier turn may have settled. Reading is " +
        "a separate, more expensive call: hindsight_read_compacted.",
      parameters: { type: "object", properties: {} },
      async run(_args, workspace, sessionId) {
        // "Nothing was compacted" and "nothing was TRACKED" are different claims, and only the first
        // is knowable. Reporting the second as the first told the model its history was complete
        // when tracking was simply off (or the process had restarted).
        if (!workspace.watcher) {
          return (
            "Compaction tracking is off for this workspace, so compacted spans are not recorded " +
            "here — do not read that as the history being complete."
          );
        }
        const ledger = workspace.watcher.ledgerFor(sessionId);
        if (!ledger?.spans.length) {
          return (
            "No compaction has been observed in this session since this process started, so there " +
            "is nothing to read back. A compaction that ran before this process started is not " +
            "tracked here."
          );
        }
        return ledger.spans
          .map((span) => {
            const readable = ledger.captures.has(span.key)
              ? "readable now"
              : "text not held in this process; may still be readable from the bank";
            const paths = span.paths?.length
              ? ` — touches ${span.paths.slice(0, 6).join(", ")}`
              : "";
            return `${span.key}: ${span.kind}, surface seqs ${span.start}..${span.end}, ${span.tokens} tokens, ${readable}${paths}`;
          })
          .join("\n");
      },
    },
    {
      name: "hindsight_read_compacted",
      description:
        "Read back the verbatim text of one compacted span, by the id hindsight_list_compacted " +
        "returned. Use it before re-deciding anything the span may already have settled, and " +
        "before asserting that a detail is gone — compaction removed it from your VIEW, not from " +
        "the record. Cheaper and more exact than searching: this returns the span itself.",
      parameters: {
        type: "object",
        properties: {
          span_id: {
            type: "string",
            description:
              "Span id from hindsight_list_compacted, e.g. a compaction id or `seq:123`.",
          },
        },
        required: ["span_id"],
      },
      async run(args, workspace, sessionId) {
        const spanId = (args.span_id ?? "").trim();
        if (!spanId) return "span_id is required — call hindsight_list_compacted for the ids.";
        const ledger = workspace.watcher?.ledgerFor(sessionId);
        const span = ledger?.spans.find((candidate) => candidate.key === spanId);
        // Local first: exact, instant, and it still answers when the bank is unreachable.
        const captured = ledger?.captures.get(spanId);
        if (span && captured) return renderSpanText(span, captured);
        // Durable second. A restart empties the in-memory log, and a span retained earlier in the
        // session is still addressable by the same deterministic document id. Rendered through the
        // shared `role: content` shape so the same span read two ways does not answer differently —
        // only the header differs, because the surface bounds are no longer known here.
        const text = await workspace.core.readDocument(spanDocumentId(sessionId, { key: spanId }));
        if (text) return renderStoredSpanText(spanId, text);
        return (
          `No compacted span ${spanId} in this session, and no retained copy in the bank. ` +
          "Call hindsight_list_compacted to see which ids exist."
        );
      },
    },
  ];
}

/**
 * The session-scoped recall-lifecycle report: what the opt-in background request did, in categories.
 *
 * It is deliberately model-facing. "No memory" and "memory arrived after the turn ended" are
 * different facts, and a model that cannot tell them will assert either one. Nothing here is a
 * prompt, a memory body, a credential or a path.
 */
export function backgroundStatusTool(): DshLocalTool {
  return {
    name: "hindsight_recall_status",
    description:
      "Report what THIS session's automatic memory is doing right now: the configured source, " +
      "whether background recall is on, and the last background request's state — pending, ready, " +
      "appended to step context, skipped (duplicate/empty/turn ended/newer prompt/no free transport), cancelled or failed. " +
      "Use it before claiming memory was unavailable or that nothing was found.",
    parameters: { type: "object", properties: {} },
    async run(_args, workspace, sessionId) {
      // Channel mode reports all three paths, because the caller's question ("did memory arrive?")
      // now has three answers. Categories only: never a prompt, never a fact, never a body.
      if (workspace.core.recallChannelMode === true) {
        const channels = workspace.core.recallChannels;
        const line =
          `Channels: sync ${channels.sync.depth}, background prompt ${channels.backgroundPrompt.depth}, ` +
          `background assistant ${channels.backgroundAssistant.depth}.`;
        if (channels.allOff) {
          return `${line} Every channel is off: no automatic memory this session.`;
        }
        if (workspace.core.autoMemoryDisabled) {
          return `${line} Automatic memory is off for this session.`;
        }
        const status = backgroundRecall.status(sessionId);
        const b =
          status === undefined
            ? "Background prompt channel: nothing has run in this session."
            : `Background prompt channel: ${status.state}${
                status.reason === undefined ? "" : ` (${status.reason})`
              } for turn ${status.turn}, asked at step ${status.step}.`;
        const assistantSession = liveAgents.get(sessionId)?.session;
        const assistant = assistantSession
          ? assistantRecall.status(assistantSession)
          : { unread: 0 };
        const c = `Background assistant channel: ${assistant.unread} unread${
          assistant.last === undefined ? "" : `, last ${assistant.last}`
        }.`;
        return `${line} ${b} ${c} ${backgroundRecall.inFlight} background request(s) in flight.`;
      }
      if (workspace.core.assistantRecallEnabled) {
        return "Experimental assistant-text recall is enabled; prompt-based recall status does not track it.";
      }
      const cadence = workspace.core.autoInjectEveryTurn ? "every message" : "once per session";
      const mode = workspace.core.autoInjectMode;
      if (!workspace.core.backgroundRecallEnabled) {
        return (
          `Background recall is off. Automatic memory uses the synchronous "${mode}" path ` +
          `(${cadence}); no background request is running.`
        );
      }
      const status = backgroundRecall.status(sessionId);
      const flight = `${backgroundRecall.inFlight} background request(s) in flight.`;
      if (!status) {
        return `No background recall has run in this session in this process. Raw recall, ${cadence}; ${flight}`;
      }
      const where = `turn ${status.turn}, asked at step ${status.step}`;
      const facts = status.facts === undefined ? "" : ` (${status.facts} facts)`;
      switch (status.state) {
        case "pending":
          return `Background recall is pending for ${where}; it can be delivered on a later step of that same turn. ${flight}`;
        case "ready":
          return `Background recall is ready${facts} for ${where}, not yet delivered. ${flight}`;
        case "injected":
          return `Background recall was injected${facts} into the proposed step context for ${where} (model receipt not confirmed). ${flight}`;
        case "skipped": {
          const why =
            status.reason === "duplicate"
              ? "a duplicate context block was suppressed"
              : status.reason === "empty"
              ? "the bank returned no matches"
              : status.reason === "turn-ended"
                ? "the turn ended before a later step could carry it"
                : status.reason === "superseded"
                  ? "a newer prompt replaced it"
                  : status.reason === "saturated"
                    ? "no background transport was free, so it was skipped rather than queued"
                    : "it produced nothing to deliver";
          return `Background recall was skipped for ${where}: ${why}. ${flight}`;
        }
        case "cancelled":
          return `Background recall for ${where} was cancelled (turn ended or session disposed); nothing was delivered. ${flight}`;
        case "failed":
          return `Background recall for ${where} failed (${status.reason === "timeout" ? "timed out" : "transport error"}); nothing was delivered. ${flight}`;
        default:
          return `Background recall for ${where} is idle. ${flight}`;
      }
    },
  };
}

/**
 * Register the hindsight_* suite on `ctx.tools`.
 *
 * The dsh tools registry is host+per-scope layered, so a host-plane registration is visible to
 * every agent — including the Web surface's per-session agent presets. Each call resolves the bank
 * from the CALLING agent's workspace, because one process serves many repositories.
 */
function registerTools(toolCtx: DshToolContext, fallbackRoot: string): void {
  // No workspace resolution at registration: launch cwd must not select/create/seed a bank.
  void fallbackRoot;
  // Registration is descriptive only: a disabled launch cwd must not hide tools from enabled
  // workspaces served later. The inert client is never sent a request; execute binds the caller.
  const registrationSpecs = buildKnowledgeTools(new HindsightClient({ apiUrl: "http://127.0.0.1:9077", bank: "registration-only" }), "registration-only");
  for (const definition of [...compactionToolDefinitions(), backgroundStatusTool()]) {
    toolCtx.tools.register({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      output: {
        schema: { type: "string" },
        render: (_args: unknown, value: string) => [{ type: "text", text: value }],
      },
      async execute(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
        const workspace = exec?.agent ? workspaceForAgent(exec.agent) : undefined;
        const sessionId = exec?.agent?.session.header.id;
        if (!workspace || !sessionId) {
          return "Compaction recovery is unavailable for this session.";
        }
        return definition.run(
          Object.fromEntries(
            Object.entries(args ?? {}).map(([key, value]) => [key, String(value ?? "")])
          ),
          workspace,
          sessionId
        );
      },
    });
  }
  for (const spec of registrationSpecs) {
    toolCtx.tools.register({
      name: spec.name,
      description: spec.description,
      parameters: toDshParameters(spec),
      output: {
        schema: { type: "string" },
        render: (_args: unknown, value: string) => [{ type: "text", text: value }],
      },
      async execute(args: Record<string, unknown>, exec: DshToolRunContext): Promise<string> {
        // Bind to the caller's repository, not to whichever workspace happened to load first.
        const workspace = exec?.agent ? workspaceForAgent(exec.agent) : undefined;
        if (!workspace) return "Hindsight memory is disabled for this workspace.";
        const bound = specsOf(workspace).find((candidate) => candidate.name === spec.name);
        if (!bound) return `Hindsight tool ${spec.name} is unavailable.`;
        return runSpec(bound, args);
      },
    });
  }
  // Log what the HOST sees, not just what we handed it: a tool that registers cleanly but never
  // reaches a model is the failure mode worth catching, and this is the one line that shows it.
  const exposed = toolCtx.tools.schemas?.() ?? [];
  log.debug(HARNESS, "tools registered", {
    count: registrationSpecs.length,
    hostCatalog: exposed.length,
    hindsight: exposed.filter((schema) => schema.name?.startsWith("hindsight_")).length,
  });
}

/** The tool specs for one workspace, built once (each closes over that bank's client and root). */
function specsOf(workspace: Workspace): ToolSpec[] {
  workspace.tools ??= workspace.core.toolSpecs();
  return workspace.tools;
}

// ── cordis entrypoint ───────────────────────────────────────────────────────────

/**
 * Bind the memory lifecycle for the lifetime of `ctx`. Legacy RuntimeCore is fail-open.
 * Internal contextual mode instead exposes capture/checkpoint gaps before model dispatch.
 */
export interface DshContextualMode {
  adapter: {
    preStep(session: DshSession, signal: AbortSignal, next: () => Promise<PreStepDecision>): Promise<{ kind: string; messages?: DshUserMessage[] }>;
    committed(session: DshSession, event: DshSessionEvent): Promise<void>;
    close(session: DshSession): Promise<void>;
    tool(session: DshSession, callId: string, summary: string | undefined): Promise<void>;
    beforeModel(sessionId: string): Promise<void>;
  };
  /** Public scoped tools registry presenter; no global name-only lookup. */
  settle?(): Promise<void>;
  suspend?(value: boolean): Promise<void>;
  summary(exec: { name: string; arguments: unknown; agent?: DshAgent; callId: string; toolSet?: unknown }): string | undefined;
}
export function apply(ctx: DshContext, contextual?: DshContextualMode | {
  resolve(agent: DshAgent, core: RuntimeCore): Promise<DshContextualMode>;
  close(): Promise<void>;
}): void {
  const contextualSessions = new Map<string, DshContextualMode>();
  const contextualAgents = new Map<string, DshAgent>();
  const transitionTails = new Map<string, Promise<unknown>>();
  const lastModes = new Map<string, { mode: string; core: RuntimeCore }>();
  const serialMode = <T>(id: string, task: () => Promise<T>): Promise<T> => {
    const result = (transitionTails.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
    transitionTails.set(id, result); return result;
  };
  const resolveMode = async (agent: DshAgent) => {
    if (contextual && "adapter" in contextual) return contextual;
    const id = agent.session.header.id;
    {
      for (;;) {
        const workspace = workspaceForAgent(agent);
        contextualAgents.set(id, agent);
        const selected = workspace?.core.recallMode ?? "legacy";
        const previous = lastModes.get(id);
        if (previous && (previous.mode !== selected || previous.core !== workspace?.core)) {
          const old = contextualSessions.get(id);
          await old?.suspend?.(true);
          await old?.settle?.();
          await settleAutomaticFlights(id);
          await previous.core.settleAutomatic(id);
          // Configuration can change while a physical request is draining.
          if (workspaceForAgent(agent) !== workspace) continue;
        }
        if (!workspace || selected !== "contextual") {
          if (workspace) lastModes.set(id, { mode: selected, core: workspace.core });
          return undefined;
        }
        if (!contextual || !("resolve" in contextual)) throw new Error("Contextual services unavailable");
        const mode = await contextual.resolve(agent, workspace.core);
        contextualSessions.set(id, mode); lastModes.set(id, { mode: selected, core: workspace.core });
        return mode;
      }
    }
  };
  const modeFor = (agent: DshAgent) => serialMode(agent.session.header.id, () => resolveMode(agent));
  const hooks = createDshHooks(workspaceForAgent);
  // `agent/session-start` is 0.1.x's event; 0.2.x replaced it with `agent/created` and the old name
  // is simply absent. Bind BOTH: subscribing to an event a host does not have is inert, whereas
  // missing the one it DOES have skips every session's warm-up silently — which is exactly what the
  // 0.1.x-only binding did on 0.2.x. Re-entering `sessionStart` is safe because each of its effects
  // is idempotent: `liveAgents.set`, `ensureSeeded`'s `??=`, and the watcher's by-key span check
  // (without which a second `seedFromLog` appended every span again).
  //
  // The wrapper matters for typing as well as intent: `agent/created` is `serial`, so its listener
  // is AWAITED before creation resolves, and it must return `undefined` rather than a value.
  // `sessionStart` never awaits anything, which is the property that keeps it safe here.
  ctx.on("agent/session-start", hooks.sessionStart);
  ctx.on("agent/created", (payload) => void hooks.sessionStart(payload));
  // `prepend: true` puts this listener outermost, so the injection is appended AFTER every other
  // contributor's messages — the memory block reads last, closest to the model's turn.
  ctx.on("agent/pre-step", async (payload, next) => {
    return serialMode(payload.agent.session.header.id, async () => {
      const mode = await resolveMode(payload.agent);
      return mode ? await mode.adapter.preStep(payload.agent.session, payload.signal, next) as PreStepDecision : hooks.preStep(payload, next);
    });
  }, { prepend: true });
  ctx.on("agent/turn-stopping", hooks.turnStopping);
  ctx.on("agent/disposed", payload => {
    const mode = contextual && "adapter" in contextual ? contextual : contextualSessions.get(payload.agent.session.header.id);
    contextualSessions.delete(payload.agent.session.header.id);
    contextualAgents.delete(payload.agent.session.header.id);
    if (mode) void mode.adapter.close(payload.agent.session).catch(() => { /* adapter records close failure; emit lifecycle cannot await */ });
    hooks.disposed(payload);
  });
  // The only way to see `compaction/*`: those are durable SESSION events, not Cordis events. An
  // untagged listener receives every session in the process, which is what one-process-many-repos
  // requires; `hooks.onSessionEvent` drops the ones this plugin does not track.
  ctx.on("session/event", (session, event) => {
    const mode = contextual && "adapter" in contextual ? contextual : contextualSessions.get(session.header.id);
    const agent = contextualAgents.get(session.header.id);
    const active = !agent || workspaceForAgent(agent)?.core.contextualPolicy.enabled === true;
    if (mode && active) void mode.adapter.committed(session, event);
    hooks.onSessionEvent(session, event);
  });
  if (contextual) {
    // These are supported public waterfall events. Keep the existing structural
    // context narrow instead of importing a second runtime service identity.
    const events = ctx as unknown as { on(event: "tools/execute", listener: (exec: { name: string; arguments: unknown; agent?: DshAgent; callId: string; toolSet?: unknown }, next: () => Promise<unknown>) => Promise<unknown>): void };
    const modelEvents = ctx as unknown as { on(event: "llm/stream", listener: (options: { sessionId?: string }, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>, options?: { prepend?: boolean }): void };
    modelEvents.on("llm/stream", (options, next) => (async function* () {
      if (options.sessionId !== undefined) {
        const mode = "adapter" in contextual ? contextual : contextualSessions.get(options.sessionId);
        if (mode) await mode.adapter.beforeModel(options.sessionId);
      }
      yield* next();
    })(), { prepend: true });
    events.on("tools/execute", async (exec, next) => {
      if (exec.agent) {
        const mode = await modeFor(exec.agent);
        if (mode) await mode.adapter.tool(exec.agent.session, exec.callId, mode.summary(exec));
      }
      return next();
    });
  }
  // Plugin unload is this host's only real process-shutdown boundary. A persistent-plugin host has
  // no session-end hook to ride (the reason RuntimeCore has no client-side retain cadence), so
  // without this a write-back started moments before exit is simply lost — `flush` is the only
  // thing that ever waited for one.
  ctx.effect(() => () => {
    hooks.close();
    if (contextual && "close" in contextual) void contextual.close().catch(() => log?.error(HARNESS, "contextual disposal failed"));
    for (const workspace of workspaces.values()) void workspace?.core.flush();
  });
  // The tools registry is optional: a composition without it (a bare headless assembly) still gets
  // recall, injection and write-back.
  ctx.inject(["tools"], (toolCtx) => {
    registerTools(toolCtx, process.cwd());
  });
  ctx.inject(["sessionPersistence"], (child) => {
    const scoped = child as unknown as { sessionPersistence?: DshSessionPersistence; on?(event: string, callback: () => void): void };
    if (!scoped.sessionPersistence) return;
    const owned = { store: scoped.sessionPersistence };
    sessionStores.push(owned);
    sessionStore = owned.store;
    scoped.on?.("dispose", () => {
      const index = sessionStores.indexOf(owned);
      if (index < 0) return;
      sessionStores.splice(index, 1);
      sessionStore = sessionStores.at(-1)?.store;
    });
  });
}

export default { name, inject, apply };
