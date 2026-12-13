import { describe, expect, it } from "vitest";
import { buildContextualQuery } from "./contextual-query";
import type { ContextualEntry } from "./contextual-types";
const entries: ContextualEntry[] = [
  { entryId: "u", kind: "user_text", text: "hello" },
  { entryId: "a", kind: "assistant_text", text: "ответ🙂é" },
  { entryId: "t", kind: "tool_title", text: "Read sources" },
];
describe("final contextual wire provenance", () => {
  it("represents all W, preserves source labels/order and freezes the result", () => {
    const q = buildContextualQuery(entries, { maxCodePoints: 200 });
    expect(q.wireQuery).toBe("[user_text] hello\n[assistant_text] ответ🙂é\n[tool_title] Read sources");
    expect(q.I).toEqual(["u", "a", "t"]);
    expect(q.provenanceSpans.map(s => [...q.wireQuery].slice(s.start, s.end).join(""))).toEqual(entries.map(e => e.text));
    expect(Object.isFrozen(q)).toBe(true);
    expect(Object.isFrozen(q.I)).toBe(true);
    expect(q.provenanceSpans.every(Object.isFrozen)).toBe(true);
  });
  it("removes oldest complete blocks then keeps a Unicode content prefix, no surrogate split", () => {
    const q = buildContextualQuery(entries.slice(0, 2), { maxCodePoints: 23 });
    expect(q.wireQuery).toBe("[assistant_text] ответ🙂");
    expect(q.I).toEqual(["a"]);
    expect(q.provenanceSpans).toEqual([{ entryId: "a", start: 17, end: 23 }]);
  });
  it("calculates I only AFTER the final compatibility bound including labels/separators", () => {
    const q = buildContextualQuery(entries, { maxCodePoints: 200, compatibility: { maxCost: 17, cost: s => Buffer.byteLength(s) } });
    expect(q.wireQuery).toBe("[tool_title] Read");
    expect(q.I).toEqual(["t"]);
    expect(Buffer.byteLength(q.wireQuery)).toBeLessThanOrEqual(17);
    expect(q.provenanceSpans).toEqual([{ entryId: "t", start: 13, end: 17 }]);
  });
  it("does not trim content; ignores empty entries; supports an empty window", () => {
    expect(buildContextualQuery([{ entryId: "x", kind: "user_text", text: " x " }], { maxCodePoints: 100 }).wireQuery).toBe("[user_text]  x ");
    expect(buildContextualQuery([{ entryId: "x", kind: "tool_title", text: " \n" }], { maxCodePoints: 100 })).toEqual({ wireQuery: "", I: [], provenanceSpans: [] });
    expect(buildContextualQuery([], { maxCodePoints: 100 }).I).toEqual([]);
  });
  it("rejects unusable bounds, duplicate identity and invalid source", () => {
    expect(() => buildContextualQuery(entries, { maxCodePoints: 3 })).toThrow();
    expect(() => buildContextualQuery(entries, { maxCodePoints: 200, compatibility: { maxCost: 1, cost: s => s.length } })).toThrow();
    expect(() => buildContextualQuery([entries[0]!, entries[0]!], { maxCodePoints: 200 })).toThrow();
    expect(() => buildContextualQuery([{ entryId: "x", kind: "wrong", text: "x" }] as never, { maxCodePoints: 200 })).toThrow();
  });
});
