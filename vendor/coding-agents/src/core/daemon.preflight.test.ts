/**
 * REGRESSION (daemon auto-start refused after the host installed the model privately).
 *
 * The dsh plugin resolves the daemon's model and installs it into `privateDaemonEnv`
 * (`ownedDaemonEnv`), the environment `startDaemonDetached` merges into the starter's process —
 * not into `process.env`. `preflightDaemon` read `process.env` alone, so on a machine whose model
 * comes from the settings page and has no ambient key or Claude Code CLI it logged `daemon_no_llm`
 * and refused to start the daemon at every session start. A daemon that stopped (a reboot, a
 * logout) then stayed down until someone clicked setup; the session's reflect failed with
 * ECONNREFUSED the whole time.
 *
 * The preflight must read the same environment the starter hands the daemon.
 */
import { describe, expect, it, vi } from "vitest";

// `hasUvx` and `hasRustToolchain` probe with execFileSync; let both succeed so the LLM gate is the
// only thing this test exercises, on every platform and without uv installed.
vi.mock("node:child_process", () => ({
  execFileSync: (command: string) => {
    // `which claude` is the last-resort LLM probe; it must not find a CLI in this test.
    if (command === "which") throw new Error("not found");
    return Buffer.from("ok");
  },
  spawn: () => ({ on: () => {}, unref: () => {} }),
}));

import { ownPrivateDaemonEnv, preflightDaemon } from "./daemon";
import type { Config } from "./config";

const cfg = { apiUrl: "http://127.0.0.1:9077" } as unknown as Config;

/** A process environment with no ambient provider key and no Claude Code CLI. */
function withoutLlm(): void {
  for (const name of [
    "HINDSIGHT_API_LLM_PROVIDER",
    "HINDSIGHT_API_LLM_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GROQ_API_KEY",
  ]) {
    delete process.env[name];
  }
}

describe("preflightDaemon's LLM gate", () => {
  it("sees a provider installed only in the private daemon environment", () => {
    withoutLlm();
    const owned = ownPrivateDaemonEnv();
    try {
      owned.set({ HINDSIGHT_API_LLM_PROVIDER: "openai", HINDSIGHT_API_LLM_MODEL: "m" });
      expect(preflightDaemon(cfg, "dsh")).toBe(true);
    } finally {
      owned.dispose();
    }
  });

  it("still refuses when neither the process nor the private environment names a model", () => {
    withoutLlm();
    expect(preflightDaemon(cfg, "dsh")).toBe(false);
  });
});
