import { CONTEXT_WINDOW_ROUTE, handleContextWindowRequest } from "./contextual-inspector";
import { MANUAL_TOOL_RUN_ROUTE, handleManualToolRunRequest, type ManualRunServices } from "./manual-tool-run";
import { ContextualStorage, type ContextualDomainFacility } from "./contextual-storage";
import { ContextualDsh, contextualCompositionFromServices, contextualToolSummary, type ContextualOptions } from "./contextual-dsh";
import type { DshContextualMode } from "../vendor/coding-agents/src/dsh";
/**
 * The host half: this package's Cordis plugin.
 *
 * It is a thin shell around the shared Hindsight runtime, carried in-tree under
 * `vendor/coding-agents` (forked from `hindsight-integrations/coding-agents`; pinned by
 * `scripts/pin-runtime.mjs`). Building the runtime again here would fork it, so the bundle inlines
 * that source instead and this file adds the one thing a packaged integration cannot have: a
 * configuration surface the user can reach from inside dsh.
 *
 * HOW THE TWO HALVES MEET THE RUNTIME. The runtime has always been configured by
 * `~/.hindsight/coding-agent.json`, the file every Hindsight harness shares. `loadConfig` now takes
 * an `overrides` layer above the file and the environment, and `setRuntimeConfigSource` installs one
 * for the life of this plugin. So the page the user just saved is what the next recalled prompt
 * uses, and any field the page does not name still comes from the shared file.
 *
 * WHERE THE CONFIG ARRIVES — and why it is the second argument. Cordis calls a plugin
 * `apply(ctx, config)`, with the config validated against the plugin's `Config` schema. It is NOT
 * `ctx.config`: the context proxy resolves services, and reading a name that is not a service throws
 * `cannot get property "config" without inject` — at load, which fails the whole entry, and on this
 * host a failed entry is enough to stop the application from opening. Every field the schema marks
 * `.volatile()` arrives as a live REFERENCE (`cosmokit`'s `createVolatile`), not as a value: it has
 * `get()` and a `Symbol.for('cosmokit.volatile.write')` setter that the Loader uses to fold a
 * settings write into the running plugin WITHOUT remounting it. `readSettings` unwraps those
 * references, and reading them inside a thunk — rather than once at load — is what makes the values
 * the user saved a moment ago the values in force.
 *
 * WHY the volatile listener. A volatile write updates those references in place, so nothing
 * re-reads the config on its own. Cached per-repo workspaces close over the endpoint, bank and
 * opt-out they were built with, so the listener drops them; the next event rebuilds against the
 * values that were just saved. Remounting instead would be worse than useless: it would tear down
 * the memory cores of every live session.
 */
import {
  apply as applyHindsight,
  inject as runtimeInject,
  refreshRuntimeConfigSource,
  ownRuntimeConfigSource,
} from "../vendor/coding-agents/src/dsh";
import { chmodSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { MessageChannel } from "node:worker_threads";
import { applyBankConfig, HOST_OVERRIDES_ENV, loadConfig } from "../vendor/coding-agents/src/core/config";
import { ownEnv } from "./owned-env";
import { deriveBankIdOrSkip } from "../vendor/coding-agents/src/core/bank";
import { hasUvx, isServerHealthy, startDaemonDetached, ownPrivateDaemonEnv } from "../vendor/coding-agents/src/core/daemon";
import { resolveHostMemory } from "../vendor/coding-agents/src/core/host-client";
import { log } from "../vendor/coding-agents/src/core/log";
import { SPAWN_CREDENTIALS_PATH } from "../vendor/coding-agents/src/core/spawn-credentials";
import { registerHindsightCommand, type CommandScope } from "./command";
import { bankAdminDepsOf, handleLibraryRequest, LIBRARY_ROUTE, type BankAdminDeps } from "./bank-admin";
import { CONFIG_ROUTE } from "./config-contract";
import { handleConfigRequest, pageFieldsOf, type ConfigViewDeps } from "./config-view";
import { DEFAULT_SETTINGS, NAMESPACE, type DshSettings } from "./fields";
import { HARNESS } from "./harness";
import { inspectDepsOf, type InspectDeps } from "./inspect";
import { Config, toRuntimeConfig } from "./settings";
import { applyDaemonLlmEnv, ensureDaemonProcessEnv, installDaemonLlmEnv, unpinDaemonLlmProfile } from "./daemon-llm";
import { ensureUvOnPath } from "./uv";
import {
  harnessFacts,
  harnessModel,
  harnessModelChoices,
  serviceOf,
  type ServiceLookup,
  type SettingsServiceLike,
} from "./harness-services";
import {
  installUv,
  modelFromChoice,
  needsRestartFor,
  runSetup,
  type DaemonModel,
  type HarnessRouteFacts,
  type SetupDeps,
} from "./setup";
import { parseSetupStatus, serializeSetupStatus, type SetupStatus } from "./setup-types";

/** Cordis plugin name. The Loader entry id is `hindsight`, which is also the settings namespace. */
export const name = "hindsight";

/** The agent registry owns the lifecycle events the runtime binds; without it there is nothing to do. */
export const inject = runtimeInject;

/** How many times one settings write is reissued while the Host's write path is busy. */
const SETTINGS_WRITE_TRIES = 40;
/** The pause between those tries: tens of milliseconds, since the blocking transaction is short. */
const SETTINGS_WRITE_BACKOFF_MS = 100;

/**
 * Every settings write this process issues, one after another.
 *
 * The chain turns a burst of writes into a sequence, so retries cannot interleave and a rejected
 * attempt never orphans the ones queued behind it. Each link swallows its own errors (the writer
 * already logged them), so one failure cannot stall the rest.
 */
let writeChain: Promise<void> = Promise.resolve();

export { Config };

/**
 * The symbol `cosmokit` stamps on a volatile config reference.
 *
 * Taken from the global symbol registry rather than imported, so a reference created by the Host's
 * own copy of the library is recognized here: the check must not depend on module identity, and this
 * package deliberately has no runtime dependencies.
 */
const VOLATILE_WRITE = Symbol.for("cosmokit.volatile.write");

/** A `.volatile()` config field, as the Loader hands it to `apply`. */
interface VolatileRef {
  get(): unknown;
  [VOLATILE_WRITE]?: (value: unknown) => void;
}

/** Whether a config field is one of those live references. */
function isVolatileRef(value: unknown): value is VolatileRef {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { get?: unknown }).get === "function" &&
    VOLATILE_WRITE in value
  );
}

/** The current value of one config field, wrapped or not. */
function live<T>(value: unknown): T | undefined {
  return (isVolatileRef(value) ? value.get() : value) as T | undefined;
}

/**
 * Read the plugin's config, unwrapping every live reference.
 *
 * Exported for the test that proves a value saved through the settings page is the value this
 * plugin would use.
 *
 * @param config - the second argument Cordis passes to `apply`, or anything else.
 * @returns the settings, with absent fields omitted so `toRuntimeConfig` can apply its defaults.
 */
export function readSettings(config: unknown): Partial<DshSettings> {
  if (typeof config !== "object" || config === null) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    const current = live(value);
    if (current !== undefined) out[key] = current;
  }
  return out as Partial<DshSettings>;
}

/**
 * The token the settings carry, trimmed; undefined when the page has none.
 *
 * The one credential the host half resolves for its children. It never enters the exported
 * overrides layer (see `publishHostOverrides`); this is the value `publishSpawnCredentials` writes.
 */
function apiTokenOf(settings: Partial<DshSettings>): string | undefined {
  const token = settings.apiToken?.trim();
  return token ? token : undefined;
}

/**
 * Record the credential this plugin's own children should carry, in the 0600 file they read at
 * their spawn boundary (see core/spawn-credentials.ts).
 *
 * Best-effort by design: a directory this cannot write is a machine whose shared config already
 * carries the token, and a child that finds no file falls back to its own config sources — the
 * failure mode is the pre-file behaviour, not a crash. Written on every configuration refresh so
 * a cleared page token clears the file too.
 *
 * Exported for the test that proves a cleared setting clears the file.
 */
const credentialOwners: { body?: string }[] = [];
let credentialBase: { body: string; mode: number } | undefined;
function ownSpawnCredentials() {
  if (!credentialOwners.length) { try { credentialBase = { body: readFileSync(SPAWN_CREDENTIALS_PATH,"utf8"), mode: statSync(SPAWN_CREDENTIALS_PATH).mode & 0o777 }; } catch { credentialBase = undefined; } }
  const owner: {body?:string} = {}; credentialOwners.push(owner);
  return {
    set(token: string | undefined, headers?: Record<string,string>) { if (!credentialOwners.includes(owner)) return; owner.body = token === undefined && !headers ? "" : JSON.stringify({apiToken:token,apiHeaders:headers}); if (credentialOwners.at(-1) === owner) publishSpawnCredentials(token,headers); },
    dispose() {
      const index=credentialOwners.indexOf(owner);if(index<0)return;const top=index===credentialOwners.length-1;credentialOwners.splice(index,1);
      if(top && owner.body!==undefined) { try {
        // Never delete a caller-provided path; restore only the bytes this owner actually wrote.
        if(readFileSync(SPAWN_CREDENTIALS_PATH,"utf8")===owner.body){const next=credentialOwners.at(-1)?.body ?? credentialBase?.body ?? "";writeFileSync(SPAWN_CREDENTIALS_PATH,next,{mode:0o600});chmodSync(SPAWN_CREDENTIALS_PATH,credentialOwners.length?0o600:(credentialBase?.mode ?? 0o600));}
      } catch { /* fail-open; no destructive path operation */ } }
      if(!credentialOwners.length)credentialBase=undefined;
    },
  };
}
export function publishSpawnCredentials(apiToken: string | undefined, apiHeaders?: Record<string, string>): void {
  try {
    const body = apiToken === undefined && !apiHeaders ? "" : JSON.stringify({ apiToken, apiHeaders });
    writeFileSync(SPAWN_CREDENTIALS_PATH, body, { mode: 0o600 });
    // `mode` above only applies when the file is CREATED. A file left wider by an older build, a
    // rotation or a manual touch kept that mode while receiving the live token; the 0600 promise
    // this file exists for has to hold on every write.
    chmodSync(SPAWN_CREDENTIALS_PATH, 0o600);
  } catch {
    /* best-effort: children fall back to the shared config file */
  }
}

/**
 * The setup request this host has not acted on yet.
 *
 * The page writes a fresh nonce per click, so a CHANGED value is a request and an unchanged one is
 * the last request still sitting in the document. Blank is "nothing asked": the host clears the
 * field once it accepts, and reading that clear as a request would loop.
 *
 * @param previous - the value this host last acted on.
 * @param settings - the config as it stands now.
 * @returns the request to accept, or `undefined` when there is nothing new.
 */
export function pendingSetupRequest(previous: string, settings: Partial<DshSettings>): string | undefined {
  const request = settings.setupRequest?.trim() ?? "";
  return request !== "" && request !== previous ? request : undefined;
}

/** The context surface this wrapper uses. Everything else is the runtime's business. */
interface HostContext {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  /** Present on a real context; absent on the stubs the tests build. */
  inject?(deps: string[], callback: (child?: unknown) => void): unknown;
  effect?(callback: () => (() => void) | void, label?: string): unknown;
  get?(name: string): unknown;
  /** The plugin's own fiber, which owns the settings presentation policy. */
  fiber?: unknown;
  readonly logger?: { error?: (message: unknown) => void };
}

/**
 * The Host's connection service, to the extent this plugin uses it.
 *
 * Structural, like every other dsh surface this plugin touches: no dsh package is imported at build
 * time, so this half keeps loading against a composition that lacks the service entirely. The
 * `fetch` registry is the carrier-neutral exact-route table the web transport mounts under `/api`;
 * requests that reach a registered route have already passed the Host/Origin fence and the browser
 * session's cookie authentication, which is why the page can call it with a plain same-origin
 * `fetch` and why nothing here checks a credential of its own.
 */
interface ConnectionScope {
  connection?: {
    admit?(request: { headers: Headers; signal?: AbortSignal; method?: string; url?: string }): { peer: { principal: { kind: string } } } | { rejection: number };
    fetch?: {
      register(route: {
        path: string;
        methods: string[];
        requestBody: "buffered" | "streaming";
        fetch(request: Request): Promise<Response>;
      }): unknown;
    };
  };
  effect?(callback: () => (() => void) | void, label?: string): unknown;
}

/**
 * The escape hatch every settings write goes through.
 *
 * The problem it solves: a settings write goes through `configEditor.edit`, which serializes itself
 * under the HMR service's exclusive transaction (dsh-hmr `runExclusive`). That transaction is an
 * `AsyncLocalStorage` store, and the store follows EVERY async continuation created inside it — a
 * `setTimeout`, a `setImmediate`, `queueMicrotask`, `process.nextTick`, a `then()` on a promise made
 * outside, even an `fs` callback: all of them still read the transaction four seconds later. A retry
 * loop built out of those primitives therefore can never escape, which is why a bare
 * "try again in 100 ms" was not enough.
 *
 * What does escape is a callback delivered on a port that was CREATED outside the transaction:
 * async-resource context is captured when the resource is created, so a `MessagePort` built at
 * plugin-load time delivers its messages with an empty store no matter which context posts to it.
 * (Verified against Node's own `AsyncLocalStorage`: a port created outside reports `undefined`,
 * while a port created inside the transaction — and every timer — reports the store.)
 *
 * The one case that defeats that: the plugin being FIRST loaded inside a transaction (added to a
 * live profile), because then even the load-time port inherits. So the drainer lives on
 * `globalThis`, keyed by a Symbol: the instance created at the first — in practice, boot-time —
 * load is the one every later HMR-reloaded module instance posts to, and a reload can never
 * replace a clean port with a poisoned one.
 */
interface SettingsWriteDrainer {
  queue: Array<() => void>;
  /** Wake the drainer. Set for a port; `undefined` when the channel could not be built. */
  wake?: () => void;
}
const DRAINER_KEY = Symbol.for("hindsight-dsh.settings-write-drainer");

function settingsWriteDrainer(): SettingsWriteDrainer {
  const scope = globalThis as unknown as Record<symbol, SettingsWriteDrainer | undefined>;
  const existing = scope[DRAINER_KEY];
  if (existing) return existing;

  const drainer: SettingsWriteDrainer = { queue: [] };
  const drain = (): void => {
    const batch = drainer.queue.splice(0);
    for (const run of batch) run();
  };
  try {
    const { port1, port2 } = new MessageChannel();
    port1.on("message", drain);
    // Never keep the process (or a `dsh` shutdown) alive for a settings write.
    port1.unref?.();
    port2.unref?.();
    drainer.wake = () => port2.postMessage(0);
  } catch {
    // No MessageChannel (an exotic host, or a closed realm). Fall back to a timer created here,
    // which is clean whenever THIS load was, and say so once rather than losing the write.
    const timer = setInterval(drain, SETTINGS_WRITE_BACKOFF_MS);
    timer.unref?.();
    drainer.wake = () => {};
  }
  scope[DRAINER_KEY] = drainer;
  return drainer;
}

/**
 * Run one settings write, away from any HMR transaction, serialized behind the last one.
 *
 * WHY THE QUEUE HOP IS THE CONTRACT, not a nicety: a settings write goes through
 * `configEditor.edit`, which serializes itself under the HMR service's exclusive transaction.
 * Issued from the volatile-update handler — with that transaction still running — the write is
 * rejected on the spot with "HMR transactions cannot be nested", and no retry from that same
 * asynchronous chain can ever escape the inherited storage. Hopping onto the module-load timer
 * severs the inheritance; the backoff inside the drainer then only covers ordinary contention
 * with another write already in flight. Writes are also serialized here, so a burst of setup
 * statuses cannot interleave and the last one the page sees is the last one the host produced.
 *
 * @param attempt - the write to perform, as a callable so a retry reissues it.
 * @param label - what the plugin log calls this write when it never lands.
 * @returns when the write landed or the retry budget ran out.
 */
function settleSettingsWrite(attempt: () => Promise<unknown>, label: string): Promise<void> {
  const drainer = settingsWriteDrainer();
  const outcome = new Promise<void>((resolve) => {
    drainer.queue.push(() => {
      (async () => {
        for (let tries = 1; ; tries++) {
          try {
            await attempt();
            break;
          } catch (error) {
            if (tries >= SETTINGS_WRITE_TRIES) {
              // Name the one cause a retry cannot fix, because the alternative is what this cost
              // the first time: 180 identical "never landed" lines that name the symptom only.
              const text = String(error);
              if (text.includes("HMR transactions cannot be nested")) {
                log.warn(
                  HARNESS,
                  `settings write could not escape the HMR transaction: ${label} — this process loaded the plugin from inside the reload; it applies on the next restart`,
                  { error: text }
                );
              } else {
                log.warn(HARNESS, `settings write never landed: ${label}`, { error: text });
              }
              break;
            }
            await new Promise((backoff) => setTimeout(backoff, SETTINGS_WRITE_BACKOFF_MS));
          }
        }
      })().then(resolve, resolve);
    });
    // Post OUTSIDE the promise executor's async frame as well: `wake` is a port created at plugin
    // load, so the drain it triggers carries no transaction even though this call may.
    drainer.wake?.();
  });
  writeChain = writeChain.then(() => outcome, () => outcome);
  return outcome;
}

/**
 * Bind memory, configured by this plugin's own settings page.
 *
 * @param ctx - the Cordis host context.
 * @param config - the resolved Config, as Cordis passes it (see the module comment).
 */
/** Internal fixture/composition injection. Not a public setting or auto-detected capability. */
export function apply(ctx: HostContext, config?: unknown, contextual?: { options: ContextualOptions; summary: DshContextualMode["summary"] }): void {
  const source = () => toRuntimeConfig(readSettings(config));
  let releaseSource: (() => void) | undefined;
  const ownedOverrides = ownEnv(HOST_OVERRIDES_ENV);
  const ownedDaemonEnv = ownPrivateDaemonEnv();
  const ownedCredentials = ownSpawnCredentials();
  let live = true;
  const cleanup = () => {
    live = false;
    releaseSource?.(); releaseSource = undefined;
    ownedOverrides.dispose();
    ownedDaemonEnv.dispose();
    ownedCredentials.dispose();
  };
  try {
    releaseSource = ownRuntimeConfigSource(source);
    ctx.on("dispose", cleanup);
    /**
     * Hand this process's resolved layer to every child it spawns — CREDENTIALS EXCEPTED.
     *
     * deepen, the survey supervisor and the survey's MCP server each re-read configuration in
     * their own process, where only the shared file and this environment are visible. The user's
     * choices live in this plugin's settings page, so without this a daemon-mode setup sends every
     * background ingest to the Cloud default and 401s it while the interactive turns keep talking
     * to the local daemon. Refreshed with `source` on every volatile write, so a settings change
     * reaches the next child without a restart.
     *
     * `apiToken` is stripped before the export: this variable travels by INHERITANCE, so every
     * descendant of this host sees it — including the test runners and scripts the AGENT spawns in
     * its sessions, which are not this plugin's to trust with a credential. The token instead goes
     * to a 0600 file the Hindsight children read at their spawn boundary (see
     * `publishSpawnCredentials` below and core/spawn-credentials.ts): a `node -e
     * "process.env.HINDSIGHT_HOST_OVERRIDES"` in any session comes back credential-free.
     */
    const publishHostOverrides = (): void => {
      if (!live) return;
      const { apiToken: _redacted, apiHeaders: _headers, contextualAttentionApiKey: _attentionSecret, ...layer } = source();
      ownedOverrides.set(JSON.stringify(layer));
      ownedCredentials.set(apiTokenOf(readSettings(config)), _headers);
    };
    publishHostOverrides();
    /** The last setup request this process has acted on; an unchanged value is not a new request. */
    let lastRequest = readSettings(config).setupRequest?.trim() ?? "";
    /** The settings service, once the optional child below has it. */
    let settingsService: SettingsServiceLike | undefined;
    /** Publishes one setup status into this plugin's own settings document. */
    let publish: ((status: SetupStatus) => void) | undefined;
    /** One run at a time: two clicks are one setup, not two daemons racing for the port. */
    let running = false;

    /**
     * The scope dsh's own services answer from, once the injected child below exists.
     *
     * This plugin's own context injects the agent registry alone (the runtime's list), and on a
     * Cordis context a service it did not inject cannot be read off that context at all: the
     * property read throws `cannot get property "llm" without inject` rather than yielding
     * `undefined`, which is the opposite of the "these services are optional" contract
     * `harness-services.ts` documents. `settings`, `credentials` and `llm` are therefore read
     * through the child context `ctx.inject` hands its callback — the one fibre they WERE injected
     * into — and every read tolerates their absence.
     *
     * WHY IT IS LOAD-BEARING: the facts read is what turns into the bind. When it threw off this
     * plugin's own context, the throw landed in the fail-open catch at the bottom of this function,
     * so no hook and no tool was ever registered and every session ran memoryless — with the only
     * trace on the host's console, which keeps no file (2026-10-14).
     */
    let harnessScope: ServiceLookup | undefined;
    /** Where a harness-service read should go: the injected child, or this context until it exists. */
    const harnessLookup = (): ServiceLookup => harnessScope ?? (ctx as ServiceLookup);
    /** dsh's own model facts, or the empty set when this composition cannot produce them. */
    const harnessFactsHere = (): HarnessRouteFacts => {
      try {
        return harnessFacts(harnessLookup());
      } catch {
        return { routes: [], namespaces: [] };
      }
    };

    /**
     * Keep this process's daemon model in step with the page, so EVERY spawn path agrees.
     *
     * The one-click setup applies the model to the environment only when the page asks for a run —
     * so a daemon restarted by a hook, by the plugin reloading, or by hand re-read the profile's
     * `.env` and came back on whatever model was persisted there, silently unpicking the page's
     * choice (2026-10-15: a daemon restarted outside the page came back on an old gateway/model
     * pick while the page showed the local one). Installing the resolved choice into this
     * process's environment closes that: the runtime's `daemonEnv` forwards `HINDSIGHT_API_*` from
     * the environment to the starter, and the starter persists them to the profile — so whichever
     * process starts the daemon next, it starts on the same model.
     *
     * The resolution is the setup's own precedence (the page's pick, then dsh's own model) through
     * the same seams, and `installDaemonLlmEnv` restores what a previous install borrowed, so a
     * CLEARED pick unpins the retired model instead of leaving it standing. `modelFromExplicitEnv`
     * is deliberately absent here: an exported `HINDSIGHT_API_LLM_PROVIDER` is already in the
     * environment and needs no help from us.
     *
     * Fire-and-forget: a volatile write cannot wait on `credentials.resolve`, and the first
     * session's hooks arrive long after one resolution lands. If a hook wins the race, the daemon
     * starts exactly as it would have without this — on the profile's own configuration — and the
     * next refresh installs the choice for the spawn after it.
     */
    /**
     * The model this refresh last installed, so a later one can tell a CLEAR from a no-op.
     *
     * `installDaemonLlmEnv(undefined)` is a valid answer ("nothing resolved"), and the unpin below
     * must not fire for it — only a model that EXISTED and then went away unpins the profile.
     */
    let lastInstalledModel: { provider?: string; model?: string } | undefined;

    /**
     * Which refresh is current.
     *
     * Every refresh may await `credentials.resolve`, and settings writes can overlap: without a
     * stamp, an OLDER revision resolving LAST re-installed its model into `process.env` — the model
     * the next spawn persists — while the page and status showed the newer pick. The same guard the
     * rest of this file uses for asynchronous refreshes.
     */
    let daemonModelGeneration = 0;

    const refreshDaemonModelEnv = (): void => {
      const generation = ++daemonModelGeneration;
      void (async () => {
        try {
          const env = { ...process.env };
          await ensureDaemonProcessEnv(env);
          if (live && generation === daemonModelGeneration) ownedDaemonEnv.set(env);
        } catch {
          /* the daemon keeps whatever spawn environment it already had */
        }
        try {
          const model =
            (await modelFromChoice(readSettings(config), harnessFactsHere())) ?? (await harnessModel(harnessLookup()));
          // A newer refresh started while this one was resolving: its pick is the one in force, and
          // this write (or unpin) would re-pin the daemon to the retired model.
          if (!live || generation !== daemonModelGeneration) return;
          const previous = lastInstalledModel;
          const env = { ...process.env };
          applyDaemonLlmEnv(model, env);
          ownedDaemonEnv.set(env);
          lastInstalledModel = model ?? undefined;
          // A CLEARED pick must unpick the profile too, not only this process's environment: the
          // starter persists every HINDSIGHT_API_* into the profile's .env, and `--merge` never
          // removes — so without this the next spawn from anywhere else (a hook, a manual
          // `hindsight-embed daemon start`) re-read the retired model while the page showed the
          // new resolution. Only the four variables this plugin ever writes are taken back out;
          // the daemon itself is NOT restarted, because "no model resolved" is not a model change
          // a running service must act on.
          if (model === undefined && previous !== undefined) {
            // The profile name as the running config resolves it — the same resolution the
            // starter uses, so the unpin addresses the profile the next spawn will read.
            unpinDaemonLlmProfile(loadConfig({ harness: HARNESS, overrides: source() }).daemonProfile);
          }
        } catch {
          /* the daemon keeps whatever environment it already had; the page's setup still runs */
        }
      })();
    };
    ctx.on("dispose", () => { ++daemonModelGeneration; ownedDaemonEnv.set({}); });
    refreshDaemonModelEnv();

    /**
     * Re-entrancy latch.
     *
     * Reading the harness's facts calls `settings.describe()`, and describe() emits
     * `settings/document-updated` from inside its own construction for any entry whose revision
     * moved. Without the latch that emission would nest the publish inside itself; the host
     * announces the same document again once describe() has returned, so nothing is lost.
     */
    let publishingChoices = false;

    /**
     * Publish the models dsh offers into the settings document, so the page's choice control has
     * its list without ever reading the harness's services from a browser.
     *
     * Skipped when the list is unchanged: this fires on every volatile write and on every document
     * update, and republishing an identical string would churn the document for nothing. An empty
     * read is "the host could not read its own model configuration" rather than "there are none",
     * so it never ERASES a published list — but a real removal (a previous list, now empty) is
     * announced, or clearing dsh's models would leave the pick offering what is gone. Reporting is
     * best-effort by design: a composition whose settings service cannot take the write keeps
     * every other feature, and the page simply offers the follow-dsh default.
     */
    const publishModelChoices = (): void => {
      if (publishingChoices) return;
      publishingChoices = true;
      try {
        const serialized = JSON.stringify(harnessModelChoices(harnessFactsHere()));
        const previous = readSettings(config).modelChoices?.trim() ?? "";
        if (serialized === previous || (serialized === "[]" && previous === "")) return;
        void settleSettingsWrite(
          () => settingsService?.mutate?.(NAMESPACE, [{ op: "set", path: ["modelChoices"], value: serialized }]) ?? Promise.resolve(),
          "publish modelChoices"
        );
      } catch {
        /* the choice list is a convenience; a host that cannot produce it keeps memory working */
      } finally {
        publishingChoices = false;
      }
    };

    /**
     * Refresh the list when the HARNESS's own model configuration moves, not only when the user
     * edits this plugin.
     *
     * `loader/volatile-update` is delivered to the plugin whose own config changed, so a model
     * added, renamed or removed under Settings -> Models never reached this half: the pick kept
     * showing the list published when the plugin loaded (reported as "the model list does not
     * update"). The host announces those writes as `settings/document-updated`, and an adapter
     * appearing or disappearing as `llm/adapters-updated`; both ride the context's shared event
     * bus, so this plugin hears them too. `publishModelChoices` skips an unchanged list, so an
     * unrelated settings write costs one comparison.
     */
    for (const event of ["settings/document-updated", "llm/adapters-updated"]) {
      ctx.on(event, () => publishModelChoices());
    }

    /**
     * The setup's four steps, bound to this host.
     *
     * Read lazily rather than captured: a volatile write updates the config references in place, so
     * the model and the port must be read at the moment the run starts, not when the plugin loaded.
     */
    const setupDeps = (): SetupDeps => {
      const current = () => readSettings(config);
      const resolved = () => loadConfig({ harness: HARNESS, overrides: toRuntimeConfig(current()) });
      return {
        settings: current(),
        env: process.env,
        // The user's pick is resolved against the same facts as the default, so both come from
        // dsh's own configuration — the only place a daemon model may come from now.
        resolveChosenModel: async () => modelFromChoice(current(), harnessFactsHere()),
        publish: (status) => {
          publish?.(status);
          log.info(HARNESS, "local setup", {
            phase: status.phase,
            code: status.code,
            step: status.step,
            ...(status.detail ? { detail: status.detail } : {}),
          });
        },
        ensureUv: (configuredDir) => ensureUvOnPath({ configuredDir }),
        hasUvx,
        installUv: () => installUv(),
        resolveHarnessModel: () => harnessModel(harnessLookup()),
        daemonTarget: () => {
          const cfg = resolved();
          return { apiUrl: cfg.apiUrl, port: cfg.apiPort };
        },
        // The last status records what the RUNNING daemon was started with. When the page has
        // picked something else since, the starter must stop and start it: it only starts on a dead
        // port, so without this the new pick would never reach the daemon while the card claimed it
        // had (the exact shape of #—, reported as "the model text never updates").
        needsRestart: (model: DaemonModel) =>
          needsRestartFor(parseSetupStatus(current().setupStatus)?.service, model),
        startDaemon: (model: DaemonModel | undefined, opts?: { restart?: boolean }) => {
          // The child inherits this process's environment, and the server reads the model from it.
          const env = { ...process.env };
          applyDaemonLlmEnv(model, env);
          ownedDaemonEnv.set(env);
          startDaemonDetached(resolved(), HARNESS, undefined, opts);
        },
        healthy: (url, timeoutMs) => isServerHealthy(url, timeoutMs),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => Date.now(),
      };
    };

    /**
     * Acknowledge a setup request this process will not run, and retire a dead run's status.
     *
     * `apply` adopts a nonce that is already in the document into `lastRequest`, which deliberately
     * means it is never run on boot. But the acknowledgement contract is "clearing the request IS
     * the acknowledgement": leaving it there saved the nonce into the profile for ever, and a
     * `setupStatus` that still says `running` kept the page showing a run whose process is gone.
     * Both are reconciled here, once, when the settings service arrives -- without starting anything.
     */
    const reconcileSetupAtBoot = (service: SettingsServiceLike | undefined): void => {
      if (!service) return;
      const current = readSettings(config);
      const request = current.setupRequest?.trim() ?? "";
      // A non-empty value equal to the one we adopted is a request a previous process never
      // acknowledged; it is not ours to run (the no-replay test pins that).
      if (request !== "" && request === lastRequest) {
        void settleSettingsWrite(
          () => service.mutate?.(NAMESPACE, [{ op: "unset", path: ["setupRequest"] }]) ?? Promise.resolve(),
          "acknowledge stale setupRequest"
        );
      }
      const saved = parseSetupStatus(current.setupStatus);
      if (saved?.phase === "running") {
        // No run of ours is in flight at bind, so a saved "running" is a corpse. Replace it with a
        // terminal status the page can stop rendering as an in-progress setup.
        void settleSettingsWrite(
          () =>
            service.update?.(NAMESPACE, {
              setupStatus: serializeSetupStatus({
                at: Date.now(),
                phase: "failed",
                code: "error",
                detail: "the previous run was interrupted",
                steps: saved.steps ?? [],
              }),
            }) ?? Promise.resolve(),
          "retire interrupted setupStatus"
        );
      }
    };

    /** Accept one page request and run the setup for it. */
    const acceptRequest = (): void => {
      if (running) {
        // A click during a run is still a request, and clearing it is the acknowledgement the page
        // expects. Do not start a second setup; without the clear, the nonce was consumed as
        // "seen" and left in the profile.
        void settleSettingsWrite(
          () => settingsService?.mutate?.(NAMESPACE, [{ op: "unset", path: ["setupRequest"] }]) ?? Promise.resolve(),
          "acknowledge busy setupRequest"
        );
        return;
      }
      running = true;
      // Clearing the request IS the acknowledgement, and it keeps a nonce out of the saved profile.
      // Issued through the retrying writer: this runs inside the Host's volatile-update, whose own
      // write transaction is still in flight when this handler fires.
      const acknowledger = settleSettingsWrite(
        () => settingsService?.mutate?.(NAMESPACE, [{ op: "unset", path: ["setupRequest"] }]) ?? Promise.resolve(),
        "clear setupRequest"
      );
      // The setup's status writes queue behind the acknowledgement, so the page sees the request
      // it asked about acknowledged before the first progress line arrives.
      void acknowledger.finally(() => {
        runSetup(setupDeps()).finally(() => {
          running = false;
        });
      });
    };

    // Reconcile the document at bind. Waits for the settings service alone: acknowledging a request
    // needs no model facts, so a composition without credentials/llm still keeps the profile honest.
    ctx.inject?.(["settings"], (child) => {
      // `settingsService` is what `acceptRequest()` clears the nonce through and what `publish()`
      // writes progress to — neither needs credentials or a model. Assigning it only in the trio
      // inject left a settings-only composition (exactly the broken state this setup exists to fix)
      // consuming the request into `lastRequest` and never acknowledging it: the button looked dead
      // and the stale nonce was adopted as "already seen" by the next restart.
      settingsService = serviceOf<SettingsServiceLike>((child ?? ctx) as never, "settings");
      // Publishing needs the same service alone; without it a run in this composition would report
      // nothing at all.
      publish = (status) => {
        void settleSettingsWrite(
          () =>
            settingsService?.update?.(NAMESPACE, { setupStatus: serializeSetupStatus(status) }) ??
            Promise.resolve(),
          "publish setupStatus"
        );
      };
      reconcileSetupAtBoot(settingsService);
    });

    // The settings service is optional in the same way the tools registry is: a composition without
    // it loses the page's progress reporting, not memory. `configure({auto:false})` is this plugin's
    // side of the contract for shipping its own page — the harness then never projects a generic
    // form from the Config schema beside it.
    ctx.inject?.(["settings", "credentials", "llm"], (child) => {
      const scope = (child ?? ctx) as HostContext;
      // The one scope these three services are readable from (see `harnessScope`): everything that
      // asks dsh about its own model goes through it from here on.
      harnessScope = scope;
      settingsService = serviceOf<SettingsServiceLike>(scope as never, "settings");
      // The choice list is available the moment the services are, not only after the first save.
      publishModelChoices();
      scope.effect?.(() => {
        settingsService?.configure?.({ auto: false }, ctx.fiber);
      }, "hindsight: own settings page");
      publish = (status) => {
        // Progress writes can be issued while the Host's own transaction is still open (see
        // `settleSettingsWrite`), so they take the retrying writer rather than a plain call.
        void settleSettingsWrite(
          () =>
            settingsService?.update?.(NAMESPACE, { setupStatus: serializeSetupStatus(status) }) ??
            Promise.resolve(),
          "publish setupStatus"
        );
      };
      scope.effect?.(
        () => () => {
          publish = undefined;
        },
        "hindsight: setup reporting"
      );
    });

    /**
     * Everything the `/hindsight` report needs for one directory, resolved when it is asked.
     *
     * `resolveHostMemory` is the runtime's own resolver, so the command answers about the bank a
     * SESSION in that directory writes to — the settings page's endpoint, a `mapPathToBank` /
     * `banks.<id>` route and `optInOnly` included, and read at call time so a field saved a second
     * ago is the one in force. Building the client sends nothing.
     */
    const inspectFor = (directory: string): InspectDeps => {
      const memory = resolveHostMemory(HARNESS, directory, toRuntimeConfig(readSettings(config)));
      // The shared builder, so the command and the CLI cannot drift on what a report's deps are.
      return inspectDepsOf(memory, directory);
    };

    /** Where an asking agent works. dsh records it on the session header; a session without one is
     *  rare, and the process cwd is the honest fallback. */
    const directoryOf = (agent: unknown): string => {
      const session = (agent as { session?: { header?: { cwd?: unknown } } } | undefined)?.session;
      const cwd = session?.header?.cwd;
      return typeof cwd === "string" && cwd !== "" ? cwd : process.cwd();
    };

    // The human-facing surface: `/hindsight`. Optional in the same way the tools registry and the
    // settings service are — a composition without a command registry loses the command, not
    // memory. A plain registration is global, so this one row serves every agent preset.
    ctx.inject?.(["commands"], (child) => {
      registerHindsightCommand((child ?? ctx) as CommandScope, { directoryOf, inspectFor });
    });

    /**
     * Everything the settings page's library list needs, resolved per request.
     *
     * `process.cwd()` rather than a session's directory: the page belongs to THIS process, and the
     * bank it would write to is the one it may manage. A host launched from a GUI therefore starts
     * in whatever directory the application chose, and the card is about that directory — the README
     * says so, because the alternative (the last session's cwd) would show a list that changes
     * while the page is open.
     *
     * A switched-off context (global `disabled`, `optInOnly` outside its list, a `disabled: true`
     * path/bank section) has no current bank — `bank-policy.ts` decides that from `cfg.disabled`,
     * not from the derived id the resolver keeps — so the route still answers (the resolved config
     * carries the endpoint) but shows nothing it may not touch, and deletes nothing.
     *
     * The deps are built here, once per request, from the same resolved config the runtime uses —
     * so editing `manageBanks` and saving is what changes the page's reach, not a cache. The
     * builder itself is exported by `bank-admin.ts` so the resolver → policy seam is testable.
     */
    const libraryDeps = (): BankAdminDeps =>
      bankAdminDepsOf(resolveHostMemory(HARNESS, process.cwd(), toRuntimeConfig(readSettings(config))));

    /**
     * What the page needs to show the configuration in force, resolved per request.
     *
     * `loadConfig` is the runtime's own resolution — file, environment, and the page's saved layer
     * when it has adopted one — so the answer is what a session started now would use, not what the
     * settings document happens to store. Read at call time: a save a second ago is in force.
     */
    const configViewDeps = (): ConfigViewDeps => {
      /**
       * Resolved ONCE per request: the card and its scope must describe the SAME context, and that
       * context is this process's directory — the one the library card and every session resolve
       * (`resolveHostMemory` = loadConfig + deriveBankId + applyBankConfig). A bare `loadConfig`
       * here answered with the global file, so a `banks.<id>`/`paths` section that moves the
       * endpoint or switches memory off was invisible to the card that claims to show the
       * configuration IN FORCE.
       */
      let resolved: ReturnType<typeof resolveHostMemory> | undefined;
      const memory = (): ReturnType<typeof resolveHostMemory> =>
        (resolved ??= resolveHostMemory(HARNESS, process.cwd(), toRuntimeConfig(readSettings(config))));
      return {
        adopted: () => readSettings(config).adopted === true,
        toolPreferences: () => toRuntimeConfig(readSettings(config)).disabledTools ?? [],
        cfg: () => memory().cfg,
        scope: () => ({ bankId: memory().bankId, directory: process.cwd() }),
        targetFallback: () => {
          // The confirmation dialog's BEFORE side, resolved like the card beside it: the file's own
          // `banks.<id>` rename for the bank THIS directory derives, applied to the file's endpoint.
          // A bare `loadConfig` answered with the global file and named no bank, so the dialog
          // described a different move than the one that would happen. The raw `bankId` is kept
          // unless a section actually renames it, because "the file names no bank" is a real answer
          // the page renders.
          const base = loadConfig({ harness: HARNESS, overrides: {} });
          const derived = deriveBankIdOrSkip(base, process.cwd(), HARNESS);
          const applied = derived === null ? { cfg: base, bankId: "" } : applyBankConfig(base, derived, process.cwd());
          const renamed = derived !== null && applied.bankId !== "" && applied.bankId !== derived;
          let apiUrl = "";
          try { apiUrl = new URL(applied.cfg.apiUrl).origin; } catch { /* do not expose malformed URLs */ }
          return {
            apiUrl,
            bankId: renamed ? applied.bankId : base.bankId ?? "",
            bankIdTemplate: applied.cfg.bankIdTemplate ?? "",
            dynamicBankId: applied.cfg.dynamicBankId,
          };
        },
        pageFields: (resolvedCfg) => pageFieldsOf(toRuntimeConfig(readSettings(config)))
          .filter((key) => key !== "apiUrl" || resolvedCfg.serverMode !== "daemon"),
      };
    };

    // WHERE THE PAGE ASKS ABOUT ITS LIBRARIES. The settings document carries CONFIGURATION and this
    // is not configuration: a refresh would have to write a bank list into the profile's own config
    // file, and a delete has no honest spelling as a settings write. So this half registers one
    // exact Fetch route on the Host's connection service — the route registry the web transport
    // always provides — and the browser half calls it with a document-relative `fetch`, under the
    // same origin and the same session cookie the page itself was served with.
    //
    // Optional, like `settings` and `commands`: a composition without a web transport (a headless
    // run, the CLI) simply has no route, and the page renders its "unavailable" state instead of
    // waiting forever for an answer that cannot come.
    ctx.inject?.(["connection"], (child) => {
      const scope = (child ?? ctx) as ConnectionScope;
      const register = scope.connection?.fetch?.register;
      if (typeof register !== "function") {
        log.debug(HARNESS, "no connection route registry in this composition; the library list is off");
        return;
      }
      scope.effect?.(
        () => {
          // The registry wraps the registration in an effect on the READING context — the same
          // child fiber this run is on — so disposal is already owned. Nothing is returned here
          // because `register`'s own return value is the registry's business, not this plugin's.
          register({
            path: LIBRARY_ROUTE,
            // One path, two meanings: GET lists, POST removes. Both are answered as JSON with a 200
            // for a failure the page should SHOW (an unreachable server) — see bank-admin.ts.
            methods: ["GET", "POST"],
            requestBody: "buffered",
            fetch: (request) => handleLibraryRequest(request, libraryDeps()),
          });
          // One line next to the bind line, for the reason that line exists: "did the page's list
          // get a route at all" is otherwise only answerable from inside a session. Written after
          // the registration, so the line means the route IS there rather than that it was asked
          // for — a registry that refuses the path leaves no such line.
          log.info(HARNESS, "hindsight library route registered", { path: LIBRARY_ROUTE });
          // The page's read of the EFFECTIVE configuration (see config-contract.ts): a GET that
          // serializes what a session would use, so an unsaved page shows the shared config file's
          // server and bank instead of the schema's local-daemon defaults. Read-only by design —
          // opening a settings page must not write a profile.
          register({
            path: CONFIG_ROUTE,
            methods: ["GET"],
            requestBody: "buffered",
            fetch: async (request) => handleConfigRequest(request, configViewDeps()),
          });
          log.info(HARNESS, "hindsight config route registered", { path: CONFIG_ROUTE });
        },
        "hindsight: library route"
      );
    });

    // A volatile-only write updates the config references in place, so reading through this same
    // thunk now answers with the saved values; installing it again is what drops the cached
    // workspaces that were built against the old ones. The same event carries the page's one-click
    // setup request, which is a field write like any other.
    ctx.on("loader/volatile-update", () => {
      if (!live) return;
      refreshRuntimeConfigSource(source);
      void suspendContextual().catch(() => log.error(HARNESS, "contextual configuration lifecycle failed"));
      publishHostOverrides();
      publishModelChoices();
      refreshDaemonModelEnv();
      const request = pendingSetupRequest(lastRequest, readSettings(config));
      if (request !== undefined) {
        lastRequest = request;
        acceptRequest();
      }
    });
    const settings = readSettings(config);
    // Daemon mode spawns `uvx` by name, so it resolves through PATH — and a GUI-launched app never
    // reads the shell's PATH, which is exactly where uv's installer lands. Done before the runtime
    // binds, because its first daemon preflight reads PATH too.
    const uv = ensureUvOnPath({ configuredDir: settings.uvDir });
    // The local server extracts with a model of its own — always one of dsh's configured models,
    // resolved through the harness facts; there is no hand-typed route into the daemon anymore.
    const daemonModelCount = harnessModelChoices(harnessFactsHere()).length;
    type Services = Parameters<typeof contextualCompositionFromServices>[0] & {
      storageDomain: ContextualDomainFacility;
      tools: { get(name: string, agent: unknown, toolSet?: unknown): { presentCall?(args: unknown): { card?: string; title?: string; description?: string } | undefined } | undefined };
    };
    let services: Services | undefined;
    let storage: ContextualStorage | undefined;
    let shuttingDown = false;
    let serviceLifecycle: Promise<void> = Promise.resolve();
    const adapters = new Map<string, { adapter: ContextualDsh; tail: Promise<void>; session: Parameters<ContextualDsh["close"]>[0] }>();
    // A session-content route must not inherit the config route's unscoped assumption.
    // Re-admit against the standard connection fence and allow only the owner principal;
    // unknown/future scoped principals fail closed rather than leaking arbitrary sessions.
    // admit reads the separately provided authentication sub-service through Cordis's caller
    // scope: declaring only connection makes that nested read throw before credentials run.
    ctx.inject?.(["connection", "connection.authentication"], child => {
      const scope = (child ?? ctx) as ConnectionScope;
      const connection = scope.connection;
      if (!connection?.fetch?.register) return;
      // At most one safe warning per failure stage per mounted observer, not every poll.
      const diagnosedStages = new Set<string>();
      scope.effect?.(() => {
        connection.fetch!.register({
          path: CONTEXT_WINDOW_ROUTE, methods: ["GET"], requestBody: "buffered",
          fetch: request => handleContextWindowRequest(request, {
            authorize: request => {
              const admission = connection.admit?.({ headers: request.headers, signal: request.signal, method: request.method, url: request.url });
              return !!admission && "peer" in admission && admission.peer.principal.kind === "owner";
            },
            available: () => !shuttingDown && !!services && !!storage,
            snapshot: id => adapters.get(id)?.adapter.inspect(id) ?? Promise.resolve(undefined),
            diagnose: stage => {
              if (diagnosedStages.has(stage)) return;
              diagnosedStages.add(stage);
              log.warn(HARNESS, "live context observer failed", { stage });
            },
          }),
        });
      }, "hindsight: live context observer");
    });
    // Manual calls use the live Agent's native maintenance lane and full tool pipeline.
    // No agent is opened/resumed here; scoped/anonymous admissions cannot run tools.
    ctx.inject?.(["connection", "connection.authentication", "agents", "tools"], child => {
      const scope = (child ?? ctx) as ConnectionScope & ManualRunServices;
      const connection = scope.connection;
      if (!connection?.fetch?.register) return;
      scope.effect?.(() => {
        connection.fetch!.register({
          path: MANUAL_TOOL_RUN_ROUTE, methods: ["GET", "POST"], requestBody: "streaming",
          fetch: request => handleManualToolRunRequest(request, {
            agents: scope.agents, tools: scope.tools,
            authorize: request => {
              const admission = connection.admit?.({ headers: request.headers, signal: request.signal, method: request.method, url: request.url });
              return !!admission && "peer" in admission && admission.peer.principal.kind === "owner";
            },
            disabledTools: () => toRuntimeConfig(readSettings(config)).disabledTools ?? [],
          }),
        });
      }, "hindsight: manual tool run");
    });
    const suspendContextual = async () => {
      // Enqueue every suspend synchronously so teardown sees the work on each owner.tail, then
      // settle all owners: one rejected suspend must not skip healthy neighbours or the rest of
      // the sweep. Errors surface together after every adapter was processed.
      const results = await Promise.allSettled([...adapters.values()].map(async owner => {
        const step = owner.tail.catch(() => {}).then(() => owner.adapter.suspend(true));
        owner.tail = step;
        await step;
      }));
      const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, "Contextual suspension failed");
    };

    const closeAdapters = async () => {
      const results = await Promise.allSettled([...adapters.entries()].map(async ([id, owner]) => {
        const errors: unknown[] = [];
        try { await owner.tail; } catch (error) { errors.push(error); }
        try { await owner.adapter.closeAll(); adapters.delete(id); } catch (error) { errors.push(error); }
        if (errors.length) throw new AggregateError(errors, "Contextual adapter disposal failed");
      }));
      const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, "Contextual service disposal failed");
    };
    const drainServiceLifecycle = async () => {
      const previous = await Promise.allSettled([serviceLifecycle]);
      const cleanup = await Promise.allSettled([closeAdapters()]);
      const errors = [...previous, ...cleanup].flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, "Contextual lifecycle disposal failed");
    };
    ctx.inject?.(["sessions", "sessionPersistence", "storageDomain", "tools"], child => {
      services = child as Services;
      storage = new ContextualStorage(services.storageDomain, 64 * 1024 * 1024);
      (child as { effect?(callback: () => () => Promise<void>): void }).effect?.(() => () => {
        services = undefined;
        storage = undefined;
        serviceLifecycle = drainServiceLifecycle();
        void serviceLifecycle.catch(() => log.error(HARNESS, "contextual service disposal failed"));
        // Cordis must await release before mounting the next plugin generation.
        return serviceLifecycle;
      });
    });
    const production = {
      async resolve(agent: Parameters<NonNullable<Extract<Parameters<typeof applyHindsight>[1], { resolve: unknown }>>["resolve"]>[0], core: Parameters<NonNullable<Extract<Parameters<typeof applyHindsight>[1], { resolve: unknown }>>["resolve"]>[1]) {
        await serviceLifecycle;
        if (shuttingDown || !services || !storage) throw new Error("Contextual services unavailable");
        const policy = core.contextualPolicy;
        if (!policy.enabled) throw new Error("Contextual recall disabled");
        const id = agent.session.header.id;
        let owner = adapters.get(id);
        if (owner && owner.session !== agent.session) { await owner.adapter.close(owner.session); adapters.delete(id); owner = undefined; }
        if (!owner) {
          owner = { session: agent.session, adapter: new ContextualDsh({ storage, composition: contextualCompositionFromServices(services),
            config: policy.config, transport: policy.transport, sessionBytes: 8 * 1024 * 1024, maxCaptureBytes: 65536 }), tail: Promise.resolve() };
          adapters.set(id, owner);
        }
        // Recover the serializer from a previous rejection (its caller already received that
        // error), while this caller still receives its own configure/suspend failure.
        const step = owner.tail.catch(() => {}).then(async () => { await owner!.adapter.configure(policy.config, policy.transport); await owner!.adapter.suspend(false); });
        owner.tail = step;
        await step;
        const owned = owner;
        return { settle: () => owned.adapter.settle(), suspend: (value: boolean) => owned.adapter.suspend(value), adapter: {
          preStep: owned.adapter.preStep.bind(owned.adapter), committed: owned.adapter.committed.bind(owned.adapter),
          tool: owned.adapter.tool.bind(owned.adapter),
          beforeModel: async (sessionId: string) => { if (!services) throw new Error("Contextual services unavailable"); await owned.adapter.beforeModel(sessionId); },
          close: async (session: Parameters<ContextualDsh["close"]>[0]) => { await owned.adapter.close(session); if (adapters.get(id) === owned) adapters.delete(id); },
        }, summary(exec: Parameters<DshContextualMode["summary"]>[0]) {
          if (/hindsight|recall|reflect|retain/.test(exec.name)) return undefined;
          try { const view = services?.tools.get(exec.name, exec.agent, exec.toolSet)?.presentCall?.(exec.arguments);
            return contextualToolSummary(exec.name, exec.arguments, view); } catch { return undefined; }
        } };
      },
      async close() { shuttingDown = true; await drainServiceLifecycle(); },
    };
    applyHindsight(ctx as never, contextual ? { adapter: new ContextualDsh(contextual.options), summary: contextual.summary } : production);
    // One line per process, in the plugin log every other Hindsight harness writes. It is the only
    // way to answer "is memory actually on, and where is it pointed" without a session in flight,
    // and it deliberately omits the token.
    // The RESOLVED configuration — the same answer `doctor` and the effective card give — not the
    // settings document, whose unsaved fields are schema defaults (daemon, no URL). Printing those
    // made a profile configured in the shared file report "daemon" while memory talked to a
    // self-hosted server.
    //
    // `resolveHostMemory`, NOT a bare `loadConfig`: the resolver is `loadConfig` + `deriveBankId` +
    // `applyBankConfig` (see the config route's own note below), so a `banks.<id>` or `paths` section
    // that renames the bank, moves the endpoint or switches memory off for THIS directory would be
    // invisible to a bare read — and the line would restate the contradiction it exists to remove.
    // `src/bind-line-scope.test.ts` drives this, and fails on a bare read.
    const bound = resolveHostMemory(HARNESS, process.cwd(), toRuntimeConfig(settings));
    const boundCfg = bound.cfg;
    log.info("dsh", "memory plugin bound", {
      mode: boundCfg.serverMode,
      enabled: boundCfg.disabled !== true,
      apiUrl: boundCfg.apiUrl?.trim() || undefined,
      uv: uv.added ? `found in ${uv.added}` : uv.alreadyOnPath ? "on PATH" : undefined,
      daemonModels: daemonModelCount || undefined,
    });
  } catch (error) {
    cleanup();
    // Fail open, and loudly. A third-party plugin that throws here fails its Loader entry, and on
    // this host that is enough to stop the application from opening at all — a memory feature must
    // never be able to do that. The session simply runs without memory, and the reason is on the
    // plugin log.
    //
    // BOTH sinks, deliberately. `ctx.logger` is the host's console, which on this host goes to the
    // Electron process and is kept in no file — a bind that failed this way was invisible for hours
    // (2026-10-14), while `plugin.log` showed nothing at all because the bind line never ran. The
    // plugin's own log is the one a user can still read afterwards.
    //
    // The logger call is NOT detached: on the Cordis context proxy every property read goes through
    // a getter, so pulling `ctx.logger.error` out as a value loses its receiver and the call
    // throws "this is not a function" — hiding the very reason it wanted to report.
    const line = `hindsight: memory disabled — the plugin failed to bind: ${error instanceof Error ? error.message : String(error)}`;
    log.error(HARNESS, line);
    if (ctx.logger && typeof ctx.logger.error === "function") ctx.logger.error(line);
    else console.error(line);
  }
}

/**
 * The default export, which is what the Loader actually mounts.
 *
 * `unwrapExports` prefers `exports.default` over the module namespace, and it is from THAT object
 * that Cordis reads `Config` (to validate the entry's configuration and to project the settings
 * form). A default without `Config` therefore produces an entry that loads, binds, and reports no
 * schema at all — no settings namespace, no page, and no error anywhere.
 */
export default { name, inject, apply, Config };
