/**
 * The channel policy as the awaited step sees it.
 *
 * `auto-inject.ts` owns the synchronous channel: whether it runs at all, and which facts it hands
 * the step. Two rules are invisible in a green build and pinned here:
 *  - explicit all-off means NO automatic memory, so the synthesis and the retrieval are both
 *    skipped — not just their caps;
 *  - a synchronous depth of `off` skips the raw recall source while leaving the rest of the step
 *    (the tool guide, the roster) intact, so a turn can still receive B/C.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AutoInject, type AutoInjectClient, type AutoInjectInputs } from "./auto-inject";
import { resolveConfig, type RawConfig } from "./config";

let dir = "";
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "auto-inject-channels-"));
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

function clientOf(calls: { reflect: number; recall: number; pages: number }): AutoInjectClient {
  return {
    async reflect() {
      calls.reflect += 1;
      return "a synthesis";
    },
    async searchKnowledgePages() {
      calls.pages += 1;
      return [];
    },
    async recallObservations() {
      calls.recall += 1;
      return ["fact one", "fact two"];
    },
  };
}

function inputs(raw: RawConfig, client: AutoInjectClient): AutoInjectInputs {
  return {
    harness: "dsh",
    sessionId: `chan-${Math.random().toString(36).slice(2)}`,
    cfg: resolveConfig(raw),
    client,
    cacheFile: join(dir, `cache-${Math.random().toString(36).slice(2)}.json`),
  };
}

describe("the synchronous channel honours its policy", () => {
  it("runs the raw recall source and hands its facts to the caller", async () => {
    const calls = { reflect: 0, recall: 0, pages: 0 };
    const req = inputs({ autoInject: "recall", syncRecallDepth: "high" }, clientOf(calls));
    const got = await new AutoInject({ patienceMs: 0 }).forStep(req, "where are backups kept");
    expect(calls.recall).toBe(1);
    expect(got.body).toContain("fact one");
    expect(got.facts).toEqual(["fact one", "fact two"]);
  });

  it("skips the synchronous recall when its depth is off, without pretending it failed", async () => {
    const calls = { reflect: 0, recall: 0, pages: 0 };
    const req = inputs({ autoInject: "recall", syncRecallDepth: "off", backgroundPromptDepth: "mid" }, clientOf(calls));
    const got = await new AutoInject({ patienceMs: 0 }).forStep(req, "where are backups kept");
    expect(calls.recall).toBe(0);
    expect(got.body).toBeUndefined();
    expect(got.failed).toBe(false);
  });

  it("runs no automatic memory at all when every channel is off", async () => {
    const calls = { reflect: 0, recall: 0, pages: 0 };
    const req = inputs(
      {
        autoInject: "reflect",
        syncRecallDepth: "off",
        backgroundPromptDepth: "off",
        backgroundAssistantDepth: "off",
      },
      clientOf(calls)
    );
    const got = await new AutoInject({ patienceMs: 0 }).forStep(req, "where are backups kept");
    expect(calls).toEqual({ reflect: 0, recall: 0, pages: 0 });
    expect(got.source).toBe("none");
    expect(got.body).toBeUndefined();
  });

  it("keeps v0.3.1 when the channel keys are absent", async () => {
    const calls = { reflect: 0, recall: 0, pages: 0 };
    const req = inputs({ autoInject: "recall" }, clientOf(calls));
    const got = await new AutoInject({ patienceMs: 0 }).forStep(req, "where are backups kept");
    expect(calls.recall).toBe(1);
    expect(got.body).toContain("fact one");
  });
});
