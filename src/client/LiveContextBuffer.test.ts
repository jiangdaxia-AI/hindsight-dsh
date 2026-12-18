import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { LiveContextBuffer } from "./LiveContextBuffer";
import { captureLiveScrollAnchor } from "./live-scroll-anchor";

vi.mock("./live-scroll-anchor", () => ({ captureLiveScrollAnchor: vi.fn(() => vi.fn()) }));
import { DICTIONARIES } from "./locales";
import { readFileSync } from "node:fs";

const hooks = vi.hoisted(() => {
  let cursor = 0;
  const values: unknown[] = [];
  const effects: { deps?: unknown[]; cleanup?: () => void }[] = [];
  return {
    begin() { cursor = 0; },
    reset() { for (const effect of effects) effect?.cleanup?.(); effects.length = 0; values.length = 0; },
    state(initial: unknown) {
      const slot = cursor++;
      if (!(slot in values)) values[slot] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [values[slot], (value: unknown) => { values[slot] = typeof value === "function" ? (value as (old: unknown) => unknown)(values[slot]) : value; }];
    },
    effect(callback: () => void | (() => void), deps: unknown[]) {
      const slot = cursor++;
      const old = effects[slot];
      if (old && deps.every((dep, i) => Object.is(dep, old.deps?.[i]))) return;
      old?.cleanup?.();
      effects[slot] = { deps, cleanup: callback() || undefined };
    },
  };
});
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useState: hooks.state, useEffect: hooks.effect, useLayoutEffect: hooks.effect, useRef: (initial: unknown) => hooks.state(() => ({ current: initial }))[0] }));
function draw(sessionId?: string, active = true, selectedEntryId?: string) {
  hooks.begin();
  const tree = LiveContextBuffer({ sessionId, active, selectedEntryId, t: key => key });
  const seen: ReactElement<Record<string, unknown>>[] = [];
  function walk(node: ReactNode): string {
    if (node == null || typeof node === "boolean") return "";
    if (Array.isArray(node)) return node.map(walk).join("");
    if (typeof node !== "object") return String(node);
    const element = node as ReactElement<Record<string, unknown>>;
    seen.push(element);
    return walk(element.props.children as ReactNode);
  }
  return { text: walk(tree), seen };
}
function start(sessionId?: string) {
  const rendered = draw(sessionId);
  (rendered.seen.find(element => element.type === Button)?.props.onClick as () => void)();
  return draw(sessionId);
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
afterEach(() => { hooks.reset(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("live buffer lifecycle", () => {
  it.each(["incomplete", "empty", "results", "duplicates", "delivered"])("renders actual %s outcome distinctly from the hypothetical last-N buffer", async latestOutcome => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ status: "ready", sessionId: "a", entries: [], selectedEntryIds: [], truncated: false, totalEntries: 0,
      query: { wireQuery: "hypothetical last-N", I: [], provenanceSpans: [] },
      recall: { phase: "idle", attention: "semantic", latestOutcome, storedFacts: 2, pendingFacts: 1, deliveredFacts: 3,
        latestQuery: { wireQuery: "actual semantic query", I: ["old", "new"], provenanceSpans: [] } } })));
    start("a"); await flush(); const rendered = draw("a");
    expect(rendered.text).toContain(`live.recallOutcome.${latestOutcome}`);
    expect(rendered.text).toContain("actual semantic query");
    expect(rendered.text).not.toContain("hypothetical last-N");
    expect(rendered.text).toContain("live.pendingFacts1");
    expect(rendered.text).toContain("live.deliveredFacts3");
    expect(draw("b").text).not.toContain("actual semantic query");
  });
  it("reports failed pending attempts without claiming a search is running or empty", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ status: "ready", sessionId: "a", entries: [], selectedEntryIds: [], truncated: false, totalEntries: 0,
      recall: { phase: "failed", attention: "fallback", latestOutcome: "pending", pendingFacts: 0, deliveredFacts: 0, failureCode: "query_too_large", queryTruncated: true } })));
    start("a"); await flush(); const rendered = draw("a");
    expect(rendered.text).toContain("live.recallPhase.failed");
    expect(rendered.text).toContain("live.recallFailure.query_too_large");
    expect(rendered.text).toContain("live.actualQueryTruncated");
    expect(rendered.text).not.toContain("live.recallPhase.searching");
    expect(rendered.text).not.toContain("live.recallOutcome.empty");
  });
  it("provides all live viewer labels in English, Russian and Chinese", () => {
    const source = readFileSync(new URL("./LiveContextBuffer.tsx", import.meta.url), "utf8");
    const keys = new Set([...source.matchAll(/label\("([^"]+)"\)/g)].map(match => `live.${match[1]}`));
    for (const key of ["ready", "empty", "noSession", "notInitialized", "unavailable", "error", "loading", "forbidden", "stopViewer", "startViewer", "enabled", "disabled", "collapseText", "fullText", "kind.user_text", "kind.assistant_text", "kind.tool_title"]) keys.add(`live.${key}`);
    for (const prefix of ["recallPhase.idle", "recallPhase.preparing", "recallPhase.searching", "recallPhase.failed", "attentionMode.off", "attentionMode.semantic", "attentionMode.fallback", "attentionMode.unobserved", "recallOutcome.incomplete", "recallOutcome.empty", "recallOutcome.results", "recallOutcome.duplicates", "recallOutcome.delivered", "recallFailure.timeout", "recallFailure.aborted", "recallFailure.failed", "recallFailure.query_too_large"]) keys.add(`live.${prefix}`);
    for (const dictionary of Object.values(DICTIONARIES)) {
      for (const key of keys) expect((dictionary as Record<string, string>)[key]?.trim(), key).toBeTruthy();
      expect(dictionary["live.selected"]).toBe(dictionary["live.selectedCount"]);
    }
  });
  it("shows displayed/selected counts without claiming all journal entries have been searched, and clears on stop", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      status: "ready", sessionId: "a", entries: [{ entryId: "one", kind: "assistant_text", text: "original text", truncated: false }],
      selectedEntryIds: ["one", "omitted"], truncated: true, totalEntries: 8,
    })));
    start("a"); await flush();
    let rendered = draw("a");
    expect(rendered.text).toContain("live.entries: 1");
    expect(rendered.text).toContain("live.selectedCount: 2");
    expect(rendered.text).not.toMatch(/searched|facts/i);
    (rendered.seen.find(element => element.type === Button)?.props.onClick as () => void)();
    rendered = draw("a");
    expect(rendered.text).not.toContain("original text");
    expect(rendered.seen.some(element => element.props["data-entry-id"])).toBe(false);
    expect(rendered.text).not.toContain("live.selectedCount");
  });
  it("renders only selected IDs, never a focus-only entry or synthetic query text", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      status: "ready", sessionId: "a", entries: [
        { entryId: "included", kind: "user_text", text: "selected journal text" },
        { entryId: "focus-only", kind: "assistant_text", text: "excluded journal text" },
      ], selectedEntryIds: ["included"], truncated: false, totalEntries: 2,
      query: { wireQuery: "synthetic query", I: ["included"] },
    })));
    start("a"); await flush();
    const rendered = draw("a", true, "focus-only");
    expect(rendered.text).toContain("selected journal text");
    expect(rendered.text).not.toContain("excluded journal text");
    expect(rendered.text).not.toContain("focus-only");
    expect(rendered.text).not.toContain("synthetic query");
    expect(rendered.seen.filter(element => element.props["data-entry-id"]).map(element => element.props["data-entry-id"])).toEqual(["included"]);
    expect(draw("a", false).text).not.toContain("selected journal text");
  });
  it("shows only recognized completed recall budgets with accessible localized labels", async () => {
    const budgets = ["low", "mid", "high", undefined, "unknown"];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      status: "ready", sessionId: "a", entries: budgets.map((completedRecallBudget, i) => ({
        entryId: String(i), kind: "user_text", text: `entry ${i}`, completedRecallBudget,
      })), selectedEntryIds: budgets.map((_, i) => String(i)), truncated: false, totalEntries: 5,
    })));
    start("a"); await flush();
    const rendered = draw("a");
    const marks = rendered.seen.filter(element => element.props["data-completed-recall-budget"]);
    expect(marks.map(element => element.props["data-completed-recall-budget"])).toEqual(["low", "mid", "high"]);
    for (const mark of marks) {
      const label = `live.completedRecall: recallBudget.${mark.props["data-completed-recall-budget"]}`;
      expect(mark.props["aria-label"]).toBe(label);
      expect(mark.props.title).toBe(label);
      expect(mark.props.role).toBe("img");
    }
    expect(rendered.text).not.toContain("✓ unknown");
    expect(DICTIONARIES.ru["live.completedRecall"]).toBe("Поиск выполнен · глубина");
  });
  it.each([false, true])("keeps empty selection honest when display is bounded=%s", async truncated => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      status: "ready", sessionId: "a", entries: [{ entryId: "raw", kind: "user_text", text: "unselected raw input" }],
      selectedEntryIds: [], truncated, totalEntries: 20,
    })));
    start("a"); await flush();
    const rendered = draw("a");
    expect(rendered.text).toContain("live.entries: 0");
    expect(rendered.text).toContain("live.selectedCount: 0");
    expect(rendered.text).not.toContain("unselected raw input");
    expect(rendered.seen.some(element => element.props["data-entry-id"])).toBe(false);
    expect(rendered.text).toContain(truncated ? "live.truncated" : "live.noSelected");
    if (truncated) expect(rendered.text).not.toContain("live.noSelected");
  });
  it("reports missing selected IDs even when the DTO does not mark truncation", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      status: "ready", sessionId: "a", entries: [], selectedEntryIds: ["outside-cap"], truncated: false, totalEntries: 1,
    })));
    start("a"); await flush();
    const rendered = draw("a");
    expect(rendered.text).toContain("live.entries: 0");
    expect(rendered.text).toContain("live.selectedCount: 1");
    expect(rendered.text).toContain("live.truncated");
    expect(rendered.text).not.toContain("live.noSelected");
  });
  it("defaults off, does no reads and creates no entry DOM until explicitly started", () => {
    const fetcher = vi.fn(() => new Promise<Response>(() => {})); vi.stubGlobal("fetch", fetcher);
    const rendered = draw("a");
    expect(rendered.text).toContain("live.viewerOff");
    expect(rendered.text).toContain("live.startViewer");
    expect(fetcher).not.toHaveBeenCalled();
    expect(rendered.seen.some(element => element.props["data-entry-id"])).toBe(false);
    start("a");
    expect(fetcher).toHaveBeenCalledTimes(1);
    hooks.reset();
    expect(draw("a").text).toContain("live.viewerOff");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("aborts an enabled observer when its retained panel is inactive and restarts on return", () => {
    const fetcher = vi.fn(() => new Promise<Response>(() => {})); vi.stubGlobal("fetch", fetcher);
    start("a");
    expect(draw("a", false).text).toContain("live.hidden");
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    draw("a", true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const call of fetcher.mock.calls as unknown as [string, RequestInit][]) expect(call[1].method).toBe("GET");
  });
  it("does not fetch without a session and preserves no-session state", () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    expect(start().text).toContain("live.noSession");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("pauses, resumes, aborts on session change and unmounts without mutations", () => {
    const fetcher = vi.fn(() => new Promise<Response>(() => {})); vi.stubGlobal("fetch", fetcher);
    let rendered = start("a");
    expect(fetcher).toHaveBeenCalledTimes(1);
    (rendered.seen.find(element => element.type === Button)?.props.onClick as () => void)();
    rendered = draw("a");
    expect(rendered.text).toContain("live.viewerOff");
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
    (rendered.seen.find(element => element.type === Button)?.props.onClick as () => void)();
    draw("a"); expect(fetcher).toHaveBeenCalledTimes(2);
    draw("b");
    expect((fetcher.mock.calls[1] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(3);
    hooks.reset();
    expect((fetcher.mock.calls[2] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
    for (const call of fetcher.mock.calls as unknown as [string, RequestInit][]) expect(call[1].method).toBe("GET");
  });
  it("stops polling when hidden, starts a fresh read on visibility return", () => {
    const listeners = new Set<() => void>();
    const doc = { hidden: false, addEventListener: (_: string, callback: () => void) => listeners.add(callback), removeEventListener: (_: string, callback: () => void) => listeners.delete(callback) };
    vi.stubGlobal("document", doc);
    const fetcher = vi.fn(() => new Promise<Response>(() => {})); vi.stubGlobal("fetch", fetcher);
    start("a"); doc.hidden = true; listeners.forEach(callback => callback());
    expect(draw("a").text).toContain("live.hidden");
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    doc.hidden = false; listeners.forEach(callback => callback()); draw("a");
    expect(fetcher).toHaveBeenCalledTimes(2);
    hooks.reset(); expect(listeners.size).toBe(0);
  });
  it("mounts long text only on disclosure and does not carry expansion across sessions", async () => {
    const text = "😀".repeat(4000);
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => Promise.resolve(Response.json({
      status: "ready", sessionId: url.includes("sessionId=b") ? "b" : "a",
      entries: [{ entryId: "same-id", kind: "user_text", text, truncated: false }],
      selectedEntryIds: ["same-id"], truncated: false, totalEntries: 1,
    }))));
    start("a"); await flush();
    let rendered = draw("a");
    expect(rendered.text).toContain("😀".repeat(120));
    expect(rendered.seen.some(element => element.type === "pre")).toBe(false);
    const disclosure = rendered.seen.find(element => element.props.className === "hd-live-content")!;
    expect(disclosure.props.open).toBe(false);
    expect(rendered.text).not.toContain(text);
    expect(rendered.seen.find(element => element.type === "summary" && element.props["aria-label"] === "live.fullText: live.kind.user_text")).toBeTruthy();
    expect(disclosure.props.onToggle).toBeUndefined();
    const clickSummary = (tree: ReturnType<typeof draw>) => {
      const summary = tree.seen.find(element => element.type === "summary" && element.props["aria-expanded"] !== undefined)!;
      const preventDefault = vi.fn();
      (summary.props.onClick as (event: unknown) => void)({ preventDefault, currentTarget: {} });
      expect(preventDefault).toHaveBeenCalledOnce();
    };
    clickSummary(rendered);
    const restore = vi.mocked(captureLiveScrollAnchor).mock.results.at(-1)!.value;
    expect(restore).not.toHaveBeenCalled();
    rendered = draw("a");
    expect(rendered.seen.find(element => element.type === "pre")?.props.children).toBe(text);
    expect(restore).toHaveBeenCalledOnce();
    draw("a"); // An unrelated observer render must not replay scroll restoration.
    expect(restore).toHaveBeenCalledOnce();
    clickSummary(rendered);
    rendered = draw("a");
    expect(rendered.seen.some(element => element.type === "pre")).toBe(false);
    expect(rendered.text).not.toContain(text);
    clickSummary(rendered);
    expect(draw("a").seen.some(element => element.type === "pre")).toBe(true);
    draw("b"); await flush();
    expect(draw("b").seen.some(element => element.type === "pre")).toBe(false);
  });
  it("keeps independent disclosures and consumes no pending anchor on later renders", async () => {
    const text = "long ".repeat(300);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      status: "ready", sessionId: "a", entries: ["one", "two"].map(entryId => ({ entryId, kind: "user_text", text, truncated: false })),
      selectedEntryIds: ["one", "two"], truncated: false, totalEntries: 2,
    })));
    start("a"); await flush();
    const summaries = (tree: ReturnType<typeof draw>) => tree.seen.filter(element => element.type === "summary" && element.props["aria-expanded"] !== undefined);
    const click = (element: ReactElement<Record<string, unknown>>) => (element.props.onClick as (event: unknown) => void)({ preventDefault() {}, currentTarget: {} });
    click(summaries(draw("a"))[0]);
    let rendered = draw("a");
    expect(summaries(rendered).map(element => element.props["aria-expanded"])).toEqual([true, false]);
    click(summaries(rendered)[1]);
    rendered = draw("a");
    expect(summaries(rendered).map(element => element.props["aria-expanded"])).toEqual([true, true]);
    click(summaries(rendered)[0]);
    rendered = draw("a");
    expect(summaries(rendered).map(element => element.props["aria-expanded"])).toEqual([false, true]);
    expect(rendered.seen.filter(element => element.type === "pre")).toHaveLength(1);
    const restore = vi.mocked(captureLiveScrollAnchor).mock.results.at(-1)!.value;
    draw("a", false); draw("a");
    expect(restore).toHaveBeenCalledOnce();
  });
  it("renders real bounded entry text and applied policy, never the recall query", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      status: "ready", sessionId: "a", entries: [{ entryId: "entry-1", kind: "user_text", text: "real context input", truncated: false }],
      selectedEntryIds: ["entry-1"], truncated: false, totalEntries: 1,
      query: { wireQuery: "secret query must not display", I: ["entry-1"], provenanceSpans: [] },
      policy: { enabled: true, windowSize: 10, allowed: ["user"], maxCodePoints: 4096 },
    })));
    start("a"); await flush();
    const rendered = draw("a");
    expect(rendered.text).toContain("real context input");
    expect(rendered.text).toContain("live.ready");
    expect(rendered.text).toContain("live.entries: 1");
    expect(rendered.text).toContain("live.selectedCount: 1");
    expect(rendered.seen.find(element => element.props.className === "hd-live-technical")?.props.open).not.toBe(true);
    expect(rendered.seen.find(element => element.props.className === "hd-live-entry-details")?.props.open).not.toBe(true);
    expect(rendered.text).toContain("live.policy");
    expect(rendered.text).toContain("live.draftNote");
    expect(rendered.text).not.toContain("secret query");
    expect(rendered.seen.find(element => element.props["data-entry-id"] === "entry-1")?.props["data-selected"]).toBeUndefined();
    expect(rendered.seen.some(element => element.type === "time")).toBe(false);
    expect(draw("b").text).not.toContain("real context input");
  });
});
