/** Shared hook lifecycle: refresh the page roster; factual autorecall belongs only to Session Attention. */
import { existsSync } from "node:fs";
import { deriveBankIdOrSkip } from "./bank";
import type { Config } from "./config";
import { applyBankConfig, loadConfig } from "./config";
import { diag, readHookEvent } from "./diag";
import { describeError, log, setLogLevel } from "./log";
import { startBackgroundSeed } from "./seed";
import type { ClientOpts } from "./hindsight";
import { HindsightClient } from "./hindsight";
import type { PageRef } from "./knowledge-injection";
import { buildRosterRefresh, parsePageList } from "./knowledge-injection";
import {
  readSessionCache,
  sessionCacheFile,
  sessionRootDir,
  stashPendingContext,
  takePendingContext,
  writeSessionCache,
  type SessionCache,
} from "./session-cache";
import { appendJournalTurn, journalPath } from "./turn-journal";

export interface HookEventFields {
  prompt?: string;
  cwd?: string;
  sessionId?: string;
}

export interface HookSpec {
  /** Harness name — config `harnesses.<name>` section, {harness} template field, diag records. */
  harness: string;
  /** Read the fields out of the harness's stdin event (shapes differ per harness). */
  parse(event: Record<string, unknown>): HookEventFields;
  /** Optional event gate, evaluated before config loading: false makes the hook a silent no-op. */
  accept?(event: Record<string, unknown>): boolean;
  /** Some hosts execute hook commands from their global config directory. Those hosts must provide
   * a workspace path in the event; falling back to process.cwd() would create a bank for config. */
  requireCwd?: boolean;
  /** Record this prompt in the session's own turn journal (core/turn-journal.ts). Set ONLY by the
   *  harnesses whose host keeps no durable transcript, because for them the journal IS the
   *  transcript their Stop hook retains — see the ZCode and TraeCode entries in
   *  harness/hook-lifecycle.ts. */
  journalPrompt?: boolean;
  /** Wrap injected context (and an optional user-facing notice) in the harness's native
   *  hook-output schema. Harnesses whose schema has no user-visible channel ignore `notice`. */
  emit(context: string, notice?: string, event?: Record<string, unknown>): unknown;
  /** For a host that only hands a TOOL hook's context to the model (Grok Build): the
   *  turn's context is stashed for the session instead of emitted, and the next event this
   *  accepts (a tool hook routed to the same entry) delivers it once through `emit`. */
  toolHook?: {
    accept(event: Record<string, unknown>): boolean;
    emit(context: string): unknown;
  };
}

/** Roster refresh is independent of factual recall and remains available while autorecall is off. */
interface HookClient {
  readonly knowledgePagesSupported?: boolean;
  listPages(opts?: { timeoutMs?: number }): Promise<unknown>;
}
export interface HookOutput {
  context?: string;
  pages: PageRef[];
}
/** Preserve the existing default roster deadline without retaining an automatic-source knob. */
export const PAGE_ROSTER_TIMEOUT_MS = 7_000;

export async function buildStepOutput(args: {
  harness: string;
  sessionId: string;
  prompt: string | undefined;
  cfg: Config;
  client: HookClient;
  cacheFile: string;
}): Promise<HookOutput> {
  const { harness, prompt, cfg, client, cacheFile } = args;
  const isTurn = prompt !== undefined;
  const cached = readSessionCache(cacheFile);
  const turns = isTurn ? (cached.turns ?? 0) + 1 : (cached.turns ?? 0);
  const cadence = cfg.pageRefreshEveryTurns;
  const stale = isTurn && (!cached.pages || (cadence > 0 && turns - cached.pages.atTurn >= cadence));
  let pages = cached.pages?.list ?? [];
  if (stale) {
    const t0 = Date.now();
    try {
      pages = parsePageList(await client.listPages({ timeoutMs: PAGE_ROSTER_TIMEOUT_MS }));
      diag(harness, "pages_ok", { ms: Date.now() - t0, count: pages.length });
    } catch (e) {
      diag(harness, client.knowledgePagesSupported === false ? "knowledge_pages_unavailable" : "pages_failed",
        { ms: Date.now() - t0, error: describeError(e) });
    }
  }
  if (isTurn) {
    writeSessionCache(cacheFile, {
      ...readSessionCache(cacheFile), turns,
      pages: { atTurn: stale ? turns : (cached.pages?.atTurn ?? turns), list: pages },
    } satisfies SessionCache);
  }
  const context = isTurn && cadence > 0 && turns % cadence === 0
    ? buildRosterRefresh(pages, { reflectOnNewGoals: true, extra: cfg.toolGuideExtra,
      writeTools: cfg.writeTools, moments: cfg.toolGuideMoments, harness }) : undefined;
  return { context, pages };
}

/** Run one hook invocation: stdin event in, (maybe) an injection object on stdout. */
export async function runHook(
  spec: HookSpec,
  makeClient: (opts: ClientOpts) => HookClient = (o) => new HindsightClient(o)
): Promise<void> {
  // Anti-recursion: the codebase survey's own headless session sets this so its hooks are a no-op.
  if (process.env.HINDSIGHT_DISABLE_HOOKS) return;

  const ev = readHookEvent(spec.harness);
  if (!ev) return;
  if (spec.accept && !spec.accept(ev)) return;
  const { prompt: rawPrompt, cwd: rawCwd, sessionId } = spec.parse(ev);
  if (spec.toolHook?.accept(ev)) {
    // Runs on every tool call, so it does nothing but hand over what a prompt hook stashed.
    const pending = sessionId ? takePendingContext(spec.harness, sessionId) : undefined;
    if (pending) process.stdout.write(JSON.stringify(spec.toolHook.emit(pending)));
    return;
  }
  if (spec.requireCwd && !rawCwd) return;
  const cwd = rawCwd || process.cwd();
  const prompt = (rawPrompt || "").trim();
  if (!prompt) return;

  let cfg = loadConfig({ harness: spec.harness });
  setLogLevel(cfg.logLevel);
  if (cfg.disabled) {
    log.debug(spec.harness, "hook skipped: disabled");
    return;
  }

  // Before any network work, and deliberately before the bank is resolved: the journal is this
  // session's only record of what the user said, and a slow or unreachable server must not be able
  // to cost the turn. Journaling under `retainSessions: false` writes a temp file nothing reads,
  // which is cheaper than threading that decision through two processes to find out.
  if (spec.journalPrompt) {
    appendJournalTurn(journalPath(spec.harness, sessionId), { role: "user", content: prompt });
  }

  const out = (context: string | undefined, notice?: string) =>
    process.stdout.write(JSON.stringify(spec.emit(context ?? "", notice, ev)));

  const sessionRoot = sessionRootDir(spec.harness, sessionId, cwd);
  const derived = deriveBankIdOrSkip(cfg, cwd, spec.harness, sessionRoot);
  if (derived === null) return; // repository unidentifiable: stay silent rather than invent a bank
  const resolved = applyBankConfig(cfg, derived, cwd);
  cfg = resolved.cfg;
  const bankId = resolved.bankId;
  if (cfg.disabled) {
    log.debug(spec.harness, "hook skipped: bank disabled via banks override", { bank: bankId });
    return;
  }
  const client = makeClient({
    apiUrl: cfg.apiUrl,
    apiToken: cfg.apiToken,
      apiHeaders: cfg.apiHeaders,
      pageScope: cfg.pageScope,
      recallTags: cfg.recallTags,
      recallTagsMatch: cfg.recallTagsMatch,
    bank: bankId,
    maxParallelRetains: cfg.maxParallelRetains,
    observationScopes: cfg.observationScopes,
    pageSearchLimit: cfg.pageSearchLimit,
  });
  const cacheFile = sessionCacheFile(spec.harness, sessionId || "no-session");

  // Safety net on EVERY harness: on the session's FIRST prompt (no cache file yet), fire the
  // ingestion engine. Normally the shared SessionStart lifecycle already did — the engine's
  // per-bank lock makes this a no-op — but a session that predates installation never received
  // SessionStart. This limited fallback heals that case without duplicating any survey logic.
  if (cfg.autoSeed !== false && !existsSync(cacheFile)) {
    startBackgroundSeed(cwd, { limit: cfg.seedLimit, harness: spec.harness });
  }

  const output = await buildStepOutput({
    harness: spec.harness,
    sessionId: sessionId || "no-session",
    prompt,
    cfg,
    client,
    cacheFile,
  });
  // Mid-session heal: a bank with ZERO pages means the engine never built it (e.g. the session
  // predates the install, so no SessionStart and the first-prompt net already passed). Fire the
  // idempotent engine — the per-bank lock makes repeats free while it builds.
  if (
    cfg.autoSeed !== false &&
    client.knowledgePagesSupported !== false &&
    output.pages.length === 0
  ) {
    startBackgroundSeed(cwd, { limit: cfg.seedLimit, harness: spec.harness });
  }
  let context = output.context;
  if (context && spec.toolHook && sessionId) {
    stashPendingContext(spec.harness, sessionId, context);
    context = undefined;
  }
  if (context) out(context);
}
