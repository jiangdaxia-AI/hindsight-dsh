import type { ContextualEntry, ContextualQuery } from "../vendor/coding-agents/src/core/contextual-types";

export const CONTEXT_WINDOW_ROUTE = "/api/hindsight/context-window";
export interface RecallInspection {
  phase: "idle" | "preparing" | "searching" | "failed";
  attention: "off" | "semantic" | "fallback";
  latestQuery?: ContextualQuery;
  latestOutcome?: "pending" | "incomplete" | "empty" | "results" | "duplicates" | "delivered";
  storedFacts?: number;
  pendingFacts: number;
  deliveredFacts: number;
  failureCode?: "timeout" | "aborted" | "failed" | "query_too_large";
  /** Presentation omitted the whole query rather than altering its provenance. */
  queryTruncated?: boolean;
}
export interface ContextWindowSnapshot {
  entries: readonly (ContextualEntry & { seq?: number; timestamp?: string | number; completedRecallBudget?: "low" | "mid" | "high" })[];
  query: ContextualQuery;
  policy: { enabled: boolean; windowSize: number; allowed: readonly string[]; maxCodePoints: number; compatibilityMaxCost?: number;
    maxResultBytes?: number; attention?: { enabled: boolean; focusEntries?: number; selectedEntries?: number; maxEntries?: number } };
  recall?: RecallInspection;
}
export interface ContextWindowView {
  status: "ready" | "empty" | "no-session" | "not-initialized" | "unavailable" | "error";
  sessionId?: string;
  entries: { entryId: string; kind: ContextualEntry["kind"]; text: string; seq?: number; timestamp?: string | number; completedRecallBudget?: "low" | "mid" | "high"; truncated: boolean }[];
  selectedEntryIds: string[];
  query?: { wireQuery: string; I: string[]; provenanceSpans: { entryId: string; start: number; end: number }[] };
  policy?: ContextWindowSnapshot["policy"];
  recall?: RecallInspection;
  truncated: boolean;
  totalEntries: number;
  reason?: string;
  /** Bounded stage identifier only; never carries exception messages or transcript text. */
  diagnostic?: ContextWindowDiagnostic;
}
export type ContextWindowDiagnostic = "authorization" | "request" | "availability" | "snapshot" | "presentation";

export interface ContextWindowDeps {
  /** Reuses Connection authentication. Only owner has unscoped session visibility. */
  authorize(request: Request): boolean | Promise<boolean>;
  available(): boolean;
  /** Must inspect an existing owner only: no open, replay, flush, settle or search. */
  snapshot(sessionId: string): Promise<ContextWindowSnapshot | undefined>;
  /** Optional host diagnostic sink. Receives only a fixed enum, never the caught error. */
  diagnose?(stage: ContextWindowDiagnostic): void;
}
const MAX_ENTRIES = 200;
const MAX_BYTES = 128 * 1024;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
function base(status: ContextWindowView["status"], sessionId?: string): ContextWindowView {
  return { status, ...(sessionId ? { sessionId } : {}), entries: [], selectedEntryIds: [], truncated: false, totalEntries: 0 };
}
/** Presentation caps never change the canonical selection/query or call a retrieval transport. */
export function contextWindowView(sessionId: string, snapshot: ContextWindowSnapshot): ContextWindowView {
  const view = base(snapshot.entries.length ? "ready" : "empty", sessionId);
  view.policy = { ...snapshot.policy, allowed: [...snapshot.policy.allowed] };
  view.totalEntries = snapshot.entries.length;
  view.entries = snapshot.entries.slice(-MAX_ENTRIES).map(entry => ({ ...entry, truncated: false }));
  view.selectedEntryIds = [...snapshot.query.I];
  view.query = { wireQuery: snapshot.query.wireQuery, I: [...snapshot.query.I], provenanceSpans: snapshot.query.provenanceSpans.map(span => ({ ...span })) };
  if (snapshot.recall) {
    const r = snapshot.recall;
    // Explicit projection: no endpoint, credential, arbitrary error or fact text crosses this seam.
    view.recall = { phase: r.phase, attention: r.attention, pendingFacts: r.pendingFacts, deliveredFacts: r.deliveredFacts,
      ...(r.latestOutcome ? { latestOutcome: r.latestOutcome } : {}), ...(r.storedFacts !== undefined ? { storedFacts: r.storedFacts } : {}),
      ...(r.failureCode ? { failureCode: r.failureCode } : {}),
      ...(r.latestQuery ? { latestQuery: { wireQuery: r.latestQuery.wireQuery, I: [...r.latestQuery.I], provenanceSpans: r.latestQuery.provenanceSpans.map(({ entryId, start, end }) => ({ entryId, start, end })) } } : {}) };
    if (bytes(view.recall) > 48 * 1024) { delete view.recall.latestQuery; view.recall.queryTruncated = true; }
  }
  view.truncated = view.entries.length !== snapshot.entries.length;
  // Whole query or no query: never present a shortened wire string with false provenance.
  if (bytes(view) > MAX_BYTES) { delete view.query; view.selectedEntryIds = []; view.truncated = true; }
  while (view.entries.length > 1 && bytes(view) > MAX_BYTES) view.entries.shift();
  if (view.entries.length && bytes(view) > MAX_BYTES) {
    const entry = view.entries[0];
    const points = [...entry.text];
    let lo = 0, hi = points.length;
    entry.truncated = true;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      entry.text = points.slice(0, mid).join("");
      if (bytes(view) <= MAX_BYTES) lo = mid; else hi = mid - 1;
    }
    entry.text = points.slice(0, lo).join("");
  }
  if (bytes(view) > MAX_BYTES) {
    // Oversized opaque identity/policy metadata cannot be safely shortened.
    return { ...base("error", sessionId), reason: "Live context exceeds display limits", truncated: true, totalEntries: snapshot.entries.length };
  }
  return view;
}
export async function handleContextWindowRequest(request: Request, deps: ContextWindowDeps): Promise<Response> {
  const reply = (value: ContextWindowView | { error: string }, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
  let stage: ContextWindowDiagnostic = "authorization";
  try {
    // Authorize BEFORE validating the ID or observing adapter existence.
    if (!await deps.authorize(request)) return reply({ error: "Forbidden" }, 403);
    stage = "request";
    if (request.method !== "GET") return reply({ error: "Method not allowed" }, 405);
    const params = new URL(request.url).searchParams;
    if (params.getAll("sessionId").length > 1 || [...params.keys()].some(key => key !== "sessionId")) return reply({ error: "Invalid query" }, 400);
    const id = params.get("sessionId")?.trim();
    if (!id) return reply(base("no-session"));
    if (id.length > 256 || !/^[a-zA-Z0-9_-]+$/.test(id)) return reply({ error: "Invalid session ID" }, 400);
    stage = "availability";
    if (!deps.available()) return reply(base("unavailable", id));
    stage = "snapshot";
    const snapshot = await deps.snapshot(id);
    stage = "presentation";
    return reply(snapshot ? contextWindowView(id, snapshot) : base("not-initialized", id));
  } catch {
    // Never echo storage/network errors: these can contain credentials or message text.
    // Diagnostic failures must not replace the original sanitized route response.
    try { deps.diagnose?.(stage); } catch { /* diagnostic sink is best effort */ }
    return reply({ ...base("error"), reason: "Live context could not be read", diagnostic: stage });
  }
}
