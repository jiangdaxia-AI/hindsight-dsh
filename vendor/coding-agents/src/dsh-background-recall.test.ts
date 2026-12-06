/**
 * The adapter half of background recall: the dsh `agent/pre-step` waterfall must start the request
 * on the prompt step, claim it on a LATER step of the same turn, and never claim across a turn.
 *
 * The state machine itself is covered in `core/background-recall.test.ts`; this file tests the
 * wiring — that `withoutMemory` reaches `stepContext`, that the prompt/step coordinates travel to
 * the right calls, and that a host without them falls back to the synchronous path.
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
  dir = mkdtempSync(join(tmpdir(), "dsh-background-"));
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
  await Promise.resolve();
  await Promise.resolve();
};

let seq = 0;

function harness(opts: { enabled?: boolean; everyTurn?: boolean; resolved?: boolean; deferred?: boolean } = {}) {
  seq += 1;
  const sessionId = `dsh-background-${seq}`;
  const flights: Array<{ query: string; signal: AbortSignal; resolve(texts: string[]): void; reject(e: unknown): void }> = [];
  const calls: Array<{ prompt?: string; withoutMemory: boolean }> = [];
  const noted: string[][] = [];
  const core = {
    backgroundRecallEnabled: opts.enabled ?? true,
    autoInjectEveryTurn: opts.everyTurn ?? false,
    autoInjectMode: "recall",
    backgroundResolved: () => opts.resolved ?? false,
    async seedIfCold() {},
    async onSessionIdle() {},
    async stepContext(_sessionId: string, prompt?: string, extra: { withoutMemory?: boolean } = {}) {
      calls.push({ prompt, withoutMemory: extra.withoutMemory === true });
      return opts.deferred ? { deferred: true } : {};
    },
    recallBackground(query: string, signal: AbortSignal) {
      return new Promise<string[]>((resolve, reject) => flights.push({ query, signal, resolve, reject }));
    },
    noteBackgroundInjected(_sessionId: string, texts: string[]) {
      noted.push(texts);
    },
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
  const preStep = async (
    messages: Msg[],
    coords?: { turn: number; step: number },
    signal = new AbortController().signal
  ): Promise<Decision> =>
    (await hooks.preStep({ agent, signal, ...coords }, async () => ({
      kind: "enter" as const,
      messages,
    }))) as Decision;
  const status = () => backgroundStatusTool().run({}, workspace, sessionId);
  return { hooks, preStep, status, agent, sessionId, flights, calls, noted };
}

describe("the prompt step asks without waiting, the continuation carries it", () => {
  it("starts a background request and injects its answer on a later step of the same turn", async () => {
    const h = harness();
    const prompt = await h.preStep([userTurn("where are backups kept")], { turn: 3, step: 1 });

    expect(h.calls).toEqual([{ prompt: "where are backups kept", withoutMemory: true }]);
    expect(h.flights).toHaveLength(1);
    expect(h.flights[0]!.query).toContain("where are backups kept");
    expect(injected(prompt.messages)).toHaveLength(0); // the first step did not wait for memory

    h.flights[0]!.resolve(["backups live in s3://team-archive"]);
    await settle();
    const continuation = await h.preStep([], { turn: 3, step: 2 });
    expect(injected(continuation.messages)).toHaveLength(1);
    expect(injected(continuation.messages)[0]!.content[0]!.text).toContain("s3://team-archive");
    expect(h.noted).toEqual([["backups live in s3://team-archive"]]);

    // A second continuation of the same turn gets nothing: the body is already in history.
    const third = await h.preStep([], { turn: 3, step: 3 });
    expect(injected(third.messages)).toHaveLength(0);
  });

  it("never claims the answer in a later turn", async () => {
    const h = harness();
    await h.preStep([userTurn("q")], { turn: 1, step: 1 });
    h.flights[0]!.resolve(["fact"]);
    await settle();
    const nextTurn = await h.preStep([userTurn("next question")], { turn: 2, step: 1 });
    // The new prompt supersedes and starts its own request; the old answer is not injected.
    expect(injected(nextTurn.messages)).toHaveLength(0);
    expect(h.flights).toHaveLength(2);
  });

  it("does not start a second request in a once-per-session session after delivery", async () => {
    const h = harness();
    await h.preStep([userTurn("q1")], { turn: 1, step: 1 });
    h.flights[0]!.resolve(["fact"]);
    await settle();
    await h.preStep([], { turn: 1, step: 2 });
    await h.preStep([userTurn("q2")], { turn: 2, step: 1 });
    expect(h.flights).toHaveLength(1);
  });
});

describe("background delivery status", () => {
  it("reports a repeated live body as deduplicated, not injected, without skipping every-turn searches", async () => {
    const h = harness({ everyTurn: true });
    await h.preStep([userTurn("one")], { turn: 1, step: 1 });
    h.flights[0]!.resolve(["same fixture fact"]);
    await settle();
    expect(injected((await h.preStep([], { turn: 1, step: 2 })).messages)).toHaveLength(1);
    await expect(h.status()).resolves.toMatch(/injected|delivered/);
    await h.preStep([userTurn("two")], { turn: 2, step: 1 });
    h.flights[1]!.resolve(["same fixture fact"]);
    await settle();
    expect(injected((await h.preStep([], { turn: 2, step: 2 })).messages)).toHaveLength(0);
    await expect(h.status()).resolves.toContain("duplicate");
    await expect(h.status()).resolves.not.toContain("injected");
    await h.preStep([userTurn("three")], { turn: 3, step: 1 });
    expect(h.flights).toHaveLength(3);
  });
});

describe("host boundaries fall back and stop", () => {
  it("uses the synchronous path when the host supplies no turn/step coordinates", async () => {
    const h = harness();
    await h.preStep([userTurn("q")]);
    expect(h.calls).toEqual([{ prompt: "q", withoutMemory: false }]);
    expect(h.flights).toHaveLength(0);
  });

  it("uses the synchronous path when background recall is off", async () => {
    const h = harness({ enabled: false });
    await h.preStep([userTurn("q")], { turn: 1, step: 1 });
    expect(h.calls[0]!.withoutMemory).toBe(false);
    expect(h.flights).toHaveLength(0);
  });

  it("does not start on the cold-bank deferred turn", async () => {
    const h = harness({ deferred: true });
    await h.preStep([userTurn("q")], { turn: 1, step: 1 });
    expect(h.calls[0]!.withoutMemory).toBe(true);
    expect(h.flights).toHaveLength(0);
  });

  it("cancels the pending request at turn end and reports it in the status tool", async () => {
    const h = harness();
    await h.preStep([userTurn("q")], { turn: 4, step: 1 });
    await h.hooks.turnStopping({ agent: h.agent });
    expect(h.flights[0]!.signal.aborted).toBe(true);
    await expect(h.status()).resolves.toContain("cancelled");
  });

  it("cancels on dispose and forgets the session", async () => {
    const h = harness();
    await h.preStep([userTurn("q")], { turn: 1, step: 1 });
    h.hooks.disposed({ agent: h.agent });
    expect(h.flights[0]!.signal.aborted).toBe(true);
    await expect(h.status()).resolves.toContain("No background recall has run");
  });
});
