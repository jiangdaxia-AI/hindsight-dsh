/**
 * REGRESSION (DSH-TM-17) — one unrepresentable timestamp must not lose the whole transcript.
 *
 * THE CONTRACT. `readDshEvents`: "Never throws on malformed entries"; this reader feeds the
 * write-back and the backfill. `stampOf` passed any numeric `time` to `new Date(...).toISOString()`;
 * a value outside Date's range (1e18 — a log stamped in nanoseconds, or a corrupt record) throws
 * RangeError, and the whole session yields no turns at all.
 */
import { describe, expect, it } from "vitest";
import { readDshEvents } from "../vendor/coding-agents/src/core/transcript-dsh";

const message = (text: string) => ({ content: [{ type: "text", text }] });

describe("DSH-TM-17 a bad timestamp does not abort the transcript read", () => {
  it("keeps the well-formed turns when one event's time is unrepresentable", () => {
    const events = [
      { type: "user/message", time: 1e18, data: { source: { kind: "user" }, ...message("the question") } },
      {
        type: "assistant/message",
        time: 1_700_000_000_000,
        data: { message: message("the answer, with the fact that matters") },
      },
    ];
    expect(() => readDshEvents(events)).not.toThrow();
    const turns = readDshEvents(events);
    expect(turns.some((turn) => turn.content.includes("the answer"))).toBe(true);
    // The malformed event still contributes its prose; only its timestamp is omitted.
    expect(turns.find((turn) => turn.content === "the question")?.timestamp).toBeUndefined();
  });

  it("control: a well-formed log keeps its turns and ISO timestamps", () => {
    const events = [
      { type: "user/message", time: 1_700_000_000_000, data: { source: { kind: "user" }, ...message("hello") } },
      { type: "assistant/message", time: 1_700_000_000_001, data: { message: message("hi") } },
    ];
    const turns = readDshEvents(events);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.timestamp).toBe(new Date(1_700_000_000_000).toISOString());
    expect(turns[1]?.timestamp).toBe(new Date(1_700_000_000_001).toISOString());
  });
});
