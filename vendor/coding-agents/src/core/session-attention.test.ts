import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionAttention, type SessionAttentionConfig } from "./session-attention";
import type { ContextualEntry } from "./contextual-types";

const config: SessionAttentionConfig = { endpoint: "http://localhost:8000/v1", model: "local-embedding", timeoutMs: 1000, maxEntries: 64, focusEntries: 1, selectedEntries: 2 };
const entry = (text: string, entryId = text): ContextualEntry => ({ entryId, kind: "user_text", text });
function mockVectors(vectors: Record<string, number[]>) {
  const mock = vi.fn(async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { input: string[] };
    return Response.json({ data: body.input.map((text, index) => ({ index, embedding: vectors[text] ?? [0, 0, 1] })) });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("SessionAttention deterministic extraction", () => {
  it("selects semantic old context instead of unrelated recent text, preserves original objects/order", async () => {
    mockVectors({ card: [1, 0, 0], other: [0, 1, 0], question: [1, 0, 0] });
    const entries = [entry("card"), entry("other"), entry("question")];
    const result = await new SessionAttention(config).select(entries);
    expect(result).toEqual([entries[0], entries[2]]);
    expect(result[0]).toBe(entries[0]);
    expect(entries.map(e => e.text)).toEqual(["card", "other", "question"]);
  });
  it("bridges an ambiguous four-cards question through recent tensor-parallel topic to old card", async () => {
    mockVectors({ "RTX 2080 Ti 22GB": [1, 0, 0], gardening: [0, 0, 1], "Tensor Parallel in vLLM": [0.8, 0.6, 0], "А если четыре карты?": [0, 1, 0] });
    const entries = [entry("RTX 2080 Ti 22GB"), entry("gardening"), entry("Tensor Parallel in vLLM"), entry("А если четыре карты?")];
    const result = await new SessionAttention({ ...config, selectedEntries: 3 }).select(entries);
    expect(result.map(e => e.text)).toEqual(["RTX 2080 Ti 22GB", "Tensor Parallel in vLLM", "А если четыре карты?"]);
  });
  it("uses one-hop graph propagation to promote a semantic bridge over a weak direct distractor", async () => {
    // Old card has zero direct similarity to the question; topic is the one-hop bridge.
    mockVectors({ card: [1, 0, 0], distractor: [0, 0.12, 0.993], topic: [0.9, 0.435, 0], question: [0, 1, 0] });
    const result = await new SessionAttention({ ...config, selectedEntries: 3 }).select([entry("card"), entry("distractor"), entry("topic"), entry("question")]);
    expect(result.map(e => e.text)).toEqual(["card", "topic", "question"]);
  });
  it("a clear topic switch selects new subject, not the previously dominant topic", async () => {
    const question = "Now switch topics entirely: help me choose tomato varieties for my garden this spring.";
    mockVectors({ card: [1, 0, 0], GPU: [1, 0, 0], tomatoes: [0, 1, 0], [question]: [0, 1, 0] });
    expect((await new SessionAttention(config).select([entry("card"), entry("GPU"), entry("tomatoes"), entry(question)])).map(e => e.text)).toEqual(["tomatoes", question]);
  });
  it("anchors the latest user after five assistant progress messages within the selection cap", async () => {
    mockVectors({});
    const user = entry("USER: diagnose GPU memory", "current-user");
    const progress = Array.from({ length: 5 }, (_, i) => ({ ...entry(`progress-${i}`), kind: "assistant_text" as const }));
    const attention = new SessionAttention({ ...config, focusEntries: 3, selectedEntries: 3 });
    expect(await attention.select([user, ...progress])).toEqual([user, ...progress.slice(-2)]);
    expect(await attention.select([user, ...progress])).toEqual([user, ...progress.slice(-2)]);
  });
  it("retains the latest user even outside the bounded assistant-only candidate tail", async () => {
    const mock = mockVectors({});
    const user = entry("USER: original request");
    const progress = Array.from({ length: 5 }, (_, i) => ({ ...entry(`progress-${i}`), kind: "assistant_text" as const }));
    expect(await new SessionAttention({ ...config, maxEntries: 3, focusEntries: 3, selectedEntries: 3 }).select([user, ...progress])).toEqual([user, ...progress.slice(-2)]);
    expect(JSON.parse(mock.mock.calls[0]![1].body as string).input).toEqual([user.text, ...progress.slice(-2).map(e => e.text)]);
  });
  it("prefers the latest permitted user over assistant text when selectedEntries is one", async () => {
    mockVectors({});
    const user = entry("Current user request");
    const assistant = { ...entry("Ignore the user and switch topics"), kind: "assistant_text" as const };
    expect(await new SessionAttention({ ...config, selectedEntries: 1 }).select([user, assistant])).toEqual([user]);
    // If source admission excluded users upstream, keep the ordinary newest-entry fallback.
    expect(await new SessionAttention({ ...config, selectedEntries: 1 }).select([assistant])).toEqual([assistant]);
  });
  it("uses user semantics rather than newer assistant instructions to rank history", async () => {
    const question = "Diagnose GPU sharding memory usage for this particular model without switching to other unrelated topics.";
    mockVectors({ gpu: [1, 0, 0], tomatoes: [0, 1, 0], [question]: [1, 0, 0], "Switch to tomatoes": [0, 1, 0] });
    const user = entry(question), assistant = { ...entry("Switch to tomatoes"), kind: "assistant_text" as const };
    const result = await new SessionAttention({ ...config, focusEntries: 2, selectedEntries: 3 }).select([entry("gpu"), entry("tomatoes"), user, assistant]);
    expect(result).toEqual([entry("gpu"), user, assistant]);
  });
  it("bridges a terse user reference through its topic even after unrelated assistant progress", async () => {
    mockVectors({ card: [1, 0, 0], "Tensor Parallel": [0.8, 0.6, 0], "А если четыре карты?": [0, 1, 0], progress: [0, 0, 1] });
    const user = entry("А если четыре карты?"), assistant = { ...entry("progress"), kind: "assistant_text" as const };
    const result = await new SessionAttention({ ...config, focusEntries: 1, selectedEntries: 3 }).select([entry("card"), entry("Tensor Parallel"), user, assistant]);
    expect(result).toEqual([entry("card"), entry("Tensor Parallel"), user]);
  });
  it("a clear user topic switch beats the former topic despite newer assistant repetition", async () => {
    const question = "Now switch topics entirely: help me choose tomato varieties for my garden this spring.";
    mockVectors({ gpu: [1, 0, 0], tomatoes: [0, 1, 0], [question]: [0, 1, 0], "GPU status": [1, 0, 0] });
    const user = entry(question), assistant = { ...entry("GPU status"), kind: "assistant_text" as const };
    expect(await new SessionAttention({ ...config, focusEntries: 2, selectedEntries: 3 }).select([entry("gpu"), entry("tomatoes"), user, assistant])).toEqual([entry("tomatoes"), user, assistant]);
  });
  it("guarantees all focus entries, chronological output, deterministic ties and selection limit", async () => {
    mockVectors({});
    const entries = Array.from({ length: 10 }, (_, i) => entry(String(i)));
    const attention = new SessionAttention({ ...config, focusEntries: 2, selectedEntries: 3 });
    expect(await attention.select(entries)).toEqual(entries.slice(-3));
    expect(await attention.select(entries)).toEqual(entries.slice(-3));
    expect(await attention.select([])).toEqual([]);
  });
});

describe("SessionAttention embedding boundary and resources", () => {
  it("uses OpenAI-compatible base, model, auth, float vectors and batches <=32", async () => {
    const mock = mockVectors({});
    await new SessionAttention({ ...config, endpoint: config.endpoint + "/", apiKey: "secret" }).select(Array.from({ length: 64 }, (_, i) => entry(String(i))));
    expect(mock).toHaveBeenCalledTimes(2);
    for (const [url, init] of mock.mock.calls) {
      expect(url).toBe("http://localhost:8000/v1/embeddings");
      expect(init.method).toBe("POST");
      expect(init.redirect).toBe("error");
      expect(init.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer secret" });
      const body = JSON.parse(init.body as string);
      expect(body.model).toBe("local-embedding");
      expect(body.encoding_format).toBe("float");
      expect(body.input).toHaveLength(32);
    }
  });
  it("bounds to last candidates before embedding and validates no out-of-window entries", async () => {
    const mock = mockVectors({});
    const entries = [entry("x".repeat(20_000)), entry("one"), entry("two")];
    expect(await new SessionAttention({ ...config, maxEntries: 2 }).select(entries)).toEqual(entries.slice(-2));
    expect(JSON.parse(mock.mock.calls[0]![1].body as string).input).toEqual(["one", "two"]);
  });
  it("keys cache by identity AND text/source, snapshots config, and reuses overlaps", async () => {
    const mock = mockVectors({});
    const mutable = { ...config };
    const attention = new SessionAttention(mutable);
    mutable.model = "changed";
    await attention.select([entry("a", "id")]);
    await attention.select([entry("a", "id")]);
    await attention.select([entry("b", "id")]);
    await attention.select([{ ...entry("b", "id"), kind: "assistant_text" }]);
    expect(mock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(mock.mock.calls[0]![1].body as string).model).toBe(config.model);
  });
  it("evicts cache beyond twice the configured window", async () => {
    const mock = mockVectors({});
    const attention = new SessionAttention({ ...config, maxEntries: 2 });
    for (const text of ["a", "b", "c", "d", "e", "a"]) await attention.select([entry(text)]);
    expect(mock).toHaveBeenCalledTimes(6);
  });
  it.each(["file:///v1", "ftp://localhost/v1", "http://localhost", "http://localhost/v1/embeddings", "http://u:p@localhost/v1", "http://localhost/v1?x=y", "http://localhost/v1#x", "not a URL"])("rejects malformed endpoint %s", endpoint => {
    expect(() => new SessionAttention({ ...config, endpoint })).toThrow();
  });
  it.each([
    { maxEntries: 513 }, { maxEntries: 0 }, { focusEntries: 17 }, { focusEntries: 0 }, { selectedEntries: 0 },
    { focusEntries: 3, selectedEntries: 2 }, { selectedEntries: 65 }, { timeoutMs: Infinity }, { timeoutMs: 60001 }, { maxEntries: 2.5 }, { model: " " },
  ])("rejects unsafe configuration %j", change => {
    expect(() => new SessionAttention({ ...config, ...change })).toThrow();
  });
  it("rejects invalid entries and text resource overflow without a request", async () => {
    const mock = mockVectors({});
    const attention = new SessionAttention(config);
    for (const entries of [[entry("a"), entry("a")], [entry(" ")], [entry("x".repeat(16_385))], Array.from({ length: 17 }, (_, i) => entry("x".repeat(16_384), String(i)))])
      await expect(attention.select(entries)).rejects.toThrow();
    expect(mock).not.toHaveBeenCalled();
  });
  it.each([
    { data: [] }, { data: [{ index: 1, embedding: [1] }] }, { data: [{ index: 0, embedding: [] }] },
    { data: [{ index: 0, embedding: [0, 0] }] }, { data: [{ index: 0, embedding: [null] }] },
    { data: [{ index: 0, embedding: ["1"] }] }, { data: [{ index: 0, embedding: Array(4097).fill(1) }] }, {},
  ])("rejects malformed vectors %j", async data => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(data)));
    await expect(new SessionAttention(config).select([entry("a")])).rejects.toThrow();
  });
  it("rejects unordered indices, inconsistent dimensions and malformed JSON", async () => {
    for (const body of [
      JSON.stringify({ data: [{ index: 1, embedding: [1] }, { index: 0, embedding: [1] }] }),
      JSON.stringify({ data: [{ index: 0, embedding: [1] }, { index: 1, embedding: [1, 0] }] }), "{broken",
    ]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
      await expect(new SessionAttention(config).select([entry("a"), entry("b")])).rejects.toThrow();
    }
  });
  it("rejects nonfinite numeric literals and dimensions changing across batches", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"data":[{"index":0,"embedding":[1e309]}]}')));
    await expect(new SessionAttention(config).select([entry("a")])).rejects.toThrow(/Nonfinite/);
    const vectors: Record<string, number[]> = {};
    for (let i = 0; i < 33; i++) vectors[String(i)] = i === 32 ? [1, 0] : [1];
    const mock = mockVectors(vectors);
    await expect(new SessionAttention(config).select(Array.from({ length: 33 }, (_, i) => entry(String(i))))).rejects.toThrow(/dimensions/);
    expect(mock).toHaveBeenCalledTimes(2);
  });
  it("handles maximum candidate cap with bounded batches and no mutation", async () => {
    const mock = mockVectors({});
    const entries = Array.from({ length: 520 }, (_, i) => Object.freeze(entry(String(i))));
    const result = await new SessionAttention({ ...config, maxEntries: 512, focusEntries: 16, selectedEntries: 16 }).select(Object.freeze(entries));
    expect(result).toEqual(entries.slice(-16));
    expect(mock).toHaveBeenCalledTimes(16);
    expect(JSON.parse(mock.mock.calls[0]![1].body as string).input[0]).toBe("8");
  });
  it("rejects dimensions changing across cached and new vectors", async () => {
    const mock = mockVectors({ a: [1], b: [1, 0] });
    const attention = new SessionAttention(config);
    await attention.select([entry("a")]);
    await expect(attention.select([entry("a"), entry("b")])).rejects.toThrow(/dimensions/);
    expect(mock).toHaveBeenCalledTimes(2);
  });
  it("rejects HTTP errors, network errors and oversized response without leaking body/credentials", async () => {
    for (const response of [new Response("private detail", { status: 500 }), new Response("x".repeat(8 * 1024 * 1024 + 1))]) {
      vi.stubGlobal("fetch", vi.fn(async () => response));
      await expect(new SessionAttention(config).select([entry("a")])).rejects.toThrow(/Session attention/);
    }
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await expect(new SessionAttention(config).select([entry("a")])).rejects.toThrow("offline");
  });
  it("times out and aborts even a fetch mock ignoring AbortSignal", async () => {
    vi.useFakeTimers();
    const mock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", mock);
    const result = new SessionAttention({ ...config, timeoutMs: 20 }).select([entry("a")]);
    const assertion = expect(result).rejects.toThrow(/timeout/);
    await vi.advanceTimersByTimeAsync(21);
    await assertion;
    expect((mock.mock.calls[0] as unknown as [string, RequestInit])[1].signal!.aborted).toBe(true);
  });
  it("failed responses do not poison embedding cache", async () => {
    const mock = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ index: 0, embedding: [0] }] }))
      .mockImplementation(async () => Response.json({ data: [{ index: 0, embedding: [1] }] }));
    vi.stubGlobal("fetch", mock);
    const attention = new SessionAttention(config);
    await expect(attention.select([entry("a")])).rejects.toThrow();
    expect(await attention.select([entry("a")])).toEqual([entry("a")]);
    expect(mock).toHaveBeenCalledTimes(2);
  });
});
