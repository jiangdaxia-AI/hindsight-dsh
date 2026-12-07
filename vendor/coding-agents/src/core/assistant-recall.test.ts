import { describe, expect, it } from "vitest";
import { AssistantRecall } from "./assistant-recall";

function harness() {
  const recall = new AssistantRecall(() => 0);
  const session = {};
  const flights: { query: string; resolve(texts: string[]): void }[] = [];
  const offer = (step: number, query: string) => recall.offer(session, step, query,
    (query) => new Promise((resolve) => flights.push({ query, resolve })), () => true);
  const finish = async (texts: string[]) => {
    flights.at(-1)!.resolve(texts);
    await Promise.resolve();
  };
  return { recall, session, offer, finish, queries: () => flights.map(({ query }) => query) };
}

describe("assistant recall delivery", () => {
  it("takes both results in order when B completes before A is read", async () => {
    const h = harness();
    h.offer(1, "A");
    await h.finish(["A-result"]);
    h.offer(2, "B");
    await h.finish(["B-result"]);

    expect(h.recall.take(h.session, 1)).toBeUndefined();
    expect(h.recall.take(h.session, 3)).toEqual(["A-result"]);
    expect(h.recall.take(h.session, 2)).toBeUndefined();
    expect(h.recall.take(h.session, 4)).toEqual(["B-result"]);
    expect(h.recall.take(h.session, 5)).toBeUndefined();
  });

  it("keeps only the latest pending candidate while two ready results are unread", async () => {
    const h = harness();
    h.offer(1, "A");
    await h.finish(["A-result"]);
    h.offer(2, "B");
    h.offer(3, "C");
    expect(h.recall.inFlight).toBe(1);
    expect(h.queries()).toEqual(["A", "B"]);
    await h.finish(["B-result"]);
    h.offer(4, "D");
    expect(h.recall.inFlight).toBe(0);
    expect(h.queries()).toEqual(["A", "B"]);

    expect(h.recall.take(h.session, 5)).toEqual(["A-result"]);
    expect(h.queries()).toEqual(["A", "B", "D"]);
    expect(h.recall.inFlight).toBe(1);
    expect(h.recall.take(h.session, 6)).toEqual(["B-result"]);
    await h.finish(["D-result"]);
    expect(h.recall.take(h.session, 7)).toEqual(["D-result"]);
    expect(h.recall.take(h.session, 8)).toBeUndefined();
    expect(h.queries()).toEqual(["A", "B", "D"]);
  });
});
