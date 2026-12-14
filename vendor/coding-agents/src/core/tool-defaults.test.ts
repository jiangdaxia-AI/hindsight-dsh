import { describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { TOOL_DEFAULT_FIELDS, mergeToolDefaults, normalizeToolDefaults } from "./tool-defaults";
import { buildKnowledgeTools } from "./knowledge-tools";
import { HindsightClient } from "./hindsight";
import { compactionToolDefinitions, toDshParameters } from "../dsh";
const data = (result: any) => JSON.parse(result.content[0].text);
describe("safe per-tool defaults", () => {
  it("covers all fourteen tools and fails closed on malformed policy", () => {
    expect(Object.keys(TOOL_DEFAULT_FIELDS)).toHaveLength(14);
    expect(() => normalizeToolDefaults({ hindsight_recall_facts: { types: [] } })).toThrow();
    expect(() => normalizeToolDefaults({ hindsight_recall_facts: { types: ["world"], kind: "all" } })).toThrow();
    expect(() => normalizeToolDefaults({ hindsight_ingest_document: { document_id: "unsafe" } })).toThrow();
    expect(() => normalizeToolDefaults({ nonexistent: {} })).toThrow();
    expect(() => normalizeToolDefaults({ hindsight_search_pages: { limit: 1.5 } })).toThrow();
    expect(() => normalizeToolDefaults({ hindsight_diagnose: { include_environment: "false" } })).toThrow();
  });
  it("rejects prototype keys rather than silently accepting unknown policy", () => {
    expect(() => normalizeToolDefaults(JSON.parse('{"__proto__":{}}'))).toThrow();
    expect(() => normalizeToolDefaults({ constructor: {} })).toThrow();
    expect(() => normalizeToolDefaults(JSON.parse('{"hindsight_diagnose":{"__proto__":true}}'))).toThrow();
  });
  it("changes only requested status and diagnostics presentation", async () => {
    const client = { listDocumentIds: async () => new Set(), listPages: async () => ({ items: [] }), activeOperations: async () => 0 } as unknown as HindsightClient;
    const specs = buildKnowledgeTools(client, "bank", { repoDir: "/synthetic/no-repo", toolDefaults: { hindsight_sync_status: { include_details: false }, hindsight_diagnose: { include_environment: false } } });
    const sync = specs.find(s => s.name === "hindsight_sync_status")!;
    const diagnose = specs.find(s => s.name === "hindsight_diagnose")!;
    expect(data(await sync.handler({}))).toEqual({ synced: false });
    expect(data(await sync.handler({ include_details: true }))).toHaveProperty("gitlogPresent", false);
    expect(data(await diagnose.handler({}))).not.toHaveProperty("environment");
    expect(data(await diagnose.handler({ include_environment: true }))).toHaveProperty("environment");
  });
  it("preserves explicit false, selector exclusivity and canonical recall fields", () => {
    const defaults = { hindsight_recall_facts: { types: ["world"] }, hindsight_diagnose: { include_environment: true } };
    expect(mergeToolDefaults("hindsight_recall_facts", { kind: "code" }, defaults)).toEqual({ kind: "code" });
    expect(mergeToolDefaults("hindsight_diagnose", { include_environment: false }, defaults)).toEqual({ include_environment: false });
    expect(TOOL_DEFAULT_FIELDS.hindsight_recall_facts).not.toHaveProperty("budget");
    expect(TOOL_DEFAULT_FIELDS.hindsight_recall_facts).not.toHaveProperty("max_tokens");
  });
  it("publishes and invokes real option types, retaining full read content", async () => {
    const client = {
      searchKnowledgePages: vi.fn(async () => []),
      listPages: vi.fn(async () => ({ items: [{ id: "1", name: "One", description: "details" }, { id: "2", name: "Two" }] })),
      getPage: vi.fn(async () => ({ id: "1", name: "One", body: "FULL BODY", tags: ["x"], last_updated_at: "today" })),
      reflect: vi.fn(async () => "answer"),
      recallRaw: vi.fn(async () => ({ memories: [] })),
      retain: vi.fn(async () => undefined),
      captureInitiative: vi.fn(async () => ({ page_id: "p", action: "created" })),
    } as unknown as HindsightClient;
    const specs = buildKnowledgeTools(client, "bank", { recallBudget: "high", recallMaxTokens: 123, toolDefaults: {
      hindsight_search_pages: { limit: 7, timeout_ms: 999 },
      hindsight_search_knowledge_pages: { limit: 3 },
      hindsight_reflect: { budget: "low", timeout_ms: 500 },
      hindsight_recall_facts: { types: ["world"] },
    } });
    const call = (name: string, args: any) => specs.find(s => s.name === name)!.handler(args);
    for (const spec of specs) expect(() => toDshParameters(spec)).not.toThrow();
    expect(z.object(specs.find(s => s.name === "hindsight_search_pages")!.inputSchema).safeParse({ query: "q", limit: 0 }).success).toBe(false);
    await call("hindsight_search_pages", { query: "q", limit: 9 });
    expect(client.searchKnowledgePages).toHaveBeenLastCalledWith("q", { limit: 9, timeoutMs: 999 });
    await call("hindsight_search_knowledge_pages", { query: "q" });
    expect(client.searchKnowledgePages).toHaveBeenLastCalledWith("q", { limit: 3, timeoutMs: undefined });
    expect(data(await call("hindsight_list_pages", {})).items).toHaveLength(2);
    expect(data(await call("hindsight_list_pages", { limit: 1, include_descriptions: false })).items).toEqual([{ id: "1", name: "One" }]);
    expect(data(await call("hindsight_read_page", { page_id: "1", include_metadata: false }))).toEqual({ id: "1", name: "One", body: "FULL BODY" });
    await call("hindsight_reflect", { query: "q", budget: "high" });
    expect(client.reflect).toHaveBeenLastCalledWith("q", { budget: "high", timeoutMs: 500 });
    await call("hindsight_recall_facts", { query: "q", kind: "experience" });
    expect(client.recallRaw).toHaveBeenLastCalledWith("q", { types: ["experience"], budget: "high", max_tokens: 123 }, expect.anything());
    const compact = await call("hindsight_ingest_document", { title: "title", content: "content", response_format: "compact" });
    expect(compact.content[0].text).not.toContain("\n");
    expect(data(compact).ok).toBe(true);
    expect((await call("hindsight_ingest_document", { response_format: "compact" })).isError).toBe(true);
  });
  it("honors reflect budget and search limit on real HTTP requests", async () => {
    const requests: { url: string; body: any }[] = [];
    const server = createServer(async (req, res) => {
      let body = ""; for await (const chunk of req) body += chunk;
      requests.push({ url: req.url!, body: body ? JSON.parse(body) : undefined });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url?.endsWith("/reflect") ? { text: "network answer" } : { results: [] }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address() as { port: number };
      const client = new HindsightClient({ apiUrl: `http://127.0.0.1:${address.port}`, bank: "bank" });
      const specs = buildKnowledgeTools(client, "bank", { toolDefaults: { hindsight_reflect: { budget: "low", timeout_ms: 500 }, hindsight_search_pages: { limit: 6 } } });
      await specs.find(s => s.name === "hindsight_reflect")!.handler({ query: "why" });
      await specs.find(s => s.name === "hindsight_search_pages")!.handler({ query: "what" });
      expect(requests[0].body.budget).toBe("low");
      expect(requests[1].url).toContain("limit=6");
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("honors the new reflect timeout against a stalled real server", async () => {
    const server = createServer(() => {});
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address() as { port: number };
      const client = new HindsightClient({ apiUrl: `http://127.0.0.1:${address.port}`, bank: "bank" });
      const spec = buildKnowledgeTools(client, "bank").find(s => s.name === "hindsight_reflect")!;
      const start = Date.now();
      const result = await spec.handler({ query: "why", timeout_ms: 500 });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("500ms");
      expect(Date.now() - start).toBeLessThan(4000);
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("uses resolved shared-file defaults for native compaction and both search aliases", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hindsight-tool-defaults-"));
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ serverMode: "self-hosted", apiUrl: "http://127.0.0.1:1", bankId: "test-defaults", autoSeed: false, codebaseSurvey: false, retainSessions: false, toolDefaults: { hindsight_read_compacted: { response_format: "json" }, hindsight_search_pages: { limit: 8 }, hindsight_search_knowledge_pages: { limit: 4 } } }));
    const saved = process.env.HINDSIGHT_CONFIG;
    process.env.HINDSIGHT_CONFIG = path;
    vi.resetModules();
    const cleanups: (() => void)[] = [];
    try {
      const module = await import("../dsh");
      const { HindsightClient: NativeClient } = await import("./hindsight");
      const { RuntimeCore } = await import("./runtime");
      const readDocument = vi.spyOn(RuntimeCore.prototype, "readDocument").mockResolvedValue(JSON.stringify({ role: "user", content: "FULL ORIGINAL" }));
      const search = vi.spyOn(NativeClient.prototype, "searchKnowledgePages").mockResolvedValue([]);
      const defs: any[] = [];
      const release = module.ownRuntimeConfigSource(() => ({})); cleanups.push(release);
      const dispose = module.registerTools({ tools: { register(def: any) { defs.push(def); return () => {}; } } } as any, dir); cleanups.push(dispose);
      const agent = { cwd: dir, session: { header: { id: "defaults-session", cwd: dir }, events: [] } };
      const read = defs.find(d => d.name === "hindsight_read_compacted");
      const json = await read.execute({ span_id: "seq:1" }, { agent });
      expect(JSON.parse(json).text).toContain("FULL ORIGINAL");
      const text = await read.execute({ span_id: "seq:1", response_format: "text" }, { agent });
      expect(text).toContain("FULL ORIGINAL"); expect(text).not.toBe(json);
      await defs.find(d => d.name === "hindsight_search_pages").execute({ query: "q" }, { agent });
      expect(search).toHaveBeenLastCalledWith("q", { limit: 8, timeoutMs: undefined });
      await defs.find(d => d.name === "hindsight_search_knowledge_pages").execute({ query: "q" }, { agent });
      expect(search).toHaveBeenLastCalledWith("q", { limit: 4, timeoutMs: undefined });
      readDocument.mockRestore(); search.mockRestore();
    } finally {
      for (const cleanup of cleanups.reverse()) cleanup();
      if (saved === undefined) delete process.env.HINDSIGHT_CONFIG; else process.env.HINDSIGHT_CONFIG = saved;
      vi.restoreAllMocks(); vi.resetModules();
      // dir is a newly-created absolute directory under the OS temporary directory.
      if (!dir.startsWith(join(tmpdir(), "hindsight-tool-defaults-"))) throw new Error("Unsafe temporary path");
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("compaction options preserve full text and default listing", async () => {
    const definitions = compactionToolDefinitions();
    const list = definitions.find(d => d.name === "hindsight_list_compacted")!;
    const read = definitions.find(d => d.name === "hindsight_read_compacted")!;
    const workspace = { watcher: { ledgerFor: () => ({ spans: [
      { key: "a", kind: "compact", start: 1, end: 2, tokens: 10, paths: ["secret-path"] },
      { key: "b", kind: "compact", start: 3, end: 4, tokens: 10 },
    ], captures: new Map() }) }, core: { readDocument: async () => '{"role":"user","content":"FULL ORIGINAL"}' } } as any;
    expect(await list.run({}, workspace, "s")).toContain("b:");
    const limited = await list.run({ limit: 1, include_paths: false }, workspace, "s");
    expect(limited).not.toContain("b:");
    expect(limited).not.toContain("secret-path");
    const text = await read.run({ span_id: "a" }, workspace, "s");
    expect(JSON.parse(await read.run({ span_id: "a", response_format: "json" }, workspace, "s")).text).toBe(text);
    await expect(list.run({ limit: -1 }, workspace, "s")).rejects.toThrow();
  });
});
