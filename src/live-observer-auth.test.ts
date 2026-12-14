import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { apply as applyHost } from "./host";
import { DEFAULT_SETTINGS } from "./fields";
import { CONTEXT_WINDOW_ROUTE } from "./contextual-inspector";

// Resolve the installed public runtime, just as the existing runtime-contract tests do.
// This uses no running service, credential, browser, or persisted session.
const require = createRequire(import.meta.url);
const { ConnectionAuthentication, HostConnectionService } = await import(require.resolve("@deepseek-ai/dsh-client-connection"));
const roots: Context[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await root.fiber.dispose(); vi.restoreAllMocks(); });

async function fixture(kind?: string) {
  const root = new Context(); roots.push(root);
  await root.plugin({ name: "test-authentication", apply(ctx: Context) { new ConnectionAuthentication(ctx); } });
  await root.plugin({ name: "test-connection", inject: ["connection.authentication"], apply(ctx: Context) { new HostConnectionService(ctx, []); } });
  const peer = { principal: { kind: "owner" }, signal: new AbortController().signal };
  const authenticate = vi.fn(() => kind === undefined ? undefined : { principal: { kind }, signal: new AbortController().signal });
  await root.plugin({ name: "test-provider", inject: ["connection.authentication"], apply(ctx: Context) {
    (ctx as any)["connection.authentication"].register({ authenticate });
  } });
  const request = () => new Request(`http://localhost${CONTEXT_WINDOW_ROUTE}?sessionId=synthetic-session`, { headers: { host: "localhost" } });
  return { root, peer, authenticate, request };
}

describe("live observer uses the actual Cordis Connection admission contract", () => {
  it("reproduces the original undeclared authentication sub-service exception", async () => {
    const f = await fixture();
    let failure: unknown;
    await f.root.plugin({ name: "test-old-observer", inject: ["connection"], apply(ctx: Context) {
      try { (ctx as any).connection.admit({ headers: f.request().headers }); } catch (error) { failure = error; }
    } });
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('cannot get property "connection.authentication" without inject');
    expect(f.authenticate).not.toHaveBeenCalled();
  });

  it.each(["owner", "scoped-future", undefined])("mounted host authorizes only an admitted owner (%s)", async kind => {
    const f = await fixture(kind);
    // Headless fixture: no storage/adapters; an admitted owner must reach availability,
    // while rejection must happen before any session lookup or initialization.
    await f.root.plugin((ctx: Context) => applyHost(ctx as never, {
      ...DEFAULT_SETTINGS, adopted: true, serverMode: "self-hosted", apiUrl: "https://synthetic.invalid",
      autoInject: "none", autoSeed: false, retainSessions: false, codeFactEnabled: false,
    }));
    let handler: any;
    await f.root.plugin({ name: "test-carrier", inject: ["connection"], apply(ctx: Context) {
      handler = (ctx as any).connection.createSharedFetchHandler("/api");
    } });
    const response = await handler.fetch(f.request(), f.peer);
    expect(response.status).toBe(kind === "owner" ? 200 : 403);
    const body = await response.json();
    expect(body).toEqual(kind === "owner" ? {
      status: "unavailable", sessionId: "synthetic-session", entries: [], selectedEntryIds: [], truncated: false, totalEntries: 0,
    } : { error: "Forbidden" });
    expect(f.authenticate).toHaveBeenCalledOnce();
    // The carrier itself still rejects non-owner peers before any exact-route callback.
    const denied = await handler.fetch(f.request(), { ...f.peer, principal: { kind: "scoped-future" } });
    expect(denied.status).toBe(403);
    expect(f.authenticate).toHaveBeenCalledOnce();
  });
});
