/**
 * What the settings page must NOT do — the regressions that made this file necessary.
 *
 * The page used to render the schema's defaults (a local daemon on 9077, no bank) even when the
 * effective configuration came from `~/.hindsight/coding-agent.json` (a shared server on 8888, a
 * named bank), and one click of its setup button adopted those defaults over the file. Both halves
 * are tested here against a SPARSE settings document — which is what a profile that was never saved
 * actually holds — and against the resolved configuration the host publishes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsOp, SettingsScope, SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
import { EFFECTIVE_RETRY_LIMIT, EFFECTIVE_RETRY_MS, HindsightCardController } from "./controller";
import { CONFIG_CLIENT_ROUTE, type EffectiveConfigPayload } from "../config-contract";
import { DEFAULT_SETTINGS, NAMESPACE } from "../fields";

/**
 * A settings document that holds ONLY what was written — no defaults merged in.
 *
 * That is the shape the Host serves for a profile nobody has saved, and it is the one where the
 * defaults used to leak through: every `undefined` field fell back to the schema's daemon.
 */
class SparseScope implements SettingsScope {
  readonly writes: SettingsOp[][] = [];
  value: Record<string, unknown>;
  user: Record<string, unknown> = {};
  writable = true;
  status: SettingsScopeSnapshot["status"] = "ready";
  revision = 1;

  constructor(value: Record<string, unknown> = {}) {
    this.value = { ...value };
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

/** The answer the host's config route gives for the shared multi-harness setup this profile uses. */
const IN_FORCE: EffectiveConfigPayload = {
  ok: true,
  source: "file",
  serverMode: "self-hosted",
  enabled: true,
  apiUrl: "http://127.0.0.1:8888",
  bankId: "hermes-personal",
  bankIdTemplate: "coding-agent::{gitProject}",
  autoInject: "recall",
  autoInjectEveryTurn: true,
  injectTimeoutMs: 40000,
  autoRecallTypes: "world+experience",
  autoRecallBudget: "mid",
  autoRecallMaxTokens: 4000,
  recallOptions: { types: ["world", "experience"], budget: "mid", max_tokens: 4000, include: { entities: null } },
  recallToolBudget: "high",
  recallToolMaxTokens: 9000,
  retainSessions: true,
  compactionAware: true,
  autoSeed: false,
  optInOnly: false,
  codeFactEnabled: false,
  rehydrateMode: "handle",
  logLevel: "info",
  apiPort: 9077,
};

/** Serve one config answer, and record every call so a test can prove a READ only. */
function serveConfig(payload: unknown = IN_FORCE) {
  const calls: Array<{ url: string; method: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string }) => {
      calls.push({ url, method: init?.method ?? "GET" });
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
  return calls;
}

function controllerFor(scope: SparseScope) {
  const card = new HindsightCardController(scope, { configForms: { get: () => scope } } as never);
  return { card, face: card.inject() };
}

/** Let the fired-and-forgotten config read land. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("settings page safety", () => {
  it("reads the config in force with a GET, and writes nothing while doing it", async () => {
    const calls = serveConfig();
    const scope = new SparseScope();
    const { face } = controllerFor(scope);
    await settle();
    expect(calls).toEqual([{ url: CONFIG_CLIENT_ROUTE, method: "GET" }]);
    // Opening a settings page must never write a profile, adopt defaults or ask for a service.
    expect(scope.writes).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().setupPending).toBe(false);
  });

  it("shows the shared config file's values instead of the local-daemon defaults", async () => {
    serveConfig();
    const scope = new SparseScope();
    const { face } = controllerFor(scope);
    await settle();
    const state = face.hooks.hindsightCard.getSnapshot();
    expect(state.serverMode).toBe("self-hosted");
    expect(state.autoInject).toBe("recall");
    expect(state.autoInjectEveryTurn).toBe(true);
    expect(state.effective?.apiUrl).toBe("http://127.0.0.1:8888");
    expect(state.effective?.bankId).toBe("hermes-personal");
    expect(state.effective?.injectTimeoutMs).toBe(40000);
    expect(state.effective?.source).toBe("file");
  });

  it("keeps every untouched setting when the first save adopts the page", async () => {
    serveConfig();
    const scope = new SparseScope();
    const { card, face } = controllerFor(scope);
    await settle();
    card.stage("retainSessions", false);
    await face.save();
    const ops = scope.writes.flat();
    const set = (field: string): unknown => ops.find((op) => op.op === "set" && op.path[0] === field && "value" in op);
    const valueOf = (field: string): unknown => {
      const op = ops.find((candidate) => candidate.op === "set" && candidate.path[0] === field);
      return op !== undefined && "value" in op ? op.value : undefined;
    };
    expect(set("adopted")).toBeDefined();
    expect(valueOf("adopted")).toBe(true);
    // The user's edit…
    expect(valueOf("retainSessions")).toBe(false);
    // …and everything they did not touch, taken from the configuration in force rather than from
    // the page's defaults.
    expect(valueOf("serverMode")).toBe("self-hosted");
    expect(valueOf("autoInject")).toBe("recall");
    expect(valueOf("autoInjectEveryTurn")).toBe(true);
    expect(valueOf("injectTimeoutMs")).toBe(40000);
    expect(valueOf("autoSeed")).toBe(false);
    expect(valueOf("logLevel")).toBe("info");
    // The endpoint stays the file's: it is not copied into the page's layer, so a later edit of the
    // shared config still moves the server.
    expect(ops.some((op) => op.op === "set" && op.path[0] === "apiUrl")).toBe(false);
    expect(ops.some((op) => op.op === "set" && op.path[0] === "bankId")).toBe(false);
  });

  it("does not move an external server to a local daemon without the switch intent", async () => {
    serveConfig();
    const scope = new SparseScope();
    const { face } = controllerFor(scope);
    await settle();
    await face.runSetup();
    expect(scope.writes).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().setupPending).toBe(false);
  });

  it("asks before a bank change and refuses to save until it is confirmed", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();
    face.edit("bankId", "another-bank");
    await face.save();
    expect(scope.writes).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "bankId",
      from: "hermes-personal",
      to: "another-bank",
    });
    face.confirmPending();
    await face.save();
    expect(scope.value.bankId).toBe("another-bank");
  });

  it("cancels the confirmation by restoring the value in force", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();
    face.edit("bankId", "typo-bank");
    await face.save();
    face.cancelPending();
    await face.save();
    expect(scope.writes).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().pending).toBeUndefined();
  });

  it("reports the reachability probe's result instead of claiming it", async () => {
    serveConfig();
    const scope = new SparseScope();
    const { face } = controllerFor(scope);
    await settle();
    // The library route answers with this envelope; `checkEndpoint` reads the same route.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ok: true, libraries: [], total: 0, hidden: 0, endpoint: "http://127.0.0.1:8888", serverMode: "self-hosted", disabled: false, fetchedAt: new Date().toISOString() }), { status: 200 }))
    );
    await face.checkEndpoint();
    expect(face.hooks.hindsightCard.getSnapshot().check.status).toBe("ok");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    await face.checkEndpoint();
    expect(face.hooks.hindsightCard.getSnapshot().check.status).toBe("error");
  });

  it("still adopts when the host has no config route (an older build), without inventing values", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 }))
    );
    const scope = new SparseScope();
    const { card, face } = controllerFor(scope);
    await settle();
    card.stage("autoInjectEveryTurn", true);
    await face.save();
    const ops = scope.writes.flat();
    expect(ops).toEqual([
      { op: "set", path: ["adopted"], value: true },
      { op: "set", path: ["autoInjectEveryTurn"], value: true },
    ]);
  });
});

describe("a transient effective-config read", () => {
  const ok = () =>
    new Response(JSON.stringify(IN_FORCE), { status: 200, headers: { "content-type": "application/json" } });

  it("tries again once when the host half was not up yet, then shows the config in force", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          calls.push(url);
          if (calls.length === 1) throw new Error("host half not up yet");
          return ok();
        })
      );
      const { face } = controllerFor(new SparseScope());
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([CONFIG_CLIENT_ROUTE]);
      expect(face.hooks.hindsightCard.getSnapshot().effective).toBeUndefined();
      await vi.advanceTimersByTimeAsync(EFFECTIVE_RETRY_MS);
      expect(calls).toEqual([CONFIG_CLIENT_ROUTE, CONFIG_CLIENT_ROUTE]);
      expect(face.hooks.hindsightCard.getSnapshot().effective?.bankId).toBe("hermes-personal");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry a 404 — an older host half will not grow the route in a second", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          calls.push(url);
          return new Response("not found", { status: 404 });
        })
      );
      const { face } = controllerFor(new SparseScope());
      await vi.advanceTimersByTimeAsync(EFFECTIVE_RETRY_MS * 4);
      expect(calls.length).toBe(1);
      expect(face.hooks.hindsightCard.getSnapshot().effective).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up after a bounded number of reads instead of polling a host that keeps failing", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          calls.push(url);
          return new Response("boom", { status: 500 });
        })
      );
      controllerFor(new SparseScope());
      await vi.advanceTimersByTimeAsync(EFFECTIVE_RETRY_MS * 6);
      expect(calls.length).toBe(1 + EFFECTIVE_RETRY_LIMIT);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the pending retry when the page goes away", async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          calls.push(url);
          throw new Error("host half not up yet");
        })
      );
      const { card } = controllerFor(new SparseScope());
      await vi.advanceTimersByTimeAsync(0);
      card.dispose();
      await vi.advanceTimersByTimeAsync(EFFECTIVE_RETRY_MS * 4);
      expect(calls.length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The read is fire-and-forget, so it can still be in flight when the page unmounts. A rejection
   * that lands afterwards must not arm a timer nobody will ever clear.
   */
  it("does not arm a retry when an in-flight read fails after the page is gone", async () => {
    vi.useFakeTimers();
    try {
      let fail!: (reason: Error) => void;
      const calls: string[] = [];
      const pending = new Promise<Response>((_resolve, reject) => {
        fail = reject;
      });
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
          calls.push(url);
          return pending;
        })
      );
      const { card } = controllerFor(new SparseScope());
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.length).toBe(1);
      card.dispose();
      fail(new Error("host half not up yet"));
      await vi.advanceTimersByTimeAsync(EFFECTIVE_RETRY_MS * 4);
      expect(calls.length).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Same race on the other completion path: a non-ok response that arrives after `dispose` used to
   * schedule the retry regardless, which made the dead controller issue one more GET.
   */
  it("does not arm a retry when an in-flight read returns an error status after the page is gone", async () => {
    vi.useFakeTimers();
    try {
      let release!: (response: Response) => void;
      const calls: string[] = [];
      const pending = new Promise<Response>((resolve) => {
        release = resolve;
      });
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
          calls.push(url);
          return calls.length === 1 ? pending : Promise.resolve(new Response("boom", { status: 500 }));
        })
      );
      const { card } = controllerFor(new SparseScope());
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.length).toBe(1);
      card.dispose();
      release(new Response("boom", { status: 500 }));
      await vi.advanceTimersByTimeAsync(EFFECTIVE_RETRY_MS * 4);
      expect(calls.length).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
