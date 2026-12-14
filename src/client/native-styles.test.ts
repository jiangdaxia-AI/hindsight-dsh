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

  it("limits its sole host exception to the active marked settings dialog", () => {
    expect(AUTORECALL_CSS).toContain('@media (min-width:1248px)');
    expect(AUTORECALL_CSS).toContain('[data-shortcut-modal="settings"][role="dialog"]:has([data-hindsight-autorecall="true"])');
    expect(AUTORECALL_CSS).toContain("width:min(1476px,calc(100vw - 32px))");
    const hostSelectors = css.match(/[^{}]*\[data-shortcut-modal[^{}]*\{/g) ?? [];
    expect(hostSelectors).toHaveLength(1);
    expect(css).not.toMatch(/(?:^|\})\s*(?:body|html|:root)\b/);
  });

  it("keeps stacked defaults, responsive columns, focus and touch safeguards", () => {
    expect(AUTORECALL_CSS).toContain("grid-template-columns:minmax(0,1fr)");
    expect(AUTORECALL_CSS).toContain("@container hindsight-v2 (min-width:960px)");
    expect(css).toContain(":focus-visible");
    expect(css).toContain("min-height:44px");
    expect(css).toContain("prefers-reduced-motion:reduce");
    expect(css).toContain("overflow-wrap:anywhere");
    expect(css).not.toContain("text-overflow:ellipsis");
  });

  it("supports the read-only live observer's native class hooks", () => {
    for (const name of ["head", "list", "entry", "meta", "text", "status", "actions"]) {
      expect(AUTORECALL_CSS).toContain(`.hd-live-${name}`);
    }
    expect(AUTORECALL_CSS).toContain(".hd-live-panel");
    expect(AUTORECALL_CSS).toMatch(/\.hd-live-text[^}]*white-space:pre-wrap/);
  });
});
