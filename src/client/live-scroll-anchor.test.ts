import { describe, expect, it } from "vitest";
import { captureLiveScrollAnchor } from "./live-scroll-anchor";

/** A tiny layout model, including real scroll clamping and nested root offsets. */
function geometry() {
  function root(top: () => number, overflowY = "auto") {
    let scroll = 0;
    return {
      parentElement: null as unknown, overflowY, max: 1000, writes: 0,
      get scrollTop() { return scroll; },
      set scrollTop(value: number) { this.writes++; scroll = Math.max(0, Math.min(this.max, value)); },
      getBoundingClientRect: () => ({ top: top() }),
    };
  }
  const page = root(() => 0);
  const outer = root(() => 100 - page.scrollTop);
  const inner = root(() => outer.getBoundingClientRect().top + 200 - outer.scrollTop);
  outer.parentElement = page; inner.parentElement = outer;
  const anchor = {
    parentElement: inner, isConnected: true, offset: 300,
    getBoundingClientRect: () => ({ top: inner.getBoundingClientRect().top + anchor.offset - inner.scrollTop }),
    ownerDocument: { scrollingElement: page, defaultView: { getComputedStyle: (element: ReturnType<typeof root>) => ({ overflowY: element.overflowY }) } },
  };
  page.scrollTop = 20; outer.scrollTop = 30; inner.scrollTop = 50;
  for (const element of [page, outer, inner]) element.writes = 0;
  return { page, outer, inner, anchor, capture: () => captureLiveScrollAnchor(anchor as unknown as HTMLElement) };
}

describe("live disclosure scroll anchoring", () => {
  it("leaves every root alone when geometry is unchanged (or already browser-anchored)", () => {
    const { capture, page, outer, inner } = geometry();
    capture()();
    expect([page.writes, outer.writes, inner.writes]).toEqual([0, 0, 0]);
  });
  it("corrects nested movement inside-out, without double-correcting the outer page", () => {
    const { capture, anchor, page, outer, inner } = geometry();
    const before = anchor.getBoundingClientRect().top;
    const restore = capture();
    anchor.offset += 40;
    page.scrollTop += 12; outer.scrollTop += 18; inner.scrollTop += 7;
    restore();
    expect(anchor.getBoundingClientRect().top).toBe(before);
    expect([page.scrollTop, outer.scrollTop, inner.scrollTop]).toEqual([20, 30, 90]);
  });
  it("absorbs a collapsed inner root's clamping in its actual outer scroller", () => {
    const { capture, anchor, page, outer, inner } = geometry();
    const before = anchor.getBoundingClientRect().top;
    const restore = capture();
    inner.max = 10; inner.scrollTop = 50;
    restore();
    expect(inner.scrollTop).toBe(10);
    expect(outer.scrollTop).toBe(70);
    expect(page.scrollTop).toBe(20);
    expect(anchor.getBoundingClientRect().top).toBe(before);
  });
  it("does not try to move a disconnected session's summary", () => {
    const { capture, anchor, page, outer, inner } = geometry();
    const restore = capture(); anchor.isConnected = false; anchor.offset += 50; restore();
    expect([page.writes, outer.writes, inner.writes]).toEqual([0, 0, 0]);
  });
  it("accepts unavoidable clamp when no ancestor has remaining scroll range", () => {
    const { capture, inner, outer, page } = geometry();
    const restore = capture();
    for (const root of [inner, outer, page]) { root.max = 0; root.scrollTop = 0; }
    expect(restore).not.toThrow();
    expect([inner.scrollTop, outer.scrollTop, page.scrollTop]).toEqual([0, 0, 0]);
  });
});
