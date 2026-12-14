import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { Translate } from "./HindsightSection";
import { advanceDemo, buildDemoQuery, demoCanCapture, demoWindow, DEMO_SOURCES, DEMO_TICK_MS, DEMO_VISIBLE, EMPTY_DEMO, type DemoPolicy, type DemoRecord } from "./demo-model";

const MOTION = "(prefers-reduced-motion: reduce)";
const W_ID = "hindsight-demo-window";
const I_ID = "hindsight-demo-query";
export const DEMO_HEADING_ID = "hindsight-demo-heading";
export const POLICY_HEADING_ID = "hindsight-autorecall-heading";

export function focusAutorecallHeading(id: string) {
  const heading = document.getElementById(id);
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "start" });
}

/** Feature-local playback; deliberately has no form methods or host data connection. */
export function DemoBuffer({ t, enabled, allowed, n, cap }: DemoPolicy & { t: Translate }) {
  const [simulation, setSimulation] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [demo, setDemo] = useState(EMPTY_DEMO);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && Boolean(window.matchMedia?.(MOTION).matches));
  const [pointer, setPointer] = useState(false);
  const [reading, setReading] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const policy = { enabled: enabled || simulation, allowed, n, cap };
  const canCapture = demoCanCapture(policy);
  const hasSource = DEMO_SOURCES.some(source => allowed[source]);
  const windowRecords = n === undefined ? [] : demoWindow(demo.history, allowed, n);
  const query = n === undefined || cap === undefined ? undefined : buildDemoQuery(windowRecords, cap);
  const rows = windowRecords.slice(-DEMO_VISIBLE);
  const [ghost, setGhost] = useState<DemoRecord>();
  const previous = useRef<{ serial: number; oldest?: DemoRecord }>({ serial: 0 });

  useEffect(() => {
    if (typeof document === "undefined") return;
    const motion = window.matchMedia?.(MOTION);
    const onVisibility = () => setHidden(document.hidden);
    const onMotion = () => {
      setReduced(Boolean(motion?.matches));
      if (motion?.matches) setPlaying(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    motion?.addEventListener("change", onMotion);
    onVisibility();
    onMotion();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      motion?.removeEventListener("change", onMotion);
    };
  }, []);

  // A change to the draft master ends an earlier demo-only override before paint.
  useLayoutEffect(() => {
    setSimulation(false);
    setPlaying(false);
  }, [enabled]);

  useEffect(() => {
    if (!playing || !canCapture || reduced || hidden || pointer || reading || typeof document === "undefined") return;
    const timer = setInterval(() => {
      if (!document.hidden && !window.matchMedia?.(MOTION).matches) {
        setDemo(current => advanceDemo(current, policy, index => t(`demo.sample.${index}`)));
      }
    }, DEMO_TICK_MS);
    return () => clearInterval(timer);
  }, [playing, canCapture, reduced, hidden, pointer, reading, policy.enabled, allowed.user_text, allowed.assistant_text, allowed.tool_title, n, cap, t]);

  const first = windowRecords[0];
  const oldestVisible = windowRecords.length <= DEMO_VISIBLE ? first : undefined;
  const firstId = first?.id;
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { serial: demo.serial, oldest: oldestVisible };
    if (hidden || reduced || demo.serial <= before.serial || !before.oldest || before.oldest.id === firstId) {
      setGhost(undefined);
      return;
    }
    setGhost(before.oldest);
    const timer = setTimeout(() => setGhost(undefined), 130);
    return () => clearTimeout(timer);
  }, [demo.serial, oldestVisible, firstId, hidden, reduced]);

  const status = !policy.enabled ? "demo.masterOff" : !hasSource ? "demo.noSources"
    : n === undefined || cap === undefined ? "demo.invalid"
    : reduced ? "demo.reduced" : hidden ? "demo.hidden"
    : !playing ? "demo.paused" : pointer || reading ? "demo.reading" : "demo.playing";
  const step = () => {
    if (!canCapture || hidden || (typeof document !== "undefined" && document.hidden)) return;
    setPlaying(false);
    setDemo(advanceDemo(demo, policy, index => t(`demo.sample.${index}`)));
    setAnnouncement(t("demo.stepped", { id: demo.serial + 1 }));
  };
  const recordRow = (r: DemoRecord, index: number, isGhost = false) => {
    const state = !query ? "unknown" : index < query.first ? "outside"
      : query.partial && r.id === windowRecords.at(-1)?.id ? "partial" : "full";
    return <li key={r.id} className={isGhost ? "hd-record hd-record-out" : `hd-record${r.id === demo.serial ? " hd-record-in" : ""}`} aria-hidden={isGhost || undefined}>
      <div className="hd-record-meta">
        <span className="hd-code">#{String(r.id).padStart(3, "0")}</span>
        <span className="hd-source" data-demo-source={r.source} title={r.source}>{t(`demo.source.${r.source}`)}</span>
        {!isGhost && <span className="hd-member" data-demo-member={state}>{t(`demo.member.${state}`)}</span>}
      </div>
      <span className="hd-record-text" title={r.text}>{r.text}</span>
    </li>;
  };

  return <aside className="hd-preview" aria-labelledby={DEMO_HEADING_ID}>
    <div className="hd-preview-bar">
      <span className="hd-demo-badge">{t("demo.label")}</span>
      <button className="hd-jump" type="button" onClick={() => focusAutorecallHeading(POLICY_HEADING_ID)}>{t("demo.toSettings")}</button>
    </div>
    <h3 id={DEMO_HEADING_ID} tabIndex={-1}>{t("demo.title")}</h3>
    <p className="hd-note">{t("demo.intro")}</p>
    <div className="hd-demo-buttons">
      {!enabled && <Button className={simulation ? "hd-demo-button" : "hd-demo-button hd-primary"} variant={simulation ? "outline" : "primary"} type="button" onClick={() => {
        setSimulation(!simulation);
        setPlaying(false);
        setAnnouncement(t(simulation ? "demo.simOff" : "demo.simOn"));
      }}>{t(simulation ? "demo.disableOnly" : "demo.enableOnly")}</Button>}
      <Button className={playing || enabled ? "hd-demo-button hd-primary" : "hd-demo-button"} variant={playing || enabled ? "primary" : "outline"} type="button" disabled={reduced || (!playing && (!canCapture || hidden))} onClick={() => {
        setPlaying(!playing);
        setAnnouncement(t(playing ? "demo.paused" : "demo.started"));
      }}>{t(playing ? "demo.pause" : "demo.play")}</Button>
      <Button className="hd-demo-button" variant="outline" type="button" disabled={!canCapture || hidden} onClick={step}>{t("demo.step")}</Button>
      <Button className="hd-demo-button" variant="outline" type="button" disabled={!demo.serial && !playing} onClick={() => {
        setPlaying(false);
        setDemo(EMPTY_DEMO);
        setAnnouncement(t("demo.resetDone"));
      }}>{t("demo.reset")}</Button>
    </div>
    <p className="hd-demo-status">{t(status)}</p>
    <span className="hd-sr" aria-live="polite">{announcement}</span>
    <div className="hd-preview-read"
      onPointerEnter={event => { if (event.pointerType === "mouse") setPointer(true); }} onPointerLeave={() => setPointer(false)}
      onFocus={() => setReading(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setReading(false); }}>
      <section className="hd-inspect" aria-labelledby={W_ID} tabIndex={0}>
        <div className="hd-inspect-head"><h4 id={W_ID}>{t("demo.window")}</h4><span className="hd-count">{n === undefined ? "— / —" : `${windowRecords.length} / ${n}`}</span></div>
        <p className="hd-note">{t("demo.windowHint")}</p>
        <div className="hd-list-box">
          {rows.length ? <ol className="hd-records">{rows.map((r, i) => recordRow(r, windowRecords.length - rows.length + i))}</ol>
            : <p className="hd-empty">{t(n === undefined ? "demo.invalidWindow" : !hasSource ? "demo.noSources" : "demo.emptyWindow")}</p>}
          {ghost && !hidden && !reduced && <ol className="hd-records hd-exit" aria-hidden="true">{recordRow(ghost, 0, true)}</ol>}
        </div>
        <p className="hd-note">{rows.length < windowRecords.length ? t("demo.tail", { total: windowRecords.length }) : t("demo.order")}</p>
      </section>
      <section className="hd-inspect" aria-labelledby={I_ID} tabIndex={0}>
        <div className="hd-inspect-head"><h4 id={I_ID}>{t("demo.query")}</h4><span className="hd-count">{t("demo.total", { count: query ? windowRecords.length - query.first : "—" })}</span></div>
        <p className="hd-note">{t("demo.queryHint")}</p>
        <div className="hd-query-meter">
          <span>{t("demo.codePoints")}</span><span className="hd-count">{query?.chars ?? "—"} / {cap ?? "—"}</span>
        </div>
        <div className="hd-track" aria-hidden="true"><div style={{ width: `${query && cap ? query.chars / cap * 100 : 0}%` }} /></div>
        <p className="hd-note">{!query ? t("demo.invalid") : !windowRecords.length ? t("demo.emptyQuery") : query.partial ? t("demo.trimmed", { dropped: query.first }) : t("demo.dropped", { dropped: query.first })}</p>
        {query?.lastWire && <><p className="hd-note hd-last-label">{t("demo.last")}</p><pre className="hd-wire"><code>{query.lastWire}</code></pre></>}
      </section>
    </div>
  </aside>;
}
