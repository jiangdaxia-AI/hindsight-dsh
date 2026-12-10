/**
 * REGRESSION (DSH-TM-09) — the setup answer is identified by the status changing, not by two clocks.
 *
 * THE CONTRACT. `SetupStatus.at` is "Epoch ms of this write. The page uses it to tell a new answer
 * from the one it already showed". The page instead compared that HOST stamp with its own
 * `setupRequestedAt` (`setup.at >= this.setupRequestedAt`) — two clocks on machines that need not
 * agree. dsh web is served over HTTP and opened from other machines: a host clock behind hid a
 * finished run forever ("starting..." then "press again"), and a host clock ahead showed the
 * PREVIOUS run's status as this click's answer.
 *
 * THE FIX. The page records the `at` that was already on screen when it asked and accepts a status
 * whose `at` is a DIFFERENT write — identity, not ordering across clocks. Both skew directions and
 * the same-clock control are driven with fake timers; nothing depends on wall time.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { DEFAULT_SETTINGS, NAMESPACE, SECRET_FIELD } from "./fields";
import { serializeSetupStatus } from "./setup-types";
import { HindsightCardController } from "./client/controller";

class FakeScope implements SettingsScope {
  value: Record<string, unknown>;
  user: Record<string, unknown> = {};
  writable = true;
  status: SettingsScopeSnapshot["status"] = "ready";
  revision = 1;
  private readonly listeners = new Set<() => void>();
  constructor(value: Record<string, unknown> = {}) {
    this.value = { ...DEFAULT_SETTINGS, ...value };
  }
  getSnapshot(): SettingsScopeSnapshot {
    return {
      status: this.status,
      value: this.value,
      base: { ...DEFAULT_SETTINGS },
      user: this.user,
      revision: this.revision,
      writable: this.writable,
      mode: "host",
    };
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async set(field: string, value: unknown): Promise<boolean> {
    return this.mutate([{ op: "set", path: [field], value }]);
  }
  async unset(field: string): Promise<boolean> {
    return this.mutate([{ op: "unset", path: [field] }]);
  }
  async mutate(ops: SettingsOp[]): Promise<boolean> {
    for (const op of ops) {
      if (op.op === "set" && op.path.length === 1) this.value[op.path[0]!] = op.value;
      if (op.op === "unset" && op.path.length === 1) delete this.value[op.path[0]!];
    }
    this.revision += 1;
    for (const listener of [...this.listeners]) listener();
    return true;
  }
}

const mirror = () => ({
  getSnapshot: () => ({ view: { namespaces: [{ ns: NAMESPACE, secrets: [{ path: [SECRET_FIELD], set: true }] }] } }),
  subscribe: () => () => {},
});
const controllerFor = (scope: FakeScope) => {
  const card = new HindsightCardController(scope, { configForms: { get: () => scope, describe: () => mirror() } } as never);
  return { card, face: card.inject() };
};
const at = Date.parse("2027-03-01T09:00:10.000Z");

afterEach(() => {
  vi.useRealTimers();
  globalThis.sessionStorage?.clear?.();
});

describe("DSH-TM-09 the setup answer is identified without comparing two clocks", () => {
  it("sees a finished run whose host clock is an hour behind the page", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const scope = new FakeScope({ serverMode: "daemon" });
    const { face } = controllerFor(scope);
    await face.runSetup();
    await scope.mutate([
      {
        op: "set",
        path: ["setupStatus"],
        value: serializeSetupStatus({
          at: at - 3_600_000,
          phase: "ok",
          code: "ok",
          steps: [{ id: "uv", ok: true }, { id: "model", ok: true }, { id: "service", ok: true }],
        }),
      },
    ]);
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.setupPending).toBe(false);
    expect(state.setupUnanswered).toBe(false);
    expect(state.setup?.phase).toBe("ok");
  });

  it("does not take a previous run's status as this click's answer when the host is ahead", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const scope = new FakeScope({ serverMode: "daemon" });
    // What the PREVIOUS run wrote, stamped on a host clock ten minutes ahead of the page.
    scope.value.setupStatus = serializeSetupStatus({
      at: at + 600_000,
      phase: "failed",
      code: "uv-missing",
      steps: [{ id: "uv", ok: false }],
    });
    const { face } = controllerFor(scope);
    await face.runSetup();
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.setupPending).toBe(true);
    expect(state.setup?.phase).toBe("failed"); // still shown as what it is: a previous failure
  });

  it("control: a status written after the click is the answer, on the same clock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const scope = new FakeScope({ serverMode: "daemon" });
    const { face } = controllerFor(scope);
    await face.runSetup();
    await scope.mutate([
      { op: "set", path: ["setupStatus"], value: serializeSetupStatus({ at: at + 1_000, phase: "ok", code: "ok", steps: [] }) },
    ]);
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.setupPending).toBe(false);
    expect(state.setup?.phase).toBe("ok");
  });
});
