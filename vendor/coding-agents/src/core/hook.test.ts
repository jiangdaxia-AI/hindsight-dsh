/**
 * `buildStepOutput`'s per-turn notice rule.
 *
 * WHY THIS EXISTS. With per-turn retrieval every turn carries a body, and every body used to earn a
 * user-facing notice ("Hindsight · goal: … ↳ …"). Multiplied by every message, that is a permanent
 * banner quoting the user's own question back at them. The rule is narrow on purpose: silence after
 * the first turn, and only for the per-turn retrieval mode — a synthesis still announces the one
 * time it answers, and a FAILED turn still says so, because that is information.
 *
 * HERMETIC: stub client, temp cache file, temp diag trail.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildStepOutput } from "./hook";
import { AutoInject } from "./auto-inject";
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

function step(answer: (prompt: string) => string[] | undefined) {
  seq += 1;
  const sessionId = `hook-test-${seq}`;
  const cfg = resolveConfig({
    autoInject: "pages",
    autoInjectEveryTurn: true,
    injectTimeoutMs: 200,
    pageRefreshEveryTurns: 0, // the roster is not what this file is about
  });
  const client = {
    bank: "coding-agent::test",
    async reflect() {
      return "NEVER USED";
    },
    async listPages() {
      return [];
    },
    async searchKnowledgePages(prompt: string) {
      const hits = answer(prompt);
      if (!hits) throw new Error("page retrieval failed");
      return hits.map((name, i) => ({ id: String(i), name, snippet: "s" }));
    },
    async recallObservations(prompt: string) {
      const hits = answer(prompt);
      if (!hits) throw new Error("recall failed");
      return hits;
    },
  };
  const synthesis = new AutoInject({ patienceMs: 5 });
  const cacheFile = sessionCacheFile("dsh", sessionId);
  return {
    cacheFile,
    run: (prompt: string | undefined) =>
      buildStepOutput({ harness: "dsh", sessionId, prompt, cfg, client, synthesis, cacheFile }),
  };
}

describe("a per-turn recall's user-facing notice", () => {
  it("appears on the first turn and not on later ones, while the body keeps coming", async () => {
    const s = step((prompt) => [`memory for ${prompt}`]);

    const first = await s.run("first question");
    expect(first.context).toContain("memory for first question");
    expect(first.notice).toBeDefined();
    expect(first.notice).toContain("first question");

    const second = await s.run("second question");
    expect(second.context).toContain("memory for second question");
    expect(second.notice).toBeUndefined(); // no banner per message

    const third = await s.run("third question");
    expect(third.context).toContain("memory for third question");
    expect(third.notice).toBeUndefined();
  });

  it("still speaks up on a turn whose recall genuinely failed", async () => {
    const s = step((prompt) => (prompt === "first question" ? ["RECALLED:first"] : undefined));

    await s.run("first question"); // the notice turn
    const failed = await s.run("the turn that breaks");

    // The roster may still be there (it is not what this file is about); the MEMORY is not.
    expect(failed.context ?? "").not.toContain("RECALLED:");
    expect(failed.notice).toContain("no memory this turn");
  });
});
