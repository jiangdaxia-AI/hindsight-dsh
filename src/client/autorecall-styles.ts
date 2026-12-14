/** Shared chrome comes from the approved buffer preview; it never themes other host sections. */
export const HINDSIGHT_CHROME_CSS = `
[data-hindsight-page] {
  --hd-bg:#0b0b0d; --hd-frame:#131317; --hd-surface:#0f0f13; --hd-field:#1b1b21; --hd-hover:#212127;
  --hd-text:#dadadb; --hd-strong:#f2f2f4; --hd-muted:#9a9aa0; --hd-line:#ffffff1a; --hd-border:#6a6a6b;
  --hd-accent:#4e7dff; --hd-primary:#3560e0; --hd-selected:#19213a; --hd-on-selected:#dce5ff; --hd-ring:#85a5ff;
  --hd-warning:#fbbf24; --hd-warning-bg:#221c12; --hd-danger:#fca5a5; --hd-success:#6ee7b7; --hd-track:#333845;
  --hd-radius:8px; --hd-ease:cubic-bezier(.22,1,.36,1);
  --hd-mono:'JetBrains Mono',ui-monospace,Consolas,monospace;
  --dsw-alias-label-primary:var(--hd-text); --dsw-alias-label-secondary:var(--hd-text); --dsw-alias-label-tertiary:var(--hd-muted);
  --dsw-alias-bg-base:var(--hd-bg); --dsw-alias-settings-card-fill:var(--hd-frame); --dsw-alias-settings-card-stroke:var(--hd-line);
  --dsw-alias-border-l2:var(--hd-border); --dsw-alias-interactive-bg-hover:var(--hd-hover);
  --dsw-alias-state-error-primary:var(--hd-danger); --dsw-alias-state-warn-primary:var(--hd-warning);
  --dsw-alias-state-success-primary:var(--hd-success); accent-color:var(--hd-accent);
  --dsw-alias-bg-layer-3:var(--hd-field); --dsw-alias-border-l4:var(--hd-border);
  box-sizing:border-box; color-scheme:dark;
  padding:clamp(8px,1.3vw,16px); border-radius:calc(var(--hd-radius) * 2); color:var(--hd-text); background:var(--hd-bg);
  font:450 14px/1.5 Inter,system-ui,-apple-system,'Segoe UI',sans-serif; overflow-wrap:anywhere;
}
[data-hindsight-page] *, [data-hindsight-page] *::before { box-sizing:border-box }
[data-hindsight-page] :is(button,input,select,summary,[tabindex]):focus-visible { outline:2px solid var(--hd-ring); outline-offset:3px }
[data-hindsight-page] [data-hindsight-nav] button[aria-current] { background:var(--hd-selected); color:var(--hd-on-selected) }
[data-hindsight-page] [data-hindsight-nav] button { color:var(--hd-text); min-height:44px }
[data-hindsight-page] [data-effective-field] { padding:8px 0; border-bottom:1px solid var(--hd-line) }
[data-hindsight-page] [data-effective-field]:last-child { border-bottom:0 }
[data-hindsight-page] [data-effective-field] dd { padding:6px 8px; background:var(--hd-surface); border:1px solid var(--hd-line); border-radius:var(--hd-radius); white-space:pre-wrap }
[data-hindsight-page] :is(code,[data-effective-field] dd) { font-family:var(--hd-mono); font-variant-numeric:tabular-nums }
[data-hindsight-page] [data-switch-row] button[role="switch"] { position:relative; width:44px; height:22px; border:1px solid var(--hd-border); border-radius:9999px; background:var(--hd-bg) }
[data-hindsight-page] [data-switch-row] button[role="switch"]::before { content:''; position:absolute; inset:-11px 0 }
[data-hindsight-page] [data-switch-row] button[role="switch"][aria-checked="true"] { background:var(--hd-primary); border-color:var(--hd-accent) }
[data-hindsight-page] [data-value-field] input { background:var(--hd-field); color:var(--hd-text); border:1px solid var(--hd-border); border-radius:var(--hd-radius); font-size:16px; font-variant-numeric:tabular-nums }
[data-hindsight-page] [data-value-field] input:hover { background:var(--hd-hover) }
[data-hindsight-page] [data-value-field] input[aria-invalid="true"] { border-color:var(--hd-danger) }
/* The adjacent footer is owned by SettingsForm; only this plugin's button is themed. */
[data-hindsight-page] + div > button:not(:disabled) { background:#3560e0; color:#fff }
[data-hindsight-page] + div > button { border-radius:9999px; min-height:44px }
[data-hindsight-page] + div > button:focus-visible { outline:2px solid #85a5ff; outline-offset:3px }
`;

/** Autorecall-only inspector layout and animation. The single host selector depends on its settings marker, not a hashed class. */
export const AUTORECALL_CSS = `
@media (min-width:1248px) {
  [data-shortcut-modal="settings"][role="dialog"]:has([data-hindsight-autorecall="true"]) { width:1476px }
}
[data-hindsight-page][data-hindsight-autorecall] { max-width:1240px; container:hindsight-v2 / inline-size }
[data-hindsight-autorecall] :is(.hd-policy,.hd-preview) { min-width:0; border:1px solid var(--hd-line); border-radius:calc(var(--hd-radius) * 2); padding:clamp(12px,1.7vw,20px) }
[data-hindsight-autorecall] .hd-layout { display:grid; grid-template-columns:minmax(0,1fr); align-items:start; gap:20px }
[data-hindsight-autorecall] .hd-policy { background:var(--hd-frame) }
[data-hindsight-autorecall] .hd-preview { background:var(--hd-surface); box-shadow:inset 0 0 0 1px #ffffff0e,0 8px 40px #0a0a0a66 }
[data-hindsight-autorecall] :is(.hd-pane-bar,.hd-preview-bar,.hd-inspect-head,.hd-query-meter) { display:flex; align-items:center; justify-content:space-between; gap:6px 12px; flex-wrap:wrap }
[data-hindsight-autorecall] :is(.hd-pane-bar,.hd-preview-bar) { border-bottom:1px solid var(--hd-line); padding-bottom:8px; margin-bottom:12px; font-size:11px; font-weight:550; letter-spacing:.08em; color:var(--hd-muted); text-transform:uppercase }
[data-hindsight-autorecall] :is(h3,h4,h5,p,pre) { margin:0 }
[data-hindsight-autorecall] h3 { font-size:24px; font-weight:650; line-height:1.2; color:var(--hd-strong) }
[data-hindsight-autorecall] h4 { font-size:17px; font-weight:650; line-height:1.35; color:var(--hd-strong) }
[data-hindsight-autorecall] h5 { font-size:11px; font-weight:650; color:var(--hd-muted); letter-spacing:.08em; text-transform:uppercase; margin:12px 0 0 }
[data-hindsight-autorecall] .hd-note { font-size:12.5px; line-height:1.5; color:var(--hd-muted); margin:4px 0 0 }
[data-hindsight-autorecall] .hd-intro { margin-bottom:12px }
[data-hindsight-autorecall] .hd-jump { min-height:44px; margin-block:-6px; border:0; background:none; color:var(--hd-on-selected); font-family:inherit; font-size:12px; font-weight:550; line-height:1.4; cursor:pointer; padding:0 6px; text-decoration:underline; text-underline-offset:2px }
[data-hindsight-autorecall] .hd-master { padding-inline:12px; background:var(--hd-surface); border:1px solid var(--hd-line); border-radius:calc(var(--hd-radius) * 1.5) }
[data-hindsight-autorecall] .hd-master[data-master-on="true"] { background:var(--hd-selected); border-color:var(--hd-accent) }
[data-hindsight-autorecall] .hd-master [data-switch-row] > div:first-child > div:first-child { font-size:17px !important; font-weight:650 !important }
[data-hindsight-autorecall] .hd-group { margin:16px 0 0 }
[data-hindsight-autorecall] .hd-group > h4 { margin-bottom:4px }
[data-hindsight-autorecall] [data-switch-row] { align-items:center !important; flex-direction:row !important; gap:8px !important; padding:8px 0 !important }
[data-hindsight-autorecall] [data-switch-row] > div:last-child { align-self:center; justify-content:flex-end }
[data-hindsight-autorecall] [data-switch-row] button:not([role="switch"]), [data-hindsight-autorecall] .hd-reset-budget { min-height:24px; color:var(--hd-muted) }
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
[data-hindsight-autorecall] .hd-segments::before { content:''; position:absolute; inset:6px 0; z-index:-1; border:1px solid var(--hd-border); border-radius:9999px; background:var(--hd-surface) }
[data-hindsight-autorecall] .hd-segment { display:grid; align-items:center; padding:0 2px; min-height:44px; min-width:0; position:relative; cursor:pointer }
[data-hindsight-autorecall] :is(.hd-segment input,.hd-sr) { position:absolute; width:1px; height:1px; padding:0; border:0; overflow:hidden; clip-path:inset(50%); white-space:nowrap }
[data-hindsight-autorecall] .hd-segment span { display:grid; place-items:center; min-height:28px; padding:3px; border:1px solid transparent; border-radius:9999px; text-align:center; font-size:12px; color:var(--hd-muted) }
[data-hindsight-autorecall] .hd-segment:hover span { color:var(--hd-text); background:var(--hd-hover) }
[data-hindsight-autorecall] .hd-segment input:checked + span { background:var(--hd-selected); color:var(--hd-on-selected); border-color:var(--hd-accent); font-weight:650 }
[data-hindsight-autorecall] .hd-segment input[value="off"]:checked + span { background:var(--hd-hover); color:var(--hd-text); border-color:var(--hd-border) }
[data-hindsight-autorecall] .hd-segment input:focus-visible + span { outline:2px solid var(--hd-ring); outline-offset:3px }
[data-hindsight-autorecall] .hd-segment input:disabled + span { opacity:.62; cursor:default }
[data-hindsight-autorecall] :is(.hd-warning,.hd-policy-summary) { margin-top:12px; padding:8px 12px; border-radius:var(--hd-radius); background:var(--hd-surface); font-size:13px }
[data-hindsight-autorecall] .hd-warning { border-left:2px solid var(--hd-warning); color:var(--hd-warning); background:var(--hd-warning-bg) }
[data-hindsight-autorecall] .hd-demo-badge { border:1px solid var(--hd-border); border-radius:calc(var(--hd-radius) / 2); padding:2px 8px; background:var(--hd-selected); color:var(--hd-on-selected); font-weight:650 }
[data-hindsight-autorecall] .hd-demo-buttons { display:flex; flex-wrap:wrap; gap:6px; margin:12px 0 6px }
[data-hindsight-autorecall] .hd-demo-button { min-height:44px; border-radius:9999px; background:var(--hd-field); color:var(--hd-text); border:1px solid var(--hd-border) }
[data-hindsight-autorecall] .hd-demo-button:disabled { opacity:.55 }
[data-hindsight-autorecall] .hd-demo-button:hover:not(:disabled) { background:var(--hd-hover) }
[data-hindsight-autorecall] .hd-demo-button.hd-primary { background:var(--hd-primary); color:#fff; border-color:var(--hd-primary) }
[data-hindsight-autorecall] .hd-demo-button.hd-primary:hover:not(:disabled) { background:var(--hd-selected); color:var(--hd-on-selected); border-color:var(--hd-accent) }
[data-hindsight-autorecall] .hd-actions { display:flex; justify-content:flex-end; margin-top:12px; padding-top:12px; border-top:1px solid var(--hd-line) }
[data-hindsight-autorecall] #hindsight-demo-heading, [data-hindsight-autorecall] #hindsight-autorecall-heading { scroll-margin-block:12px }
[data-hindsight-autorecall] .hd-demo-status { min-height:1.5em; color:var(--hd-on-selected); font-size:12px }
[data-hindsight-autorecall] .hd-inspect { margin:12px 0 0; padding:10px 12px; background:var(--hd-bg); border:1px solid var(--hd-line); border-radius:calc(var(--hd-radius) * 1.5) }
[data-hindsight-autorecall] .hd-inspect h4 { font-size:15px }
[data-hindsight-autorecall] .hd-count { font:550 12px/1.4 var(--hd-mono); color:var(--hd-on-selected) }
[data-hindsight-autorecall] .hd-list-box { position:relative; margin:8px 0 0 }
[data-hindsight-autorecall] .hd-records { display:grid; gap:4px; padding:0; margin:0; list-style:none }
[data-hindsight-autorecall] .hd-record { min-width:0; background:var(--hd-field); border:1px solid var(--hd-line); border-radius:var(--hd-radius); padding:4px 6px; font-size:12px }
[data-hindsight-autorecall] .hd-record-meta { display:flex; align-items:center; gap:2px 6px; flex-wrap:wrap; margin-bottom:1px }
[data-hindsight-autorecall] :is(.hd-code,.hd-wire) { font:12px/1.5 var(--hd-mono) }
[data-hindsight-autorecall] .hd-source { font-weight:650; border-radius:calc(var(--hd-radius) / 2); padding:1px 5px; color:var(--hd-on-selected); background:var(--hd-selected) }
[data-hindsight-autorecall] .hd-source[data-demo-source="assistant_text"] { color:var(--hd-success) }
[data-hindsight-autorecall] .hd-source[data-demo-source="tool_title"] { color:var(--hd-warning) }
[data-hindsight-autorecall] .hd-member { margin-inline-start:auto; color:var(--hd-muted) }
[data-hindsight-autorecall] .hd-member[data-demo-member="full"] { color:var(--hd-success) }
[data-hindsight-autorecall] .hd-member[data-demo-member="partial"] { color:var(--hd-warning) }
[data-hindsight-autorecall] .hd-record-text { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
[data-hindsight-autorecall] .hd-empty { padding:12px 8px; border:1px dashed var(--hd-border); border-radius:var(--hd-radius); color:var(--hd-muted); font-size:13px }
[data-hindsight-autorecall] .hd-record-in { animation:hindsight-v2-in 200ms var(--hd-ease) both }
[data-hindsight-autorecall] .hd-exit { position:absolute; inset:0 0 auto; pointer-events:none; z-index:1 }
[data-hindsight-autorecall] .hd-record-out { animation:hindsight-v2-out 130ms ease-out both }
[data-hindsight-autorecall] .hd-query-meter { margin:10px 0 4px; font-size:12px; color:var(--hd-muted) }
[data-hindsight-autorecall] .hd-track { height:4px; border-radius:9999px; background:var(--hd-track); overflow:hidden }
[data-hindsight-autorecall] .hd-track > div { height:100%; background:var(--hd-accent); transition:width 150ms ease-out }
[data-hindsight-autorecall] .hd-last-label { margin-top:8px }
[data-hindsight-autorecall] .hd-wire { padding:6px 8px; margin-top:4px; white-space:pre-wrap; overflow-wrap:anywhere; background:var(--hd-surface); border-radius:var(--hd-radius); border:1px solid var(--hd-line) }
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
@keyframes hindsight-v2-in { from { opacity:0;transform:translateY(6px);filter:blur(4px) } to { opacity:1;transform:none;filter:none } }
@keyframes hindsight-v2-out { from { opacity:1 } to { opacity:0;transform:translateY(-4px) } }
`;
