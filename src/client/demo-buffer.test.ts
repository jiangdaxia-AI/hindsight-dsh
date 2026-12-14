import { describe, expect, it } from "vitest";
import { advanceDemo, buildDemoQuery, demoLimit, demoWindow, EMPTY_DEMO, type DemoRecord } from "./demo-model";

const all = { user_text: true, assistant_text: true, tool_title: true };
const onlyUser = { ...all, assistant_text: false, tool_title: false };
const record = (id: number, source: DemoRecord["source"], text: string): DemoRecord => ({ id, source, text });

describe("fictional preview", () => {
  it("retains the newest permitted nonempty records in order, and refilters past records", () => {
    const history = [record(1, "user_text", "One"), record(2, "assistant_text", "Two"), record(3, "tool_title", "  "), record(4, "user_text", "Four")];
    expect(demoWindow(history, all, 2).map(r => r.id)).toEqual([2, 4]);
    expect(demoWindow(history, onlyUser, 2).map(r => r.id)).toEqual([1, 4]);
  });

  it("drops oldest whole blocks first, counting the separator as a Unicode code point", () => {
    const window = [record(1, "user_text", "a"), record(2, "tool_title", "b")];
    expect(buildDemoQuery(window, 28)).toEqual({ first: 0, chars: 28, lastWire: "[tool_title] b", partial: false });
    expect(buildDemoQuery(window, 27)).toEqual({ first: 1, chars: 14, lastWire: "[tool_title] b", partial: false });
    expect(buildDemoQuery([], 18)).toEqual({ first: 0, chars: 0, lastWire: "", partial: false });
  });

  it("keeps the newest label and exact code-point prefix without an ellipsis", () => {
    const window = [record(1, "tool_title", "old"), record(2, "assistant_text", "🪐余")];
    expect(buildDemoQuery(window, 18)).toEqual({ first: 1, chars: 18, lastWire: "[assistant_text] 🪐", partial: true });
  });

  it("does not consume steps while off or without sources; bounds history per source", () => {
    const on = { enabled: true, allowed: all, n: 1000, cap: 100000 };
    const initial = advanceDemo(EMPTY_DEMO, on, () => "🪐 sample");
    expect(advanceDemo(initial, { ...on, enabled: false }, () => "ignored")).toBe(initial);
    expect(advanceDemo(initial, { ...on, allowed: { user_text: false, assistant_text: false, tool_title: false } }, () => "ignored")).toBe(initial);
    let demo = initial;
    for (let i = 1; i < 3100; i++) demo = advanceDemo(demo, on, () => "🪐 sample");
    expect(demo.history).toHaveLength(3000);
    expect(demoWindow(demo.history, onlyUser, 1000)).toHaveLength(1000);
    const visibleWindow = demoWindow(demo.history, all, 1000);
    expect(visibleWindow.at(-1)?.id).toBe(3100);
    expect(buildDemoQuery(visibleWindow, 100000).first).toBe(0);
  });

  it("reads draft numbers without clamping invalid integers or suppressing the empty fallback", () => {
    expect(demoLimit("", 12, 1, 1000)).toBe(12);
    expect(demoLimit("18", 2000, 18, 100000)).toBe(18);
    expect(demoLimit("100000", 2000, 18, 100000)).toBe(100000);
    expect(demoLimit("17", 2000, 18, 100000)).toBeUndefined();
    expect(demoLimit("1.5", 12, 1, 1000)).toBeUndefined();
    expect(demoLimit("1001", 12, 1, 1000)).toBeUndefined();
  });
});
