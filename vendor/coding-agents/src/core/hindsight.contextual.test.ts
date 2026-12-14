import { afterEach, describe, expect, it, vi } from "vitest";
import { HindsightClient } from "./hindsight";
import { buildContextualQuery } from "./contextual-query";
const client = (extra = {}) => new HindsightClient({ apiUrl: "http://contextual.invalid", bank: "bank", ...extra } as never);
const opts = () => ({ timeoutMs: 1000, signal: new AbortController().signal });
afterEach(() => vi.unstubAllGlobals());
describe("structured contextual recall", () => {
  it("sends the final immutable wire query verbatim, not legacy bounded (even >500 cost)", async () => {
    const q = buildContextualQuery([{ entryId: "u", kind: "user_text", text: "я🙂".repeat(800) }], { maxCodePoints: 2000 });
    const persisted = JSON.parse(JSON.stringify(q));
    const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
      expect(JSON.parse(init.body as string).query).toBe(persisted.wireQuery);
      return Response.json({ results: [{ id: " opaque:not-uuid ", text: "  unchanged\n" }] });
    });
    vi.stubGlobal("fetch", fetch);
    expect(await client().recallStructured(q.wireQuery, { query: "override" }, opts())).toEqual([{ id: " opaque:not-uuid ", text: "  unchanged\n" }]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(q.I).toEqual(["u"]);
    expect([...q.wireQuery].length).toBe(1612);
  });
  it("accepts empty success and deduplicates only exact duplicate IDs within a batch", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ results: [] })).mockResolvedValueOnce(Response.json({ results: [{ id: "A", text: "x" }, { id: "A", text: "x" }, { id: "B", text: "x" }] })));
    const c = client();
    expect(await c.recallStructured("q", {}, opts())).toEqual([]);
    expect(await c.recallStructured("q", {}, opts())).toEqual([{ id: "A", text: "x" }, { id: "B", text: "x" }]);
  });
  it.each([
    {}, { results: {} }, { results: [null] }, { results: [{ text: "x" }] },
    { results: [{ id: 1, text: "x" }] }, { results: [{ id: "  ", text: "x" }] },
    { results: [{ id: "a", text: 5 }] },
    { results: [{ id: "ok", text: "x" }, { id: "bad" }] },
    { results: [{ id: "a", text: "x" }, { id: "a", text: "changed" }] },
  ])("rejects malformed entire response without partial success: %j", async response => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(response)));
    await expect(client().recallStructured("q", {}, opts())).rejects.toThrow();
  });
  it.each([400, 401, 404, 429, 500, 503])("fails HTTP %s without capacity retry or empty success", async status => {
    const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => Response.json({ detail: "bank not found" }, { status, headers: { "retry-after": "30" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(client().recallStructured("q", { min_scores: { reranker: 0.001 } }, opts())).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toHaveProperty("min_scores.reranker", 0.001);
  });
  it("resends auth once, sequentially under the same deadline and exact body", async () => {
    const signals: unknown[] = [], bodies: unknown[] = [], headers: unknown[] = [];
    const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
      signals.push(init.signal); bodies.push(init.body); headers.push(init.headers);
      return fetch.mock.calls.length === 1 ? Response.json({}, { status: 401 }) : Response.json({ results: [] });
    });
    vi.stubGlobal("fetch", fetch);
    const refresh = vi.fn(() => "new");
    await expect(client({ apiToken: "old", tokenProvider: refresh }).recallStructured("exact🙂", {}, opts())).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(signals[0]).toBe(signals[1]); expect(bodies[0]).toBe(bodies[1]);
    expect(headers[1]).toMatchObject({ Authorization: "Bearer new" });
  });
  it("a repeated 401 is terminal; network failure is not retried", async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    await expect(client({ apiToken: "old", tokenProvider: () => "new" }).recallStructured("q", {}, opts())).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
    fetch.mockRejectedValue(new Error("network")); fetch.mockClear();
    await expect(client().recallStructured("q", {}, opts())).rejects.toThrow("network");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("propagates abort and invalid response JSON without retry", async () => {
    const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
      init.signal!.throwIfAborted();
      return new Response("not json", { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController(); controller.abort();
    await expect(client().recallStructured("q", {}, { timeoutMs: 1000, signal: controller.signal })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1); fetch.mockClear();
    await expect(client().recallStructured("q", {}, opts())).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("preserves configured tag policy but ignores body query override", async () => {
    const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
      expect(JSON.parse(init.body as string)).toMatchObject({ query: "q", tags: ["knowledge:code-fact", "scope"], tags_match: "all_strict" });
      return Response.json({ results: [] });
    });
    vi.stubGlobal("fetch", fetch);
    await client({ recallTags: ["scope"] }).recallStructured("q", { query: "bad", tags: ["knowledge:code-fact"], tags_match: "all_strict" }, opts());
  });
});
