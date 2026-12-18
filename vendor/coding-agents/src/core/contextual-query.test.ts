import { describe, expect, it } from "vitest";
import { buildContextualQuery, buildAttentionQuery } from "./contextual-query";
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

describe("attention budget",()=>{
 it("retains old semantic matches under long focus while preserving bounded final provenance",()=>{
 const entries: ContextualEntry[]=[{entryId:"gpu",kind:"user_text",text:"RTX 2080 Ti 22GB"},{entryId:"topic",kind:"assistant_text",text:"Tensor Parallel "+"long topic ".repeat(80)},{entryId:"question",kind:"user_text",text:"А если четыре карты?"}];
 const q=buildAttentionQuery(entries,{maxCodePoints:140});expect(q.I).toEqual(["gpu","topic","question"]);expect([...q.wireQuery].length).toBeLessThanOrEqual(140);expect(q.wireQuery).toContain("RTX 2080 Ti 22GB");expect(q.wireQuery).toContain("[…]");expect(q.provenanceSpans.every(s=>s.end>s.start&&s.end<=[...q.wireQuery].length)).toBe(true);
 });
 it("applies compatibility limits after fair extraction",()=>{
 const q=buildAttentionQuery(entries,{maxCodePoints:200,compatibility:{maxCost:100,cost:s=>Buffer.byteLength(s)}});expect(q.I).toEqual(["u","a","t"]);expect(Buffer.byteLength(q.wireQuery)).toBeLessThanOrEqual(100);
 });
});
