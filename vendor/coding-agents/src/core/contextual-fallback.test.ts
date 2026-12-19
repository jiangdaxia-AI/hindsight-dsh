import { describe, expect, it } from "vitest";
import { buildFallbackQuery } from "./contextual-query";
import type { ContextualEntry, ContextualQuery } from "./contextual-types";

const user: ContextualEntry = { entryId: "human", kind: "user_text", text: "Do NOT replace the RTX 2080 Ti 22GB cards." };
const empty = { wireQuery: "", I: [], provenanceSpans: [] };
const assistant = (entryId: string, text = "Complete context."): ContextualEntry => ({ entryId, kind: "assistant_text", text });
const contents = (q: ContextualQuery) => q.provenanceSpans.map(span => [...q.wireQuery].slice(span.start, span.end).join(""));
function expectExactProvenance(q: ContextualQuery, expected: readonly ContextualEntry[]) {
  expect(q.I).toEqual(expected.map(entry => entry.entryId));
  expect(new Set(q.I).size).toBe(q.I.length);
  expect(q.provenanceSpans.map(span => span.entryId)).toEqual(q.I);
  expect(contents(q)).toEqual(expected.map(entry => entry.text));
  expect(q.provenanceSpans.every(span => span.start >= 0 && span.end > span.start && span.end <= [...q.wireQuery].length)).toBe(true);
}

describe("safe semantic-failure fallback query", () => {
  it("retains the whole human question before 17 oversized assistant entries", () => {
    const journal = [user, ...Array.from({ length: 17 }, (_, i) => assistant(`assistant-${i}`, "oversized ".repeat(200)))];
    const q = buildFallbackQuery(journal, { maxCodePoints: 150 });
    expectExactProvenance(q, [user]);
    expect(q.wireQuery).toBe(`[user_text] ${user.text}`);
    expect([...q.wireQuery].length).toBeLessThanOrEqual(150);
  });

  it("uses only the latest user even with ample room for secondary entries", () => {
    const journal: readonly ContextualEntry[] = Object.freeze([user, assistant("a"), assistant("b"), assistant("c"), assistant("d")]);
    const q = buildFallbackQuery(journal, { maxCodePoints: 1000 });
    expectExactProvenance(q, [user]);
    expect(q.wireQuery).toBe(`[user_text] ${user.text}`);
    expect(journal.map(entry => entry.entryId)).toEqual(["human", "a", "b", "c", "d"]);
  });

  it("uses user-only wherever it lies in the journal", () => {
    expectExactProvenance(buildFallbackQuery([user, assistant("a")], { maxCodePoints: 200 }), [user]);
    expectExactProvenance(buildFallbackQuery([assistant("a"), user], { maxCodePoints: 200 }), [user]);
  });

  it("anchors only the latest nonempty human and ignores blank humans", () => {
    const latest: ContextualEntry = { entryId: "latest", kind: "user_text", text: "Keep the latest question?" };
    const tool: ContextualEntry = { entryId: "tool", kind: "tool_title", text: "Read sources" };
    const journal = [user, latest, assistant("a"), tool];
    const q = buildFallbackQuery(journal, { maxCodePoints: 1000 });
    expectExactProvenance(q, [latest]);
    expect(q.wireQuery).toBe(`[user_text] ${latest.text}`);
    const blank: ContextualEntry = { entryId: "blank", kind: "user_text", text: " \n" };
    expectExactProvenance(buildFallbackQuery([latest, assistant("a"), blank], { maxCodePoints: 200 }), [latest]);
  });

  it("abstains instead of silently prefixing an oversized human or dropping central negation", () => {
    const oversized: ContextualEntry = { ...user, text: "BEGIN " + "padding ".repeat(15) + "DO NOT REMOVE THE CENTRAL SUBJECT " + "padding ".repeat(15) + "END" };
    expect(buildFallbackQuery([oversized, assistant("a")], { maxCodePoints: 100 })).toEqual(empty);
    const exactWire = `[user_text] ${user.text}`;
    expect(buildFallbackQuery([user, assistant("a")], { maxCodePoints: [...exactWire].length - 1 })).toEqual(empty);
    expectExactProvenance(buildFallbackQuery([user, assistant("a")], { maxCodePoints: [...exactWire].length }), [user]);
  });

  it("fits the full Unicode human exactly under BOTH codepoint and verified UTF-8 byte bounds", () => {
    const unicode: ContextualEntry = { entryId: "unicode", kind: "user_text", text: "Не менять 🙂é 東京?" };
    const wire = `[user_text] ${unicode.text}`;
    const bounds = { maxCodePoints: [...wire].length, compatibility: { maxCost: Buffer.byteLength(wire), cost: (query: string) => Buffer.byteLength(query) } };
    const q = buildFallbackQuery([unicode, assistant("tail")], bounds);
    expectExactProvenance(q, [unicode]);
    expect(q.wireQuery).toBe(wire);
    expect([...q.wireQuery].length).toBe(bounds.maxCodePoints);
    expect(Buffer.byteLength(q.wireQuery)).toBe(bounds.compatibility.maxCost);
    expect(buildFallbackQuery([unicode, assistant("tail")], { ...bounds, maxCodePoints: bounds.maxCodePoints - 1 })).toEqual(empty);
    expect(buildFallbackQuery([unicode, assistant("tail")], { ...bounds, maxCodePoints: 200, compatibility: { ...bounds.compatibility, maxCost: bounds.compatibility.maxCost - 1 } })).toEqual(empty);
  });

  it("does not add assistant units even when they match the user and fit", () => {
    const context = assistant("context", "Unrelated opening. RTX 2080 Ti has 22GB.\n" + "oversized ".repeat(100));
    const q = buildFallbackQuery([context, user], { maxCodePoints: 105 });
    expect(q.I).toEqual(["human"]);
    expect(contents(q)).toEqual([user.text]);
    expect(q.wireQuery).toBe(`[user_text] ${user.text}`);
    expect(q.provenanceSpans.map(span => span.entryId)).toEqual(q.I);
    expect([...q.wireQuery].length).toBeLessThanOrEqual(105);
  });

  it("with no user abstains regardless of secondary text or available space", () => {
    const journal = [assistant("old"), assistant("middle"), assistant("new")];
    expect(buildFallbackQuery(journal, { maxCodePoints: 1000 })).toEqual(empty);
    expect(buildFallbackQuery([assistant("huge", "unbroken ".repeat(100))], { maxCodePoints: 50 })).toEqual(empty);
    const q = buildFallbackQuery([assistant("unit", "Complete unit. " + "unbroken ".repeat(100))], { maxCodePoints: 50 });
    expect(q).toEqual(empty);
    expect(buildFallbackQuery([], { maxCodePoints: 100 })).toEqual(empty);
  });

  it("leaves source filtering to the caller without reintroducing a filtered human", () => {
    const permitted = [assistant("allowed"), { entryId: "tool", kind: "tool_title", text: "Read allowed file" } as const];
    expect(buildFallbackQuery(permitted, { maxCodePoints: 200 })).toEqual(empty);
    expect(buildFallbackQuery(permitted, { maxCodePoints: 200 }).I).not.toContain(user.entryId);
  });

  it("rejects invalid bounds and invalid/duplicate identities anywhere in the journal", () => {
    expect(() => buildFallbackQuery([user, user, assistant("a")], { maxCodePoints: 200 })).toThrow("identity/source");
    expect(() => buildFallbackQuery([{ ...user, entryId: "" }, assistant("a")], { maxCodePoints: 200 })).toThrow("identity/source");
    expect(() => buildFallbackQuery([{ ...user, kind: "wrong" } as never, assistant("a")], { maxCodePoints: 200 })).toThrow("identity/source");
    expect(() => buildFallbackQuery([], { maxCodePoints: 3 })).toThrow();
  });
});
