/**
 * The assistant channel (C) as a scheduler, not just a store.
 *
 * C and B share one flight per session and one host-wide pool of 4. That sharing is the whole
 * reason this file exists: without it a turn could run two transports for one session, and a burst
 * of sessions could run eight. The rules pinned here:
 *  - B has priority: while the prompt channel is in flight for this session, C's candidate waits;
 *    when B settles, `pump` starts the LATEST candidate (C coalesces, it does not queue);
 *  - a ready result belongs to the turn that asked; a later turn cannot take it;
 *  - at most two unread results are held, so memory cannot accumulate out of order;
 *  - a caller that finds every fact a duplicate consumes the result without injecting it.
 */
import { describe, expect, it } from "vitest";
import { AssistantRecall } from "./assistant-recall";

function harness(opts: { blocked?: () => boolean } = {}) {
  const recall = new AssistantRecall(() => 0);
  const session = {};
  const flights: { query: string; resolve(texts: string[]): void }[] = [];
  const offer = (turn: number, step: number, query: string) =>
    recall.offer(session, turn, step, query, (text) => new Promise((resolve) => flights.push({ query: text, resolve })), () => true, opts.blocked);
  const finish = async (texts: string[]) => {
    flights.at(-1)!.resolve(texts);
    await Promise.resolve();
    await Promise.resolve();
  };
  return { recall, session, offer, finish, flights, queries: () => flights.map(({ query }) => query) };
}

describe("assistant channel scheduling", () => {
  it("never takes a ready result across a turn boundary", async () => {
    const h = harness();
    h.offer(3, 1, "q");
    await h.finish(["fact"]);
    expect(h.recall.take(h.session, 4, 2)).toBeUndefined();
    expect(h.recall.take(h.session, 3, 2)).toEqual(["fact"]);
  });

  it("waits while the prompt channel holds this session's flight, then runs the latest candidate", async () => {
    let blocked = true;
    const h = harness({ blocked: () => blocked });
    h.offer(1, 2, "first");
    expect(h.flights).toHaveLength(0);
    h.offer(1, 2, "second");
    h.offer(1, 2, "third");
    expect(h.flights).toHaveLength(0);
    blocked = false;
    h.recall.pump(h.session);
    expect(h.queries()).toEqual(["third"]);
  });

  it("holds at most two unread results", async () => {
    const h = harness();
    for (const [step, query] of [[1, "a"], [2, "b"], [3, "c"]] as const) {
      h.offer(1, step, query);
      await h.finish([`${query}-result`]);
    }
    // Two ready + a spill candidate that cannot start until a slot frees.
    expect(h.recall.take(h.session, 1, 4)).toEqual(["a-result"]);
    expect(h.recall.take(h.session, 1, 5)).toEqual(["b-result"]);
    expect(h.recall.inFlight).toBe(1);
    await h.finish(["c-result"]);
    expect(h.recall.take(h.session, 1, 6)).toEqual(["c-result"]);
  });

  it("consumes a ready result the caller classifies as duplicate, without delivering it", async () => {
    const h = harness();
    h.offer(1, 1, "q");
    await h.finish(["already delivered"]);
    expect(h.recall.take(h.session, 1, 2, () => "duplicate")).toBeUndefined();
    expect(h.recall.take(h.session, 1, 3)).toBeUndefined();
  });

  it("rejects a result whose asking turn was stopped", async () => {
    const h = harness();
    h.offer(1, 1, "q");
    h.recall.stop(h.session);
    await h.finish(["fact"]);
    expect(h.recall.take(h.session, 1, 2)).toBeUndefined();
  });
});
