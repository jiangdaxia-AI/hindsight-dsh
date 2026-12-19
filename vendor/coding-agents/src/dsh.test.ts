/**
 * Tests for `createDshHooks` — the adapter layer between `RuntimeCore.stepContext` and dsh's
 * `agent/pre-step` waterfall.
 *
 * WHY THESE EXIST. Per-message memory can be enabled in the core (every turn gets its own recall
 * body) and still be lost HERE, silently, in two ways:
 *   - the injected block is not added to the decision at all, or is added for a step that is not a
 *     user turn (a tool continuation, which would pay a retrieval for a question nobody asked);
 *   - `lastInjected` dedup drops a block that is NOT in the history the step sends, which would
 *     drop memory instead of avoiding a duplicate copy. The dedup is correct only because dsh keeps
 *     every injected message: an unchanged block is already in effective context.
 * The stub core stands in for page guidance/explicit standing context. Automatic factual recall
 * is exercised by the contextual adapter/scheduler tests. Nothing here talks to a server.
 *
 * `decision.messages` is this step's CLAIMED BATCH (what the host is about to append), not the
 * whole transcript — so each call below passes only the new message, and `history` is maintained
 * separately to model what the model actually receives.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDshHooks, type Workspace } from "./dsh";
import type { RuntimeCore } from "./core/runtime";

let dir = "";
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "dsh-hooks-"));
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

let seq = 0;

/** A stub core whose answer is a function of the prompt — the same contract stepContext has. */
function harness(answer: (prompt: string | undefined) => string | undefined) {
  seq += 1;
  const sessionId = `dsh-test-${seq}`;
  const seen: (string | undefined)[] = [];
  const core = {
    async stepContext(_sessionId: string, prompt?: string) {
      seen.push(prompt);
      const context = answer(prompt);
      return context ? { context } : {};
    },
    async seedIfCold() {},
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
  /** The decision's own type is internal to dsh.ts; this is the shape the adapter hands back. */
  type Decision = { kind: "enter"; messages: Msg[] };
  const preStep = async (messages: Msg[]): Promise<Decision> =>
    (await hooks.preStep({ agent, signal: new AbortController().signal }, async () => ({
      kind: "enter" as const,
      messages,
    }))) as Decision;
  /** What the host persists: the claimed batch plus whatever the step returned. */
  const history: Msg[] = [];
  const run = async (batch: Msg[]) => {
    const decision = await preStep(batch);
    history.push(...decision.messages);
    return decision;
  };
  return { hooks, preStep, run, history, sessionId, seen };
}

const userTurn = (text: string): Msg => ({
  role: "user",
  content: [{ type: "text", text }],
  source: { kind: "user" },
});

const assistantTurn = (text: string): Msg => ({
  role: "user",
  content: [{ type: "text", text }],
  source: { kind: "assistant" },
});

/** The recall-form messages in a batch — the only ones this plugin adds. */
function injected(messages: Msg[]): Msg[] {
  return messages.filter((m) => m.source.kind === "plugin:hindsight" && m.source.form === "recall");
}

describe("agent/pre-step injects this step's memory", () => {
  it("adds one recall message per user turn, carrying THAT turn's block", async () => {
    const h = harness((prompt) => (prompt ? `memory for ${prompt}` : undefined));

    const first = await h.run([userTurn("how are banks backed up")]);
    expect(injected(first.messages)).toHaveLength(1);
    expect(injected(first.messages)[0].content[0].text).toContain(
      "memory for how are banks backed up"
    );

    await h.run([assistantTurn("the backup script writes three banks")]);
    const second = await h.run([userTurn("which port does dsh listen on")]);

    // The second turn's OWN block, in the batch that is about to be appended…
    expect(injected(second.messages)).toHaveLength(1);
    expect(injected(second.messages)[0].content[0].text).toContain(
      "memory for which port does dsh listen on"
    );
    // …and both blocks are in what the model receives.
    expect(injected(h.history)).toHaveLength(2);
    expect(h.seen).toEqual(["how are banks backed up", undefined, "which port does dsh listen on"]);
  });

  it("does not stack an identical block, and the first copy is still in effective context", async () => {
    // A retrieval that comes back unchanged (the same matching memories for two prompts).
    const h = harness((prompt) => (prompt ? "THE SAME MEMORY" : undefined));

    const first = await h.run([userTurn("first question")]);
    expect(injected(first.messages)).toHaveLength(1);

    await h.run([assistantTurn("ok")]);
    const second = await h.run([userTurn("a second question with the same hits")]);

    // No second copy in the batch …
    expect(injected(second.messages)).toHaveLength(0);
    // … because the identical block is already in the history the step sends: offered twice,
    // injected once. This is the difference between dedup and data loss.
    expect(injected(h.history)).toHaveLength(1);
    expect(injected(h.history)[0].content[0].text).toContain("THE SAME MEMORY");
  });

  it("asks for nothing on a tool continuation, and injects nothing", async () => {
    // The body exists only for a PROMPT: if the adapter passed a continuation a prompt, the answer
    // below would prove it by showing up. (A body on a prompt-less step is legitimate — that is how
    // a late synthesis is delivered — so it is the PROMPT, not the body, that must be absent.)
    const h = harness((prompt) => (prompt ? `memory for ${prompt}` : undefined));

    await h.run([userTurn("do the work")]);
    // A continuation claims no user message — only the assistant's tool-call turn comes back.
    const continuation = await h.run([]);

    expect(h.seen).toEqual(["do the work", undefined]);
    expect(injected(continuation.messages)).toHaveLength(0);
    expect(injected(h.history)).toHaveLength(1); // the turn-1 block, nothing new
  });

  it("adds no message when the core has nothing for this turn", async () => {
    const h = harness(() => undefined);

    const decision = await h.run([userTurn("a question the bank knows nothing about")]);

    expect(injected(decision.messages)).toHaveLength(0);
    expect(decision.messages).toHaveLength(1);
  });

  it("marks the block as recalled material, not as something the user typed", async () => {
    const h = harness(() => "MEMORY");
    const decision = await h.run([userTurn("hello")]);

    const block = injected(decision.messages)[0];
    expect(block.source).toEqual({ kind: "plugin:hindsight", form: "recall" });
    expect(block.id).toMatch(/[0-9a-f-]{36}/);
  });
});
