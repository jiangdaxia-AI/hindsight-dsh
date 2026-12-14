import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildContextualQuery } from "../vendor/coding-agents/src/core/contextual-query";
import { observeLiveContext, type LiveState } from "./client/live-context";
import { CONTEXT_WINDOW_ROUTE, handleContextWindowRequest, type ContextWindowDeps, type ContextWindowSnapshot } from "./contextual-inspector";

// Synthetic TEST transcript only. No UI, storage owner, credential or recall transport.
const SESSION = "session-000e34b7-7af9-4cec-a094-145d199fae52";
const OTHER_SESSION = "session-000e34b7-7af9-4cec-a094-145d199fae53";
const stops: (() => void)[] = [];
// Response body consumption can require real event-loop turns, not just microtasks.
const settle = async () => { await nextTurn(); await nextTurn(); };
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};
function fixture(empty = false) {
  const entries: ContextWindowSnapshot["entries"] = empty ? [] : [
    { entryId: "event-1", kind: "user_text", text: "TEST older request", seq: 1 },
    { entryId: "event-2", kind: "assistant_text", text: "TEST older response", seq: 2 },
    { entryId: "tool-test-3", kind: "tool_title", text: "TEST inspect synthetic 😀 input", seq: 3 },
  ];
  const maxCodePoints = 48;
  const snapshot: ContextWindowSnapshot = {
    entries, query: buildContextualQuery(entries, { maxCodePoints }),
    policy: { enabled: true, windowSize: 3, allowed: ["user_text", "assistant_text", "tool_title"], maxCodePoints },
  };
  const deps = {
    authorize: vi.fn(() => true), available: vi.fn(() => true),
    snapshot: vi.fn(async (_id: string): Promise<ContextWindowSnapshot | undefined> => snapshot),
    diagnose: vi.fn(),
  } satisfies ContextWindowDeps;
  return { snapshot, deps };
}
function bridge(deps: ContextWindowDeps, adapt?: (response: Response) => Response | Promise<Response>, routeSession?: string) {
  const responses: Response[] = [];
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), "http://test.invalid");
    if (routeSession) url.searchParams.set("sessionId", routeSession);
    const response = await handleContextWindowRequest(new Request(url, init), deps);
    responses.push(response);
    return adapt ? adapt(response) : response;
  });
  return { fetcher, responses };
}
function observe(fetcher: typeof fetch, timeoutMs = 1000) {
  const states: LiveState[] = [];
  const stop = observeLiveContext(SESSION, state => states.push(state), { fetch: fetcher, timeoutMs, intervalMs: 2000 });
  stops.push(stop);
  return { states, stop };
}
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("host route → real Response → live observer contract", () => {
  it.each([false, true])("preserves canonical query and provenance for an empty=%s snapshot", async empty => {
    vi.useFakeTimers();
    const { snapshot, deps } = fixture(empty);
    const before = structuredClone(snapshot);
    const { fetcher, responses } = bridge(deps);
    const { states, stop } = observe(fetcher);
    await settle();
    expect(states.map(state => state.status)).toEqual(["loading", empty ? "empty" : "ready"]);
    expect(states.at(-1)?.view).toEqual({
      status: empty ? "empty" : "ready", sessionId: SESSION,
      entries: snapshot.entries.map(entry => ({ ...entry, truncated: false })),
      selectedEntryIds: [...snapshot.query.I], query: snapshot.query, policy: snapshot.policy,
      truncated: false, totalEntries: snapshot.entries.length,
    });
    if (!empty) {
      expect(snapshot.query.I).toEqual(["tool-test-3"]);
      const points = [...states.at(-1)!.view!.query!.wireQuery];
      for (const span of snapshot.query.provenanceSpans) {
        expect(points.slice(span.start, span.end).join("")).toBe(snapshot.entries.find(entry => entry.entryId === span.entryId)!.text);
      }
    }
    expect(snapshot).toEqual(before);
    expect(deps.snapshot).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${CONTEXT_WINDOW_ROUTE}?sessionId=${SESSION}`, expect.objectContaining({ method: "GET", cache: "no-store", credentials: "same-origin" }));
    expect(responses[0]).toBeInstanceOf(Response);
    expect(responses[0].status).toBe(200);
    expect(responses[0].headers.get("Cache-Control")).toBe("no-store");
    expect(responses[0].bodyUsed).toBe(true);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("maps an actual host snapshot exception to a safe host-snapshot diagnostic", async () => {
    vi.useFakeTimers();
    const { deps } = fixture();
    deps.snapshot.mockRejectedValueOnce(new Error("TEST private transcript / credential-like marker"));
    const { fetcher, responses } = bridge(deps);
    const { states } = observe(fetcher);
    await settle();
    expect(responses[0].status).toBe(200);
    expect(deps.diagnose).toHaveBeenCalledExactlyOnceWith("snapshot");
    expect(states).toEqual([{ sessionId: SESSION, status: "loading" }, { sessionId: SESSION, status: "error", diagnostic: "host-snapshot" }]);
    expect(JSON.stringify(states)).not.toMatch(/private transcript|credential-like/);
  });

  it.each([401, 403])("treats HTTP %s as forbidden before attempting JSON decoding", async status => {
    vi.useFakeTimers();
    const { deps } = fixture();
    deps.authorize.mockReturnValue(false);
    // The host emits 403; 401 represents an outer authentication layer rewriting it.
    const { fetcher, responses } = bridge(deps, status === 401 ? response => new Response(response.body, { status: 401, headers: response.headers }) : undefined);
    const { states } = observe(fetcher);
    await settle();
    expect(responses[0].status).toBe(403);
    expect(states.at(-1)).toEqual({ sessionId: SESSION, status: "forbidden", diagnostic: `http-${status}` });
    expect(deps.available).not.toHaveBeenCalled();
    expect(deps.snapshot).not.toHaveBeenCalled();
  });

  it.each(["decode-json", "decode-payload"] as const)("reports %s when a real host response is corrupted in transit", async diagnostic => {
    vi.useFakeTimers();
    const { deps } = fixture();
    const { fetcher } = bridge(deps, async response => {
      if (diagnostic === "decode-json") {
        await response.text();
        return new Response("{ TEST invalid JSON", { headers: response.headers });
      }
      const payload = await response.json();
      return Response.json({ ...payload, entries: "TEST invalid entries" });
    });
    const { states } = observe(fetcher);
    await settle();
    expect(deps.snapshot).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(states.at(-1)).toEqual({ sessionId: SESSION, status: "error", diagnostic });
    expect(states.some(state => state.view)).toBe(false);
  });

  it("rejects a valid real host response belonging to a different session", async () => {
    vi.useFakeTimers();
    const { deps } = fixture();
    // Model a misrouted reply, not a mock ContextWindowView or a production route defect.
    const { fetcher } = bridge(deps, undefined, OTHER_SESSION);
    const { states } = observe(fetcher);
    await settle();
    expect(deps.snapshot).toHaveBeenCalledExactlyOnceWith(OTHER_SESSION);
    expect(states.at(-1)).toEqual({ sessionId: SESSION, status: "error", diagnostic: "decode-payload" });
    expect(states.some(state => state.view)).toBe(false);
  });

  it("never publishes success when a host snapshot resolves after the request deadline", async () => {
    vi.useFakeTimers();
    const { snapshot, deps } = fixture();
    const pending = deferred<ContextWindowSnapshot>();
    deps.snapshot.mockReturnValueOnce(pending.promise);
    const { fetcher, responses } = bridge(deps);
    const { states, stop } = observe(fetcher, 100);
    await settle();
    expect(deps.snapshot).toHaveBeenCalledExactlyOnceWith(SESSION);
    await vi.advanceTimersByTimeAsync(100);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    const afterDeadline = structuredClone(states);
    expect(states.at(-1)).toEqual({ sessionId: SESSION, status: "error", diagnostic: "timeout" });
    // The synthetic host deliberately ignores abort, exercising the late-reply guard.
    pending.resolve(snapshot);
    await settle();
    expect(responses[0].status).toBe(200);
    expect(states).toEqual(afterDeadline);
    stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never publishes success when JSON body decoding finishes after the deadline", async () => {
    vi.useFakeTimers();
    const { deps } = fixture();
    let body!: ReadableStreamDefaultController<Uint8Array>;
    let wire!: string;
    const { fetcher } = bridge(deps, async response => {
      wire = await response.text();
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { body = controller; } }), { headers: response.headers });
    });
    const { states, stop } = observe(fetcher, 100);
    await settle();
    expect(body).toBeDefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(states.at(-1)).toEqual({ sessionId: SESSION, status: "error", diagnostic: "timeout" });
    const afterDeadline = structuredClone(states);
    body.enqueue(new TextEncoder().encode(wire));
    body.close();
    await settle();
    expect(states).toEqual(afterDeadline);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
