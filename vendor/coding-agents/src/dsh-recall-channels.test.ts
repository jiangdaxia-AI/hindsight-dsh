/**
 * The three channels through the dsh adapter, in channel mode.
 *
 * The adapter is where "independent" becomes a schedule, so this file drives the real `preStep`
 * and `onSessionEvent` hooks with a stub core:
 *  - B starts BEFORE the awaited step context, so it never waits for A;
 *  - B and C can both run in one turn, but one session has ONE flight at a time (B first);
 *  - a cold-bank deferral cancels the already-fired B instead of letting it land late;
 *  - the same fact from two channels is injected once; an all-duplicate answer reports `duplicate`;
 *  - a stale turn/step never claims anything.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backgroundStatusTool, createDshHooks, type Workspace } from "./dsh";
import type { RuntimeCore } from "./core/runtime";

let dir = "";
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "dsh-channels-"));
  for (const key of ["HINDSIGHT_DIAG_FILE", "HINDSIGHT_LOG_FILE", "HINDSIGHT_LOG_LEVEL"]) {
    savedEnv[key] = process.env[key];
  }
  process.env.HINDSIGHT_DIAG_FILE = join(dir, "diag.jsonl");
  process.env.HINDSIGHT_LOG_FILE = join(dir, "plugin.log");
  process.env.HINDSIGHT_LOG_LEVEL = "error";
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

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

const settle = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

let seq = 0;

interface Flight {
  query: string;
  signal: AbortSignal;
  resolve(texts: string[]): void;
  reject(error: unknown): void;
}

function harness(opts: { prompt?: boolean; assistant?: boolean; deferred?: boolean; facts?: string[] } = {}) {
  seq += 1;
  const sessionId = `dsh-channels-${seq}`;
  const flights: Flight[] = [];
  const calls: Array<{ prompt?: string; withoutMemory: boolean }> = [];
  const stepGate: Array<() => void> = [];
  const core = {
    recallChannelMode: true,
    backgroundRecallEnabled: opts.prompt !== false,
    assistantRecallEnabled: opts.assistant !== false,
    autoInjectEveryTurn: false,
    autoInjectMode: "recall",
    recallChannels: {
      configured: true,
      allOff: false,
      sync: { depth: "high", maxTokens: 4096, explicit: true },
      backgroundPrompt: { depth: "mid", maxTokens: 1024, explicit: true },
      backgroundAssistant: { depth: "low", explicit: true },
    },
    backgroundResolved: () => false,
    async seedIfCold() {},
    async onSessionIdle() {},
    async stepContext(_sessionId: string, prompt?: string, extra: { withoutMemory?: boolean } = {}) {
      calls.push({ prompt, withoutMemory: extra.withoutMemory === true });
      // A gate the test opens by hand: it models a slow channel A.
      await new Promise<void>((resolve) => stepGate.push(resolve));
      return opts.deferred
        ? { deferred: true }
        : opts.facts && prompt !== undefined
          ? { facts: opts.facts, context: "sync block" }
          : {};
    },
    recallBackground(query: string, signal: AbortSignal) {
      return new Promise<string[]>((resolve, reject) => flights.push({ query, signal, resolve, reject }));
    },
    recallBackgroundAssistant(query: string, signal: AbortSignal) {
      return new Promise<string[]>((resolve, reject) => flights.push({ query, signal, resolve, reject }));
    },
    noteBackgroundInjected() {},
  } as unknown as RuntimeCore;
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
  /** Start a step without waiting for its channel-A gate; returns a resolver for the result. */
  const beginStep = (messages: Msg[], coords?: { turn: number; step: number }, signal = new AbortController().signal) => {
    let resolve!: (decision: Decision) => void;
    const promise = new Promise<Decision>((res) => (resolve = res));
    void hooks
      .preStep({ agent, signal, ...coords }, async () => ({ kind: "enter" as const, messages }))
      .then((decision) => resolve(decision as Decision));
    return { promise, open: () => stepGate.shift()?.() };
  };
  const preStep = async (
    messages: Msg[],
    coords?: { turn: number; step: number },
    signal = new AbortController().signal
  ): Promise<Decision> => {
    const step = beginStep(messages, coords, signal);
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
  const emit = (turn: number, step: number, eventSeq: number, text: string) =>
    hooks.onSessionEvent(agent.session, assistantMessage(turn, step, eventSeq, text));
  const status = () => backgroundStatusTool().run({}, workspace, sessionId);
  return { hooks, preStep, beginStep, emit, status, agent, sessionId, flights, calls };
}

describe("channel mode through the dsh adapter", () => {
  it("starts B before the awaited step context, so B does not wait for A", async () => {
    const h = harness();
    const step = h.beginStep([userTurn("where are backups kept")], { turn: 1, step: 1 });
    await settle();
    // A is still gated; B already has a transport.
    expect(h.calls).toHaveLength(1);
    expect(h.flights.map((flight) => flight.query)).toEqual(["where are backups kept"]);
    step.open();
    const done = await step.promise;
    expect(injected(done.messages)).toHaveLength(0);
    h.hooks.disposed({ agent: h.agent });
  });

  it("cancels an already-fired B when the turn turns out to be a cold-bank deferral", async () => {
    const h = harness({ deferred: true });
    const done = await h.preStep([userTurn("cold start")], { turn: 1, step: 1 });
    expect(injected(done.messages)).toHaveLength(0);
    await expect(h.status()).resolves.toContain("deferred");
    h.flights[0]!.resolve(["too late"]);
    await settle();
    expect(injected((await h.preStep([], { turn: 1, step: 2 })).messages)).toHaveLength(0);
    h.hooks.disposed({ agent: h.agent });
  });

  it("runs one flight per session: C waits for B, then starts the latest committed text", async () => {
    const h = harness();
    await h.preStep([userTurn("prompt")], { turn: 1, step: 1 });
    expect(h.flights).toHaveLength(1); // B
    h.emit(1, 1, 1, "first tool intent");
    expect(h.flights).toHaveLength(1); // C waits: B has priority
    h.emit(1, 1, 2, "second tool intent");
    // B settles; the coalesced C candidate (latest text) starts.
    h.flights[0]!.resolve(["prompt fact"]);
    await settle();
    expect(h.flights.map((flight) => flight.query)).toEqual(["prompt", "second tool intent"]);
    h.hooks.disposed({ agent: h.agent });
  });

  it("delivers B's answer on a later natural step of the same turn only", async () => {
    const h = harness({ assistant: false });
    await h.preStep([userTurn("prompt")], { turn: 2, step: 1 });
    h.flights[0]!.resolve(["backups live in s3"]);
    await settle();
    const later = await h.preStep([], { turn: 2, step: 2 });
    expect(injected(later.messages)).toHaveLength(1);
    expect(injected(later.messages)[0]!.content[0]!.text).toContain("backups live in s3");
    // A stale claim from a different turn is refused.
    expect(injected((await h.preStep([], { turn: 3, step: 4 })).messages)).toHaveLength(0);
    h.hooks.disposed({ agent: h.agent });
  });

  it("injects one copy when B and C return the same fact", async () => {
    const h = harness();
    await h.preStep([userTurn("prompt")], { turn: 1, step: 1 });
    h.flights[0]!.resolve(["backups live in s3"]);
    await settle();
    // B is ready; C has not started yet.
    h.emit(1, 1, 1, "tool intent");
    h.flights[1]!.resolve(["  backups\tlive  in s3 "]);
    await settle();
    const step = await h.preStep([], { turn: 1, step: 2 });
    const blocks = injected(step.messages);
    expect(blocks).toHaveLength(1);
    const text = blocks[0]!.content[0]!.text ?? "";
    expect(text.match(/backups live in s3/g)).toHaveLength(1);
    // C won this step; B is still ready, not consumed — the next natural step reports duplicate.
    expect(injected((await h.preStep([], { turn: 1, step: 3 })).messages)).toHaveLength(0);
    await expect(h.status()).resolves.toContain("duplicate");
    h.hooks.disposed({ agent: h.agent });
  });

  it("marks A's facts so a background copy is reported duplicate, not re-injected", async () => {
    const h = harness({ assistant: false, facts: ["the same fact"] });
    // A answers on the prompt step (and is appended verbatim), then B returns the same fact.
    const first = await h.preStep([userTurn("prompt")], { turn: 1, step: 1 });
    expect(injected(first.messages)).toHaveLength(1);
    h.flights[0]!.resolve(["  the\tsame   fact "]);
    await settle();
    expect(injected((await h.preStep([], { turn: 1, step: 2 })).messages)).toHaveLength(0);
    await expect(h.status()).resolves.toContain("duplicate");
    h.hooks.disposed({ agent: h.agent });
  });
});
