/** Host-native, page-scoped aliases. Never redefine host tokens or Appearance. */
export const HINDSIGHT_CHROME_CSS = `
/* Keep dialog geometry stable while switching Hindsight tabs; only this plugin's page opts in. */
@media (min-width:1248px) {
  [data-shortcut-modal="settings"][role="dialog"]:has([data-hindsight-page]) { width:min(1476px,calc(100vw - 32px)) }
}
[data-hindsight-page] {
  --hd-bg:var(--dsw-alias-bg-base); --hd-frame:var(--dsw-alias-settings-card-fill);
  --hd-surface:var(--dsw-alias-settings-card-fill); --hd-field:var(--dsw-alias-bg-layer-3);
  --hd-hover:var(--dsw-alias-interactive-bg-hover);
  --hd-text:var(--dsw-alias-label-primary); --hd-strong:var(--dsw-alias-label-primary);
  --hd-muted:var(--dsw-alias-label-tertiary); --hd-line:var(--dsw-alias-settings-card-stroke);
  --hd-border:var(--dsw-alias-border-l4); --hd-accent:var(--dsw-alias-label-primary);
  --hd-primary:var(--dsw-alias-label-primary); --hd-on-primary:var(--dsw-alias-bg-base);
  --hd-selected:var(--dsw-alias-interactive-bg-hover); --hd-on-selected:var(--dsw-alias-label-primary);
  --hd-ring:var(--dsw-alias-label-primary); --hd-warning:var(--dsw-alias-state-warn-primary);
  --hd-warning-bg:var(--dsw-alias-interactive-bg-hover); --hd-danger:var(--dsw-alias-state-error-primary);
  --hd-success:var(--dsw-alias-state-success-primary); --hd-track:var(--dsw-alias-border-l2);
  --hd-radius:var(--dsw-radius-sm); --hd-ease:cubic-bezier(.22,1,.36,1);
  --hd-mono:var(--ds-font-family-code,monospace);
  box-sizing:border-box; color:var(--hd-text); font-family:inherit; overflow-wrap:anywhere;
}
[data-hindsight-page] *, [data-hindsight-page] *::before { box-sizing:border-box }
[data-hindsight-page] :is(button,input,select,summary,[tabindex]):focus-visible { outline:2px solid var(--hd-ring); outline-offset:3px }
[data-hindsight-page] [data-hindsight-nav] button[aria-current] { background:var(--hd-selected); color:var(--hd-on-selected) }
[data-hindsight-page] [data-hindsight-nav] button { color:var(--hd-text); min-height:44px }
[data-hindsight-page] [data-effective-field] { padding:8px 0; border-bottom:1px solid var(--hd-line) }
[data-hindsight-page] [data-effective-field]:last-child { border-bottom:0 }
[data-hindsight-page] [data-effective-field] dd { padding:6px 8px; background:var(--hd-surface); border:1px solid var(--hd-line); border-radius:var(--hd-radius); white-space:pre-wrap }
[data-hindsight-page] :is(code,[data-effective-field] dd) { font-family:var(--hd-mono); font-variant-numeric:tabular-nums }
/* Switch, field and Save/Discard visuals remain owned by host primitives. */
[data-hindsight-page] [data-switch-row] button[role="switch"] { position:relative }
[data-hindsight-page] [data-switch-row] button[role="switch"]::before { content:''; position:absolute; inset:-11px 0 }
[data-hindsight-page] [data-value-field] input { font-variant-numeric:tabular-nums }
[data-hindsight-page] [data-value-field] input[aria-invalid="true"] { border-color:var(--hd-danger) }
@media (max-width:640px) {
  [data-hindsight-page] [data-value-field] input { font-size:16px }
}
`;

/** Recall policy and read-only buffer layout; dialog geometry belongs to the stable page chrome. */
export const AUTORECALL_CSS = `
[data-hindsight-page][data-hindsight-autorecall] { max-width:1240px; container:hindsight-v2 / inline-size }
[data-hindsight-autorecall] :is(.hd-policy,.hd-preview) { min-width:0; border:1px solid var(--hd-line); border-radius:var(--dsw-radius-lg); padding:clamp(12px,1.7vw,20px) }
[data-hindsight-autorecall] .hd-layout { display:grid; grid-template-columns:minmax(0,1fr); align-items:start; gap:20px }
[data-hindsight-autorecall] .hd-policy { background:var(--hd-frame) }
[data-hindsight-autorecall] .hd-preview { background:var(--hd-surface) }
[data-hindsight-autorecall] :is(.hd-pane-bar,.hd-preview-bar,.hd-inspect-head,.hd-query-meter) { display:flex; align-items:center; justify-content:space-between; gap:6px 12px; flex-wrap:wrap }
[data-hindsight-autorecall] :is(.hd-pane-bar,.hd-preview-bar) { border-bottom:1px solid var(--hd-line); padding-bottom:8px; margin-bottom:12px; font-size:12px; font-weight:500; color:var(--hd-muted) }
[data-hindsight-autorecall] :is(h3,h4,h5,p,pre) { margin:0 }
[data-hindsight-autorecall] h3 { font-size:16px; font-weight:500; line-height:1.5; color:var(--hd-strong) }
[data-hindsight-autorecall] h4 { font-size:14px; font-weight:500; line-height:1.5; color:var(--hd-strong) }
[data-hindsight-autorecall] h5 { font-size:12px; font-weight:500; color:var(--hd-muted); margin:12px 0 0 }
[data-hindsight-autorecall] .hd-note { font-size:12.5px; line-height:1.5; color:var(--hd-muted); margin:4px 0 0 }
[data-hindsight-autorecall] .hd-intro { margin-bottom:12px }
[data-hindsight-autorecall] .hd-jump { min-height:44px; margin-block:-6px; border:0; background:none; color:var(--hd-on-selected); font-family:inherit; font-size:12px; font-weight:550; line-height:1.4; cursor:pointer; padding:0 6px; text-decoration:underline; text-underline-offset:2px }
[data-hindsight-autorecall] .hd-master { padding-inline:12px; background:var(--hd-surface); border:1px solid var(--hd-line); border-radius:var(--dsw-radius-md) }
[data-hindsight-autorecall] .hd-master [data-switch-row] > div:first-child > div:first-child { font-size:14px !important; font-weight:500 !important }
[data-hindsight-autorecall] .hd-group { margin:16px 0 0 }
[data-hindsight-autorecall] .hd-group > h4 { margin-bottom:4px }
[data-hindsight-autorecall] [data-switch-row] { align-items:center !important; flex-direction:row !important; gap:8px !important; padding:8px 0 !important }
[data-hindsight-autorecall] [data-switch-row] > div:last-child { align-self:center; justify-content:flex-end }
[data-hindsight-autorecall] [data-switch-row] button:not([role="switch"]), [data-hindsight-autorecall] .hd-reset-budget { min-height:44px; color:var(--hd-muted) }
[data-hindsight-autorecall] .hd-source-settings { border-top:1px solid var(--hd-line) }
[data-hindsight-autorecall] .hd-source-settings [data-switch-row], [data-hindsight-autorecall] [data-value-field] { border-bottom:1px solid var(--hd-line) }
[data-hindsight-autorecall] [data-value-field] { padding-block:4px }
[data-hindsight-autorecall] .hd-trigger { display:grid; grid-template-columns:minmax(0,1fr); gap:0 12px; align-items:center; min-width:0; padding:8px 0; border-bottom:1px solid var(--hd-line) }
[data-hindsight-autorecall] .hd-trigger-label { font-weight:650 }
[data-hindsight-autorecall] .hd-trigger-meta { display:flex; align-items:center; flex-wrap:wrap; gap:4px 8px; min-width:0 }
[data-hindsight-autorecall] .hd-threshold { grid-column:1/-1; margin:6px 0 0; padding:4px 10px; background:var(--hd-surface); border-radius:var(--hd-radius) }
[data-hindsight-autorecall] .hd-threshold[data-inactive="true"] { border-left:2px solid var(--hd-track) }
[data-hindsight-autorecall] .hd-threshold [data-value-field] { border-bottom:0 }
[data-hindsight-autorecall] .hd-segments { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); position:relative; isolation:isolate; min-width:0 }
[data-hindsight-autorecall] .hd-segments::before { content:''; position:absolute; inset:6px 0; z-index:-1; border:1px solid var(--hd-border); border-radius:var(--dsw-radius-sm); background:var(--hd-surface) }
[data-hindsight-autorecall] .hd-segment { display:grid; align-items:center; padding:0 2px; min-height:44px; min-width:0; position:relative; cursor:pointer }
[data-hindsight-autorecall] :is(.hd-segment input,.hd-sr) { position:absolute; width:1px; height:1px; padding:0; border:0; overflow:hidden; clip-path:inset(50%); white-space:nowrap }
[data-hindsight-autorecall] .hd-segment span { display:grid; place-items:center; min-height:32px; padding:3px; border:1px solid transparent; border-radius:var(--dsw-radius-sm); text-align:center; font-size:12px; color:var(--hd-muted) }
[data-hindsight-autorecall] .hd-segment:hover span { color:var(--hd-text); background:var(--hd-hover) }
[data-hindsight-autorecall] .hd-segment input:checked + span { background:var(--hd-selected); color:var(--hd-on-selected); border-color:var(--hd-accent); font-weight:650 }
[data-hindsight-autorecall] .hd-segment input[value="off"]:checked + span { background:var(--hd-hover); color:var(--hd-text); border-color:var(--hd-border) }
[data-hindsight-autorecall] .hd-segment input:focus-visible + span { outline:2px solid var(--hd-ring); outline-offset:3px }
[data-hindsight-autorecall] .hd-segment input:disabled + span { opacity:.62; cursor:default }
[data-hindsight-autorecall] :is(.hd-warning,.hd-policy-summary) { margin-top:12px; padding:8px 12px; border-radius:var(--hd-radius); background:var(--hd-surface); font-size:13px }
[data-hindsight-autorecall] .hd-warning { border-left:2px solid var(--hd-warning); color:var(--hd-warning); background:var(--hd-warning-bg) }
[data-hindsight-autorecall] .hd-demo-badge { border:1px solid var(--hd-border); border-radius:var(--dsw-radius-xs,var(--dsw-radius-sm)); padding:2px 8px; background:var(--hd-selected); color:var(--hd-on-selected); font-weight:650 }
[data-hindsight-autorecall] .hd-demo-buttons { display:flex; flex-wrap:wrap; gap:6px; margin:12px 0 6px }
[data-hindsight-autorecall] .hd-demo-button { min-height:44px; border-radius:var(--dsw-radius-sm); background:var(--hd-field); color:var(--hd-text); border:1px solid var(--hd-border) }
[data-hindsight-autorecall] .hd-demo-button:disabled { opacity:.55 }
[data-hindsight-autorecall] .hd-demo-button:hover:not(:disabled) { background:var(--hd-hover) }
[data-hindsight-autorecall] .hd-demo-button.hd-primary { background:var(--hd-primary); color:var(--hd-on-primary); border-color:var(--hd-primary) }
[data-hindsight-autorecall] .hd-demo-button.hd-primary:hover:not(:disabled) { background:var(--hd-selected); color:var(--hd-on-selected); border-color:var(--hd-accent) }
[data-hindsight-autorecall] .hd-actions { display:flex; justify-content:flex-end; margin-top:12px; padding-top:12px; border-top:1px solid var(--hd-line) }
[data-hindsight-autorecall] #hindsight-demo-heading, [data-hindsight-autorecall] #hindsight-autorecall-heading { scroll-margin-block:12px }
[data-hindsight-autorecall] .hd-demo-status { min-height:1.5em; color:var(--hd-on-selected); font-size:12px }
[data-hindsight-autorecall] .hd-inspect { margin:12px 0 0; padding:10px 12px; background:var(--hd-bg); border:1px solid var(--hd-line); border-radius:var(--dsw-radius-md) }
[data-hindsight-autorecall] .hd-inspect h4 { font-size:14px }
[data-hindsight-autorecall] .hd-count { font:550 12px/1.4 var(--hd-mono); color:var(--hd-on-selected) }
[data-hindsight-autorecall] .hd-list-box { position:relative; margin:8px 0 0 }
[data-hindsight-autorecall] .hd-records { display:grid; gap:4px; padding:0; margin:0; list-style:none }
[data-hindsight-autorecall] .hd-record { min-width:0; background:var(--hd-field); border:1px solid var(--hd-line); border-radius:var(--hd-radius); padding:4px 6px; font-size:12px }
[data-hindsight-autorecall] .hd-record-meta { display:flex; align-items:center; gap:2px 6px; flex-wrap:wrap; margin-bottom:1px }
[data-hindsight-autorecall] :is(.hd-code,.hd-wire) { font:12px/1.5 var(--hd-mono) }
[data-hindsight-autorecall] .hd-source { font-weight:650; border-radius:var(--dsw-radius-xs,var(--dsw-radius-sm)); padding:1px 5px; color:var(--hd-on-selected); background:var(--hd-selected) }
[data-hindsight-autorecall] .hd-source[data-demo-source="assistant_text"] { color:var(--hd-success) }
[data-hindsight-autorecall] .hd-source[data-demo-source="tool_title"] { color:var(--hd-warning) }
[data-hindsight-autorecall] .hd-member { margin-inline-start:auto; color:var(--hd-muted) }
[data-hindsight-autorecall] .hd-member[data-demo-member="full"] { color:var(--hd-success) }
[data-hindsight-autorecall] .hd-member[data-demo-member="partial"] { color:var(--hd-warning) }
[data-hindsight-autorecall] .hd-record-text { display:block; white-space:pre-wrap; overflow-wrap:anywhere }
[data-hindsight-autorecall] .hd-empty { padding:12px 8px; border:1px dashed var(--hd-border); border-radius:var(--hd-radius); color:var(--hd-muted); font-size:13px }
[data-hindsight-autorecall] .hd-record-in { animation:hindsight-v2-in 200ms var(--hd-ease) both }
[data-hindsight-autorecall] .hd-exit { position:absolute; inset:0 0 auto; pointer-events:none; z-index:1 }
[data-hindsight-autorecall] .hd-record-out { animation:hindsight-v2-out 130ms ease-out both }
[data-hindsight-autorecall] .hd-query-meter { margin:10px 0 4px; font-size:12px; color:var(--hd-muted) }
[data-hindsight-autorecall] .hd-track { height:4px; border-radius:var(--dsw-radius-sm); background:var(--hd-track); overflow:hidden }
[data-hindsight-autorecall] .hd-track > div { height:100%; background:var(--hd-accent); transition:width 150ms ease-out }
[data-hindsight-autorecall] .hd-last-label { margin-top:8px }
[data-hindsight-autorecall] .hd-wire { padding:6px 8px; margin-top:4px; white-space:pre-wrap; overflow-wrap:anywhere; background:var(--hd-surface); border-radius:var(--hd-radius); border:1px solid var(--hd-line) }
/* Live data is an observer readout, not a facts search or configuration input. */
[data-hindsight-autorecall] :is(.hd-live,.hd-live-panel) { min-width:0; padding:clamp(12px,1.7vw,20px); border:1px solid var(--hd-line); border-radius:var(--dsw-radius-lg); background:var(--hd-surface) }
[data-hindsight-autorecall] :is(.hd-live-head,.hd-live-meta,.hd-live-actions,.hd-live-metrics,.hd-live-entry-head) { display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px; min-width:0 }
[data-hindsight-autorecall] .hd-live-head { justify-content:space-between; align-items:flex-start; gap:8px 16px; padding-bottom:12px; border-bottom:1px solid var(--hd-line) }
[data-hindsight-autorecall] .hd-live-heading { flex:1 1 200px; min-width:0 }
[data-hindsight-autorecall] :is(.hd-live-subtitle,.hd-live-note) { color:var(--hd-muted); font-size:12px; line-height:1.6; margin-top:4px }
[data-hindsight-autorecall] .hd-live-status { padding-top:10px; min-height:2em }
[data-hindsight-autorecall] .hd-live-status:is([data-live-state="error"],[data-live-state="forbidden"]) { color:var(--hd-danger) }
[data-hindsight-autorecall] .hd-live-metrics { padding-top:6px; font-size:12px; line-height:1.6; color:var(--hd-muted); gap:4px 16px }
[data-hindsight-autorecall] .hd-live-metrics strong { color:var(--hd-text); font-weight:500; font-variant-numeric:tabular-nums }
[data-hindsight-autorecall] .hd-live-list { display:grid; gap:0; padding:0; margin:12px 0 0; list-style:none }
[data-hindsight-autorecall] .hd-live-entry { min-width:0; padding:12px 0 12px 12px; border-top:1px solid var(--hd-line); border-inline-start:2px solid var(--hd-line) }
[data-hindsight-autorecall] .hd-live-entry[data-selected="true"] { border-inline-start-color:var(--hd-border) }
[data-hindsight-autorecall] .hd-live-entry-head { justify-content:space-between; margin-bottom:6px; font-size:12px; line-height:1.5 }
[data-hindsight-autorecall] .hd-live-kind { font-weight:500; color:var(--hd-text) }
[data-hindsight-autorecall] .hd-live-kind[data-live-kind="assistant_text"] { color:var(--hd-success) }
[data-hindsight-autorecall] .hd-live-kind[data-live-kind="tool_title"] { color:var(--hd-warning) }
[data-hindsight-autorecall] :is(.hd-live-meta,.hd-live-status,.hd-live-selection) { color:var(--hd-muted); font-size:12px; line-height:1.6 }
[data-hindsight-autorecall] .hd-live-completed { color:var(--hd-success); font-size:11px; line-height:1.5; white-space:nowrap; font-variant-numeric:tabular-nums }
[data-hindsight-autorecall] .hd-live-text { white-space:pre-wrap; overflow-wrap:anywhere; font-family:inherit; font-size:13px; line-height:1.7; color:var(--hd-text) }
/* A stable excerpt keeps the clicked summary the same height in either state. */
[data-hindsight-autorecall] .hd-live-preview { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; margin-top:4px }
[data-hindsight-autorecall] :is(.hd-live-technical,.hd-live-entry-details) { color:var(--hd-muted); font-size:12px; line-height:1.6 }
[data-hindsight-autorecall] .hd-live-technical { margin-top:10px }
[data-hindsight-autorecall] .hd-live-entry-details { margin-top:6px }
[data-hindsight-autorecall] :is(.hd-live-technical,.hd-live-entry-details,.hd-live-content) > summary { cursor:pointer; overflow-wrap:anywhere }
[data-hindsight-autorecall] :is(.hd-live-technical,.hd-live-entry-details) > summary { padding-block:4px }
[data-hindsight-autorecall] .hd-live-technical > :not(summary) { margin-top:8px }
[data-hindsight-autorecall] .hd-live-policy { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:4px 12px; margin:6px 0 0 }
[data-hindsight-autorecall] .hd-live-policy :is(dt,dd) { margin:0; min-width:0 }
[data-hindsight-autorecall] .hd-live-policy dd { color:var(--hd-text); font-variant-numeric:tabular-nums }
[data-hindsight-autorecall] .hd-live-read { color:var(--hd-muted); font-size:12px; line-height:1.6 }
[data-hindsight-autorecall] .hd-live-fulltext { margin-top:8px; max-height:24rem; max-height:min(24rem,50dvh); overflow:auto; overscroll-behavior:contain; scrollbar-width:thin }
[data-hindsight-autorecall] .hd-live-actions { flex:0 1 auto }
[data-hindsight-autorecall] .hd-live-actions button { min-height:44px; max-width:100%; white-space:normal; overflow-wrap:anywhere }
@container hindsight-v2 (max-width:479px) {
  [data-hindsight-autorecall] [data-switch-row] { flex-wrap:wrap }
  [data-hindsight-autorecall] [data-switch-row] > div:first-child { flex:1 1 180px; min-width:0 }
}
@container hindsight-v2 (min-width:480px) {
  [data-hindsight-autorecall] .hd-trigger { grid-template-columns:minmax(0,1fr) minmax(200px,44%); align-items:start }
  [data-hindsight-autorecall] .hd-segments { grid-column:2; grid-row:1 / span 2; align-self:center }
}
@container hindsight-v2 (min-width:960px) {
  [data-hindsight-autorecall] .hd-layout { grid-template-columns:minmax(0,1fr) clamp(380px,34cqi,440px) }
  [data-hindsight-autorecall] .hd-preview { position:sticky; top:0; max-height:calc(100vh - 180px); max-height:calc(100dvh - 180px); overflow:auto; scrollbar-width:thin }
  [data-hindsight-autorecall] .hd-jump { display:none }
}
@media (prefers-reduced-motion:reduce) {
  [data-hindsight-autorecall] :is(.hd-record-in,.hd-record-out) { animation:none }
  [data-hindsight-autorecall] .hd-track > div { transition:none }
}
@keyframes hindsight-v2-in { from { opacity:0;transform:translateY(6px) } to { opacity:1;transform:none } }
@keyframes hindsight-v2-out { from { opacity:1 } to { opacity:0;transform:translateY(-4px) } }
`;
