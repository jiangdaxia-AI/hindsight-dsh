import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { initialLiveState, liveTextPreview, observeLiveContext, visibleLiveState, type LiveState } from "./live-context";
import { captureLiveScrollAnchor } from "./live-scroll-anchor";

export interface LiveContextBufferProps {
  sessionId?: string | null;
  t?: (key: string) => string;
  selectedEntryId?: string | null;
  /** Whether the retained Recall panel is currently visible. */
  active?: boolean;
}
const statusKeys: Record<LiveState["status"], string> = {
  ready: "ready", empty: "empty", "no-session": "noSession", "not-initialized": "notInitialized",
  unavailable: "unavailable", error: "error", loading: "loading", forbidden: "forbidden",
};
/** Read-only projection of the real input journal, never a synthetic recall-query preview. */
export function LiveContextBuffer({ sessionId, t = key => key, selectedEntryId, active = true }: LiveContextBufferProps) {
  const [state, setState] = useState<LiveState>(() => initialLiveState(sessionId));
  // Local diagnostic viewer only: never changes the recall engine or persists a setting.
  const [enabled, setEnabled] = useState(false);
  const [disclosures, setDisclosures] = useState<{ sessionId?: string | null; ids: Set<string> }>(() => ({ sessionId, ids: new Set() }));
  const pendingAnchor = useRef<{ sessionId?: string | null; restore: () => void } | null>(null);
  useLayoutEffect(() => {
    const pending = pendingAnchor.current;
    pendingAnchor.current = null;
    // Polls and session changes must never reposition the reader.
    if (pending && pending.sessionId === sessionId && enabled && active) pending.restore();
  }, [disclosures, sessionId, enabled, active]);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const changed = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", changed);
    changed();
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    if (!sessionId) { setState(initialLiveState()); return; }
    if (!enabled || !active || hidden) return;
    return observeLiveContext(sessionId, setState);
  }, [sessionId, enabled, active, hidden]);
  const current = visibleLiveState(state, sessionId);
  const view = enabled && active && !hidden ? current.view : undefined;
  const selectedIds = new Set(view?.selectedEntryIds);
  const visibleEntries = view?.entries.filter(entry => selectedIds.has(entry.entryId)) ?? [];
  const displayLimited = !!view && (view.truncated || visibleEntries.length < selectedIds.size);
  const label = (key: string) => t(`live.${key}`);
  return <section className="hd-live-panel hd-preview" aria-label={label("title")} data-live-session={sessionId || ""}>
    <header className="hd-live-head"><div className="hd-live-heading"><h3>{label("title")}</h3><p className="hd-live-subtitle">{label("description")}</p></div>
      <div className="hd-live-actions"><Button variant="outline" size="sm" type="button" aria-pressed={enabled} onClick={() => {
        if (enabled) {
          setState(initialLiveState(sessionId));
          setDisclosures({ sessionId, ids: new Set() });
        }
        setEnabled(value => !value);
      }}>{label(enabled ? "stopViewer" : "startViewer")}</Button></div>
    </header>
    <div className="hd-live-status" role="status" aria-live="polite" data-live-state={!enabled ? "off" : !active || hidden ? "paused" : current.status}>
      {!enabled ? label("viewerOff") : !active || hidden ? label("hidden") : label(statusKeys[current.status])}
    </div>
    {enabled && active && !hidden && current.diagnostic && <code className="hd-live-meta" data-live-diagnostic>{current.diagnostic}</code>}
    {view && <section className="hd-group" aria-label={label("recallTitle")} data-live-recall={view.recall?.phase ?? "unavailable"}>
      <h4>{label("recallTitle")}</h4>
      {view.recall ? <>
        <p role="status">{label(`recallPhase.${view.recall.phase}`)} · {label(view.recall.attention === "off" && view.policy?.attention?.enabled ? "attentionMode.unobserved" : `attentionMode.${view.recall.attention}`)}</p>
        {view.recall.failureCode && <p className="hd-warning" role="alert">{label(`recallFailure.${view.recall.failureCode}`)}</p>}
        {view.recall.latestOutcome && view.recall.latestOutcome !== "pending" && <p>{label(`recallOutcome.${view.recall.latestOutcome}`)}</p>}
        {!view.recall.latestQuery && !view.recall.queryTruncated && view.recall.phase === "idle" && <p>{label("noActualQuery")}</p>}
        <dl className="hd-live-policy">
          {view.recall.storedFacts !== undefined && <><dt>{label("storedFacts")}</dt><dd>{view.recall.storedFacts}</dd></>}
          <dt>{label("pendingFacts")}</dt><dd>{view.recall.pendingFacts}</dd>
          <dt>{label("deliveredFacts")}</dt><dd>{view.recall.deliveredFacts}</dd>
        </dl>
        <p className="hd-live-note">{label("deliveryNote")}</p>
        {view.recall.queryTruncated && <p className="hd-live-note">{label("actualQueryTruncated")}</p>}
        {view.recall.latestQuery && <details className="hd-live-technical" data-actual-query>
          <summary>{label("actualQuery")}</summary>
          <p className="hd-live-meta">{label("actualQueryEntries")}: {view.recall.latestQuery.I.length} · {label("actualQueryChars")}: {[...view.recall.latestQuery.wireQuery].length}</p>
          <pre className="hd-live-text" tabIndex={0}>{view.recall.latestQuery.wireQuery}</pre>
          <p className="hd-live-meta">{label("actualQueryIds")}: {view.recall.latestQuery.I.join(", ")}</p>
        </details>}
      </> : <p>{label("recallUnavailable")}</p>}
    </section>}
    {view && <div className="hd-live-metrics" aria-label={label("counts")}>
      <span>{label("entries")}: <strong>{visibleEntries.length}</strong></span>
      <span>{label("selectedCount")}: <strong>{selectedIds.size}</strong></span>
    </div>}
    {(sessionId || view?.policy) && <details className="hd-live-technical">
      <summary aria-label={label("technical")}>{label("technical")}</summary>
      {sessionId && <p className="hd-live-meta">{label("session")}: <code>{sessionId}</code></p>}
      {view?.policy && <div data-live-policy="applied">
        <strong>{label("policy")}</strong><dl className="hd-live-policy">
          <dt>{label("policyState")}</dt><dd>{label(view.policy.enabled ? "enabled" : "disabled")}</dd>
          <dt>{label("window")}</dt><dd>{view.policy.windowSize}</dd>
          <dt>{label("allowed")}</dt><dd>{view.policy.allowed.map(kind => label(`kind.${kind}`)).join(", ") || "—"}</dd>
          <dt>{label("limit")}</dt><dd>{view.policy.maxCodePoints}</dd>
          {view.policy.maxResultBytes !== undefined && <><dt>{label("resultBytes")}</dt><dd>{view.policy.maxResultBytes}</dd></>}
          {view.policy.attention && <><dt>{label("appliedAttention")}</dt><dd>{label(view.policy.attention.enabled ? "enabled" : "disabled")}
            {view.policy.attention.enabled && <> · {label("focusEntries")}: {view.policy.attention.focusEntries} · {label("selectedEntries")}: {view.policy.attention.selectedEntries} · {label("candidateEntries")}: {view.policy.attention.maxEntries}</>}</dd></>}
        </dl>
        <p className="hd-live-note">{label("draftNote")}</p>
      </div>}
    </details>}
    {displayLimited && <p className="hd-live-note">{label("truncated")}</p>}
    {view && !visibleEntries.length && !displayLimited && <p className="hd-live-note">{label("noSelected")}</p>}
    {view && <ol className="hd-live-list">{visibleEntries.map(entry => {
      const selected = entry.entryId === selectedEntryId;
      const budget = entry.completedRecallBudget;
      const completedBudget = budget === "low" || budget === "mid" || budget === "high" ? budget : undefined;
      const completedLabel = completedBudget ? `${label("completedRecall")}: ${t(`recallBudget.${completedBudget}`)}` : undefined;
      const { long, preview } = liveTextPreview(entry.text);
      const expanded = disclosures.sessionId === sessionId && disclosures.ids.has(entry.entryId);
      return <li className="hd-live-entry" key={entry.entryId} data-entry-id={entry.entryId} data-selected={selected || undefined}>
        <div className="hd-live-entry-head"><strong className="hd-live-kind" data-live-kind={entry.kind}>{label(`kind.${entry.kind}`)}</strong>{completedBudget && <span className="hd-live-completed" data-completed-recall-budget={completedBudget} role="img" title={completedLabel} aria-label={completedLabel}>✓ {t(`recallBudget.${completedBudget}`)}</span>}</div>
        {long ? <details key={`${sessionId}:${entry.entryId}`} open={expanded} className="hd-live-content"><summary aria-expanded={expanded} aria-label={`${label(expanded ? "collapseText" : "fullText")}: ${label(`kind.${entry.kind}`)}`} onClick={event => {
          // Native toggle fires after layout has already changed. Own the click
          // (including keyboard activation) so capture precedes both mutations.
          event.preventDefault();
          pendingAnchor.current = { sessionId, restore: captureLiveScrollAnchor(event.currentTarget) };
          setDisclosures(previous => {
            const ids = new Set(previous.sessionId === sessionId ? previous.ids : []);
            if (ids.has(entry.entryId)) ids.delete(entry.entryId); else ids.add(entry.entryId);
            return { sessionId, ids };
          });
        }}><span className="hd-live-read">{label(expanded ? "collapseText" : "fullText")}</span><span className="hd-live-text hd-live-preview">{preview}…</span></summary>{expanded && <pre className="hd-live-text hd-live-fulltext" tabIndex={0}>{entry.text}</pre>}</details> : <pre className="hd-live-text">{entry.text}</pre>}
        {entry.truncated && <p className="hd-live-note">{label("truncated")}</p>}
        <details className="hd-live-entry-details"><summary aria-label={`${label("entryDetails")}: ${label(`kind.${entry.kind}`)}`}>{label("entryDetails")}</summary><div className="hd-live-meta"><span>{label("entryId")}: <code>{entry.entryId}</code></span>{entry.seq !== undefined && <span>{label("sequence")}: {entry.seq}</span>}</div></details>
      </li>;
    })}</ol>}
  </section>;
}
