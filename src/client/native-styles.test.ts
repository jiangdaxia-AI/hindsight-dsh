import { describe, expect, it } from "vitest";
import { AUTORECALL_CSS, HINDSIGHT_CHROME_CSS } from "./autorecall-styles";

const css = HINDSIGHT_CHROME_CSS + AUTORECALL_CSS;

describe("native Hindsight styling contract", () => {
  it("consumes host aliases without overriding them or creating cycles", () => {
    expect(HINDSIGHT_CHROME_CSS).toContain("--hd-bg:var(--dsw-alias-bg-base)");
    expect(HINDSIGHT_CHROME_CSS).toContain("--hd-radius:var(--dsw-radius-sm)");
    expect(HINDSIGHT_CHROME_CSS).toContain("--hd-mono:var(--ds-font-family-code,monospace)");
    expect(css).not.toMatch(/--dsw-[\w-]+\s*:/);
    expect(css).not.toMatch(/--hd-([\w-]+)\s*:\s*var\(--hd-\1\b/);
  });

  it("does not force a palette, Appearance, font, shadow or host footer", () => {
    expect(css).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i);
    expect(css).not.toMatch(/color-scheme\s*:|@import|@font-face|Inter\b|JetBrains|box-shadow\s*:|filter\s*:/);
    expect(HINDSIGHT_CHROME_CSS).toContain("font-family:inherit");
    expect(css).not.toContain("[data-hindsight-page] +");
  });

  it("keeps dialog geometry stable across Hindsight tabs and limits its sole host exception", () => {
    expect(HINDSIGHT_CHROME_CSS).toContain('@media (min-width:1248px)');
    expect(HINDSIGHT_CHROME_CSS).toContain('[data-shortcut-modal="settings"][role="dialog"]:has([data-hindsight-page])');
    expect(HINDSIGHT_CHROME_CSS).toContain("width:min(1476px,calc(100vw - 32px))");
    expect(AUTORECALL_CSS).not.toContain('[data-shortcut-modal');
    const hostSelectors = css.match(/[^{}]*\[data-shortcut-modal[^{}]*\{/g) ?? [];
    expect(hostSelectors).toHaveLength(1);
    expect(css).not.toMatch(/(?:^|\})\s*(?:body|html|:root)\b/);
  });

  it("keeps stacked defaults, responsive columns, focus and touch safeguards", () => {
    expect(AUTORECALL_CSS).toContain("grid-template-columns:minmax(0,1fr)");
    expect(AUTORECALL_CSS).toContain("@container hindsight-v2 (min-width:960px)");
    expect(css).toContain(":focus-visible");
    expect(css).toContain("min-height:44px");
    // The deleted fictional preview was the only animated UI; the observer stays motion-free.
    expect(css).not.toMatch(/animation:|@keyframes/);
    expect(css).toContain("overflow-wrap:anywhere");
    expect(css).not.toContain("text-overflow:ellipsis");
  });

  it("does not highlight the autorecall master card when enabled", () => {
    expect(AUTORECALL_CSS).not.toContain('.hd-master[data-master-on="true"]');
    expect(AUTORECALL_CSS).toContain('.hd-master { padding-inline:12px; background:var(--hd-surface)');
  });

  it("keeps live text primary, native and wrapping with secondary technical disclosures", () => {
    expect(AUTORECALL_CSS).toMatch(/\.hd-live-text[^}]*font-family:inherit/);
    expect(AUTORECALL_CSS).toMatch(/\.hd-live-entry \{[^}]*border-inline-start:2px solid var\(--hd-line\)/);
    expect(AUTORECALL_CSS).toContain('.hd-live-kind[data-live-kind="assistant_text"]');
    expect(AUTORECALL_CSS).toContain('.hd-live-kind[data-live-kind="tool_title"]');
    expect(AUTORECALL_CSS).toContain('.hd-live-policy { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr)');
    expect(AUTORECALL_CSS).toMatch(/\.hd-live-actions button[^}]*white-space:normal/);
    expect(AUTORECALL_CSS).not.toMatch(/gradient\(/);
  });

  it("keeps completed recall markers tiny and semantic without budget palettes", () => {
    expect(AUTORECALL_CSS).toMatch(/\.hd-live-completed \{[^}]*color:var\(--hd-success\)[^}]*font-size:11px/);
    expect(AUTORECALL_CSS).not.toMatch(/data-completed-recall-budget[^}]*color:/);
    expect(AUTORECALL_CSS).not.toMatch(/gradient\(/);
    expect(AUTORECALL_CSS).toContain("-webkit-line-clamp:2");
    expect(AUTORECALL_CSS).toContain("max-height:min(24rem,50dvh)");
  });

  it("supports the read-only live observer's native class hooks", () => {
    for (const name of ["head", "list", "entry", "meta", "text", "status", "actions"]) {
      expect(AUTORECALL_CSS).toContain(`.hd-live-${name}`);
    }
    expect(AUTORECALL_CSS).toContain(".hd-live-panel");
    expect(AUTORECALL_CSS).toMatch(/\.hd-live-text[^}]*white-space:pre-wrap/);
  });
});
