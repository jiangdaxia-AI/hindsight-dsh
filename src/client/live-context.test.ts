import { afterEach, describe, expect, it, vi } from "vitest";
import { createCurrentSessionHook, currentMainViewSessionId, liveTextPreview, observeLiveContext, visibleLiveState, type LiveState } from "./live-context";
import type { ContextWindowView } from "../contextual-inspector";

const view = (sessionId = "a", text = "actual input"): ContextWindowView => ({ status: "ready", sessionId, entries: [{ entryId: "e1", kind: "user_text", text, truncated: false }], selectedEntryIds: ["e1"], truncated: false, totalEntries: 1 });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
afterEach(() => vi.useRealTimers());

describe("bounded live text preview", () => {
  it("counts Unicode code points and keeps the 500-point disclosure boundary", () => {
    expect(liveTextPreview("😀".repeat(500))).toEqual({ long: false, preview: "😀".repeat(120) });
    expect(liveTextPreview("😀".repeat(501))).toEqual({ long: true, preview: "😀".repeat(120) });
  });
  it("does not traverse beyond the disclosure decision", () => {
    let visits = 0;
    const text = { *[Symbol.iterator]() { for (let i = 0; i < 100000; i++) { visits++; yield "x"; } } };
    expect(liveTextPreview(text as unknown as string)).toEqual({ long: true, preview: "x".repeat(120) });
    expect(visits).toBe(501);
  });
});

describe("actual current-session selection", () => {
  it("uses retained mainView, not ids order or settings-panel name", () => {
    const snapshot = { ids: ["background", "current"], byId: { background: { id: "background", retainedBy: { mainView: 0 } }, current: { id: "current", retainedBy: { mainView: 1 } } } };
    const useSessions = vi.fn(selector => selector(snapshot));
    expect(createCurrentSessionHook(useSessions)()).toBe("current");
    expect(useSessions).toHaveBeenCalledWith(currentMainViewSessionId);
    expect(currentMainViewSessionId({ byId: { other: { id: "other", retainedBy: {} } } })).toBeUndefined();
  });
  it("never renders stale data while the session effect is waiting", () => {
    const state: LiveState = { sessionId: "a", status: "ready", view: view() };
    expect(visibleLiveState(state, "b")).toEqual({ sessionId: "b", status: "loading" });
    expect(visibleLiveState(state, undefined)).toEqual({ status: "no-session", sessionId: undefined });
  });
});

describe("read-only sequential observation", () => {
  it("preserves actual recall status and query without starting retrieval", async () => {
    const recall = { phase: "failed", attention: "fallback", latestOutcome: "pending", pendingFacts: 0, deliveredFacts: 1,
      failureCode: "timeout", latestQuery: { wireQuery: "actual query", I: ["source"], provenanceSpans: [{ entryId: "source", start: 0, end: 12 }] } };
    const states: LiveState[] = [], fetcher = vi.fn().mockResolvedValue(Response.json({ ...view(), recall }));
    const stop = observeLiveContext("a", state => states.push(state), { fetch: fetcher });
    await flush(); expect(states.at(-1)?.view?.recall).toEqual(recall);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(fetcher.mock.calls[0][1].method).toBe("GET"); stop();
  });
  it.each([{ phase: "pretend" }, { pendingFacts: -1 }, { storedFacts: "secret" }, { failureCode: "arbitrary server message" }])("rejects malformed recall diagnostics %s", async bad => {
    const states: LiveState[] = [];
    const stop = observeLiveContext("a", state => states.push(state), { fetch: vi.fn().mockResolvedValue(Response.json({ ...view(), recall: { phase: "idle", attention: "off", pendingFacts: 0, deliveredFacts: 0, ...bad } })) });
    await flush(); expect(states.at(-1)).toMatchObject({ status: "error", diagnostic: "decode-payload" });
    expect(states.at(-1)?.view).toBeUndefined(); stop();
  });
  it("GETs only the observer route every two seconds after the previous read, never overlaps", async () => {
    vi.useFakeTimers();
    let resolve!: (response: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>(done => { resolve = done; }));
    const states: LiveState[] = [];
    const stop = observeLiveContext("a", state => states.push(state), { fetch: fetcher });
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]).toEqual(["/api/hindsight/context-window?sessionId=a", expect.objectContaining({ method: "GET", cache: "no-store", credentials: "same-origin" })]);
    resolve(Response.json(view())); await flush();
    expect(states.at(-1)?.view?.entries[0].text).toBe("actual input");
    await vi.advanceTimersByTimeAsync(1999); expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(2);
    stop();
    expect((fetcher.mock.calls[1] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(20000); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("stop aborts and invalidates replies even if the transport ignores abort", async () => {
    let resolve!: (response: Response) => void;
    const fetcher = vi.fn((_url: string | URL | Request, _init?: RequestInit) => new Promise<Response>(done => { resolve = done; }));
    const states: LiveState[] = [];
    const stop = observeLiveContext("old", state => states.push(state), { fetch: fetcher });
    stop(); resolve(Response.json(view("old", "must not return"))); await flush();
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(states).toEqual([{ sessionId: "old", status: "loading" }]);
  });
  it("clears old context on authorization failure and ordinary errors", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(view())).mockResolvedValueOnce(new Response("forbidden", { status: 403 })).mockRejectedValueOnce(new Error("secret"));
    const states: LiveState[] = [];
    const stop = observeLiveContext("a", state => states.push(state), { fetch: fetcher });
    await flush(); expect(states.at(-1)?.view).toBeDefined();
    await vi.advanceTimersByTimeAsync(2000); expect(states.at(-1)).toEqual({ sessionId: "a", status: "forbidden", diagnostic: "http-403" });
    await vi.advanceTimersByTimeAsync(2000); expect(states.at(-1)).toEqual({ sessionId: "a", status: "error", diagnostic: "network" });
    stop();
  });
  it("aborts timed-out reads and rejects their late success", async () => {
    vi.useFakeTimers();
    let resolve!: (response: Response) => void;
    const fetcher = vi.fn((_url: string | URL | Request, _init?: RequestInit) => new Promise<Response>(done => { resolve = done; }));
    const states: LiveState[] = [];
    const stop = observeLiveContext("a", state => states.push(state), { fetch: fetcher, timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(states.at(-1)).toEqual({ sessionId: "a", status: "error", diagnostic: "timeout" });
    resolve(Response.json(view())); await flush();
    expect(states.at(-1)?.view).toBeUndefined(); stop();
  });
  it("reports safe host stages without exposing raw reasons", async () => {
    const states: LiveState[] = [];
    const stop = observeLiveContext("a", state => states.push(state), { fetch: vi.fn().mockResolvedValue(Response.json({ ...view(), status: "error", diagnostic: "snapshot", reason: "secret" })) });
    await flush();
    expect(states.at(-1)).toEqual({ sessionId: "a", status: "error", diagnostic: "host-snapshot" });
    stop();
  });
  it.each(["empty", "not-initialized", "unavailable", "no-session"] as const)("keeps %s distinct", async status => {
    const states: LiveState[] = [];
    const stop = observeLiveContext("a", state => states.push(state), { fetch: vi.fn().mockResolvedValue(Response.json({ ...view(), status, entries: [] })) });
    await flush(); expect(states.at(-1)?.status).toBe(status); stop();
  });
});
