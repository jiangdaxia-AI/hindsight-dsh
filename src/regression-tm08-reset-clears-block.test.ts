/**
 * REGRESSION (DSH-TM-08) — a reset must clear the refusal it just made stale.
 *
 * THE CONTRACT. `saveBlocked` is "Why Save is refusing right now" — the claim about the save this
 * page would make NOW. `stage()` and `resetField()` clear it; `resetStagedField()` (the third
 * state-changing control) cleared `failed`/`savedAt`/`saveNote` but not `saveBlocked`. After a
 * refused self-hosted save, putting the mode back on its factory default (daemon) left
 * "Self-hosted needs an endpoint" on screen and Save blocked, about a mode the user had just left.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { DEFAULT_SETTINGS, NAMESPACE, SECRET_FIELD } from "./fields";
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

afterEach(() => {
  vi.useRealTimers();
  globalThis.sessionStorage?.clear?.();
});

describe("DSH-TM-08 resetStagedField drops the refusal it makes wrong", () => {
  it("clears the endpoint block after the mode is put back to the factory default", async () => {
    const scope = new FakeScope({ serverMode: "daemon" });
    const { card, face } = controllerFor(scope);
    card.stage("serverMode", "self-hosted"); // no endpoint staged or saved
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBe("endpoint");
    face.resetStagedField("serverMode"); // back to the factory default (daemon)
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.saveBlocked).toBeUndefined();
    expect(scope.value.serverMode).toBe("daemon");
  });

  it("control: stage() still clears a block without a reset", () => {
    const scope = new FakeScope({ serverMode: "daemon" });
    const { card, face } = controllerFor(scope);
    card.stage("serverMode", "self-hosted");
    card.stage("serverMode", "daemon");
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBeUndefined();
  });
});
