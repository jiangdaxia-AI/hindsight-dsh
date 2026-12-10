/**
 * REGRESSION (daemon model endpoint) - a daemon started against one endpoint must be restarted when
 * the page moves to another, even when provider and model name are identical.
 *
 * THE CONTRACT. `needsRestartFor` exists so that "the page changed the pick" becomes the one action
 * that can make it real: the daemon reads its model from the environment at startup and the starter
 * only starts on a dead port. `DaemonModel` is provider + model + baseUrl + apiKey, and baseUrl is
 * exactly what `applyDaemonLlmEnv` writes into `HINDSIGHT_API_LLM_BASE_URL` (src/daemon-llm.ts).
 * `routeProvider` collapses every custom-endpoint route to provider "openai", so two gateways that
 * advertise the same model id produce the same provider/model key.
 *
 * THE BUG. The recorded `SetupServiceFacts` carried no endpoint and `modelKey` compared only
 * provider/model. A pick that moved from gateway A to gateway B found the port healthy,
 * `needsRestart` returned false, and the run reported the new route as applied while the daemon
 * kept calling the old one.
 */
import { describe, expect, it } from "vitest";
import { needsRestartFor, runSetup, type DaemonModel, type SetupDeps } from "./setup";
import { parseSetupStatus, serializeSetupStatus, type SetupStatus } from "./setup-types";

const GW_A = "http://gateway-a.internal:4000/v1";
const GW_B = "http://gateway-b.internal:4000/v1";

function model(baseUrl: string, overrides: Partial<DaemonModel> = {}): DaemonModel {
  return { provider: "openai", model: "deepseek-v4", baseUrl, apiKey: "k", source: "models/openai-compat/a", ...overrides };
}

/** Deps for one setup run against a healthy local service. */
function depsFor(
  chosen: DaemonModel,
  opts: { healthy?: boolean; restart?: boolean; started?: Array<{ restart?: boolean }> } = {}
): SetupDeps {
  return {
    settings: { serverMode: "daemon" },
    env: {},
    publish: () => {},
    ensureUv: () => ({ alreadyOnPath: true }),
    hasUvx: () => true,
    installUv: async () => ({ ok: true }),
    resolveChosenModel: async () => chosen,
    resolveHarnessModel: async () => undefined,
    daemonTarget: () => ({ apiUrl: "http://127.0.0.1:9077", port: 9077 }),
    needsRestart: () => opts.restart ?? false,
    startDaemon: (_model, startOpts) => {
      opts.started?.push({ restart: startOpts?.restart });
    },
    healthy: async () => opts.healthy ?? true,
    sleep: async () => {},
    now: () => 1_000,
    waitMs: 10,
    pollMs: 1,
  };
}

describe("the endpoint is part of the daemon model identity", () => {
  it("records a sanitized endpoint identity, never credentials or query", async () => {
    const status = await runSetup(
      depsFor(model("http://user:secret@gw-a.internal:4000/v1?api_key=SECRET#frag"))
    );
    expect(status.phase).toBe("ok");
    expect(status.service?.baseUrl).toBe("http://gw-a.internal:4000/v1");
    // The status travels through the settings document: no userinfo, query or fragment may ride it.
    const persisted = JSON.stringify(status);
    expect(persisted).not.toContain("SECRET");
    expect(persisted).not.toContain("secret");
    expect(persisted).not.toContain("user:");
  });

  it("asks for a restart when the same model moves to another endpoint", () => {
    expect(needsRestartFor(model(GW_A), model(GW_B))).toBe(true);
  });

  it("asks for a restart when only the path differs on the same origin", () => {
    expect(needsRestartFor(model("http://gw.internal:4000/v1"), model("http://gw.internal:4000/openai/v1"))).toBe(true);
  });

  it("does not restart for the same route resolved twice, even with rotated credentials", () => {
    expect(
      needsRestartFor(
        model("http://user:one@gw.internal:4000/v1?token=a"),
        model("http://user:two@gw.internal:4000/v1?token=b")
      )
    ).toBe(false);
  });

  // CONTROL: a status written before this fix has no endpoint. It must fail open, not restart.
  it("leaves a legacy status without an endpoint alone", () => {
    const legacy = { provider: "openai", model: "deepseek-v4", source: "models/openai-compat/a" };
    expect(needsRestartFor(legacy, model(GW_B))).toBe(false);
  });

  // CONTROL: the comparisons the function already made must not change.
  it("still restarts when the model itself changed", () => {
    expect(needsRestartFor(model(GW_A), model(GW_A, { model: "other-model" }))).toBe(true);
  });

  it("still reports no restart for the same route, or with no record at all", () => {
    expect(needsRestartFor(model(GW_A), model(GW_A))).toBe(false);
    expect(needsRestartFor(undefined, model(GW_A))).toBe(false);
  });

  it("end to end: a second run on another endpoint restarts the daemon", async () => {
    // First run adopts a healthy daemon and records the endpoint it was started against.
    const first: SetupStatus = await runSetup(depsFor(model(GW_A)));
    expect(first.service?.baseUrl).toBe("http://gateway-a.internal:4000/v1");

    // Second run, wired exactly as the host wires it: the last recorded service against the model
    // about to be applied.
    const started: Array<{ restart?: boolean }> = [];
    let probes = 0;
    const second = await runSetup({
      ...depsFor(model(GW_B), { started }),
      // The restart stops the old daemon before starting the new one (daemon-start.ts): the first
      // probe observes the outage, the next the service that replaced it. A port that never goes
      // down is not a restart, and src/regression-tm05-setup-restart.test.ts pins that.
      healthy: async () => {
        probes += 1;
        return probes > 1;
      },
      needsRestart: (chosen: DaemonModel) =>
        needsRestartFor(parseSetupStatus(serializeSetupStatus(first))?.service, chosen),
    });
    expect(started).toEqual([{ restart: true }]);
    expect(second.phase).toBe("ok");
    expect(second.service?.baseUrl).toBe("http://gateway-b.internal:4000/v1");
  });

  it("end to end: the same endpoint resolved again is left running", async () => {
    const first = await runSetup(depsFor(model(GW_A)));
    const started: Array<{ restart?: boolean }> = [];
    await runSetup({
      ...depsFor(model(GW_A), { started }),
      needsRestart: (chosen: DaemonModel) =>
        needsRestartFor(parseSetupStatus(serializeSetupStatus(first))?.service, chosen),
    });
    expect(started).toEqual([]);
  });
});
