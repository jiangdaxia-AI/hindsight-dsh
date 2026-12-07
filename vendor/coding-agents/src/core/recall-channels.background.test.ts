/**
 * Channel B's turn-level controls that the three-channel scheduler needs.
 *
 * B keeps its 0.3.1 contract (one request per session per turn, claim only on a later step of the
 * same turn, skip on saturation). Two things are added because C now shares the flight:
 *  - `skip(..., "deferred")`: a cold-bank deferral happens AFTER the request was fired (which is
 *    what "B does not wait for A" costs), so the turn must be able to say "this answer is no longer
 *    wanted" without pretending the turn ended;
 *  - `onSettled`: the moment B releases the session's flight is the only moment a coalesced C
 *    candidate can start.
 */
import { describe, expect, it } from "vitest";
import { BackgroundRecall } from "./background-recall";

function manualTransport() {
  const calls: Array<{ query: string; signal: AbortSignal; resolve(texts: string[]): void }> = [];
  return {
    calls,
    execute(query: string, signal: AbortSignal): Promise<string[]> {
      return new Promise((resolve) => calls.push({ query, signal, resolve }));
    },
  };
}

const live = () => new AbortController().signal;
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("channel B turn controls", () => {
  it("skips a deferred turn without claiming the turn ended", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 2, step: 1, query: "q", execute: transport.execute });
    recall.skip("s", 2, "deferred");
    expect(recall.status("s")?.state).toBe("cancelled");
    expect(recall.status("s")?.reason).toBe("deferred");
    transport.calls[0]!.resolve(["fact"]);
    await settle();
    expect(recall.claim({ sessionId: "s", turn: 2, step: 2, signal: live() })).toBeUndefined();
  });

  it("ignores a skip aimed at a different turn", () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 5, step: 1, query: "q", execute: transport.execute });
    recall.skip("s", 4, "deferred");
    expect(recall.status("s")?.state).toBe("pending");
  });

  it("tells the host when its flight settles, so a waiting C can start", async () => {
    const transport = manualTransport();
    let settled = 0;
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({
      sessionId: "s",
      turn: 1,
      step: 1,
      query: "q",
      execute: transport.execute,
      onSettled: () => (settled += 1),
    });
    transport.calls[0]!.resolve(["fact"]);
    await settle();
    expect(settled).toBe(1);
  });

  it("reports whether this session is holding the flight", () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 1, step: 1, query: "q", execute: transport.execute });
    expect(recall.pending("s")).toBe(true);
    expect(recall.pending("other")).toBe(false);
  });
});
