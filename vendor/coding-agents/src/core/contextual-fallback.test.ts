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
    const q = buildFallbackQuery(journal, { maxCodePoints: 150 }, 6);
    expectExactProvenance(q, [user]);
    expect(q.wireQuery).toBe(`[user_text] ${user.text}`);
    expect([...q.wireQuery].length).toBeLessThanOrEqual(150);
  });

  it("pins an outside-tail user by replacing the oldest secondary, never exceeding N", () => {
    const journal: readonly ContextualEntry[] = Object.freeze([user, assistant("a"), assistant("b"), assistant("c"), assistant("d")]);
    const q = buildFallbackQuery(journal, { maxCodePoints: 1000 }, 3);
    expectExactProvenance(q, [user, journal[3]!, journal[4]!]);
    expect(q.I.length).toBeLessThanOrEqual(3);
    expect(q.wireQuery).toBe(`[user_text] ${user.text}\n[assistant_text] Complete context.\n[assistant_text] Complete context.`);
    expect(journal.map(entry => entry.entryId)).toEqual(["human", "a", "b", "c", "d"]);
  });

  it("uses user-only for cap 1, whether the anchor is inside or outside the tail", () => {
    expectExactProvenance(buildFallbackQuery([user, assistant("a")], { maxCodePoints: 200 }, 1), [user]);
    expectExactProvenance(buildFallbackQuery([assistant("a"), user], { maxCodePoints: 200 }, 1), [user]);
  });

  it("anchors the latest nonempty human and preserves chronological role labels", () => {
    const latest: ContextualEntry = { entryId: "latest", kind: "user_text", text: "Keep the latest question?" };
    const tool: ContextualEntry = { entryId: "tool", kind: "tool_title", text: "Read sources" };
    const journal = [user, latest, assistant("a"), tool];
    const q = buildFallbackQuery(journal, { maxCodePoints: 1000 }, 3);
    expectExactProvenance(q, journal.slice(1));
    expect(q.wireQuery).toBe(`[user_text] ${latest.text}\n[assistant_text] Complete context.\n[tool_title] Read sources`);
    const blank: ContextualEntry = { entryId: "blank", kind: "user_text", text: " \n" };
    expectExactProvenance(buildFallbackQuery([latest, assistant("a"), blank], { maxCodePoints: 200 }, 1), [latest]);
  });

  it("abstains instead of silently prefixing an oversized human or dropping central negation", () => {
    const oversized: ContextualEntry = { ...user, text: "BEGIN " + "padding ".repeat(15) + "DO NOT REMOVE THE CENTRAL SUBJECT " + "padding ".repeat(15) + "END" };
    expect(buildFallbackQuery([oversized, assistant("a")], { maxCodePoints: 100 }, 2)).toEqual(empty);
    const exactWire = `[user_text] ${user.text}`;
    expect(buildFallbackQuery([user, assistant("a")], { maxCodePoints: [...exactWire].length - 1 }, 2)).toEqual(empty);
    expectExactProvenance(buildFallbackQuery([user, assistant("a")], { maxCodePoints: [...exactWire].length }, 2), [user]);
  });

  it("fits the full Unicode human exactly under BOTH codepoint and verified UTF-8 byte bounds", () => {
    const unicode: ContextualEntry = { entryId: "unicode", kind: "user_text", text: "Не менять 🙂é 東京?" };
    const wire = `[user_text] ${unicode.text}`;
    const bounds = { maxCodePoints: [...wire].length, compatibility: { maxCost: Buffer.byteLength(wire), cost: (query: string) => Buffer.byteLength(query) } };
    const q = buildFallbackQuery([unicode, assistant("tail")], bounds, 2);
    expectExactProvenance(q, [unicode]);
    expect(q.wireQuery).toBe(wire);
    expect([...q.wireQuery].length).toBe(bounds.maxCodePoints);
    expect(Buffer.byteLength(q.wireQuery)).toBe(bounds.compatibility.maxCost);
    expect(buildFallbackQuery([unicode, assistant("tail")], { ...bounds, maxCodePoints: bounds.maxCodePoints - 1 }, 2)).toEqual(empty);
    expect(buildFallbackQuery([unicode, assistant("tail")], { ...bounds, maxCodePoints: 200, compatibility: { ...bounds.compatibility, maxCost: bounds.compatibility.maxCost - 1 } }, 2)).toEqual(empty);
  });

  it("adds only complete assistant units and derives final IDs/spans from the actual wire", () => {
    const context = assistant("context", "Unrelated opening. RTX 2080 Ti has 22GB.\n" + "oversized ".repeat(100));
    const q = buildFallbackQuery([context, user], { maxCodePoints: 105 }, 2);
    expect(q.I).toEqual(["context", "human"]);
    expect(contents(q)).toEqual(["RTX 2080 Ti has 22GB.", user.text]);
    expect(q.wireQuery).toBe(`[assistant_text] RTX 2080 Ti has 22GB.\n[user_text] ${user.text}`);
    expect(q.provenanceSpans.map(span => span.entryId)).toEqual(q.I);
    expect([...q.wireQuery].length).toBeLessThanOrEqual(105);
  });

  it("with no user uses only lastN and safe complete units, never legacy prefix truncation", () => {
    const journal = [assistant("old"), assistant("middle"), assistant("new")];
    expectExactProvenance(buildFallbackQuery(journal, { maxCodePoints: 1000 }, 2), journal.slice(1));
    expect(buildFallbackQuery([assistant("huge", "unbroken ".repeat(100))], { maxCodePoints: 50 }, 1)).toEqual(empty);
    const q = buildFallbackQuery([assistant("unit", "Complete unit. " + "unbroken ".repeat(100))], { maxCodePoints: 50 }, 1);
    expectExactProvenance(q, [assistant("unit", "Complete unit.")]);
    expect(buildFallbackQuery([], { maxCodePoints: 100 }, 2)).toEqual(empty);
  });

  it("leaves source filtering to the caller without reintroducing a filtered human", () => {
    const permitted = [assistant("allowed"), { entryId: "tool", kind: "tool_title", text: "Read allowed file" } as const];
    expectExactProvenance(buildFallbackQuery(permitted, { maxCodePoints: 200 }, 2), permitted);
    expect(buildFallbackQuery(permitted, { maxCodePoints: 200 }, 2).I).not.toContain(user.entryId);
  });

  it("rejects invalid windows and invalid/duplicate identities even outside lastN", () => {
    for (const windowSize of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => buildFallbackQuery([user], { maxCodePoints: 200 }, windowSize)).toThrow("positive safe integer");
    }
    expect(() => buildFallbackQuery([user, user, assistant("a")], { maxCodePoints: 200 }, 1)).toThrow("identity/source");
    expect(() => buildFallbackQuery([{ ...user, entryId: "" }, assistant("a")], { maxCodePoints: 200 }, 1)).toThrow("identity/source");
    expect(() => buildFallbackQuery([{ ...user, kind: "wrong" } as never, assistant("a")], { maxCodePoints: 200 }, 1)).toThrow("identity/source");
    expect(() => buildFallbackQuery([], { maxCodePoints: 3 }, 1)).toThrow();
  });
});
