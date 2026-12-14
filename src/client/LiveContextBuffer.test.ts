import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { LiveContextBuffer } from "./LiveContextBuffer";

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
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useState: hooks.state, useEffect: hooks.effect }));
function draw(sessionId?: string, active = true) {
  hooks.begin();
  const tree = LiveContextBuffer({ sessionId, active, t: key => key });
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
      selectedEntryIds: [], truncated: false, totalEntries: 1,
    }))));
    start("a"); await flush();
    let rendered = draw("a");
    expect(rendered.text).toContain("😀".repeat(120));
    expect(rendered.seen.some(element => element.type === "pre")).toBe(false);
    const disclosure = rendered.seen.find(element => element.type === "details")!;
    (disclosure.props.onToggle as (event: unknown) => void)({ currentTarget: { open: true } });
    rendered = draw("a");
    expect(rendered.seen.find(element => element.type === "pre")?.props.children).toBe(text);
    draw("b"); await flush();
    expect(draw("b").seen.some(element => element.type === "pre")).toBe(false);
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
    expect(rendered.text).toContain("live.policy");
    expect(rendered.text).toContain("live.draftNote");
    expect(rendered.text).not.toContain("secret query");
    expect(rendered.seen.find(element => element.props["data-entry-id"] === "entry-1")?.props["data-selected"]).toBe(true);
    expect(rendered.seen.some(element => element.type === "time")).toBe(false);
    expect(draw("b").text).not.toContain("real context input");
  });
});
