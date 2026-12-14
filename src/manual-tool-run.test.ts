import { createRequire } from "node:module";
import { Context, Service } from "@deepseek-ai/cordis";
import { describe, expect, it, vi } from "vitest";
import { apply as applyHost } from "./host";
import { DEFAULT_SETTINGS } from "./fields";
import { handleManualToolRunRequest as handle, MANUAL_TOOL_RUN_BYTES, type ManualRunDeps, type ManualRunAgent, validManualToolArgs } from "./manual-tool-run";
const schema = { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 10 }, types: { type: "array", items: { type: "string", enum: ["world"] }, minItems: 1, maxItems: 3 } }, required: ["query"] };
function fixture() {
  const controller = new AbortController();
  const agent = { runMaintenance: vi.fn(async (task: (signal: AbortSignal) => Promise<unknown>) => task(controller.signal)) as ReturnType<typeof vi.fn> & ManualRunAgent["runMaintenance"] };
  const execute = vi.fn(async (options: { calls: Array<{ id: string }> }) => ({ results: [{ callId: options.calls[0].id, result: { isError: false, value: "private result" } }] }));
  const deps: ManualRunDeps = { authorize: vi.fn(() => true), disabledTools: vi.fn(() => []), agents: { get: vi.fn(() => agent), withInitiator: vi.fn((_agent, task) => task()) }, tools: { schemas: vi.fn(() => [{ name: "hindsight_search_pages", parameters: schema }]), executable: vi.fn(() => ({})), execute } };
  return { deps, agent, execute, controller };
}
function post(value: unknown = { sessionId: "live", tool: "hindsight_search_pages", args: { query: "hello" } }, headers: Record<string, string> = {}, signal?: AbortSignal) {
  return new Request("http://localhost/api/hindsight/tools/run", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof value === "string" ? value : JSON.stringify(value), signal });
}
describe("owner manual tool lane", () => {
  it.each(["owner", "scoped-future", undefined])("mounts with actual Cordis authentication scope (%s)", async kind => {
    const require = createRequire(import.meta.url);
    const { ConnectionAuthentication, HostConnectionService } = await import(require.resolve("@deepseek-ai/dsh-client-connection"));
    const root = new Context();
    try {
      await root.plugin({ name: "auth", apply(ctx: Context) { new ConnectionAuthentication(ctx); } });
      await root.plugin({ name: "connection", inject: ["connection.authentication"], apply(ctx: Context) { new HostConnectionService(ctx, []); } });
      const { deps, execute } = fixture();
      class Agents extends Service { constructor(ctx: Context) { super(ctx, "agents"); } get = deps.agents.get; withInitiator = deps.agents.withInitiator; }
      class Tools extends Service { constructor(ctx: Context) { super(ctx, "tools"); } schemas = deps.tools.schemas; executable = deps.tools.executable; execute = deps.tools.execute; }
      await root.plugin({ name: "agents", apply(ctx: Context) { new Agents(ctx); } });
      await root.plugin({ name: "tools", apply(ctx: Context) { new Tools(ctx); } });
      const authenticate = vi.fn(() => kind === undefined ? undefined : { principal: { kind }, signal: new AbortController().signal });
      await root.plugin({ name: "provider", inject: ["connection.authentication"], apply(ctx: Context) { (ctx as any)["connection.authentication"].register({ authenticate }); } });
      await root.plugin((ctx: Context) => applyHost(ctx as never, { ...DEFAULT_SETTINGS, adopted: true, serverMode: "self-hosted", apiUrl: "https://synthetic.invalid", autoInject: "none", autoSeed: false, retainSessions: false, codeFactEnabled: false }));
      let handler: any;
      await root.plugin({ name: "carrier", inject: ["connection"], apply(ctx: Context) { handler = (ctx as any).connection.createSharedFetchHandler("/api"); } });
      const request = post(undefined, { host: "localhost" });
      const response = await handler.fetch(request, { principal: { kind: "owner" }, signal: new AbortController().signal });
      expect(response.status).toBe(kind === "owner" ? 200 : 403);
      expect(execute).toHaveBeenCalledTimes(kind === "owner" ? 1 : 0);
      expect(authenticate).toHaveBeenCalledOnce();
    } finally { await root.fiber.dispose(); }
  });
  it("GET is metadata only; POST executes native pipeline with arguments JSON and initiator", async () => {
    const { deps, execute, agent } = fixture();
    const metadata = await handle(new Request("http://localhost/api/hindsight/tools/run?sessionId=live"), deps);
    expect(await metadata.json()).toMatchObject({ ok: true, tools: [{ name: "hindsight_search_pages", parameters: schema }] });
    expect(execute).not.toHaveBeenCalled(); expect(agent.runMaintenance).not.toHaveBeenCalled();
    const response = await handle(post(), deps);
    expect(await response.json()).toMatchObject({ ok: true, output: "private result", truncated: false });
    expect(execute).toHaveBeenCalledOnce(); expect(deps.agents.withInitiator).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0][0]).toMatchObject({ agent, calls: [{ type: "tool-call", name: "hindsight_search_pages", arguments: '{"query":"hello"}' }] });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
  it("fails closed for unauthorized admissions and origins before looking up agents", async () => {
    const { deps, execute } = fixture();
    vi.mocked(deps.authorize).mockReturnValue(false);
    expect((await handle(post(), deps)).status).toBe(403);
    expect(deps.agents.get).not.toHaveBeenCalled();
    vi.mocked(deps.authorize).mockReturnValue(true);
    expect((await handle(post(undefined, { origin: "https://evil.example" }), deps)).status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });
  it.each([null, [], {}, { sessionId: "live", tool: "bash", args: {} }, { sessionId: "live", tool: "hindsight_search_pages", args: [], extra: true }, '{"sessionId":"live","tool":"hindsight_search_pages","args":{"__proto__":{}}}'])('rejects invalid envelope %j', async value => {
    const { deps, execute } = fixture(); expect((await handle(post(value), deps)).status).toBe(400); expect(execute).not.toHaveBeenCalled();
  });
  it.each([{ query: 1 }, { query: "x", unknown: 1 }, { query: "x", limit: 0 }, { query: "x", limit: 1.5 }, { query: "x", limit: 11 }, { query: "x", types: [] }, { query: "x", types: ["bad"] }, { query: "x", types: null }, {}])("validates actual schema before execution %j", async args => {
    const { deps, execute } = fixture(); expect((await handle(post({ sessionId: "live", tool: "hindsight_search_pages", args }), deps)).status).toBe(400); expect(execute).not.toHaveBeenCalled();
  });
  it("rejects disabled, missing, busy and absent tools without execution", async () => {
    const { deps, execute, agent } = fixture();
    vi.mocked(deps.disabledTools).mockReturnValue(["hindsight_search_pages"]);
    expect((await handle(post(), deps)).status).toBe(403);
    vi.mocked(deps.disabledTools).mockReturnValue([]); vi.mocked(deps.tools.executable).mockReturnValue(undefined);
    expect((await handle(post(), deps)).status).toBe(403);
    vi.mocked(deps.agents.get).mockReturnValue(undefined);
    expect((await handle(post(), deps)).status).toBe(404);
    vi.mocked(deps.agents.get).mockReturnValue(agent); agent.runMaintenance.mockImplementation(() => { throw Error("sensitive busy details"); });
    expect(await (await handle(post(), deps)).json()).toEqual({ ok: false, error: "busy" });
    expect(execute).not.toHaveBeenCalled();
  });
  it("bounds input including streams without content length", async () => {
    const { deps, execute } = fixture(); const response = await handle(post("x".repeat(MANUAL_TOOL_RUN_BYTES + 1)), deps);
    expect(response.status).toBe(413); expect(execute).not.toHaveBeenCalled();
  });
  it("sanitizes thrown and native tool errors and allows a subsequent run", async () => {
    const { deps, execute } = fixture();
    execute.mockRejectedValueOnce(Error("credential=secret"));
    expect(await (await handle(post(), deps)).json()).toEqual({ ok: false, error: "execution_failed" });
    execute.mockImplementationOnce(async options => ({ results: [{ callId: options.calls[0].id, result: { isError: true, value: "secret" } }] }));
    expect(await (await handle(post(), deps)).json()).toEqual({ ok: false, error: "execution_failed" });
    expect((await handle(post(), deps)).status).toBe(200);
  });
  it("bounds serialized UTF8 and escaped output", async () => {
    const { deps, execute } = fixture();
    execute.mockImplementationOnce(async options => ({ results: [{ callId: options.calls[0].id, result: { isError: false, value: '\u0000😀'.repeat(MANUAL_TOOL_RUN_BYTES) } }] }));
    const response = await handle(post(), deps); const text = await response.text();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MANUAL_TOOL_RUN_BYTES); expect(JSON.parse(text).truncated).toBe(true);
  });
  it("fuses request cancellation without claiming writes were undone", async () => {
    const { deps, execute } = fixture(); const abort = new AbortController();
    execute.mockImplementationOnce(async options => { abort.abort(); return { results: [{ callId: options.calls[0].id, result: { isError: false, value: "completed write" } }] }; });
    expect(await (await handle(post(undefined, {}, abort.signal), deps)).json()).toEqual({ ok: false, error: "cancelled" });
    expect((execute.mock.calls[0][0] as unknown as { signal: AbortSignal }).signal.aborted).toBe(true);
    expect((await handle(post(), deps)).status).toBe(200);
  });
  it("rechecks changed disabled preferences inside maintenance", async () => {
    const { deps, agent, execute } = fixture();
    agent.runMaintenance.mockImplementation(async task => {
      vi.mocked(deps.disabledTools).mockReturnValue(["hindsight_search_pages"]);
      return task(new AbortController().signal);
    });
    expect((await handle(post(), deps)).status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });
  it("rejects unsupported schema constraints fail-closed", () => {
    expect(validManualToolArgs({ ...schema, oneOf: [] }, { query: "x" })).toBe(false);
    expect(validManualToolArgs(schema, { query: "x", limit: 2, types: ["world"] })).toBe(true);
  });
});
