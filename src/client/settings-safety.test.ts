import { AUTORECALL_DEFAULTS } from "../autorecall-fields";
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
import { SettingsFormModel, type SettingsOp, type SettingsScope, type SettingsScopeSnapshot } from "@deepseek-ai/dsh-client-ui-primitives";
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
  autoInject: "pages",
  autoInjectEveryTurn: true,
  ...AUTORECALL_DEFAULTS,
  injectTimeoutMs: 40000,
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // Node exposes a real `sessionStorage`; the controller mirrors unsaved drafts there, so a test's
  // edit would otherwise be restored by the next test's controller.
  try {
    globalThis.sessionStorage?.clear();
  } catch {
    // Storage disabled: nothing was persisted in the first place.
  }
});

describe("settings page safety", () => {
  it.each(["", "https://api.hindsight.vectorize.io"])("does not make unrelated Autorecall saves repair a pre-existing endpoint (%s)", async (apiUrl) => {
    serveConfig({ ...IN_FORCE, apiUrl, apiUrlExplicit: false });
    const scope = new SparseScope();
    const { card, face } = controllerFor(scope);
    await settle();
    card.stage("contextualEnabled", true);
    await face.save();
    expect(scope.writes.flat().filter(op => op.path[0] !== "ownedFields")).toEqual([
      { op: "set", path: ["contextualEnabled"], value: true },
    ]);
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBeUndefined();
    expect(scope.value).not.toHaveProperty("apiUrl");
    expect(scope.value).not.toHaveProperty("serverMode");
    card.dispose();
  });
  it.each(["saved", "inherited"])("saves Autorecall without mounting Connection and preserves its %s target", async (layer) => {
    serveConfig({ ...IN_FORCE, apiUrlExplicit: true });
    const connection = { apiUrl: IN_FORCE.apiUrl, bankId: IN_FORCE.bankId, apiToken: "stored-secret" };
    const scope = new SparseScope(layer === "saved" ? { ...connection, adopted: true } : {});
    const { card, face } = controllerFor(scope);
    await settle();
    // The native model reads the scope directly; it does not require field components to mount.
    // No React Connection fields are rendered in this controller-only Autorecall save.
    card.stage("contextualEnabled", true);
    await face.save();
    expect(scope.writes.flat().filter(op => op.path[0] !== "ownedFields")).toEqual([
      { op: "set", path: ["contextualEnabled"], value: true },
    ]);
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBeUndefined();
    if (layer === "saved") expect(scope.value).toMatchObject(connection);
    card.dispose();
  });

  it("does not infer clears from blank untouched form projections", async () => {
    serveConfig({ ...IN_FORCE, apiUrlExplicit: true });
    const scope = new SparseScope({ adopted: true, apiUrl: IN_FORCE.apiUrl, bankId: IN_FORCE.bankId, injectTimeoutMs: 40000 });
    const { card, face } = controllerFor(scope);
    await settle();
    // Defensive stale-projection test, NOT a claim that the native model lazily registers fields.
    // The installed native model reads snapshots synchronously; blank presentation is never intent.
    const nativeField = SettingsFormModel.prototype.field;
    vi.spyOn(SettingsFormModel.prototype, "field").mockImplementation(function (this: SettingsFormModel, field: string) {
      const state = nativeField.call(this, field);
      return { ...state, text: "" };
    });
    card.stage("contextualEnabled", true);
    await face.save();
    expect(scope.writes.flat().filter(op => op.path[0] !== "ownedFields")).toEqual([
      { op: "set", path: ["contextualEnabled"], value: true },
    ]);
    expect(scope.value.apiUrl).toBe(IN_FORCE.apiUrl);
    expect(scope.value.bankId).toBe(IN_FORCE.bankId);
    expect(scope.value.injectTimeoutMs).toBe(40000);
    card.dispose();
  });

  it("still blocks an explicit URL clear when it would fall through to Cloud", async () => {
    serveConfig({ ...IN_FORCE, apiUrlExplicit: true, pageFields: ["apiUrl"], targetFallback: { serverMode: "self-hosted", apiUrl: "", bankId: IN_FORCE.bankId, bankIdTemplate: IN_FORCE.bankIdTemplate } });
    const scope = new SparseScope({ adopted: true, apiUrl: IN_FORCE.apiUrl, bankId: IN_FORCE.bankId });
    const { card, face } = controllerFor(scope);
    await settle();
    face.edit("apiUrl", "");
    card.stage("contextualEnabled", true);
    await face.save();
    expect(scope.writes).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBe("endpoint");
    expect(scope.value.apiUrl).toBe(IN_FORCE.apiUrl);
    card.dispose();
  });
  it.each([undefined, "https://api.hindsight.vectorize.io", "not-a-url"])("does not clear a self-hosted URL into an unknown, Cloud or malformed fallback (%s)", async fallbackUrl => {
    serveConfig({ ...IN_FORCE, apiUrlExplicit: true, pageFields: ["apiUrl"],
      ...(fallbackUrl === undefined ? {} : { targetFallback: { apiUrl: fallbackUrl, bankId: IN_FORCE.bankId, bankIdTemplate: IN_FORCE.bankIdTemplate } }),
    });
    const scope = new SparseScope({ ownedFields: '["apiUrl"]', apiUrl: IN_FORCE.apiUrl });
    const { card, face } = controllerFor(scope);
    await settle();
    face.edit("apiUrl", "");
    await face.save();
    face.confirmPending();
    await face.save();
    expect(scope.writes).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().saveBlocked).toBe("endpoint");
    expect(scope.value.apiUrl).toBe(IN_FORCE.apiUrl);
    card.dispose();
  });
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
    expect(state.autoInject).toBe("pages");
    expect(state.autoInjectEveryTurn).toBe(true);
    expect(state.contextualEnabled).toBe(false);
    expect(state.effective?.apiUrl).toBe("http://127.0.0.1:8888");
    expect(state.effective?.bankId).toBe("hermes-personal");
    expect(state.effective?.injectTimeoutMs).toBe(40000);
    expect(state.effective?.source).toBe("file");
  });

  it("writes the one switch the user changed, and leaves every untouched field to the file", async () => {
    serveConfig();
    const scope = new SparseScope();
    const { card, face } = controllerFor(scope);
    await settle();
    card.stage("retainSessions", false);
    await face.save();
    const ops = scope.writes.flat();
    const values = ops.filter((op) => op.path[0] !== "ownedFields");
    // The user's edit, and only it.
    expect(values).toEqual([{ op: "set", path: ["retainSessions"], value: false }]);
    // No whole-page marker and no copy of the values in force: a first save used to pin twelve
    // fields the user never touched, so later edits of the shared file stopped reaching memory.
    expect(ops.some((op) => op.path[0] === "adopted")).toBe(false);
    for (const untouched of ["serverMode", "autoInject", "autoInjectEveryTurn", "injectTimeoutMs", "autoSeed", "logLevel"]) {
      expect({ untouched, written: ops.some((op) => op.path[0] === untouched) }).toEqual({ untouched, written: false });
    }
    // What the page supplies is exactly the switch it saved, and the page says so.
    expect(scope.value.ownedFields).toBe(JSON.stringify(["retainSessions"]));
    expect(face.hooks.hindsightCard.getSnapshot().adoptedNow).toBe(true);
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

  it("cancels the confirmation by restoring the saved value, not by clearing it", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal" });
    // The saved bank is also the user's stored override. A cancel that stages a CLEAR would make a
    // later Save delete that bank even though the user only dismissed the prompt.
    scope.user = { bankId: "hermes-personal" };
    const { face } = controllerFor(scope);
    await settle();
    face.edit("bankId", "typo-bank");
    await face.save();
    face.cancelPending();
    expect(face.hooks.hindsightCard.getSnapshot().bankId.text).toBe("hermes-personal");
    await face.save();
    expect(scope.writes).toEqual([]);
    expect(scope.value.bankId).toBe("hermes-personal");
    expect(face.hooks.hindsightCard.getSnapshot().pending).toBeUndefined();
  });

  /**
   * The reported bug: the field's Reset link asked the HOST form to reset it, which stages the
   * inherited/base value — i.e. the configuration in force (`recall`, `40000`, the shared bank).
   * A user asking for defaults got their own effective config back. Reset must carry the plugin's
   * schema default, and it must not silently move memory when that default is a blank connection.
   */
  it("resets a value field to the schema default instead of the value in force", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal", injectTimeoutMs: 40000 });
    const { face } = controllerFor(scope);
    await settle();
    // Opening still shows what memory is using; that part is correct.
    expect(face.hooks.hindsightCard.getSnapshot().effective?.injectTimeoutMs).toBe(40000);

    face.resetField("injectTimeoutMs");
    const reset = face.hooks.hindsightCard.getSnapshot();
    expect(reset.injectTimeoutMs.text).toBe(String(DEFAULT_SETTINGS.injectTimeoutMs));
    expect(reset.injectTimeoutMs.text).not.toBe("40000");
    expect(reset.factoryResets).toContain("injectTimeoutMs");

    await face.save();
    expect(scope.value.injectTimeoutMs).toBe(DEFAULT_SETTINGS.injectTimeoutMs);
  });

  it("resets a bank to the factory blank, and still asks before memory moves", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();

    face.resetField("bankId");
    const reset = face.hooks.hindsightCard.getSnapshot();
    expect(reset.bankId.text).toBe(DEFAULT_SETTINGS.bankId);
    expect(reset.factoryResets).toContain("bankId");

    // The bank in force is the shared one, so clearing the page value is a move: no write yet.
    await face.save();
    expect(scope.writes).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "bankId",
      from: "hermes-personal",
      to: "",
    });

    face.confirmPending();
    await face.save();
    expect(scope.value.bankId).toBeUndefined();
    expect(face.hooks.hindsightCard.getSnapshot().factoryResets).toEqual([]);
  });

  it("resets an endpoint to the factory blank, and still asks before moving to a known inherited server", async () => {
    serveConfig({ ...IN_FORCE, apiUrlExplicit: true, targetFallback: {
      apiUrl: "http://127.0.0.1:9999", bankId: IN_FORCE.bankId, bankIdTemplate: IN_FORCE.bankIdTemplate,
    } });
    const scope = new SparseScope({
      adopted: true,
      bankId: "hermes-personal",
      apiUrl: "http://127.0.0.1:8888",
    });
    const { face } = controllerFor(scope);
    await settle();

    face.resetField("apiUrl");
    expect(face.hooks.hindsightCard.getSnapshot().apiUrl.text).toBe(DEFAULT_SETTINGS.apiUrl);
    await face.save();
    expect(scope.writes).toEqual([]);
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "apiUrl",
      from: "http://127.0.0.1:8888",
      to: "http://127.0.0.1:9999",
    });

    face.confirmPending();
    await face.save();
    expect(scope.value.apiUrl).toBeUndefined();
  });

  it("publishes the real factory defaults next to the effective values", async () => {
    serveConfig();
    const scope = new SparseScope();
    const { face } = controllerFor(scope);
    await settle();
    const state = face.hooks.hindsightCard.getSnapshot();
    // The effective view is the file's…
    expect(state.effective?.bankId).toBe("hermes-personal");
    expect(state.effective?.injectTimeoutMs).toBe(40000);
    // …and the default view is the schema's, never a copy of it.
    expect(state.factoryDefaults.bankId).toBe(DEFAULT_SETTINGS.bankId);
    expect(state.factoryDefaults.injectTimeoutMs).toBe(DEFAULT_SETTINGS.injectTimeoutMs);
    expect(state.factoryResets).toEqual([]);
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

  it("writes only the edited switch when the host has no config route (an older build)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 }))
    );
    const scope = new SparseScope();
    const { card, face } = controllerFor(scope);
    await settle();
    card.stage("autoInjectEveryTurn", true);
    await face.save();
    // No resolved read to copy values from, and none invented: the switch the user changed, plus the
    // manifest naming it. "Nothing to compare against" is not a reason to pin the page.
    expect(scope.writes.flat()).toEqual([
      { op: "set", path: ["autoInjectEveryTurn"], value: true },
      { op: "set", path: ["ownedFields"], value: JSON.stringify(["autoInjectEveryTurn"]) },
    ]);
  });

  /**
   * A confirmation names a FROM -> TO pair. It is consent for THAT move, not a reusable "bank edits
   * are allowed" switch: a later edit to a different value must ask again, or one click of Confirm
   * authorizes every future bank/endpoint move on the page.
   */
  it("asks again when the bank changes to a third value after a confirmation", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankId", "another-bank");
    await face.save();
    face.confirmPending();
    await face.save();
    expect(scope.value.bankId).toBe("another-bank");
    const writesAfterFirst = scope.writes.length;

    // The confirmed pair was hermes-personal -> another-bank. A different value is a different move.
    face.edit("bankId", "third-bank");
    await face.save();

    expect(scope.writes.length).toBe(writesAfterFirst);
    expect(scope.value.bankId).toBe("another-bank");
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "bankId",
      // The first save made another-bank the value in force; the third value moves FROM there.
      from: "another-bank",
      to: "third-bank",
    });
  });

  it("asks again when the endpoint changes to a third value after a confirmation", async () => {
    serveConfig();
    const scope = new SparseScope({
      adopted: true,
      bankId: "hermes-personal",
      apiUrl: "http://127.0.0.1:8888",
    });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("apiUrl", "http://10.0.0.5:8888");
    await face.save();
    face.confirmPending();
    await face.save();
    expect(scope.value.apiUrl).toBe("http://10.0.0.5:8888");
    const writesAfterFirst = scope.writes.length;

    face.edit("apiUrl", "http://evil.example:8888");
    await face.save();

    expect(scope.writes.length).toBe(writesAfterFirst);
    expect(scope.value.apiUrl).toBe("http://10.0.0.5:8888");
    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "apiUrl",
      // The first save made 10.0.0.5 the value in force; the third value moves FROM there.
      from: "http://10.0.0.5:8888",
      to: "http://evil.example:8888",
    });
  });

  it("keeps a confirmation across a failed write, so a retry does not ask again", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankId", "another-bank");
    await face.save();
    face.confirmPending();

    // The host is momentarily unavailable: the first write is refused.
    const realMutate = SparseScope.prototype.mutate.bind(scope);
    scope.mutate = async () => false;
    await face.save();
    expect(face.hooks.hindsightCard.getSnapshot().failed).toBe(true);

    // The same confirmed value is retried after the host recovers: consent has not been spent, so
    // Save must not turn a retry into a second confirmation prompt.
    scope.mutate = realMutate;
    await face.save();
    expect(scope.value.bankId).toBe("another-bank");
    expect(face.hooks.hindsightCard.getSnapshot().pending).toBeUndefined();
  });

  it("forgets a standing confirmation when the move is cancelled", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankId", "another-bank");
    await face.save();
    face.confirmPending();

    // A later move is raised and cancelled: the earlier consent does not survive the cancellation.
    face.edit("bankId", "third-bank");
    await face.save();
    face.cancelPending();
    face.edit("bankId", "another-bank");
    await face.save();

    expect(face.hooks.hindsightCard.getSnapshot().pending).toMatchObject({
      field: "bankId",
      to: "another-bank",
    });
    expect(scope.writes.some((ops) => ops.some((op) => op.path[0] === "bankId"))).toBe(false);
  });

  it("does not ask when the confirmed value is re-picked and is the value in force", async () => {
    serveConfig();
    const scope = new SparseScope({ adopted: true, bankId: "hermes-personal" });
    const { face } = controllerFor(scope);
    await settle();

    face.edit("bankId", "another-bank");
    await face.save();
    face.confirmPending();
    // Back to the value in force: this is not a move, and the confirmation guard must not block it.
    face.edit("bankId", "hermes-personal");
    await face.save();

    expect(face.hooks.hindsightCard.getSnapshot().pending).toBeUndefined();
    expect(scope.writes.some((ops) => ops.some((op) => op.path[0] === "bankId"))).toBe(false);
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
