/**
 * REGRESSION (DSH-TM-05) — a restart must be OBSERVED, not assumed from the old daemon's answer.
 *
 * THE CONTRACT. `setup.ts` step 4: "/health is polled until it answers, so 'started' never means
 * 'probably fine'", and the success status's `service` block names the provider/model "in force".
 * On `restart` the runner asked for the stop/start (detached) and then polled `/health` from the
 * first tick — but the process being replaced keeps answering until its stop completes, so the
 * FIRST successful probe could be the OLD daemon. The run then emitted phase "ok" with the NEW
 * model, and the page's model text (and the daemon's spend) stayed on the retired route: exactly
 * the drift the restart path exists to close.
 *
 * THE FIX. After asking for a restart, the runner waits until the port stops answering (the old
 * instance is gone) before it may accept a healthy answer. A restart that never completes ends in
 * `failed`, naming what was actually seen.
 *
 * The clock and every step are injected, and the only ordering used is the state of the fake port —
 * no sleeps and no wall-clock assumptions.
 */
import { describe, expect, it } from "vitest";
import { runSetup, type DaemonModel, type SetupDeps } from "./setup";

const model: DaemonModel = { provider: "deepseek", model: "regression-next", source: "choice: r::regression-next" };

function deps(overrides: Partial<SetupDeps>): SetupDeps {
  let clock = 10_000;
  return {
    settings: { serverMode: "daemon" },
    env: {},
    publish: () => {},
    ensureUv: () => ({ alreadyOnPath: true }),
    hasUvx: () => true,
    installUv: async () => ({ ok: true }),
    resolveHarnessModel: async () => undefined,
    resolveChosenModel: async () => model,
    daemonTarget: () => ({ apiUrl: "http://127.0.0.1:9077", port: 9077 }),
    needsRestart: () => true,
    startDaemon: () => {},
    healthy: async () => false,
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    waitMs: 5_000,
    pollMs: 250,
    ...overrides,
  };
}

describe("DSH-TM-05 a restart is observed, not assumed", () => {
  it("does not report ok while the daemon being replaced is the one answering", async () => {
    let oldAnswers = true; // the pre-restart daemon is up — that is why a restart is needed
    let newUp = false;
    const status = await runSetup(
      deps({
        startDaemon: () => {}, // the stop/start is requested but never completes
        healthy: async () => oldAnswers || newUp,
      })
    );
    expect(oldAnswers && !newUp).toBe(true); // the port provably only ever had the old process
    expect(status.phase).not.toBe("ok");
    expect(status.code).toBe("unhealthy");
  });

  it("reports ok once the old instance is gone and a new one answers", async () => {
    let phase: "old" | "down" | "new" = "old";
    const status = await runSetup(
      deps({
        startDaemon: () => {
          phase = "down"; // the stop really happens, as daemon-start.ts does before start()
        },
        healthy: async () => {
          if (phase === "down") {
            phase = "new";
            return false; // first probe observes the outage
          }
          return true; // then the new instance answers
        },
      })
    );
    expect(status.phase).toBe("ok");
    expect(status.steps.find((step) => step.id === "service")?.detail).toContain("restarted");
  });

  it("control: a first start accepts the service it started, with no outage required", async () => {
    let up = false;
    const status = await runSetup(
      deps({
        needsRestart: () => false,
        startDaemon: () => {
          up = true;
        },
        healthy: async () => up,
      })
    );
    expect(status.phase).toBe("ok");
    expect(status.steps.find((step) => step.id === "service")?.detail).toContain("started");
  });
});
