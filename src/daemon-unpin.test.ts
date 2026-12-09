/**
 * REGRESSION (daemon unpin) - clearing the daemon-model pick must take back every key the plugin
 * wrote, even when the profile never carried some of them.
 *
 * THE CONTRACT (src/daemon-llm.ts, `unpinDaemonLlmProfile`): a cleared pick removes the four
 * `HINDSIGHT_API_LLM_*` variables this plugin writes into the profile's `.env`, because the starter
 * persists them with `--merge` and a later spawn from anywhere else would otherwise come back on
 * the retired model. `false` is for a failure that STOPPED the cleanup (no `uvx`, a real error) --
 * not for a key that is simply absent.
 *
 * THE BUG. `hindsight-embed profile remove-env` exits 1 with `Error: Key '<NAME>' not found in
 * profile '<NAME>'` for a key the profile does not have -- the ordinary case, since the plugin only
 * wrote the values the resolved model carried (a subscription provider or a gateway without a
 * BASE_URL has neither `..._BASE_URL` nor `..._API_KEY`). The old loop returned on that first exit
 * and left MODEL pinned, so the next spawn resurrected the retired model.
 */
import { describe, expect, it } from "vitest";
import { DAEMON_LLM_ENV, unpinDaemonLlmProfile } from "./daemon-llm";

/** A profile .env, as the embed CLI keeps it: key -> value. */
function profileWith(keys: string[]): Map<string, string> {
  return new Map(keys.map((key) => [key, `value-of-${key}`]));
}

/**
 * A stand-in for `uvx hindsight-embed@latest profile remove-env <profile> <KEY>` that behaves like
 * hindsight_embed/cli.py: a present key exits 0, a missing key exits 1 with the CLI's own message.
 */
function embedCli(profile: Map<string, string>, opts: { status?: number; stderr?: string } = {}) {
  const attempts: string[] = [];
  const run = (command: string, args: string[]): { status: number | null; stderr?: string } => {
    expect(command).toBe("uvx");
    const key = args[args.length - 1] ?? "";
    attempts.push(key);
    if (opts.status !== undefined) return { status: opts.status, stderr: opts.stderr };
    if (!profile.has(key)) {
      return { status: 1, stderr: `Error: Key '${key}' not found in profile 'coding-agent'` };
    }
    profile.delete(key);
    return { status: 0 };
  };
  return { run, attempts };
}

describe("clearing a daemon pick unpins every key this plugin wrote", () => {
  it("removes the two keys a subscription-provider pick actually wrote", () => {
    const profile = profileWith([DAEMON_LLM_ENV.provider, DAEMON_LLM_ENV.model]);
    const cli = embedCli(profile);
    const complete = unpinDaemonLlmProfile("coding-agent", cli.run);
    expect([...profile.keys()]).toEqual([]);
    expect(complete).toBe(true);
    // Every key was considered, including the two that were never there.
    expect(cli.attempts).toEqual(Object.values(DAEMON_LLM_ENV));
  });

  it("treats a profile that never carried any of the four keys as already clean", () => {
    const cli = embedCli(profileWith([]));
    expect(unpinDaemonLlmProfile("coding-agent", cli.run)).toBe(true);
    expect(cli.attempts).toEqual(Object.values(DAEMON_LLM_ENV));
  });

  it("treats a profile that does not exist as nothing to remove", () => {
    const cli = embedCli(profileWith([]), {
      status: 1,
      stderr: "Error: Profile 'coding-agent' does not exist.",
    });
    expect(unpinDaemonLlmProfile("coding-agent", cli.run)).toBe(true);
    expect(cli.attempts).toEqual(Object.values(DAEMON_LLM_ENV));
  });

  // CONTROL: a real failure is still a failure, and still reported. The loop must not walk past it.
  it("still reports a genuine failure to remove a key", () => {
    const profile = profileWith(Object.values(DAEMON_LLM_ENV));
    const cli = embedCli(profile, { status: 2, stderr: "uvx: failed to create environment" });
    expect(unpinDaemonLlmProfile("coding-agent", cli.run)).toBe(false);
    expect(profile.size).toBe(4);
  });

  // CONTROL (pinned by daemon-llm.test.ts): exit 1 with no recognized message stays a failure.
  it("keeps a bare exit 1 without the CLI's missing-key message a failure", () => {
    const cli = embedCli(profileWith([]), { status: 1 });
    expect(unpinDaemonLlmProfile("coding-agent", cli.run)).toBe(false);
  });

  it("keeps an unrelated exit-1 message a failure too", () => {
    const cli = embedCli(profileWith([]), { status: 1, stderr: "Error: something else broke" });
    expect(unpinDaemonLlmProfile("coding-agent", cli.run)).toBe(false);
  });
});
