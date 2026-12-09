/**
 * `hindsight doctor` — the bind verdict is the NEWEST bind event in the log tail.
 *
 * Invariant (`src/inspect.ts`, `collectDoctor`; README: `doctor` = "plugin self-check: bind line";
 * `DoctorReport.bind` = "the last bind line, or the last bind FAILURE — the one thing this report
 * exists to surface"): the verdict describes the plugin that is running NOW.
 *
 * The tail is a shared file: a test run and every restart append to it, so a single old
 * "failed to bind" line (there were 224 of them in the live log, the last 1.4 s BEFORE a successful
 * bind) used to win over a later success and report a healthy plugin as FAILED. The second case
 * here is the detection this must not lose: a failure AFTER the last success is still a failure.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { collectDoctor, createInspectApi, type InspectDeps } from "./inspect";

const TMP = mkdtempSync(join(tmpdir(), "doctor-bind-order-"));

/** The deps a doctor run needs, with the plugin log under this test's own directory. */
function depsWithLog(lines: string[]): InspectDeps {
  const logs = mkdtempSync(join(TMP, "logs-"));
  const plugin = join(logs, "plugin.log");
  writeFileSync(plugin, [...lines, ""].join("\n"));
  return {
    api: createInspectApi({ apiUrl: "http://127.0.0.1:9", req: async () => { throw new Error("offline probe"); } }),
    policy: { current: "probe-bank", allowed: ["probe-bank"] },
    cfg: resolveConfig({ bankId: "probe-bank", serverMode: "self-hosted", apiUrl: "http://127.0.0.1:9" }),
    directory: TMP,
    bankId: "probe-bank",
    files: { plugin, diag: join(logs, "diag.jsonl"), usage: join(logs, "usage.jsonl"), config: join(logs, "absent.json") },
  };
}

describe("doctor: the bind verdict is the newest bind event", () => {
  it("a success AFTER a failure is the event that describes the running plugin", async () => {
    const deps = depsWithLog([
      `2026-12-08T19:00:00.000Z INFO  [dsh] memory plugin bound {"mode":"self-hosted","enabled":true}`,
      // A test run (or a transient start attempt) shares this log; this line is not the running state.
      `2026-12-08T19:55:42.425Z ERROR [dsh] hindsight: memory disabled — the plugin failed to bind: bind exploded`,
      `2026-12-08T19:55:43.039Z INFO  [dsh] memory plugin bound {"mode":"daemon","enabled":true,"daemonModels":1}`,
      `2026-12-08T19:55:43.441Z INFO  [dsh] memory plugin bound {"mode":"daemon","enabled":true,"daemonModels":1}`,
    ]);
    const report = await collectDoctor(deps);
    expect(report.bind?.error).toBeUndefined();
    expect(report.bind?.at).toBe("2026-12-08T19:55:43.441Z");
  });

  it("still reports a failure that came AFTER the last success (the detection must survive)", async () => {
    const deps = depsWithLog([
      `2026-12-08T19:00:00.000Z INFO  [dsh] memory plugin bound {"mode":"self-hosted"}`,
      `2026-12-08T19:10:00.000Z INFO  [dsh] memory plugin bound {"mode":"daemon"}`,
      `2026-12-08T19:20:00.000Z ERROR [dsh] hindsight: memory disabled — the plugin failed to bind: EADDRINUSE`,
    ]);
    const report = await collectDoctor(deps);
    expect(report.bind?.error).toContain("EADDRINUSE");
    expect(report.bind?.at).toBeUndefined();
  });
});
