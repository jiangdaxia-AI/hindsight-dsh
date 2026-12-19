/** Hermetic runtime tests: page guidance and retention are independent of factual autorecall. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { resolveConfig, type RawConfig } from "./config";
import { type HindsightClient } from "./hindsight";
import { RuntimeCore } from "./runtime";
import { PAGE_ROSTER_TIMEOUT_MS } from "./hook";
import { readSessionCache, sessionCacheFile } from "./session-cache";

let dir = "";
const savedEnv: Record<string, string | undefined> = {};
const createdCaches: string[] = [];
let seq = 0;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "runtime-step-"));
  // TMPDIR is what `sessionCacheFile` derives its path from, and it is re-read on every
  // `os.tmpdir()` call — so pointing it here keeps this suite out of the namespace REAL sessions of
  // this plugin use (tmpdir()/hindsight-dsh), rather than relying on unique names and cleanup.
  for (const key of ["HINDSIGHT_DIAG_FILE", "HINDSIGHT_LOG_FILE", "HINDSIGHT_LOG_LEVEL", "TMPDIR"]) {
    savedEnv[key] = process.env[key];
  }
  process.env.HINDSIGHT_DIAG_FILE = join(dir, "diag.jsonl");
  process.env.HINDSIGHT_LOG_FILE = join(dir, "plugin.log");
  process.env.HINDSIGHT_LOG_LEVEL = "error";
  process.env.TMPDIR = dir;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

afterEach(() => {
  for (const file of createdCaches.splice(0)) rmSync(file, { force: true });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const PAGE = { id: "kp-1", name: "The architecture page", snippet: "a snippet" };

function makeCore(
  raw: Partial<RawConfig>,
  opts: { reflect: () => Promise<string>; recall?: (query: string) => Promise<string[]>; pages?: unknown[] }
) {
  seq += 1;
  // No real session can be named this, and the cache file is removed after the test: a rerun must
  // not find the previous run's resolved answer and pass for the wrong reason.
  const sessionId = `runtime-test-${process.pid}-${Date.now().toString(36)}-${seq}`;
  createdCaches.push(sessionCacheFile("dsh", sessionId));
  const calls = {
    reflect: 0,
    listPages: 0,
    pageListBudgets: [] as (number | undefined)[],
    recall: 0,
    searchPages: 0,
  };
  const client = {
    bank: "coding-agent::test",
    async reflect() {
      calls.reflect += 1;
      return opts.reflect();
    },
    async listPages(listOpts?: { timeoutMs?: number }) {
      calls.listPages += 1;
      calls.pageListBudgets.push(listOpts?.timeoutMs);
      return { items: opts.pages ?? [] };
    },
    async searchKnowledgePages() {
      calls.searchPages += 1;
      return [PAGE];
    },
    async recallRaw(query: string) {
      calls.recall += 1;
      return opts.recall ? opts.recall(query) : [];
    },
  } as unknown as HindsightClient;
  const cfg = resolveConfig({
    pageRefreshEveryTurns: 1,
    ...raw,
  });
  return { core: new RuntimeCore(client, "coding-agent::test", cfg, "dsh", dir), calls, cfg, sessionId };
}

describe("stepContext", () => {
  it.each([false, true])("never retrieves facts, reflects, or searches page content with autorecall=%s", async contextualEnabled => {
    const { core, calls, sessionId } = makeCore({ contextualEnabled }, { reflect: async () => "NEVER USED", pages: [PAGE] });
    const first = await core.stepContext(sessionId, "hello");
    const continuation = await core.stepContext(sessionId);
    const second = await core.stepContext(sessionId, "again");
    expect(first.context).toContain("1 knowledge page");
    expect(first.context).toContain("<hindsight_knowledge>");
    expect(second.context).toContain("<hindsight_knowledge_refresh>");
    expect(continuation).toEqual({});
    expect(calls.reflect).toBe(0); expect(calls.recall).toBe(0); expect(calls.searchPages).toBe(0);
  });

  it("requires Attention even when autorecall is off by default", () => {
    const { core } = makeCore({}, { reflect: async () => "NEVER USED" });
    expect(core.contextualPolicy.enabled).toBe(false);
    expect(core.contextualPolicy.config.attention).toMatchObject({ model: "qwen3-embedding-0.6b-q8", maxEntries: 256 });
  });

  /**
   * A continuation is not a turn: it must not advance the cadence or refresh the roster, or the
   * per-turn work would run once per tool call instead of once per user prompt.
   */
  it("does not treat a prompt-less step as a turn", async () => {
    const { core, calls, cfg, sessionId } = makeCore(
      {},
      { reflect: async () => "MEMORY" }
    );

    await core.stepContext(sessionId, "hello");
    expect(calls.listPages).toBe(1); // stale on the first turn
    // The roster runs on the awaited pre-step, so it carries the injection budget rather than the
    // client's generic request cap (see core/hindsight.ts DEFAULT_REQUEST_TIMEOUT_MS).
    expect(calls.pageListBudgets).toEqual([PAGE_ROSTER_TIMEOUT_MS]);

    await core.stepContext(sessionId, undefined);
    await core.stepContext(sessionId, undefined);
    expect(calls.listPages).toBe(1); // and never re-fetched by a continuation

    await core.stepContext(sessionId, "again");
    expect(calls.listPages).toBe(2); // a real turn does refresh it
  });

  it("injects the SessionStart preamble on the first turn only", async () => {
    const { core, sessionId } = makeCore({}, { reflect: async () => "MEMORY" });

    const first = await core.stepContext(sessionId, "hello");
    expect(first.context).toContain("<hindsight_knowledge>");

    const second = await core.stepContext(sessionId, "again");
    expect(second.context).not.toContain("<hindsight_knowledge>");
  });

  it("keeps explicit sessionContext reads once per session when autorecall is off", async () => {
    const { core, sessionId, calls } = makeCore({ sessionContext: ["page:standing", "mental_model:policy"] }, { reflect: async () => "NEVER USED" });
    const reads: string[] = [];
    const client = (core as unknown as { client: HindsightClient }).client;
    client.getPage = async id => { reads.push(id); return { name: "Standing page", body: "Preserved standing rule" }; };
    client.getMentalModel = async id => { reads.push(id); return { name: "Policy", content: "Preserved policy" }; };
    const first = await core.stepContext(sessionId, "hello");
    expect(first.context).toContain("<hindsight_session_context>");
    expect(first.context).toContain("Preserved standing rule"); expect(first.context).toContain("Preserved policy");
    expect((await core.stepContext(sessionId, "again")).context).not.toContain("<hindsight_session_context>");
    expect(reads).toEqual(["standing", "policy"]); expect(calls.reflect + calls.recall).toBe(0);
  });

  it("preserves deliberate manual recall and reflect with their independent tool policies", async () => {
    const { core } = makeCore({ recallToolBudget: "high", recallToolMaxTokens: 321, reflectBudget: "mid", reflectToolTimeoutMs: 45678, recallTimeoutMs: 12345 }, { reflect: async () => "MANUAL REFLECT" });
    const client = (core as unknown as { client: HindsightClient }).client;
    const recalls: unknown[] = [], reflections: unknown[] = [];
    client.recallRaw = async (query, body, opts) => { recalls.push({ query, body, timeout: opts?.timeoutMs }); return ["MANUAL FACT"]; };
    client.reflect = async (query, opts) => { reflections.push({ query, opts }); return "MANUAL REFLECT"; };
    const tools = core.toolSpecs();
    const recall = tools.find(t => t.name === "hindsight_recall_facts")!;
    const reflect = tools.find(t => t.name === "hindsight_reflect")!;
    expect(await recall.handler({ query: "manual question", kind: "all" })).toMatchObject({ content: [{ type: "text" }] });
    expect(await reflect.handler({ query: "manual why" })).toMatchObject({ content: [{ type: "text" }] });
    expect(recalls).toEqual([{ query: "manual question", body: { budget: "high", max_tokens: 321 }, timeout: 12345 }]);
    expect(reflections).toEqual([{ query: "manual why", opts: { budget: "mid", timeoutMs: 45678 } }]);
  });

  it("resets the cache's turn counter with the in-memory one on dispose", async () => {
    // The preamble boundary reads the in-memory counter; the roster cadence reads the cache
    // file's. A session disposed and resumed under the SAME id used to start at memory-turn-1
    // with a cache saying turn 5 — preamble AND cadence refresh on one step, one apart forever.
    const { core, sessionId } = makeCore({}, { reflect: async () => "MEMORY" });
    const cacheFile = sessionCacheFile("dsh", sessionId);
    await core.stepContext(sessionId, "one");
    await core.stepContext(sessionId, "two");
    const before = JSON.parse(readFileSync(cacheFile, "utf8")) as { turns?: number };
    expect(before.turns).toBe(2);

    core.disposeSession(sessionId);
    const after = readSessionCache(cacheFile);
    expect(after.turns).toBeUndefined(); // cleared WITH the in-memory counter
    expect(after.pages).toBeUndefined();
  });
});

describe("retainIfGrown", () => {
  it("retains a snapshot once, no matter how many paths race to submit it", async () => {
    const { core, sessionId } = makeCore({}, { reflect: async () => "MEMORY" });
    const retained: number[][] = [];
    (core as unknown as { client: { retain: (t: number[]) => Promise<void> } }).client.retain = async (turns) => {
      retained.push(turns);
    };

    core.retainIfGrown(sessionId, [{ role: "user", content: "hi" } as never], "idle");
    core.retainIfGrown(sessionId, [{ role: "user", content: "hi" } as never], "dispose");
    await tick();
    expect(retained).toHaveLength(1); // the dedupe gate: the second submit is a no-op

    core.retainIfGrown(sessionId, [{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }] as never, "dispose");
    await tick();
    expect(retained).toHaveLength(2); // a GROWN transcript goes through
  });
});

describe("flush", () => {
  it("keeps waiting for write-backs that join the set after flush began", async () => {
    // A retain spends up to its daemon-wait budget BEFORE its promise joins `inFlight`, so a
    // single Promise.all(snapshot) at entry misses a write-back that started moments earlier.
    // The loop is what makes unload safe: each pass waits for whatever is in the set NOW, and
    // a set that grew again gets another pass.
    const { core } = makeCore({}, { reflect: async () => "MEMORY" });
    const inFlight = (core as unknown as { inFlight: Set<Promise<void>> }).inFlight;
    const order: string[] = [];

    // Write 1: in the set before flush, and slow.
    let releaseFirst: (() => void) | undefined;
    const firstArrived = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstWrite = (async () => {
      order.push("first-start");
      await firstArrived;
      order.push("first-done");
    })();
    inFlight.add(firstWrite);
    void firstWrite.then(() => inFlight.delete(firstWrite));

    // Write 2: joins WHILE flush is waiting for write 1 — the case a single snapshot misses.
    const secondWrite = (async () => {
      order.push("second-start");
      order.push("second-done");
    })();
    const flush = core.flush(2_000);
    inFlight.add(secondWrite);
    void secondWrite.then(() => inFlight.delete(secondWrite));

    releaseFirst?.();
    await flush;
    // What matters: flush waited for the SECOND write too. A single snapshot at entry would
    // have resolved flush the moment write 1 settled, leaving write 2 in the set behind it.
    expect(order).toContain("first-done");
    expect(order).toContain("second-done");
    expect(inFlight.size).toBe(0);
  });
});
