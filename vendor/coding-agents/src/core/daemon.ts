/**
 * Local daemon mode — memory with no server and no Cloud account.
 *
 * `serverMode: "daemon"` runs `hindsight-embed` on this machine and points the plugin at it.
 * Lifecycle is delegated to `@vectorize-io/hindsight-all`, which owns the uvx invocation, profile
 * creation, readiness polling and the macOS Metal/MPS workaround. This module only decides WHEN to
 * start it, and with what environment.
 *
 * Three connection modes, resolved in this order (the same priority the old per-agent Claude Code
 * plugin used in `scripts/lib/daemon.py`):
 *   1. an external API — Cloud or self-hosted; `serverMode` is not "daemon" and nothing here runs
 *   2. a healthy server already on the port — adopted as-is, never restarted, so a daemon started
 *      by an earlier session (or a server the user runs themselves) is reused
 *   3. start the daemon
 *
 * TIMING IS THE CONSTRAINT. A cold start pays for a uvx download plus model load and can take tens
 * of seconds, while the prompt hook has to return in time to not stall the user's turn. Only two
 * points therefore ensure a daemon: SessionStart, before the user has typed anything, and the Stop
 * hook, which has the longest budget and nothing waiting on its result. The prompt path does
 * nothing here at all.
 *
 * EVERY HARNESS NEEDS BOTH POINTS, not just the fresh-process hook ones. The persistent-plugin
 * hosts (opencode, Kilo, Cline, Prime Agent, dsh) run no hook binaries, so they reach these through
 * `RuntimeCore`: `seedIfCold` is their SessionStart and the write-back is their Stop. Missing that
 * is what #3524 reported — dsh in daemon mode never started a daemon, so every `hindsight_*` call
 * failed with ECONNREFUSED until the user ran `daemon-start.js` by hand. `daemon.test.ts` now fails
 * if a harness entrypoint builds a client without reaching one of the two.
 *
 * A daemon that is down is NOT special-cased anywhere downstream. Once the URL is resolved, every
 * mode uses the identical client and the identical error handling: an unreachable local daemon
 * surfaces as the same connection failure (and the same `retain_failed` diagnostic) as an
 * unreachable Cloud or self-hosted server. Skipping work because a local port was closed would have
 * made daemon mode behave differently from the other two for no benefit.
 *
 * There is no stop. One daemon serves every agent and repo on the machine, so ending one session
 * must not cut memory out from under another. Nothing retires it either: the server's idle timeout
 * was removed after it killed in-flight requests (#3903), so `daemonIdleTimeout` is inert.
 */
import { execFileSync, spawn as realSpawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./config";
import { USER_AGENT } from "./hindsight";
import { diag } from "./diag";
import { log } from "./log";
import { nodeLaunch } from "./node-exec";

/**
 * How long each hook is willing to block waiting for a cold daemon. Both sit well inside the
 * corresponding hook timeouts declared in harness/hook-lifecycle.ts (SessionStart 30s, Stop 60s),
 * because overrunning those gets the hook killed by the host.
 */
export const DAEMON_WAIT_SESSION_START_MS = 12_000;
export const DAEMON_WAIT_RETAIN_MS = 40_000;

/**
 * Probe a base URL's /health. Never throws — an unreachable server is just "not running".
 *
 * A 2xx is NOT the answer: `/health` is answered by whatever holds the port, and Hindsight's own
 * body carries the state. The report (`inspect.createInspectApi.health`) and doctor already require
 * `{"status":"healthy"}`; this gate is asked the same question, so it must read the same body — a
 * server that is `starting`/`degraded`, or not Hindsight at all, was adopted as "started/ok" while
 * doctor reported the daemon down.
 */
export async function isServerHealthy(baseUrl: string, timeoutMs = 2_000): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/health`, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => undefined)) as { status?: unknown } | undefined;
    return body?.status === "healthy";
  } catch {
    return false;
  }
}

/**
 * macOS needs a CURRENT Rust toolchain to install the daemon.
 *
 * litellm — pulled in transitively by the API — publishes wheels only for manylinux and Windows
 * (verified against PyPI for 1.95.0: cp310-cp314, no macOS build for any of them). Every macOS
 * install therefore compiles it from the sdist through maturin, and its dependency tree pins a
 * recent rustc (1.94.1 at the time of writing; observed failing on 1.93.1). Only presence is
 * checked here — the required version comes from litellm's transitive crates and moves on its own
 * schedule, so pinning a number here would just go stale. A too-old toolchain still fails, but the
 * error carries the exact version needed.
 */
export function hasRustToolchain(): boolean {
  if (process.platform !== "darwin") return true; // wheels cover linux + windows
  try {
    execFileSync("cargo", ["--version"], {
      stdio: "pipe",
      timeout: 10_000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/** Is `uv`/`uvx` on PATH? The daemon is fetched and run through it. */
export function hasUvx(): boolean {
  try {
    execFileSync("uvx", ["--version"], {
      stdio: "pipe",
      timeout: 10_000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

interface ProviderProbe {
  provider: string;
  keyEnv: string;
}

/**
 * Providers the daemon can use for local fact extraction, most-specific first. Mirrors the old
 * plugin's list. `claude-code` needs no key — it drives the Claude Code CLI the user already has,
 * which is why it is the last resort rather than an error.
 */
const PROVIDER_PROBES: ProviderProbe[] = [
  { provider: "openai", keyEnv: "OPENAI_API_KEY" },
  { provider: "anthropic", keyEnv: "ANTHROPIC_API_KEY" },
  { provider: "gemini", keyEnv: "GEMINI_API_KEY" },
  { provider: "groq", keyEnv: "GROQ_API_KEY" },
];

export interface LlmChoice {
  provider: string;
  /** Absent for providers that need no credential. */
  apiKey?: string;
  /** Where it came from, for the installer's output and diagnostics. */
  source: string;
}

/**
 * Decide which LLM the daemon extracts facts with.
 *
 * An explicit `HINDSIGHT_API_LLM_PROVIDER` always wins — including for providers this code knows
 * nothing about, so a local Ollama or a gateway can be pointed at without a code change here.
 */
export function detectLlm(env: NodeJS.ProcessEnv = process.env): LlmChoice | undefined {
  const explicit = env.HINDSIGHT_API_LLM_PROVIDER?.trim();
  if (explicit) {
    return {
      provider: explicit,
      apiKey: env.HINDSIGHT_API_LLM_API_KEY?.trim() || undefined,
      source: "HINDSIGHT_API_LLM_PROVIDER",
    };
  }
  for (const probe of PROVIDER_PROBES) {
    const key = env[probe.keyEnv]?.trim();
    if (key) return { provider: probe.provider, apiKey: key, source: probe.keyEnv };
  }
  if (onPath("claude")) {
    return { provider: "claude-code", source: "the Claude Code CLI on PATH (no API key needed)" };
  }
  return undefined;
}

function onPath(bin: string): boolean {
  try {
    execFileSync("which", [bin], {
      stdio: "pipe",
      timeout: 5_000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/** Environment handed to the daemon: the LLM choice, the idle timeout, and any HINDSIGHT_API_* the
 *  user already exports (so provider-specific knobs pass through without being enumerated here). */
let privateDaemonEnv: NodeJS.ProcessEnv = {};
/** Host-only model overrides. Never published into process.env or unrelated child environments. */
const privateEnvOwners: { env: NodeJS.ProcessEnv }[] = [];
export function ownPrivateDaemonEnv(): { set(env: NodeJS.ProcessEnv): void; dispose(): void } {
  const owner = { env: {} as NodeJS.ProcessEnv }; privateEnvOwners.push(owner);
  return {
    set(env) { if (!privateEnvOwners.includes(owner)) return; owner.env = env; if (privateEnvOwners.at(-1) === owner) setPrivateDaemonEnv(env); },
    dispose() { const index = privateEnvOwners.indexOf(owner); if (index < 0) return; const top = index === privateEnvOwners.length - 1; privateEnvOwners.splice(index, 1); if (top) setPrivateDaemonEnv(privateEnvOwners.at(-1)?.env ?? {}); },
  };
}
export function setPrivateDaemonEnv(env: NodeJS.ProcessEnv): void {
  privateDaemonEnv = Object.fromEntries(Object.entries(env).filter(([key, value]) => value !== undefined && /^(HINDSIGHT_API_|UV_|PATH$|VIRTUAL_ENV$)/.test(key)));
}
export function daemonEnv(
  cfg: Config,
  env: NodeJS.ProcessEnv = process.env
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  // Forwarded only when set, and inert either way: the server dropped its idle timeout in #3903
  // (it measured idleness from the request *start*, so a long retain killed its own daemon). Kept
  // so an existing config still starts — the daemon ignores the value.
  // It used to default to 300s here, which made the plugin the one thing on the machine opting a
  // SHARED daemon into an auto-exit; every other integration shipped 0.
  if (cfg.daemonIdleTimeout !== undefined) {
    out.HINDSIGHT_EMBED_DAEMON_IDLE_TIMEOUT = String(cfg.daemonIdleTimeout);
  }
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("HINDSIGHT_API_") && value) out[key] = value;
  }
  // The ambient probe fills in what was NOT stated. `detectLlm` guesses from a provider's key env
  // var — a guess — while an explicit `HINDSIGHT_API_LLM_PROVIDER`/`_API_KEY` is a statement, and a
  // caller that just wrote those (the dsh settings page owns a provider, endpoint, model and key of
  // its own) would otherwise be silently overruled by whatever key happens to sit in the
  // environment: the user saves `deepseek` and the daemon runs `openai`.
  //
  // The guess must also MATCH the statement before it may fill a key. `detectLlm` itself returns
  // early when a provider was stated (the statement is the whole answer it owes), so the probe for
  // a matching key runs HERE, against the probe table, only for the provider that was named. The
  // bug this closes: a provider was stated but no key was (a local gateway that needs none) while
  // some OTHER tool's credential sat in the environment, and the old fill handed the gateway a key
  // belonging to a different provider — auth failing on a route that was open before the "help".
  const llm = detectLlm(env);
  if (llm) {
    if (out.HINDSIGHT_API_LLM_PROVIDER === undefined) out.HINDSIGHT_API_LLM_PROVIDER = llm.provider;
    if (out.HINDSIGHT_API_LLM_API_KEY === undefined) {
      const stated = out.HINDSIGHT_API_LLM_PROVIDER;
      const probe = PROVIDER_PROBES.find((p) => p.provider === stated);
      const key = probe ? env[probe.keyEnv]?.trim() : undefined;
      if (key) out.HINDSIGHT_API_LLM_API_KEY = key;
      else if (llm.apiKey && llm.provider === stated) out.HINDSIGHT_API_LLM_API_KEY = llm.apiKey;
    }
  }
  return out;
}

/**
 * Launch the starter as a DETACHED process, the way seeding and the codebase survey are launched.
 *
 * A cold start pays for a uvx download plus model load and routinely outlives any hook's timeout,
 * so it cannot be awaited inline: the harness would kill the hook mid-start and the daemon would
 * never come up. The child outlives this process and keeps going.
 *
 * One spawn per cold start is the goal, and `ensureDaemon` is what holds a burst of callers to it.
 * The starter also re-checks health, so a spawn that slips through anyway leaves the daemon the
 * winner started alone — but racing starters are not free: they queue on the profile's file lock.
 */
export function startDaemonDetached(
  cfg: Config,
  harness: string,
  spawnFn: typeof realSpawn = realSpawn,
  /** Restart an ALREADY-running daemon instead of leaving its healthy port alone. Needed whenever
   *  the model changed: the daemon reads its model from this environment at startup, so a live one
   *  keeps the old pick until it is stopped and started again. */
  opts: { restart?: boolean } = {}
): void {
  try {
    const starter = join(dirname(fileURLToPath(import.meta.url)), "daemon-start.js");
    // The Node already running this plugin, not a bare `node` a GUI app cannot resolve.
    const launch = nodeLaunch();
    const child = spawnFn(launch.command, [starter, "--harness", harness, ...(opts.restart ? ["--restart"] : [])], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      // The starter is a separate process that re-reads configuration, so the connection facts this
      // caller already RESOLVED have to travel with it. Inherited environment covers a user who set
      // them there, but not a host whose settings live in the process — the dsh plugin resolves
      // `serverMode`/`apiPort` from its own in-app settings, and without this the starter read the
      // shared file, found no `serverMode`, and returned at `cfg.serverMode !== "daemon"`: a daemon
      // that is never asked to start, with nothing logged anywhere.
      env: {
        ...launch.env,
        ...privateDaemonEnv,
        HINDSIGHT_SERVER_MODE: cfg.serverMode,
        HINDSIGHT_API_URL: cfg.apiUrl,
        ...(Object.keys(cfg.apiHeaders).length ? { HINDSIGHT_API_HEADERS: JSON.stringify(cfg.apiHeaders) } : {}),
        HINDSIGHT_API_PORT: String(cfg.apiPort),
        ...(cfg.daemonProfile ? { HINDSIGHT_DAEMON_PROFILE: cfg.daemonProfile } : {}),
      },
    });
    // spawn() failures often surface ASYNCHRONOUSLY as an 'error' event; unhandled, that would
    // crash the hook.
    child.on("error", () => {});
    child.unref();
    diag(harness, "daemon_start_spawned", { apiUrl: cfg.apiUrl });
  } catch {
    /* best-effort: a failed spawn must not break the caller */
  }
}

/**
 * Cold starts currently in flight, keyed by API URL.
 *
 * Every ensure point re-checks health and starts its own daemon when the port is dead, and the
 * persistent-plugin hosts fire several of them within the same tick — one SessionStart per session
 * plus a Stop per finished turn. Each of them therefore observes the same dead port before the
 * first daemon answers, and each spawns a starter of its own. The starters then serialise on the
 * profile's file lock, where the losers sit for the full 300 s lock budget before failing
 * (#1155, #3100). One entry per URL collapses that burst onto a single spawn.
 *
 * Keyed by URL rather than held as a module singleton because a caller may be pointed at any
 * daemon port. The entry is dropped as soon as its attempt settles, so a later turn that still
 * finds the port dead starts a fresh attempt instead of inheriting a spent one.
 *
 * Module-global, and deliberately without a lock: Node runs one thread, and the check-then-set
 * below contains no `await`, so two callers cannot interleave between the `get` and the `set`.
 */
const coldStarts = new Map<string, Promise<void>>();

/**
 * Await `p` for at most `ms`. The timer is cleared on the way out: a follower that gives up early
 * must not leave an abandoned `setTimeout` holding the hook process open behind it.
 */
async function waitBounded(p: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      p,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(ms, 0));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Make sure a daemon is serving `cfg.apiUrl`. A no-op in every other mode.
 *
 * Side effect only — callers proceed regardless of whether it came up, so that a request against a
 * down daemon fails through exactly the same path as a request against a down Cloud or self-hosted
 * server. Never throws: memory is best-effort and must not break the agent.
 *
 * `waitMs` bounds how long the caller is willing to block for a cold start — always well under the
 * calling hook's own timeout, so a slow start costs memory for one turn rather than a killed hook.
 *
 * A start already underway is joined rather than duplicated; see `coldStarts`.
 */
export async function ensureDaemon(
  cfg: Config,
  harness: string,
  opts: { waitMs?: number; spawnFn?: typeof realSpawn } = {}
): Promise<void> {
  if (cfg.serverMode !== "daemon") return;
  if (await isServerHealthy(cfg.apiUrl)) return;
  if (!preflightDaemon(cfg, harness)) return;

  const waitMs = opts.waitMs ?? 0;
  const running = coldStarts.get(cfg.apiUrl);
  if (running) {
    // Join the start already underway instead of spawning a competitor, so a burst costs one
    // starter rather than one per caller. Never for longer than this caller's own budget — a Stop
    // hook waiting 40 s must not push a SessionStart hook past its 30 s timeout — and whatever is
    // left of that budget once the shared attempt settles goes on waiting for the daemon the
    // attempt set in motion, so joining never leaves a caller with less patience than it would
    // have had on its own.
    const startedAt = Date.now();
    // Awaited for its side effect only: a follower does not inherit the attempt's failure.
    await waitBounded(
      running.catch(() => undefined),
      waitMs
    );
    const remaining = waitMs - (Date.now() - startedAt);
    if (remaining > 0) await waitForHealth(cfg.apiUrl, remaining);
    return;
  }

  const attempt = (async () => {
    startDaemonDetached(cfg, harness, opts.spawnFn);
    await waitForHealth(cfg.apiUrl, waitMs);
  })();
  coldStarts.set(cfg.apiUrl, attempt);
  try {
    await attempt;
  } finally {
    // Only the owner clears the entry, so a follower can never drop a newer attempt's guard.
    if (coldStarts.get(cfg.apiUrl) === attempt) coldStarts.delete(cfg.apiUrl);
  }
}

/** Poll /health until it answers or the budget runs out. `budgetMs <= 0` means "don't wait". */
export async function waitForHealth(
  baseUrl: string,
  budgetMs: number,
  pollMs = 1_000
): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    if (await isServerHealthy(baseUrl)) return true;
  }
  return false;
}

/** What daemon mode cannot work without. Reported, never thrown. */
export function preflightDaemon(cfg: Config, harness: string): boolean {
  if (!hasUvx()) {
    diag(harness, "daemon_uvx_missing", { apiUrl: cfg.apiUrl });
    log.warn(harness, "daemon mode needs `uv` on PATH — see https://docs.astral.sh/uv/");
    return false;
  }
  if (!hasRustToolchain()) {
    // A WARNING, not a gate. This check was written when litellm published no macOS wheel and every
    // install compiled it through maturin; it then refused to start a daemon that installs and runs
    // fine today (`uv tool uvx hindsight-api` downloads a litellm wheel). Refusing here turned a
    // working feature into a warning the user could not act on, because the requirement it names is
    // no longer the one the install has. The install is the authority: when it does need a
    // toolchain it fails naming the exact rustc version wanted.
    diag(harness, "daemon_rust_missing", { platform: process.platform });
    log.warn(
      harness,
      "daemon mode on macOS may need a current Rust toolchain if litellm has no wheel for this " +
        "Python — continuing; an install that really needs one names the rustc version required"
    );
  }
  // The daemon reads HINDSIGHT_API_LLM_* itself, so an explicit provider there is a model the caller
  // has already chosen and supplied — the same standing as a probed key. The starter hands the
  // daemon `process.env` merged with `privateDaemonEnv`, and that private environment is where a
  // host installs the model it resolved (the dsh plugin's `ownedDaemonEnv`): reading `process.env`
  // alone refused to start a daemon whose provider was stated only there, so every session logged
  // `daemon_no_llm` and memory stayed down until someone clicked setup.
  if (!detectLlm({ ...process.env, ...privateDaemonEnv })) {
    diag(harness, "daemon_no_llm", {});
    log.warn(
      harness,
      "daemon mode needs an LLM for fact extraction — set OPENAI_API_KEY (or ANTHROPIC_API_KEY / " +
        "GEMINI_API_KEY / HINDSIGHT_API_LLM_PROVIDER), or install the Claude Code CLI"
    );
    return false;
  }
  return true;
}
