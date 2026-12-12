import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { importLocalHistory } from "../vendor/coding-agents/src/core/history";
import { startCodebaseSurvey } from "../vendor/coding-agents/src/core/survey";
let root = "";
afterEach(() => { vi.unstubAllEnvs(); if (root) { if (!root.startsWith(join(tmpdir(), "parity-history-"))) throw new Error("unexpected temp path"); rmSync(root, { recursive: true, force: true }); } });
describe("P22 newest DSH stored generation", () => {
  it("prefers newest vN and compressed tie, excludes fork inherited prefix and other cwd", () => {
    root = mkdtempSync(join(tmpdir(), "parity-history-")); vi.stubEnv("DSH_HOME", root);
    const dir = join(root, "sessions", "project", "id"); mkdirSync(dir, { recursive: true });
    const repo = join(root, "repo"); mkdirSync(repo);
    const log = (label: string, cwd = repo, inheritedEventCount = 0) => [JSON.stringify({ id: "id", cwd, inheritedEventCount }),
      JSON.stringify({ type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: label }] } }),
      JSON.stringify({ type: "assistant/message", data: { message: { content: [{ type: "text", text: "own answer" }] } } })].join("\n");
    writeFileSync(join(dir, "session.jsonl"), log("stale"));
    writeFileSync(join(dir, "session.v2.jsonl"), log("stale2"));
    writeFileSync(join(dir, "session.v3.jsonl"), log("plain tie"));
    writeFileSync(join(dir, "session.v3.jsonl.zstd"), zstdCompressSync(Buffer.from(log("inherited", repo, 1))));
    const out = importLocalHistory("dsh", repo, root); expect(out.supported).toBe(true); expect(out.sessions).toHaveLength(1);
    const serialized = JSON.stringify(out.sessions); expect(serialized).toContain("own answer"); expect(serialized).not.toContain("stale"); expect(serialized).not.toContain("inherited"); expect(serialized).not.toContain("plain tie");
    writeFileSync(join(dir, "session.v4.jsonl"), log("foreign", join(root, "other")));
    expect(importLocalHistory("dsh", repo, root).sessions).toEqual([]);
  });
});
describe("P24 own harness survey only", () => {
  it("DSH without supported recipe never probes or spawns foreign CLI", async () => {
    const spawn = vi.fn(); const exists = vi.fn(() => true);
    expect(await startCodebaseSurvey("/synthetic/repo", { harness: "dsh" as never, spawn: spawn as never, exists })).toBe(false);
    expect(spawn).not.toHaveBeenCalled(); expect(exists).not.toHaveBeenCalled();
  });
});
