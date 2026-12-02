/**
 * `agent/pre-step` dedup must ask the SURFACE, not remember a session.
 *
 * The previous implementation kept one string per session — the block it appended last — and skipped
 * a repeat of that string. That is wrong in both directions and both are reproduced here against
 * the real `createDshHooks`:
 *
 *   - A-B-A: A returns after B, and is appended a second time although the first copy is still in
 *     the history the step sends.
 *   - after compaction: if the last block is later removed from the surface, a repeat of it is
 *     skipped because the string still matches — memory disappears on a turn that had recall.
 *
 * The harness models the host honestly: `surface.nodes` is dsh's own model-visible surface (the
 * `Session.surface` getter), every decision message is appended to the log with the id the plugin
 * gave it, and a compaction is modelled by removing the shadowed seq from `nodes` while leaving the
 * log untouched — exactly the distinction that makes the old string comparison insufficient.
 *
 * A session-long "already injected" set is deliberately NOT the fix: it turns the second failure
 * into a permanent one. These tests would keep passing with such a set only if the compaction cases
 * were deleted, which is the point of pinning them.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDshHooks, type Workspace } from "./dsh";
import type { RuntimeCore } from "./core/runtime";
import type { DshSessionEvent } from "./core/transcript-dsh";

type Msg = {
  role: "user";
  content: { type: string; text?: string }[];
  source: { kind: string; form?: string };
  id?: string;
};

let dir = "";
const savedEnv: Record<string, string | undefined> = {};

// Diagnostics are enabled in this adapter; point them at a temp directory so a test run never
// appends to the user's real logs (`plugin.log` / `diag.jsonl`).
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "dsh-inject-context-"));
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

let counter = 0;

/** What one host session looks like to the adapter: a log, a surface, and an optional ledger. */
function harness(
  answer: (prompt: string | undefined) => string | undefined,
  options: { surface?: boolean; ledger?: boolean } = {}
) {
  counter += 1;
  const sessionId = `dsh-surface-${counter}`;
  const log: DshSessionEvent[] = [];
  const nodes: number[] = [];
  const spans: Array<{ seqs: number[] }> = [];
  let nextSeq = 0;

  const core = {
    async stepContext(_sessionId: string, prompt?: string) {
      const context = answer(prompt);
      return context ? { context } : {};
    },
    async seedIfCold() {},
  } as unknown as RuntimeCore;

  const watcher =
    options.ledger === true
      ? {
          ledgerFor: () => ({
            spans,
            captures: new Map(),
            announced: new Set(),
            delivered: new Set(),
            deliveredChars: 0,
            handles: 0,
          }),
          recentToolPaths: () => [],
          noteDelivered() {},
          forget() {},
          onSessionEvent() {},
          seedFromLog() {},
        }
      : undefined;

  const workspace = {
    core,
    root: "/tmp",
    rehydrate: { mode: "off", maxChars: 0, sessionMaxChars: 0, maxHandles: 0 },
    codeFacts: { enabled: false, maxChars: 0 },
    stampFor: () => ({ tags: [], metadata: {} }),
    ...(watcher ? { watcher } : {}),
  } as unknown as Workspace;

  const session: Record<string, unknown> = {
    header: { id: sessionId, cwd: "/tmp" },
    snapshotEvents: () => log,
  };
  if (options.surface !== false) session.surface = { nodes };
  const agent = { session } as never;
  const hooks = createDshHooks(() => workspace);

  /** What the host does with an accepted decision: append every message as a surface node. */
  const append = (message: Msg) => {
    const seq = nextSeq++;
    log.push({ type: "user/message", seq, time: 0, data: message });
    nodes.push(seq);
  };

  const run = async (batch: Msg[]): Promise<{ kind: "enter"; messages: Msg[] }> => {
    const decision = (await hooks.preStep(
      { agent, signal: new AbortController().signal },
      async () => ({ kind: "enter" as const, messages: batch })
    )) as { kind: "enter"; messages: Msg[] };
    for (const message of decision.messages) append(message);
    return decision;
  };

  const injected = (messages: Msg[]): Msg[] =>
    messages.filter((m) => m.source.kind === "plugin:hindsight" && m.source.form === "recall");

  const surfaceMessages = (): Msg[] =>
    nodes.map((seq) => log[seq]!.data as Msg).filter(Boolean);

  /** Copies of a recall body that are still on the model-visible surface. */
  const liveCopies = (needle: string): number =>
    surfaceMessages().filter(
      (m) =>
        m.source?.kind === "plugin:hindsight" &&
        (m.content?.[0]?.text ?? "").includes(needle)
    ).length;

  /** The surface node of the first recall message whose text contains `needle`. */
  const seqOf = (needle: string): number | undefined => {
    for (const seq of nodes) {
      const message = log[seq]?.data as Msg | undefined;
      if (
        message?.source?.kind === "plugin:hindsight" &&
        (message.content?.[0]?.text ?? "").includes(needle)
      ) {
        return seq;
      }
    }
    return undefined;
  };

  return { run, injected, liveCopies, nodes, seqOf, spans };
}

const userTurn = (text: string): Msg => ({
  role: "user",
  content: [{ type: "text", text }],
  source: { kind: "user" },
});

describe("recall dedup follows the surface, not a session string", () => {
  it("A-B-A injects once: the first A is still a live surface node", async () => {
    const h = harness((prompt) => {
      if (prompt === "q2") return "BLOCK B";
      if (prompt === "q1" || prompt === "q3") return "BLOCK A";
      return undefined;
    });

    await h.run([userTurn("q1")]);
    await h.run([userTurn("q2")]);
    const third = await h.run([userTurn("q3")]);

    expect(h.injected(third.messages)).toHaveLength(0);
    expect(h.liveCopies("BLOCK A")).toBe(1);
    expect(h.liveCopies("BLOCK B")).toBe(1);
  });

  it("re-injects A after compaction removed the first copy from the surface", async () => {
    const h = harness((prompt) => {
      if (prompt === "q2") return "BLOCK B";
      if (prompt === "q1" || prompt === "q3") return "BLOCK A";
      return undefined;
    });

    await h.run([userTurn("q1")]);
    await h.run([userTurn("q2")]);
    const firstA = h.seqOf("BLOCK A");
    expect(firstA).toBeDefined();
    // dsh compaction replaces the span on the SURFACE; the event is still in the append-only log.
    h.nodes.splice(h.nodes.indexOf(firstA!), 1);

    const third = await h.run([userTurn("q3")]);

    expect(h.injected(third.messages)).toHaveLength(1);
    expect(h.liveCopies("BLOCK A")).toBe(1);
  });

  it("re-injects the same body after the whole surface was truncated", async () => {
    const h = harness(() => "BLOCK A");

    await h.run([userTurn("q1")]);
    expect(h.liveCopies("BLOCK A")).toBe(1);
    h.nodes.length = 0;

    const next = await h.run([userTurn("q2")]);

    expect(h.injected(next.messages)).toHaveLength(1);
    expect(h.liveCopies("BLOCK A")).toBe(1);
  });

  it("always appends a genuinely different body", async () => {
    const h = harness((prompt) => (prompt ? `MEMORY FOR ${prompt}` : undefined));

    await h.run([userTurn("one")]);
    await h.run([userTurn("two")]);

    expect(h.liveCopies("MEMORY FOR one")).toBe(1);
    expect(h.liveCopies("MEMORY FOR two")).toBe(1);
  });

  it("falls back to the compaction ledger when the host exposes no surface", async () => {
    const h = harness(() => "BLOCK A", { surface: false, ledger: true });

    await h.run([userTurn("q1")]);
    const firstA = h.seqOf("BLOCK A");
    expect(firstA).toBeDefined();

    // Not shadowed: the ledger says the copy is live, so a repeat is still deduped.
    const deduped = await h.run([userTurn("q2")]);
    expect(h.injected(deduped.messages)).toHaveLength(0);

    // Shadowed: the ledger names the seq the compaction removed, so the body comes back.
    h.spans.push({ seqs: [firstA!] });
    const recovered = await h.run([userTurn("q3")]);
    expect(h.injected(recovered.messages)).toHaveLength(1);
  });
});
