/**
 * The `banks.<id>` section's connection overrides, through `applyBankConfig`.
 *
 * The one defect class worth a file of its own: `apiUrl` is DERIVED from `serverMode` + `apiPort`,
 * so a bank section naming only `serverMode` re-derives the URL too. The old derivation keyed on
 * the GLOBAL cfg's mode, and a global daemon mode meant `cfg.apiUrl` was dropped as "derived" —
 * which resolved a bank that said only `{ "serverMode": "self-hosted" }` onto the CLOUD default,
 * silently repointing that bank's memory at a different service. The derivation now keeps the
 * effective URL unless the patch itself moves to daemon, where the port is the truth instead.
 */
import { describe, expect, it } from "vitest";
import {
  applyBankConfig,
  DEFAULT_RECALL_TOOL_TIMEOUT_MS,
  DEFAULT_REFLECT_TIMEOUT_MS,
  DEFAULT_REFLECT_TOOL_TIMEOUT_MS,
  loadConfig,
  readEnvConfig,
  type Config,
} from "./config";

/** A daemon-mode global config, as a settings page that picked the local service resolves to. */
function daemonGlobal(overrides: Record<string, unknown> = {}): Config {
  return loadConfig({
    // An empty path layer keeps the file out of the test; the object below is the whole config.
    path: "/nonexistent-hs-config-test/coding-agent.json",
    overrides: { serverMode: "daemon", apiPort: 9077, ...overrides },
  });
}

describe("the recall tool's deadline", () => {
  const none = "/nonexistent-hs-config-test/coding-agent.json";

  it("defaults to 120s rather than the 20s the tool used to hard-code", () => {
    // 20s was below the measured `budget: "mid"` recall latency of a populated bank (21–25s), so
    // the tool aborted on every call there. The default has to clear that.
    expect(DEFAULT_RECALL_TOOL_TIMEOUT_MS).toBe(120_000);
    expect(loadConfig({ path: none, overrides: {} }).recallTimeoutMs).toBe(DEFAULT_RECALL_TOOL_TIMEOUT_MS);
  });

  it("takes an explicit value from the config file layer and from the environment", () => {
    expect(loadConfig({ path: none, overrides: { recallTimeoutMs: 45_000 } }).recallTimeoutMs).toBe(45_000);
    expect(readEnvConfig({ HINDSIGHT_RECALL_TIMEOUT_MS: "90000" }).recallTimeoutMs).toBe(90_000);
  });

  it("falls back to the default when the value cannot be a deadline", () => {
    // `AbortSignal.timeout(-5)` throws, so a negative or NaN value must not reach it: a typo is a
    // default, not a tool that fails every call.
    for (const value of [-5, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(loadConfig({ path: none, overrides: { recallTimeoutMs: value } }).recallTimeoutMs, String(value)).toBe(
        DEFAULT_RECALL_TOOL_TIMEOUT_MS,
      );
    }
  });
});

describe("the admin bank list", () => {
  const none = "/nonexistent-hs-config-test/coding-agent.json";

  it("is empty by default, so the admin surfaces reach only the configured bank", () => {
    expect(loadConfig({ path: none, overrides: {} }).manageBanks).toEqual([]);
  });

  it("keeps usable ids, trims them and drops duplicates and junk", () => {
    const cfg = loadConfig({
      path: none,
      overrides: { manageBanks: [" coding-agent::shared ", "", "coding-agent::shared", 7] } as never,
    });
    expect(cfg.manageBanks).toEqual(["coding-agent::shared"]);
  });

  it("reads a comma-separated list from the environment", () => {
    expect(readEnvConfig({ HINDSIGHT_MANAGE_BANKS: "coding-agent::a, coding-agent::b" }).manageBanks).toEqual([
      "coding-agent::a",
      "coding-agent::b",
    ]);
  });
});

describe("a banks.<id> section's connection overrides", () => {
  it("moves a bank to self-hosted without dropping the effective URL onto the Cloud default", () => {
    const global = daemonGlobal();
    expect(global.apiUrl).toBe("http://127.0.0.1:9077"); // daemon mode derives it from the port
    const { cfg } = applyBankConfig(global, "coding-agent::x", "/repo/x");
    expect(cfg.apiUrl).toBe("http://127.0.0.1:9077"); // no bank section: unchanged
  });

  it("resolves a bank section naming only a serverMode against the effective URL, not Cloud", () => {
    // The regression: `{"banks":{"coding-agent::x":{"serverMode":"self-hosted"}}}` under a global
    // daemon mode used to yield the CLOUD default URL for that bank.
    const global = daemonGlobal({
      banks: { "coding-agent::x": { serverMode: "self-hosted" } },
    });
    const { cfg } = applyBankConfig(global, "coding-agent::x", "/repo/x");
    expect(cfg.serverMode).toBe("self-hosted");
    // Not https://api.hindsight.vectorize.io: the URL the process actually had stays in force.
    expect(cfg.apiUrl).toBe("http://127.0.0.1:9077");
  });

  it("still re-derives the loopback URL when the bank section asks for daemon by name", () => {
    const global = daemonGlobal({
      apiUrl: "https://self-hosted.example",
      serverMode: "self-hosted",
      banks: { "coding-agent::x": { serverMode: "daemon", apiPort: 9078 } },
    });
    const { cfg } = applyBankConfig(global, "coding-agent::x", "/repo/x");
    expect(cfg.serverMode).toBe("daemon");
    expect(cfg.apiUrl).toBe("http://127.0.0.1:9078");
  });
});

/**
 * `autoInjectEveryTurn` — per-message recall. The dsh settings file puts it in `harnesses.dsh`, so
 * the property that matters is that the harness LAYER carries it, not just the top level.
 */
describe("per-turn retrieval is off unless asked for", () => {
  const none = "/nonexistent-hs-config-test/coding-agent.json";

  it("defaults to false, so an existing config keeps once-per-session behaviour", () => {
    expect(loadConfig({ path: none, overrides: { autoInject: "recall" } }).autoInjectEveryTurn).toBe(false);
  });

  it("is read from the harnesses.<name> section dsh's settings file uses", () => {
    const cfg = loadConfig({
      path: none,
      harness: "dsh",
      overrides: { harnesses: { dsh: { autoInject: "recall", autoInjectEveryTurn: true } } },
    });
    expect(cfg.autoInject).toBe("recall");
    expect(cfg.autoInjectEveryTurn).toBe(true);
  });

  it("stays false for a harness section that does not name it", () => {
    const cfg = loadConfig({
      path: none,
      harness: "dsh",
      overrides: { harnesses: { dsh: { autoInject: "recall" } } },
    });
    expect(cfg.autoInjectEveryTurn).toBe(false);
  });

  it("is not turned on by a non-boolean typo", () => {
    const cfg = loadConfig({ path: none, overrides: { autoInjectEveryTurn: "yes" } as never });
    expect(cfg.autoInjectEveryTurn).toBe(false);
  });
});


describe("the reflect deadlines", () => {
  const none = "/nonexistent-hs-config-test/coding-agent.json";

  it("takes an explicit value for the hook and for the tool", () => {
    expect(loadConfig({ path: none, overrides: { reflectTimeoutMs: 300_000 } }).reflectTimeoutMs).toBe(300_000);
    expect(loadConfig({ path: none, overrides: { reflectToolTimeoutMs: 90_000 } }).reflectToolTimeoutMs).toBe(90_000);
  });

  it("falls back to the default when the hook deadline cannot be one", () => {
    // `AbortSignal.timeout(-5)` throws, so a negative or infinite value must not reach it: a typo
    // is a default, not a reflect that fails on every call.
    for (const value of [-5, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        loadConfig({ path: none, overrides: { reflectTimeoutMs: value } }).reflectTimeoutMs,
        String(value),
      ).toBe(DEFAULT_REFLECT_TIMEOUT_MS);
    }
  });

  it("falls back to the default when the tool deadline cannot be one", () => {
    // An invalid tool value inherits the ordinary rule: the raised hook deadline if it is above
    // the tool's own default, otherwise that default.
    for (const value of [-5, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        loadConfig({ path: none, overrides: { reflectToolTimeoutMs: value, reflectTimeoutMs: 300_000 } }).reflectToolTimeoutMs,
        String(value),
      ).toBe(DEFAULT_REFLECT_TOOL_TIMEOUT_MS);
      expect(
        loadConfig({ path: none, overrides: { reflectToolTimeoutMs: value, reflectTimeoutMs: 900_000 } }).reflectToolTimeoutMs,
        String(value),
      ).toBe(900_000);
    }
  });

  it("still never lowers the inherited tool deadline below its own default", () => {
    const cfg = loadConfig({ path: none, overrides: { reflectTimeoutMs: 10_000 } });
    expect(cfg.reflectTimeoutMs).toBe(10_000);
    expect(cfg.reflectToolTimeoutMs).toBe(DEFAULT_REFLECT_TOOL_TIMEOUT_MS);
  });
});
