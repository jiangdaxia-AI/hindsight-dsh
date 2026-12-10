import { afterEach, describe, expect, it, vi } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
afterEach(() => vi.unstubAllGlobals());
const client = () => new HindsightClient({ apiUrl: "https://synthetic.invalid", bank: "test" });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
describe("P05 P06 A08 SR01 pages protocol", () => {
  it.each([{}, null, { error: "failure" }, { results: {} }, { results: [{}] }])("rejects malformed search %j", async body => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(body)));
    await expect(client().searchKnowledgePages("query")).rejects.toThrow();
  });
  it.each([{}, null, { roots: [{}] }, { roots: [{ id: "f", name: "folder", kind: "folder", children: [{}] }] }])("rejects malformed tree %j", async body => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(body)));
    await expect(client().tree()).rejects.toThrow();
  });
  it("falls back only for endpoint absence and remembers the route", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json({ detail: "Not Found" }, 404)).mockImplementation(() => Promise.resolve(json({ results: [] })));
    vi.stubGlobal("fetch", fetch); const c = client();
    expect(await c.searchKnowledgePages("a")).toEqual([]); await c.searchKnowledgePages("b");
    expect(fetch.mock.calls.map(c => new URL(c[0]).pathname)).toEqual([
      "/v1/default/banks/test/pages/search", "/v1/default/banks/test/knowledge-base/search", "/v1/default/banks/test/knowledge-base/search",
    ]);
  });
  it("does not claim ambiguous proxy404 is an empty bank", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("proxy failure", { status: 404 })));
    const c = client(); await expect(c.searchKnowledgePages("a")).rejects.toThrow(); expect(c.knowledgePagesSupported).not.toBe(false);
  });
  it("permits explicit missing bank but never latches capability off", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ detail: "Bank test not found" }, 404)));
    const c = client(); expect(await c.searchKnowledgePages("a")).toEqual([]); expect(c.knowledgePagesSupported).not.toBe(false);
  });
  it("preserves rank and forwards distinct encoded queries", async () => {
    const fetch = vi.fn((url: string) => {
      const q = new URL(url).searchParams.get("q")!;
      return Promise.resolve(json({ results: [{ id: q, name: q, snippet: "opening text", score: 0.03 }] }));
    }); vi.stubGlobal("fetch", fetch);
    const c = client();
    for (const q of ["A", "B", "中文 % + ? & #"]) expect((await c.searchKnowledgePages(q))[0].id).toBe(q);
  });
});
