import type { ContextWindowView } from "../contextual-inspector";

/** Inspect only enough code points to decide whether text needs disclosure; never copy the full journal text. */
export function liveTextPreview(text: string): { long: boolean; preview: string } {
  let count = 0;
  let preview = "";
  for (const point of text) {
    if (count < 120) preview += point;
    if (++count > 500) return { long: true, preview };
  }
  return { long: false, preview };
}

export interface SessionRows { byId: Record<string, { id: string; retainedBy: { mainView?: number } }> }
/** Mirror the installed workspace's current-session contract, not settings-panel identity. */
export function currentMainViewSessionId(snapshot: SessionRows): string | undefined {
  return Object.values(snapshot.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id;
}
export function createCurrentSessionHook(useSessions: <T>(selector: (snapshot: SessionRows) => T) => T): () => string | undefined {
  return () => useSessions(currentMainViewSessionId);
}
export type LiveState = { sessionId?: string; status: ContextWindowView["status"] | "loading" | "forbidden"; view?: ContextWindowView; diagnostic?: string };
export const initialLiveState = (sessionId?: string | null): LiveState => ({ sessionId: sessionId || undefined, status: sessionId ? "loading" : "no-session" });
/** Render-time ownership guard: effects run after paint, so effect-only clearing leaks the old session. */
export function visibleLiveState(state: LiveState, sessionId?: string | null): LiveState {
  return state.sessionId === (sessionId || undefined) ? state : initialLiveState(sessionId);
}

/** A sequential observer; has no mutation or recall transport. Stop aborts and invalidates late replies. */
export function observeLiveContext(sessionId: string, publish: (state: LiveState) => void, options: {
  fetch?: typeof fetch; intervalMs?: number; timeoutMs?: number;
} = {}): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const request = options.fetch ?? globalThis.fetch;
  publish(initialLiveState(sessionId));
  const poll = async (): Promise<void> => {
    if (stopped) return;
    controller = new AbortController();
    const active = controller;
    let timedOut = false;
    let phase = "network";
    deadline = setTimeout(() => { timedOut = true; active.abort(); if (!stopped) publish({ sessionId, status: "error", diagnostic: "timeout" }); }, options.timeoutMs ?? 8000);
    try {
      const response = await request(`/api/hindsight/context-window?sessionId=${encodeURIComponent(sessionId)}`, {
        method: "GET", signal: active.signal, cache: "no-store", credentials: "same-origin",
      });
      if (stopped || timedOut) return;
      if (!response.ok) {
        publish({ sessionId, status: response.status === 401 || response.status === 403 ? "forbidden" : "error", diagnostic: `http-${response.status}` });
      } else {
        phase = "decode-json";
        const view = await response.json() as ContextWindowView;
        phase = "decode-payload";
        if (stopped || timedOut) return;
        if (view.sessionId && view.sessionId !== sessionId) throw new Error("Session mismatch");
        if (!Array.isArray(view.entries) || !Array.isArray(view.selectedEntryIds) || !["ready", "empty", "no-session", "not-initialized", "unavailable", "error"].includes(view.status)) throw new Error("Invalid context view");
        if (!view.entries.every(entry => entry && typeof entry.entryId === "string" && typeof entry.text === "string" && ["user_text", "assistant_text", "tool_title"].includes(entry.kind)) || !view.selectedEntryIds.every(id => typeof id === "string")) throw new Error("Invalid entries");
        if (view.policy && (!Array.isArray(view.policy.allowed) || !view.policy.allowed.every(kind => typeof kind === "string"))) throw new Error("Invalid policy");
        if (view.recall) {
          const r = view.recall;
          const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
          const query = r.latestQuery;
          if (!["idle", "preparing", "searching", "failed"].includes(r.phase) || !["off", "semantic", "fallback"].includes(r.attention) ||
            !count(r.pendingFacts) || !count(r.deliveredFacts) || (r.storedFacts !== undefined && !count(r.storedFacts)) ||
            (r.latestOutcome !== undefined && !["pending", "incomplete", "empty", "results", "duplicates", "delivered"].includes(r.latestOutcome)) ||
            (r.failureCode !== undefined && !["timeout", "aborted", "failed", "query_too_large"].includes(r.failureCode)) ||
            (query && (typeof query.wireQuery !== "string" || !Array.isArray(query.I) || !query.I.every(id => typeof id === "string") ||
              !Array.isArray(query.provenanceSpans) || !query.provenanceSpans.every(s => typeof s.entryId === "string" && count(s.start) && count(s.end) && s.end >= s.start)))) throw new Error("Invalid recall status");
        }
        const safeStages = ["authorization", "request", "availability", "snapshot", "presentation"];
        publish({ sessionId, status: view.status, ...(view.status === "ready" || view.status === "empty" ? { view } : {}),
          ...(view.status === "error" ? { diagnostic: safeStages.includes(view.diagnostic ?? "") ? `host-${view.diagnostic}` : "host-error" } : {}) });
      }
    } catch {
      if (!stopped && !timedOut) publish({ sessionId, status: "error", diagnostic: phase });
    } finally {
      clearTimeout(deadline);
      if (!stopped) timer = setTimeout(() => { void poll(); }, options.intervalMs ?? 2000);
    }
  };
  void poll();
  return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); if (deadline !== undefined) clearTimeout(deadline); controller?.abort(); };
}
