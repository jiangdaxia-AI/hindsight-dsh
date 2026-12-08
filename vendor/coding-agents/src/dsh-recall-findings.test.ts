/**
 * The review's runtime/scheduling findings, through the real classes and the real dsh hooks.
 *
 * F4: one PHYSICAL background flight per session. Aborting a controller does not settle its
 *     transport, so the old code could run two requests for one session (a new B over a cancelled
 *     B, or a new B over a cancelled C) while claiming "one flight per session".
 * F5: a ready C must not destroy an A that was already in hand — including a late synthesis A that
 *     AutoInject has marked delivered and will never hand over again. And A must be deduped against
 *     what B/C already delivered in the same turn (steering).
 * F8: the host's step signal and a `turn/end` event must cancel B, not merely leave it unwatched.
 * F9: the REAL cold-bank deferral (AutoInject → buildStepOutput → RuntimeCore.stepContext) must be
 *     reported to the adapter, so the B it already fired can be cancelled.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { backgroundStatusTool, createDshHooks, type Workspace } from "./dsh";
import { AutoInject } from "./core/auto-inject";
import { AssistantRecall } from "./core/assistant-recall";
import { BackgroundRecall } from "./core/background-recall";
import { resolveConfig, type RawConfig } from "./core/config";
import { RuntimeCore } from "./core/runtime";
import { sessionCacheFile, writeSessionCache } from "./core/session-cache";
import type { HindsightClient } from "./core/hindsight";

let dir = "";
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "dsh-findings-"));
  for (const key of ["HINDSIGHT_DIAG_FILE", "HINDSIGHT_LOG_FILE", "HINDSIGHT_LOG_LEVEL", "HINDSIGHT_DISABLE_HOOKS"]) {
    savedEnv[key] = process.env[key];
  }
  process.env.HINDSIGHT_DIAG_FILE = join(dir, "diag.jsonl");
  process.env.HINDSIGHT_LOG_FILE = join(dir, "plugin.log");
  process.env.HINDSIGHT_LOG_LEVEL = "error";
  delete process.env.HINDSIGHT_DISABLE_HOOKS;
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

/**
 * Every adapter harness made by a test. The B/C schedulers are process-wide singletons (their
 * transport bound is), so a test that leaves an unresolved stub flight would eat a pool slot for
 * the next one. Each test's harness is disposed and its flights settled here.
 */
const liveHarnesses: Array<{
  disposed(): void;
  flights: Flight[];
}> = [];

afterEach(async () => {
  for (const harness of liveHarnesses.splice(0)) {
    for (const flight of harness.flights) flight.resolve([]);
    await settle();
    harness.disposed();
    await settle();
  }
});

// ── F4 at the class boundary ────────────────────────────────────────────────────

interface Flight {
  query: string;
  signal: AbortSignal;
  resolve(texts: string[]): void;
  reject(error: unknown): void;
}

function startOf(
  flights: Flight[],
  sessionId: string,
  turn: number,
  step: number,
  query: string,
  signal?: AbortSignal
) {
  return {
    sessionId,
    turn,
    step,
    query,
    ...(signal ? { signal } : {}),
    execute: (q: string, flightSignal: AbortSignal) =>
      new Promise<string[]>((resolve, reject) => flights.push({ query: q, signal: flightSignal, resolve, reject })),
  };
}

describe("F4: one physical background flight per session", () => {
  it("does not open a second transport over an unsettled superseded one", async () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall();
    recall.start(startOf(flights, "s1", 1, 1, "first"));
    expect(recall.inFlight).toBe(1);
    // The same turn's prompt changes (steering): the old answer is dead, but its socket is not.
    recall.start(startOf(flights, "s1", 1, 2, "steered"));
    expect(recall.inFlight).toBe(1);
    expect(flights).toHaveLength(1);
    expect(flights[0]!.signal.aborted).toBe(true);
    // The slot frees only when the aborted transport actually settles; then the latest request runs.
    flights[0]!.resolve(["stale"]);
    await settle();
    expect(flights).toHaveLength(2);
    expect(flights[1]!.query).toBe("steered");
    expect(recall.inFlight).toBe(1);
    flights[1]!.resolve(["fresh"]);
    await settle();
    expect(recall.inFlight).toBe(0);
    expect(recall.status("s1")?.state).toBe("ready");
  });

  it("reports the session busy while a queued replacement waits", async () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall();
    recall.start(startOf(flights, "s2", 1, 1, "first"));
    recall.start(startOf(flights, "s2", 1, 2, "second"));
    // C must treat both "in flight" and "a replacement queued behind it" as the session's flight.
    expect(recall.pending("s2")).toBe(true);
    flights[0]!.resolve([]);
    await settle();
    expect(recall.pending("s2")).toBe(true);
    flights[1]!.resolve([]);
    await settle();
    expect(recall.pending("s2")).toBe(false);
  });

  it("drops a queued request when its own turn ends", async () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall();
    recall.start(startOf(flights, "s3", 1, 1, "first"));
    recall.start(startOf(flights, "s3", 2, 1, "next turn"));
    recall.endTurn("s3", 2);
    flights[0]!.resolve([]);
    await settle();
    expect(flights).toHaveLength(1);
  });

  it("does not start C while B still holds the physical slot", () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall();
    const assistant = new AssistantRecall(() => recall.inFlight);
    recall.start(startOf(flights, "s4", 1, 1, "prompt"));
    // A superseded B is `skipped`, not `pending` — yet it still occupies the transport.
    recall.skip("s4", 1, "superseded");
    assistant.offer(
      {},
      1,
      1,
      "tool text",
      (q, signal) => new Promise<string[]>((resolve, reject) => flights.push({ query: q, signal, resolve, reject })),
      () => true,
      () => recall.pending("s4")
    );
    expect(flights).toHaveLength(1);
  });
});

// ── The dsh adapter harness ─────────────────────────────────────────────────────

type Msg = {
  role: "user";
  content: { type: string; text?: string }[];
  source: { kind: string; form?: string };
  id?: string;
};

const userTurn = (text: string): Msg => ({
  role: "user",
  content: [{ type: "text", text }],
  source: { kind: "user" },
});

const injected = (messages: Msg[]): Msg[] =>
  messages.filter((message) => message.source.kind === "plugin:hindsight" && message.source.form === "recall");

let seq = 0;

function harness(opts: {
  assistant?: boolean;
  /** Channel B on (default). R1's C-only case turns it off. */
  background?: boolean;
  /** Channel keys present (true by default); false is the legacy 0.3.1 topology. */
  channelMode?: boolean;
  aStep?: (prompt: string | undefined, step: number) => {
    context?: string;
    /** The memory fragment alone, as the real `stepContext` reports it beside a joined `context`. */
    recall?: string;
    facts?: string[];
    deferred?: boolean;
  };
} = {}) {
  seq += 1;
  const sessionId = `dsh-findings-${seq}`;
  const flights: Flight[] = [];
  const calls: Array<{ prompt?: string; withoutMemory: boolean }> = [];
  const stepGate: Array<() => void> = [];
  const core = {
    recallChannelMode: opts.channelMode !== false,
    backgroundRecallEnabled: opts.background !== false,
    assistantRecallEnabled: opts.assistant !== false,
    autoInjectEveryTurn: false,
    autoInjectMode: "recall",
    recallChannels: {
      configured: true,
      allOff: false,
      sync: { depth: "high", maxTokens: 4096, explicit: true, depthExplicit: true, capExplicit: true },
      backgroundPrompt: { depth: "mid", maxTokens: 1024, explicit: true, depthExplicit: true, capExplicit: true },
      backgroundAssistant: { depth: "low", explicit: true, depthExplicit: true, capExplicit: false },
    },
    backgroundResolved: () => false,
    async seedIfCold() {},
    async onSessionIdle() {},
    async stepContext(_sessionId: string, prompt?: string, extra: { withoutMemory?: boolean } = {}) {
      calls.push({ prompt, withoutMemory: extra.withoutMemory === true });
      await new Promise<void>((resolve) => stepGate.push(resolve));
      return opts.aStep ? opts.aStep(prompt, stepGate.length) : {};
    },
    recallBackground(query: string, signal: AbortSignal) {
      return new Promise<string[]>((resolve, reject) => flights.push({ query, signal, resolve, reject }));
    },
    recallBackgroundAssistant(query: string, signal: AbortSignal) {
      return new Promise<string[]>((resolve, reject) => flights.push({ query, signal, resolve, reject }));
    },
    noteBackgroundInjected() {},
  } as unknown as Workspace["core"];
  const workspace = {
    core,
    root: dir,
    rehydrate: { mode: "off", maxChars: 0, sessionMaxChars: 0, maxHandles: 0 },
    codeFacts: { enabled: false, maxChars: 0 },
    stampFor: () => ({ tags: [], metadata: {} }),
  } as unknown as Workspace;
  const agent = { session: { header: { id: sessionId, cwd: dir } } };
  const hooks = createDshHooks(() => workspace);
  type Decision = { kind: "enter"; messages: Msg[] };
  const beginStep = (
    messages: Msg[],
    coords?: { turn: number; step: number },
    signal = new AbortController().signal,
    target = agent
  ) => {
    let resolve!: (decision: Decision) => void;
    const promise = new Promise<Decision>((res) => (resolve = res));
    void hooks
      .preStep({ agent: target, signal, ...coords }, async () => ({ kind: "enter" as const, messages }))
      .then((decision) => resolve(decision as Decision));
    return { promise, open: () => stepGate.shift()?.() };
  };
  const preStep = async (
    messages: Msg[],
    coords?: { turn: number; step: number },
    signal = new AbortController().signal,
    target = agent
  ): Promise<Decision> => {
    const step = beginStep(messages, coords, signal, target);
    await settle();
    step.open();
    return step.promise;
  };
  const assistantMessage = (turn: number, step: number, eventSeq: number, text: string) => ({
    type: "assistant/message",
    seq: eventSeq,
    data: {
      turn,
      step,
      message: { role: "assistant", content: [{ type: "text", text }, { type: "tool-call" }] },
      stream: [{ type: "chunk", chunk: { type: "finish", reason: { kind: "tool-calls" } } }],
    },
  });
  const emitOn = (
    target: { session: { header: { id: string; cwd: string } } },
    turn: number,
    step: number,
    eventSeq: number,
    text: string
  ) => hooks.onSessionEvent(target.session, assistantMessage(turn, step, eventSeq, text));
  const emit = (turn: number, step: number, eventSeq: number, text: string) =>
    emitOn(agent, turn, step, eventSeq, text);
  const status = () => backgroundStatusTool().run({}, workspace, sessionId);
  liveHarnesses.push({ disposed: () => hooks.disposed({ agent }), flights });
  return {
    hooks,
    preStep,
    beginStep,
    emit,
    emitOn,
    preStepOn: (
      target: { session: { header: { id: string; cwd: string } } },
      messages: Msg[],
      coords?: { turn: number; step: number },
      signal?: AbortSignal
    ) => preStep(messages, coords, signal, target),
    newAgent: (id = sessionId) => ({ session: { header: { id, cwd: dir } } }),
    status,
    agent,
    sessionId,
    flights,
    calls,
  };
}

describe("F4 through the real hooks: a cancelled C still owns the slot", () => {
  it("waits for the old turn's C to settle before starting the new turn's B", async () => {
    const h = harness();
    await h.preStep([userTurn("first turn")], { turn: 1, step: 1 });
    // B settles, so C's candidate can run.
    h.flights[0]!.resolve(["prompt fact"]);
    await settle();
    h.emit(1, 1, 1, "tool intent");
    await settle();
    expect(h.flights.map((flight) => flight.query)).toEqual(["first turn", "tool intent"]);
    const oldC = h.flights[1]!;
    // A new turn: C is aborted, but its transport ignores the abort.
    const next = h.beginStep([userTurn("second turn")], { turn: 2, step: 1 });
    await settle();
    expect(oldC.signal.aborted).toBe(true);
    expect(h.flights).toHaveLength(2); // no second physical flight yet
    oldC.resolve(["late c"]);
    await settle();
    next.open();
    await next.promise;
    expect(h.flights.map((flight) => flight.query)).toEqual(["first turn", "tool intent", "second turn"]);
    h.hooks.disposed({ agent: h.agent });
  });
});

describe("F8: host signal and turn/end cancel B", () => {
  it("cancels the in-flight B when the host's step signal aborts", async () => {
    const h = harness();
    const abort = new AbortController();
    const step = h.beginStep([userTurn("prompt")], { turn: 1, step: 1 }, abort.signal);
    await settle();
    expect(h.flights).toHaveLength(1);
    abort.abort();
    await settle();
    expect(h.flights[0]!.signal.aborted).toBe(true);
    step.open();
    await step.promise;
    await expect(h.status()).resolves.toContain("cancelled");
    h.hooks.disposed({ agent: h.agent });
  });

  it("cancels B on a turn/end event even though no turn-stopping hook runs", async () => {
    const h = harness();
    await h.preStep([userTurn("prompt")], { turn: 3, step: 1 });
    expect(h.flights).toHaveLength(1);
    h.hooks.onSessionEvent(h.agent.session, { type: "turn/end", seq: 9, data: { turn: 3 } });
    await settle();
    expect(h.flights[0]!.signal.aborted).toBe(true);
    await expect(h.status()).resolves.toContain("cancelled");
    h.hooks.disposed({ agent: h.agent });
  });
});

describe("F5: a ready C does not destroy A", () => {
  it("delivers A and C together when A is a late synthesis and C is ready", async () => {
    const h = harness({
      aStep: (prompt) => (prompt === undefined ? { context: "A late synthesis", facts: ["A fact"] } : {}),
    });
    await h.preStep([userTurn("prompt")], { turn: 1, step: 1 });
    // B settles with something the ledger has not seen, so C can start and become ready.
    h.flights[0]!.resolve(["B fact"]);
    await settle();
    h.emit(1, 1, 1, "tool intent");
    await settle();
    h.flights[1]!.resolve(["C fact"]);
    await settle();
    const later = await h.preStep([], { turn: 1, step: 2 });
    const text = injected(later.messages).map((message) => message.content[0]?.text ?? "").join("\n");
    expect(text).toContain("A late synthesis");
    expect(text).toContain("C fact");
    h.hooks.disposed({ agent: h.agent });
  });

  it("does not re-inject A's facts when a same-turn steering step asks again", async () => {
    const h = harness({ aStep: (prompt) => (prompt === undefined ? {} : { context: "sync block", facts: ["same fact"] }) });
    const first = await h.preStep([userTurn("first")], { turn: 1, step: 1 });
    expect(injected(first.messages)).toHaveLength(1);
    // Steering inside the SAME turn: A answers with the same fact it already delivered.
    const steered = await h.preStep([userTurn("steered")], { turn: 1, step: 2 });
    expect(injected(steered.messages)).toHaveLength(0);
    h.hooks.disposed({ agent: h.agent });
  });
});

describe("F9: the real cold-bank deferral reaches the adapter", () => {
  it("AutoInject reports a consumed deferral instead of only logging it", async () => {
    const sessionId = `f9-auto-${Date.now()}`;
    const cacheFile = sessionCacheFile("dsh", sessionId);
    writeSessionCache(cacheFile, { deferInitialReflect: true });
    const inject = new AutoInject({ patienceMs: 50 });
    const delivery = await inject.forStep(
      {
        harness: "dsh",
        sessionId,
        cfg: resolveConfig({ autoInject: "recall", syncRecallDepth: "high" }),
        client: {
          async reflect() {
            throw new Error("must not run on a deferral");
          },
          async searchKnowledgePages() {
            return [];
          },
          async recallObservations() {
            throw new Error("must not run on a deferral");
          },
        },
        cacheFile,
      },
      "hello"
    );
    expect(delivery.deferred).toBe(true);
    rmSync(cacheFile, { force: true });
  });

  it("RuntimeCore.stepContext reports it with A enabled (no withoutMemory)", async () => {
    const sessionId = `f9-runtime-${Date.now()}`;
    const cacheFile = sessionCacheFile("dsh", sessionId);
    writeSessionCache(cacheFile, { deferInitialReflect: true });
    const calls: string[] = [];
    const client = {
      recallObservations: async () => {
        calls.push("recallObservations");
        return ["a fact"];
      },
      listPages: async () => [],
      reflect: async () => "",
      searchKnowledgePages: async () => [],
    } as unknown as HindsightClient;
    const cfg = resolveConfig({ autoInject: "recall", syncRecallDepth: "high" });
    const core = new RuntimeCore(client, "test", cfg, "dsh", dir);
    const out = await core.stepContext(sessionId, "hello");
    expect(out.deferred).toBe(true);
    expect(calls).toEqual([]);
    rmSync(cacheFile, { force: true });
  });
});

describe("F8: a step that is already cancelled opens no transport", () => {
  it("records `cancelled` without calling execute", () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall();
    const abort = new AbortController();
    abort.abort();
    recall.start(startOf(flights, "s5", 1, 1, "never", abort.signal));
    expect(flights).toHaveLength(0);
    expect(recall.inFlight).toBe(0);
    expect(recall.status("s5")?.state).toBe("cancelled");
    expect(recall.status("s5")?.reason).toBe("aborted");
  });
});

/**
 * N3: `dispose` must not forget a transport that has not SETTLED.
 *
 * The old marker lived on the session's status entry and `dispose` deleted that entry while the
 * request was still landing, so the host could close and reopen the same persistent session id and
 * open a SECOND transport over the first one. An abort is a request; only the promise settling is
 * the fact. (Channel C already keeps this: `stop` drops its entry but `busyFor` reads the live
 * transport set — the boundary below pins that equivalence.)
 */
describe("N3: dispose keeps the physical slot until the transport settles", () => {
  it("does not open a second transport when the same id is reopened before settlement", async () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall();
    recall.start(startOf(flights, "reused", 1, 1, "old"));
    expect(recall.inFlight).toBe(1);
    recall.dispose("reused");
    // The socket ignores the abort, so the session is still physically busy even though the status
    // record is gone.
    expect(recall.pending("reused")).toBe(true);
    recall.start(startOf(flights, "reused", 1, 1, "new"));
    expect(flights).toHaveLength(1);
    expect(recall.inFlight).toBe(1);
    expect(flights[0]!.signal.aborted).toBe(true);
    // Settlement — not the abort — frees the slot; the reopened session's request then runs.
    flights[0]!.resolve(["old"]);
    await settle();
    expect(flights).toHaveLength(2);
    expect(flights[1]!.query).toBe("new");
    flights[1]!.resolve(["fresh"]);
    await settle();
    expect(recall.inFlight).toBe(0);
    expect(recall.status("reused")?.state).toBe("ready");
  });

  it("keeps channel C's equivalent boundary: stop() does not free a live transport", async () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall();
    const assistant = new AssistantRecall(() => recall.inFlight);
    const session = {};
    assistant.offer(
      session,
      1,
      1,
      "tool text",
      (q, signal) => new Promise<string[]>((resolve, reject) => flights.push({ query: q, signal, resolve, reject })),
      () => true,
      undefined,
      "c-id"
    );
    assistant.stop(session);
    expect(assistant.busyFor("c-id")).toBe(true);
    flights[0]!.resolve([]);
    await settle();
    expect(assistant.busyFor("c-id")).toBe(false);
  });
});

/**
 * N4: a request that arrives when the host pool is ALREADY at its bound is skipped.
 *
 * The same-session coalescing check used to run first, so a second request for a session whose own
 * transport was mid-flight was queued and started automatically when that transport settled — a
 * transport the host had already refused, created for a turn whose answer nobody was waiting for.
 * The documented contract (README/PR: "at the bound … skipped, never queued") holds for every
 * requester, including one whose own session is busy.
 */
describe("N4: at the bound, a request is skipped rather than queued", () => {
  it("never starts a same-session request the saturated pool had no room for", async () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall({ maxActive: 1 });
    recall.start(startOf(flights, "s7", 1, 1, "first"));
    recall.start(startOf(flights, "s7", 1, 2, "second-at-limit"));
    expect(flights).toHaveLength(1);
    expect(recall.status("s7")?.reason).toBe("saturated");
    flights[0]!.resolve(["first"]);
    await settle();
    // Nothing was queued behind the live transport: the bound at request time is final.
    expect(flights).toHaveLength(1);
    expect(recall.inFlight).toBe(0);
  });

  it("still skips a different session at the bound", async () => {
    const flights: Flight[] = [];
    const recall = new BackgroundRecall({ maxActive: 1 });
    recall.start(startOf(flights, "s8", 1, 1, "first"));
    recall.start(startOf(flights, "s9", 1, 1, "other"));
    expect(recall.status("s9")?.state).toBe("skipped");
    expect(recall.status("s9")?.reason).toBe("saturated");
    flights[0]!.resolve([]);
    await settle();
    expect(flights).toHaveLength(1);
  });
});

/**
 * N5: A's facts are deduplicated like B's and C's — not only when the WHOLE answer repeats.
 *
 * The old code kept the whole rendered context as soon as one fact was fresh, so a steering step
 * that repeated the first step's fact beside a new one re-sent the repeat; and an all-duplicate
 * answer set the injection to `undefined`, taking the knowledge-page preamble the runtime had joined
 * to it. The ledger was also written before the block was delivered, so a fact that was filtered out
 * of a dropped block counted as read.
 */
describe("N5: A is filtered fact by fact, and the block is only marked when delivered", () => {
  const lead = "RECALL LEAD";
  const fragment = (facts: string[]) => `${lead}\n${facts.map((fact) => `- ${fact}`).join("\n")}`;

  it("drops only the repeated fact line from a partially duplicate A", async () => {
    const h = harness({
      aStep: (prompt) =>
        prompt === undefined
          ? {}
          : prompt === "first"
            ? { context: fragment(["same"]), recall: fragment(["same"]), facts: ["same"] }
            : { context: fragment(["same", "new"]), recall: fragment(["same", "new"]), facts: ["same", "new"] },
    });
    const first = await h.preStep([userTurn("first")], { turn: 1, step: 1 });
    expect(injected(first.messages)).toHaveLength(1);
    const steered = await h.preStep([userTurn("steered")], { turn: 1, step: 2 });
    const messages = injected(steered.messages);
    expect(messages).toHaveLength(1);
    const text = messages[0]!.content[0]?.text ?? "";
    expect(text).toContain("- new");
    expect(text).not.toContain("- same");
    // The lead line survives, so the model still knows what the list is.
    expect(text).toContain(lead);
    h.hooks.disposed({ agent: h.agent });
  });

  it("keeps the knowledge preamble when every A fact is a duplicate", async () => {
    const preamble = "KNOWLEDGE PREAMBLE";
    const h = harness({
      aStep: (prompt) =>
        prompt === undefined
          ? {}
          : {
              context: `${preamble}\n\n${fragment(["same"])}`,
              recall: fragment(["same"]),
              facts: ["same"],
            },
    });
    await h.preStep([userTurn("first")], { turn: 1, step: 1 });
    const steered = await h.preStep([userTurn("steered")], { turn: 1, step: 2 });
    const messages = injected(steered.messages);
    expect(messages).toHaveLength(1);
    const text = messages[0]!.content[0]?.text ?? "";
    expect(text).toContain(preamble);
    expect(text).not.toContain("- same");
    h.hooks.disposed({ agent: h.agent });
  });

  it("reports the memory fragment separately from the roster in the joined context", async () => {
    const sessionId = `n5-runtime-${Date.now()}`;
    const cacheFile = sessionCacheFile("dsh", sessionId);
    const client = {
      recallObservations: async () => ["fact one"],
      listPages: async () => ({ items: [{ id: "keep-page", name: "Keep this roster" }] }),
      reflect: async () => "",
      searchKnowledgePages: async () => [],
    } as unknown as HindsightClient;
    const cfg = resolveConfig({ autoInject: "recall", syncRecallDepth: "high", pageRefreshEveryTurns: 1 });
    const core = new RuntimeCore(client, "test", cfg, "dsh", dir);
    const out = await core.stepContext(sessionId, "hello");
    expect(out.facts).toEqual(["fact one"]);
    expect(out.recall).toContain("- fact one");
    // The memory fragment is the wrapped body, never the roster the context joins around it.
    expect(out.recall).not.toContain("<hindsight_knowledge_refresh>");
    expect(out.recall).not.toContain("Keep this roster");
    expect(out.context).toContain(out.recall!);
    expect(out.context).toContain("<hindsight_knowledge_refresh>");
    rmSync(cacheFile, { force: true });
  });
});

// ── R1/R2 at the shared bound ──────────────────────────────────────────────────

describe("R1/R2 through the real classes: durable ownership and B-first handoff", () => {
  it("starts the coalesced B before a fresh C at the real bound of four", async () => {
    const flights: Flight[] = [];
    const run = (query: string, signal: AbortSignal) =>
      new Promise<string[]>((resolve, reject) => flights.push({ query, signal, resolve, reject }));
    let assistant!: AssistantRecall;
    const background = new BackgroundRecall({
      maxActive: 4,
      otherFlights: () => assistant.inFlight,
      sessionBusy: (id) => assistant.busyFor(id),
    });
    assistant = new AssistantRecall(() => background.inFlight, (id) => background.drain(id));

    const session = {};
    assistant.offer(session, 1, 1, "old C", run, () => true, () => background.pending("s"), "s");
    // Latest wins for the pending candidate: only "latest C" may run once the lease releases.
    assistant.offer(session, 1, 2, "latest C", run, () => true, () => background.pending("s"), "s");
    background.start({
      sessionId: "s",
      turn: 1,
      step: 1,
      query: "B s",
      execute: run,
      onSettled: () => assistant.pump(session),
    });
    for (let i = 0; i < 3; i += 1) {
      background.start({ sessionId: `occ-${i}`, turn: 1, step: 1, query: `occupier ${i}`, execute: run });
    }
    expect(assistant.inFlight + background.inFlight).toBe(4);
    expect(flights.map((flight) => flight.query)).toEqual(["old C", "occupier 0", "occupier 1", "occupier 2"]);

    // C settles: the B that was waiting for this session starts FIRST; the fresh C stays blocked.
    flights[0]!.resolve([]);
    await settle();
    expect(flights.map((flight) => flight.query)).toEqual([
      "old C",
      "occupier 0",
      "occupier 1",
      "occupier 2",
      "B s",
    ]);
    expect(assistant.inFlight).toBe(0);
    expect(background.pending("s")).toBe(true);
    expect(assistant.inFlight + background.inFlight).toBe(4);

    // B settles: only now does the waiters' newest C start, still inside the shared bound.
    flights.find((flight) => flight.query === "B s")!.resolve([]);
    await settle();
    expect(assistant.inFlight).toBe(1);
    expect(flights.map((flight) => flight.query)).toEqual([
      "old C",
      "occupier 0",
      "occupier 1",
      "occupier 2",
      "B s",
      "latest C",
    ]);
    for (const flight of flights) flight.resolve([]);
    await settle();
  });
});

describe("R1 through the real hooks: a disposed durable id is reopened", () => {
  it("keeps one C transport and never hands the old text to the new agent", async () => {
    const h = harness({ background: false });
    const reopened = h.newAgent();
    await h.preStep([userTurn("first")], { turn: 1, step: 1 });
    h.emit(1, 1, 1, "old tool intent");
    await settle();
    expect(h.flights.map((flight) => flight.query)).toEqual(["old tool intent"]);

    h.hooks.disposed({ agent: h.agent });
    await settle();
    expect(h.flights[0]!.signal.aborted).toBe(true);
    expect(h.flights).toHaveLength(1);

    await h.preStepOn(reopened, [userTurn("resume")], { turn: 1, step: 1 });
    h.emitOn(reopened, 1, 1, 2, "reopened tool intent");
    await settle();
    // The ID, not the object, owns the live transport: no second socket before settlement.
    expect(h.flights).toHaveLength(1);
    h.flights[0]!.resolve(["stale old C"]);
    await settle();
    expect(h.flights.map((flight) => flight.query)).toEqual(["old tool intent", "reopened tool intent"]);

    const next = await h.preStepOn(reopened, [], { turn: 1, step: 2 });
    expect(injected(next.messages)).toHaveLength(0); // the aborted old answer was never published
    h.flights[1]!.resolve(["fresh C"]);
    await settle();
    const later = await h.preStepOn(reopened, [], { turn: 1, step: 3 });
    const text = injected(later.messages)
      .flatMap((message) => message.content.map((block) => block.text ?? ""))
      .join("\n");
    expect(text).toContain("fresh C");
    h.hooks.disposed({ agent: reopened });
  });
});

describe("R2 through the real hooks: a newer refused prompt supersedes the queue", () => {
  it("never sends the superseded middle prompt after the newest is refused", async () => {
    const h = harness();
    await h.preStep([userTurn("old")], { turn: 1, step: 1 });
    expect(h.flights).toHaveLength(1);
    await h.preStep([userTurn("queued-middle")], { turn: 1, step: 2 });
    expect(h.flights).toHaveLength(1); // coalesced behind the live B

    const occupiers = [0, 1, 2].map((i) => h.newAgent(`occupier-${h.sessionId}-${i}`));
    for (const agent of occupiers) {
      await h.preStepOn(agent, [userTurn("occupy")], { turn: 1, step: 1 });
    }
    expect(h.flights).toHaveLength(4); // the real host bound: old + three occupiers

    await h.preStep([userTurn("latest-refused")], { turn: 1, step: 3 });
    expect(h.flights).toHaveLength(4); // refused, never queued
    await expect(h.status()).resolves.toContain("skipped (saturated)");

    h.flights[0]!.resolve([]);
    await settle();
    expect(h.flights.map((flight) => flight.query)).toEqual(["old", "occupy", "occupy", "occupy"]);
    await expect(h.status()).resolves.toContain("skipped");
    for (const agent of occupiers) h.hooks.disposed({ agent });
  });

  it("still starts the newest valid coalesced request below the bound", async () => {
    const h = harness();
    await h.preStep([userTurn("old")], { turn: 1, step: 1 });
    await h.preStep([userTurn("middle")], { turn: 1, step: 2 });
    await h.preStep([userTurn("latest")], { turn: 1, step: 3 });
    expect(h.flights.map((flight) => flight.query)).toEqual(["old"]);
    h.flights[0]!.resolve([]);
    await settle();
    expect(h.flights.map((flight) => flight.query)).toEqual(["old", "latest"]);
  });
});

// ── S1: a C request at the full B+C pool is refused through the real hooks ──────

describe("S1 through the real hooks: arrival at the bound is refused", () => {
  it("does not start a reopened id's C after its own C settles", async () => {
    const h = harness({ background: false });
    const occupiers = [0, 1, 2].map((i) => h.newAgent(`sat-c-${h.sessionId}-${i}`));
    for (const [i, agent] of occupiers.entries()) {
      await h.preStepOn(agent, [userTurn("occupy")], { turn: 1, step: 1 });
      h.emitOn(agent, 1, 1, 1, `occupier ${i}`);
    }
    await h.preStep([userTurn("first")], { turn: 1, step: 1 });
    h.emit(1, 1, 1, "old-at-four");
    await settle();
    expect(h.flights).toHaveLength(4);
    const oldC = h.flights.find((flight) => flight.query === "old-at-four")!;

    h.hooks.disposed({ agent: h.agent });
    expect(oldC.signal.aborted).toBe(true);
    const reopened = h.newAgent();
    await h.preStepOn(reopened, [userTurn("resume")], { turn: 1, step: 1 });
    h.emitOn(reopened, 1, 1, 2, "latest-at-four");
    await settle();
    expect(h.flights).toHaveLength(4); // refused at arrival, not parked

    // The old socket ignores the abort; the refused request must not run in its slot.
    oldC.resolve(["late"]);
    await settle();
    expect(h.flights.map((flight) => flight.query)).not.toContain("latest-at-four");
    expect(h.flights).toHaveLength(4);
    h.hooks.disposed({ agent: reopened });
    for (const agent of occupiers) h.hooks.disposed({ agent });
  });

  it("does not start a C blocked by its own B when the pool is already at four", async () => {
    const h = harness();
    await h.preStep([userTurn("own prompt")], { turn: 1, step: 1 });
    const occupiers = [0, 1, 2].map((i) => h.newAgent(`sat-b-${h.sessionId}-${i}`));
    for (const agent of occupiers) {
      await h.preStepOn(agent, [userTurn("occupy")], { turn: 1, step: 1 });
    }
    expect(h.flights).toHaveLength(4);

    h.emit(1, 1, 1, "c-at-four");
    await settle();
    expect(h.flights).toHaveLength(4); // own B holds the id; the pool has no room

    h.flights.find((flight) => flight.query === "own prompt")!.resolve([]);
    await settle();
    expect(h.flights.map((flight) => flight.query)).not.toContain("c-at-four");
    expect(h.flights).toHaveLength(4);
    h.hooks.disposed({ agent: h.agent });
    for (const agent of occupiers) h.hooks.disposed({ agent });
  });
});

// ── R3: the real producer's fragment, through the real hooks ────────────────────

const recallText = (decision: unknown): string =>
  injected((decision as { messages?: Msg[] }).messages ?? [])
    .flatMap((message) => message.content.map((block) => block.text ?? ""))
    .join("\n");

async function rosterHooks(raw: Partial<RawConfig>) {
  const sessionId = `r3-roster-${Date.now()}-${++seq}`;
  let recalls = 0;
  const client = {
    async recallObservations() {
      recalls += 1;
      return recalls <= 2 ? ["same"] : ["same", "fresh"];
    },
    async listPages() {
      return { items: [{ id: "test-page", name: "Keep this roster" }] };
    },
    async reflect() {
      return "";
    },
    async searchKnowledgePages() {
      return [];
    },
  } as unknown as HindsightClient;
  const cfg = resolveConfig({ autoInject: "recall", autoInjectEveryTurn: true, pageRefreshEveryTurns: 1, ...raw });
  const core = new RuntimeCore(client, "test", cfg, "dsh", dir);
  // No daemon/seed work in this hermetic test; the lifecycle still uses these methods.
  (core as unknown as { seedIfCold: () => Promise<void> }).seedIfCold = async () => {};
  const workspace = {
    core,
    root: dir,
    rehydrate: { mode: "off", maxChars: 0, sessionMaxChars: 0, maxHandles: 0 },
    codeFacts: { enabled: false, maxChars: 0 },
    stampFor: () => ({ tags: [], metadata: {} }),
  } as unknown as Workspace;
  const hooks = createDshHooks(() => workspace);
  const agent = { session: { header: { id: sessionId, cwd: dir } } };
  const step = async (prompt: string, turn: number, stepNo: number) =>
    hooks.preStep({ agent: agent as never, signal: new AbortController().signal, turn, step: stepNo }, async () => ({
      kind: "enter" as const,
      messages: [userTurn(prompt)],
    }));
  const cleanup = () => {
    hooks.disposed({ agent: agent as never });
    rmSync(sessionCacheFile("dsh", sessionId), { force: true });
  };
  return { core, step, cleanup };
}

describe("R3 through the real RuntimeCore and hooks: dedup keeps the roster", () => {
  it.each([
    {
      name: "channel",
      raw: { syncRecallDepth: "high", backgroundPromptDepth: "off", backgroundAssistantDepth: "off" } as Partial<RawConfig>,
    },
    { name: "legacy", raw: {} as Partial<RawConfig> },
  ])("keeps the roster through all- and partial-duplicate A in $name mode", async ({ name, raw }) => {
    const h = await rosterHooks(raw);
    expect(h.core.recallChannelMode).toBe(name === "channel");

    const first = await h.step("first", 1, 1);
    expect(recallText(first)).toContain("<hindsight_knowledge_refresh>");

    const duplicate = await h.step("steered", 1, 2);
    const duplicateText = recallText(duplicate);
    // The memory block is gone; the unrelated roster the producer joined is NOT.
    expect(duplicateText).not.toContain("- same");
    expect(duplicateText).toContain("<hindsight_knowledge_refresh>");

    const partial = await h.step("steered again", 1, 3);
    const partialText = recallText(partial);
    expect(partialText).not.toContain("- same");
    expect(partialText).toContain("- fresh");
    expect(partialText).toContain("<hindsight_knowledge_refresh>");
    h.cleanup();
  });
});
