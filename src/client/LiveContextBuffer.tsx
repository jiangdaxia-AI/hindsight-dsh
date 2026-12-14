import React, { useEffect, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { initialLiveState, liveTextPreview, observeLiveContext, visibleLiveState, type LiveState } from "./live-context";

export interface LiveContextBufferProps {
  sessionId?: string | null;
  t?: (key: string) => string;
  selectedEntryId?: string | null;
  /** Whether the retained Recall panel is currently visible. */
  active?: boolean;
}
const statusKeys: Record<LiveState["status"], string> = {
  ready: "", empty: "empty", "no-session": "noSession", "not-initialized": "notInitialized",
  unavailable: "unavailable", error: "error", loading: "loading", forbidden: "forbidden",
};
/** Read-only projection of the real input journal, never a synthetic recall-query preview. */
export function LiveContextBuffer({ sessionId, t = key => key, selectedEntryId, active = true }: LiveContextBufferProps) {
  const [state, setState] = useState<LiveState>(() => initialLiveState(sessionId));
  // Local diagnostic viewer only: never changes the recall engine or persists a setting.
  const [enabled, setEnabled] = useState(false);
  const [disclosures, setDisclosures] = useState<{ sessionId?: string | null; ids: Set<string> }>(() => ({ sessionId, ids: new Set() }));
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
  const label = (key: string) => t(`live.${key}`);
  return <section className="hd-live-panel hd-preview" aria-label={label("title")} data-live-session={sessionId || ""}>
    <header className="hd-live-head"><h3>{label("title")}</h3>
      <div className="hd-live-actions"><Button variant="outline" size="sm" type="button" aria-pressed={enabled} onClick={() => {
        if (enabled) {
          setState(initialLiveState(sessionId));
          setDisclosures({ sessionId, ids: new Set() });
        }
        setEnabled(value => !value);
      }}>{label(enabled ? "stopViewer" : "startViewer")}</Button></div>
    </header>
    <p>{label("description")}</p><p>{label("draftNote")}</p>
    {sessionId && <p className="hd-live-meta">{label("session")}: <code>{sessionId}</code></p>}
    <div className="hd-live-status" aria-live="polite">
      {!enabled ? label("viewerOff") : !active || hidden ? label("hidden") : statusKeys[current.status] ? label(statusKeys[current.status]) : null}
    </div>
    {enabled && active && current.diagnostic && <code className="hd-live-status" data-live-diagnostic>{current.diagnostic}</code>}
    {view?.policy && <div className="hd-live-meta" data-live-policy="applied">
      <strong>{label("policy")}</strong><dl>
        <dt>{label(view.policy.enabled ? "enabled" : "disabled")}</dt><dd>{view.policy.enabled ? "✓" : "—"}</dd>
        <dt>{label("window")}</dt><dd>{view.policy.windowSize}</dd>
        <dt>{label("allowed")}</dt><dd>{view.policy.allowed.map(kind => label(`kind.${kind}`)).join(", ") || "—"}</dd>
        <dt>{label("limit")}</dt><dd>{view.policy.maxCodePoints}</dd>
      </dl>
    </div>}
    {view?.truncated && <p>{label("truncated")}</p>}
    {view && <ol className="hd-live-list">{view.entries.map(entry => {
      const selected = entry.entryId === selectedEntryId || selectedIds.has(entry.entryId);
      const { long, preview } = liveTextPreview(entry.text);
      const expanded = disclosures.sessionId === sessionId && disclosures.ids.has(entry.entryId);
      return <li className="hd-live-entry" key={entry.entryId} data-entry-id={entry.entryId} data-selected={selected || undefined}>
        <div className="hd-live-meta"><code>{entry.entryId}</code> · {label(`kind.${entry.kind}`)}{entry.seq !== undefined ? ` · #${entry.seq}` : ""}{selected && <> · {label("selected")}</>}</div>
        {long ? <details key={`${sessionId}:${entry.entryId}`} open={expanded} onToggle={event => {
          const open = event.currentTarget.open;
          setDisclosures(previous => {
            const ids = new Set(previous.sessionId === sessionId ? previous.ids : []);
            if (open) ids.add(entry.entryId); else ids.delete(entry.entryId);
            return { sessionId, ids };
          });
        }}><summary>{label("fullText")} · {preview}…</summary>{expanded && <pre className="hd-live-text">{entry.text}</pre>}</details> : <pre className="hd-live-text">{entry.text}</pre>}
        {entry.truncated && <p>{label("truncated")}</p>}
      </li>;
    })}</ol>}
  </section>;
}
