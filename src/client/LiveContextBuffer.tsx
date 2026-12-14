import React, { useEffect, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { initialLiveState, observeLiveContext, visibleLiveState, type LiveState } from "./live-context";

export interface LiveContextBufferProps {
  sessionId?: string | null;
  t?: (key: string) => string;
  selectedEntryId?: string | null;
}
const statusKeys: Record<LiveState["status"], string> = {
  ready: "", empty: "empty", "no-session": "noSession", "not-initialized": "notInitialized",
  unavailable: "unavailable", error: "error", loading: "loading", forbidden: "forbidden",
};
/** Read-only projection of the real input journal, never a synthetic recall-query preview. */
export function LiveContextBuffer({ sessionId, t = key => key, selectedEntryId }: LiveContextBufferProps) {
  const [state, setState] = useState<LiveState>(() => initialLiveState(sessionId));
  const [paused, setPaused] = useState(false);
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
    if (paused || hidden) return;
    return observeLiveContext(sessionId, setState);
  }, [sessionId, paused, hidden]);
  const current = visibleLiveState(state, sessionId);
  const view = current.view;
  const label = (key: string) => t(`live.${key}`);
  return <section className="hd-live-panel hd-preview" aria-label={label("title")} data-live-session={sessionId || ""}>
    <header className="hd-live-head"><h3>{label("title")}</h3>
      <div className="hd-live-actions"><Button variant="outline" size="sm" type="button" aria-pressed={paused} onClick={() => setPaused(value => !value)}>{label(paused ? "resume" : "pause")}</Button></div>
    </header>
    <p>{label("description")}</p><p>{label("draftNote")}</p>
    {sessionId && <p className="hd-live-meta">{label("session")}: <code>{sessionId}</code></p>}
    <div className="hd-live-status" aria-live="polite">
      {paused ? label("paused") : hidden ? label("hidden") : statusKeys[current.status] ? label(statusKeys[current.status]) : null}
    </div>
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
      const selected = entry.entryId === selectedEntryId || view.selectedEntryIds.includes(entry.entryId);
      const long = Array.from(entry.text).length > 500;
      return <li className="hd-live-entry" key={entry.entryId} data-entry-id={entry.entryId} data-selected={selected || undefined}>
        <div className="hd-live-meta"><code>{entry.entryId}</code> · {label(`kind.${entry.kind}`)}{entry.seq !== undefined ? ` · #${entry.seq}` : ""}{selected && <> · {label("selected")}</>}</div>
        {long ? <details><summary>{label("fullText")} · {Array.from(entry.text).slice(0, 120).join("")}…</summary><pre className="hd-live-text">{entry.text}</pre></details> : <pre className="hd-live-text">{entry.text}</pre>}
        {entry.truncated && <p>{label("truncated")}</p>}
      </li>;
    })}</ol>}
  </section>;
}
