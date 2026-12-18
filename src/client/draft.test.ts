/**
 * The draft a user has typed but not saved, and the guard that protects it.
 *
 * The host renders `{open && <SettingsPanel/>}` and mounts only the active section, so closing the
 * destroy-the-section path runs on every close (header button, mask click, Escape). It offers a
 * section `close` only — there is no before-close hook to veto. Two plugin-only consequences are
 * pinned here:
 *
 *   - the leave guard must live on the CONTROLLER (one per page), not on the section component, or
 *     a closed dialog leaves a dirty draft with no `beforeunload` listener;
 *   - the draft itself is mirrored into `sessionStorage` (never a secret, never a confirmation), so
 *     a page reload restores the work instead of discarding it. The host dialog is NOT modified.
 *
 * `react` is not needed here: these tests drive the controller and the plugin `apply` entrypoint,
 * not a rendered tree.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SettingsOp,
  SettingsScope,
  SettingsScopeSnapshot,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { HindsightCardController } from "./controller";
import { apply } from "./index";
import { DEFAULT_SETTINGS, NAMESPACE, SECRET_FIELD } from "../fields";

class MemoryStorage {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  /** Every stored value, for assertions that a secret never reached storage. */
  values(): string[] {
    return [...this.map.values()];
  }
}

class FakeScope implements SettingsScope {
  readonly writes: SettingsOp[][] = [];
  writable = true;
  revision = 1;
  constructor(
    public value: Record<string, unknown> = { adopted: true, bankId: "hermes-personal" },
    public user: Record<string, unknown> = {}
  ) {}
  getSnapshot(): SettingsScopeSnapshot {
    return {
      status: "ready",
      value: this.value,
      base: { ...DEFAULT_SETTINGS },
      user: this.user,
      revision: this.revision,
      writable: this.writable,
      mode: "host",
    };
  }
  subscribe(): () => void {
    return () => {};
  }
  async set(field: string, value: unknown): Promise<boolean> {
    return this.mutate([{ op: "set", path: [field], value }]);
  }
  async unset(field: string): Promise<boolean> {
    return this.mutate([{ op: "unset", path: [field] }]);
  }
  async mutate(ops: SettingsOp[]): Promise<boolean> {
    this.writes.push(ops);
    for (const op of ops) {
      if (op.op === "set" && op.path.length === 1) this.value[op.path[0]!] = op.value;
      if (op.op === "unset" && op.path.length === 1) delete this.value[op.path[0]!];
    }
    this.revision += 1;
    return true;
  }
}

function controllerFor(scope: FakeScope) {
  const card = new HindsightCardController(scope, { configForms: { get: () => scope } } as never);
  return { card, face: card.inject() };
}

function stubNoConfigRoute(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("not found", { status: 404 }))
  );
}

const guardListeners = new Set<unknown>();
function stubWindow(): void {
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: unknown) => {
      if (type === "beforeunload") guardListeners.add(listener);
    },
    removeEventListener: (type: string, listener: unknown) => {
      if (type === "beforeunload") guardListeners.delete(listener);
    },
  });
}

/**
 * A stand-in for the browser plugin context `apply` receives. It keeps the registered slot
 * definition (so a test can call its `inject`) and the effect cleanups.
 */
function fakeClientContext(scope: FakeScope) {
  const cleanups: Array<() => void> = [];
  let definition: Record<string, unknown> | undefined;
  const ctx = {
    locale: {
      bind: () => (key: string) => key,
      register: () => () => {},
    },
    slots: {
      inject: (_name: string, register: () => unknown) => register(),
      register: (candidate: Record<string, unknown>) => {
        definition = candidate;
        return () => {};
      },
    },
    configForms: {
      get: () => scope,
      whileServed: (_names: string[], register: (served: Set<string>) => (() => void) | void) => {
        const dispose = register(new Set([NAMESPACE]));
        return typeof dispose === "function" ? dispose : () => {};
      },
    },
    effect: (callback: () => (() => void) | void) => {
      const cleanup = callback();
      if (typeof cleanup === "function") cleanups.push(cleanup);
      return () => {};
    },
  };
  return {
    ctx,
    cleanups,
    definition: () => definition,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  guardListeners.clear();
  vi.useRealTimers();
});

describe("unsaved draft survives a closed dialog and a reload", () => {
  it("mirrors non-secret edits into sessionStorage and restores them on the next controller", async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const first = controllerFor(new FakeScope());
    first.face.edit("bankId", "another-bank");
    first.card.stage("retainSessions", false);
    first.card.stage("logLevel", "debug");
    expect(storage.length).toBeGreaterThan(0);
    first.card.dispose();

    // A page reload: a new scope and a new controller in the same tab.
    const second = controllerFor(new FakeScope());
    const state = second.face.hooks.hindsightCard.getSnapshot();
    expect(state.dirty).toBe(true);
    expect(state.bankId.text).toBe("another-bank");
    expect(state.retainSessions).toBe(false);
    expect(state.logLevel).toBe("debug");
    // A restored draft is a DRAFT: nothing was written, and no confirmation came back with it.
    expect(second.face.hooks.hindsightCard.getSnapshot().pending).toBeUndefined();

    // The restored bank move is still a move, so Save asks before it lands.
    await second.face.save();
    const afterAsk = second.face.hooks.hindsightCard.getSnapshot();
    expect(afterAsk.pending).toMatchObject({
      field: "bankId",
      from: "hermes-personal",
      to: "another-bank",
    });
  });

  it("restores a factory reset as a reset, and still asks before the move lands", async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const first = controllerFor(new FakeScope({ adopted: true, bankId: "hermes-personal" }));
    first.face.resetField("bankId");
    expect(first.face.hooks.hindsightCard.getSnapshot().bankId.text).toBe(DEFAULT_SETTINGS.bankId);
    first.card.dispose();

    const second = controllerFor(new FakeScope({ adopted: true, bankId: "hermes-personal" }));
    const state = second.face.hooks.hindsightCard.getSnapshot();
    expect(state.bankId.text).toBe(DEFAULT_SETTINGS.bankId);
    expect(state.factoryResets).toContain("bankId");
    expect(state.pending).toBeUndefined();

    await second.face.save();
    expect(second.face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "bankId",
      from: "hermes-personal",
      to: "",
    });
  });

  it("never stores the token or a confirmation", async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const { face } = controllerFor(new FakeScope());
    face.edit(SECRET_FIELD, "tok_super_secret");
    face.edit("bankId", "another-bank");
    await face.save();
    face.confirmPending();

    const raw = storage.values().join("\n");
    expect(raw).not.toContain("tok_super_secret");
    expect(raw).not.toContain("bankIdConfirmed");
    expect(raw).not.toContain("apiUrlConfirmed");
  });

  it("clears the stored draft when the save lands", async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const { face } = controllerFor(new FakeScope());
    face.edit("bankId", "another-bank");
    await face.save();
    face.confirmPending();
    await face.save();

    expect(storage.length).toBe(0);
  });

  it("clears the stored draft when it is discarded", async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const { face } = controllerFor(new FakeScope());
    face.edit("bankId", "another-bank");
    face.discard();

    expect(storage.length).toBe(0);
  });

  it("does not restore a server-mode pick, because its confirmation was not saved with it", async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const first = controllerFor(new FakeScope({ adopted: true, serverMode: "self-hosted" }));
    first.face.requestStage("serverMode", "daemon");
    expect(first.face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "serverMode",
    });
    first.card.dispose();

    const second = controllerFor(new FakeScope({ adopted: true, serverMode: "self-hosted" }));
    const state = second.face.hooks.hindsightCard.getSnapshot();
    expect(state.serverMode).toBe("self-hosted");
    expect(state.pending).toBeUndefined();
    expect(state.dirty).toBe(false);
  });

  // G-13: a draft is only valid for the document it was written against. These three pin the TTL,
  // the revision fence and the banner that makes a restore visible instead of silent.
  it("discards a draft from another revision, and labels a restored one", async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const first = controllerFor(new FakeScope());
    first.face.edit("bankId", "another-bank");
    first.card.dispose();
    expect(storage.length).toBe(1);
    const draft = storage.getItem(`${NAMESPACE}:settings-draft:v2`) as string;

    // Another tab (or a save elsewhere) moved the document on: revision 9 vs the draft's 1.
    const moved = new FakeScope();
    moved.revision = 9;
    const second = controllerFor(moved);
    const state = second.face.hooks.hindsightCard.getSnapshot();
    expect(state.bankId.text).toBe("hermes-personal");
    expect(state.dirty).toBe(false);
    expect(state.draftRestored).toBe(false);
    // The mismatched draft is dropped, not kept around to be replayed by the next load.
    expect(storage.length).toBe(0);

    // Same revision: the draft is restored, and the page SAYS it was restored.
    storage.setItem(`${NAMESPACE}:settings-draft:v2`, draft);
    const third = controllerFor(new FakeScope());
    const restored = third.face.hooks.hindsightCard.getSnapshot();
    expect(restored.bankId.text).toBe("another-bank");
    expect(restored.draftRestored).toBe(true);
  });

  it("discards a draft older than a day", async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const first = controllerFor(new FakeScope());
    first.face.edit("bankId", "another-bank");
    first.card.dispose();

    const raw = JSON.parse(storage.getItem(`${NAMESPACE}:settings-draft:v2`) as string) as Record<string, unknown>;
    raw.savedAt = Date.now() - 25 * 60 * 60 * 1_000;
    storage.setItem(`${NAMESPACE}:settings-draft:v2`, JSON.stringify(raw));

    const second = controllerFor(new FakeScope());
    expect(second.face.hooks.hindsightCard.getSnapshot().bankId.text).toBe("hermes-personal");
    expect(second.face.hooks.hindsightCard.getSnapshot().draftRestored).toBe(false);
  });

  it("ignores a corrupted draft rather than failing to build the page", () => {
    const storage = new MemoryStorage();
    storage.setItem(`${NAMESPACE}:settings-draft:v2`, "{not json");
    vi.stubGlobal("sessionStorage", storage);
    stubNoConfigRoute();

    const { face } = controllerFor(new FakeScope());
    expect(face.hooks.hindsightCard.getSnapshot().dirty).toBe(false);
    expect(face.hooks.hindsightCard.getSnapshot().bankId.text).toBe("hermes-personal");
  });
});

describe("the leave guard belongs to the page, not the panel", () => {
  it("stays armed while the dialog is closed and follows dirty/discard", () => {
    const storage = new MemoryStorage();
    vi.stubGlobal("sessionStorage", storage);
    stubWindow();
    stubNoConfigRoute();

    const scope = new FakeScope();
    const { ctx, cleanups, definition } = fakeClientContext(scope);
    apply(ctx as never);

    // The section is never mounted: that is the point. Closing the host dialog unmounts it, and the
    // guard must not die with it.
    expect(guardListeners.size).toBe(0);
    const inject = definition()?.inject as unknown as () => ReturnType<HindsightCardController["inject"]>;
    const face = inject();
    face.edit("bankId", "another-bank");
    expect(guardListeners.size).toBe(1);

    face.discard();
    expect(guardListeners.size).toBe(0);

    face.edit("bankId", "another-bank");
    expect(guardListeners.size).toBe(1);
    for (const cleanup of cleanups) cleanup();
    expect(guardListeners.size).toBe(0);
  });
});


describe("attention draft lifecycle", () => {
  it("restores all public attention fields but never restores an embedding credential", () => {
    const storage = new MemoryStorage(); vi.stubGlobal("sessionStorage", storage); stubNoConfigRoute();
    const first = controllerFor(new FakeScope());
    first.face.edit("contextualAttentionFocusEntries", "4");
    first.face.edit("contextualAttentionSelectedEntries", "20");
    first.face.edit("contextualAttentionMaxEntries", "200");
    first.face.edit("contextualAttentionTimeoutMs", "2500");
    first.face.edit("contextualAttentionEndpoint", "https://embedding.example/v1");
    first.face.edit("contextualAttentionModel", "custom-model");
    first.face.edit("contextualAttentionApiKey", "never-restore-embedding-secret");
    first.face.stage("contextualAttentionEnabled", true);
    expect(storage.values().join("")).not.toContain("never-restore-embedding-secret"); first.card.dispose();
    const second = controllerFor(new FakeScope());
    try {
      const state = second.face.hooks.hindsightCard.getSnapshot();
      expect(state.contextualAttentionFocusEntries?.text).toBe("4"); expect(state.contextualAttentionSelectedEntries?.text).toBe("20");
      expect(state.contextualAttentionMaxEntries?.text).toBe("200"); expect(state.contextualAttentionTimeoutMs?.text).toBe("2500");
      expect(state.contextualAttentionEndpoint?.text).toBe("https://embedding.example/v1"); expect(state.contextualAttentionModel?.text).toBe("custom-model");
      expect(state.contextualAttentionEnabled).toBe(true); expect(state.contextualAttentionApiKey?.text).toBe("");
      second.face.discard(); expect(storage.length).toBe(0);
    } finally { second.card.dispose(); }
  });
});
