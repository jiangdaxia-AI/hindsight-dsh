/** Roster-only hook lifecycle: no automatic reflect, page search, or factual recall. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildStepOutput, PAGE_ROSTER_TIMEOUT_MS } from "./hook";
import { resolveConfig } from "./config";
import { sessionCacheFile } from "./session-cache";

let dir = "";
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "hook-step-"));
  for (const key of ["HINDSIGHT_DIAG_FILE", "HINDSIGHT_LOG_FILE", "HINDSIGHT_LOG_LEVEL", "TMPDIR"]) {
    savedEnv[key] = process.env[key];
  }
  process.env.HINDSIGHT_DIAG_FILE = join(dir, "diag.jsonl");
  process.env.HINDSIGHT_LOG_FILE = join(dir, "plugin.log");
  process.env.HINDSIGHT_LOG_LEVEL = "error";
  // sessionCacheFile derives its directory from the OS temp dir; keep it inside this suite's temp.
  process.env.TMPDIR = dir;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

let seq = 0;

function step(failRoster = false) {
  const sessionId = `hook-test-${++seq}`;
  const cfg = resolveConfig({ pageRefreshEveryTurns: 1 });
  const calls = { list: 0, reflect: 0, search: 0, recall: 0, timeout: 0 };
  const client = {
    async listPages(opts?: { timeoutMs?: number }) {
      calls.list++; calls.timeout = opts?.timeoutMs ?? 0;
      if (failRoster) throw new Error("offline");
      return { items: [{ id: "p", name: "Architecture", content: "PRIVATE PAGE BODY" }] };
    },
    async reflect() { calls.reflect++; return "REFLECT"; },
    async searchKnowledgePages() { calls.search++; return []; },
    async recallRaw() { calls.recall++; return []; },
  };
  const cacheFile = sessionCacheFile("dsh", sessionId);
  return { calls, run: (prompt?: string) => buildStepOutput({ harness: "dsh", sessionId, prompt, cfg, client, cacheFile }) };
}

describe("roster-only automatic hook context", () => {
  it("refreshes ids/titles on turns, never page bodies or automatic memory sources", async () => {
    const s = step();
    for (const prompt of ["first", "second", "third"]) {
      const output = await s.run(prompt);
      expect(output.context).toContain("1 knowledge page");
      expect(output.context).not.toContain("PRIVATE PAGE BODY");
      expect(output.pages).toEqual([{ id: "p", title: "Architecture" }]);
    }
    expect(s.calls).toEqual({ list: 3, reflect: 0, search: 0, recall: 0, timeout: PAGE_ROSTER_TIMEOUT_MS });
    expect(PAGE_ROSTER_TIMEOUT_MS).toBe(7000);
  });
  it("does not refresh or inject on a prompt-less continuation", async () => {
    const s = step(); await s.run("question");
    expect(await s.run()).toMatchObject({ context: undefined });
    expect(s.calls.list).toBe(1);
  });
  it("fails open on a roster error without triggering a retrieval fallback", async () => {
    const s = step(true); const output = await s.run("question");
    expect(output.pages).toEqual([]);
    expect(output.context).toContain("hindsight_knowledge_refresh");
    expect(s.calls.reflect + s.calls.search + s.calls.recall).toBe(0);
  });
});
