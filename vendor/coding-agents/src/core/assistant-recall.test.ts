import { describe, expect, it } from "vitest";
import { AssistantRecall } from "./assistant-recall";

function harness() {
  const recall = new AssistantRecall(() => 0);
  const session = {};
  const flights: { query: string; resolve(texts: string[]): void }[] = [];
  const offer = (step: number, query: string) => recall.offer(session, 1, step, query,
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

    expect(h.recall.take(h.session, 1, 1)).toBeUndefined();
    expect(h.recall.take(h.session, 1, 3)).toEqual(["A-result"]);
    expect(h.recall.take(h.session, 1, 2)).toBeUndefined();
    expect(h.recall.take(h.session, 1, 4)).toEqual(["B-result"]);
    expect(h.recall.take(h.session, 1, 5)).toBeUndefined();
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

    expect(h.recall.take(h.session, 1, 5)).toEqual(["A-result"]);
    expect(h.queries()).toEqual(["A", "B", "D"]);
    expect(h.recall.inFlight).toBe(1);
    expect(h.recall.take(h.session, 1, 6)).toEqual(["B-result"]);
    await h.finish(["D-result"]);
    expect(h.recall.take(h.session, 1, 7)).toEqual(["D-result"]);
    expect(h.recall.take(h.session, 1, 8)).toBeUndefined();
    expect(h.queries()).toEqual(["A", "B", "D"]);
  });
});

describe("durable session ids keep one physical C flight", () => {
  const flush = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };
  const durable = () => {
    const recall = new AssistantRecall(() => 0);
    const flights: { query: string; signal: AbortSignal; resolve(texts: string[]): void }[] = [];
    const run = (query: string, signal: AbortSignal) =>
      new Promise<string[]>((resolve) => flights.push({ query, signal, resolve }));
    return { recall, flights, run };
  };

  it("reopens a disposed id as another object without a second transport", async () => {
    const h = durable();
    const old = {};
    const reopened = {};
    h.recall.offer(old, 1, 1, "old C", h.run, () => true, undefined, "persistent");
    expect(h.flights).toHaveLength(1);
    h.recall.stop(old);
    expect(h.flights[0]!.signal.aborted).toBe(true);
    // The transport ignores the abort; ownership lasts until the promise settles.
    h.recall.offer(reopened, 1, 2, "reopened C", h.run, () => true, undefined, "persistent");
    expect(h.recall.inFlight).toBe(1);
    expect(h.flights).toHaveLength(1);
    expect(h.recall.busyFor("persistent")).toBe(true);

    h.flights[0]!.resolve(["stale old"]);
    await flush();
    expect(h.flights).toHaveLength(2);
    expect(h.flights[1]!.query).toBe("reopened C");
    // The aborted old answer was never published into the reopened object.
    expect(h.recall.take(reopened, 1, 3)).toBeUndefined();

    h.flights[1]!.resolve(["fresh"]);
    await flush();
    expect(h.recall.busyFor("persistent")).toBe(false);
    expect(h.recall.take(reopened, 1, 3)).toEqual(["fresh"]);
  });

  it("never revives a waiter whose object was stopped before settlement", async () => {
    const h = durable();
    const active = {};
    const stopped = {};
    h.recall.offer(active, 1, 1, "active C", h.run, () => true, undefined, "persistent");
    h.recall.offer(stopped, 1, 2, "stopped C", h.run, () => true, undefined, "persistent");
    h.recall.stop(stopped);
    h.flights[0]!.resolve([]);
    await flush();
    expect(h.flights.map((flight) => flight.query)).toEqual(["active C"]);
    expect(h.recall.inFlight).toBe(0);
    expect(h.recall.busyFor("persistent")).toBe(false);
  });

  it("a late stop of the replaced object cannot delete the reopened waiter", async () => {
    const h = durable();
    const old = {};
    const reopened = {};
    h.recall.offer(old, 1, 1, "old C", h.run, () => true, undefined, "persistent");
    h.recall.stop(old);
    h.recall.offer(reopened, 1, 2, "reopened C", h.run, () => true, undefined, "persistent");
    h.recall.stop(old); // already dropped: must not reach into the newer object's waiter
    h.flights[0]!.resolve([]);
    await flush();
    expect(h.flights.map((flight) => flight.query)).toEqual(["old C", "reopened C"]);
  });

  it("does not strand an ordinary C for another id while a durable flight is live", () => {
    const h = durable();
    h.recall.offer({}, 1, 1, "first id", h.run, () => true, undefined, "first");
    h.recall.offer({}, 1, 1, "second id", h.run, () => true, undefined, "second");
    expect(h.flights.map((flight) => flight.query)).toEqual(["first id", "second id"]);
    expect(h.recall.inFlight).toBe(2);
    for (const flight of h.flights) flight.resolve([]);
  });
});

describe("a C request that arrives at the bound is refused, never queued", () => {
  const flush = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };
  const atBound = (other: number) => {
    let others = other;
    const recall = new AssistantRecall(() => others);
    const flights: { query: string; signal: AbortSignal; resolve(texts: string[]): void }[] = [];
    const run = (query: string, signal: AbortSignal) =>
      new Promise<string[]>((resolve) => flights.push({ query, signal, resolve }));
    return {
      recall,
      flights,
      run,
      otherFlights: (count: number) => {
        others = count;
      },
      queries: () => flights.map(({ query }) => query),
    };
  };

  it("refuses the same object's second C while its own flight holds the fourth slot", async () => {
    const h = atBound(3);
    const session = {};
    h.recall.offer(session, 1, 1, "old-at-four", h.run, () => true, undefined, "sat");
    expect(h.flights).toHaveLength(1);
    h.recall.offer(session, 1, 2, "same-object-at-four", h.run, () => true, undefined, "sat");
    h.recall.pump(session);
    h.flights[0]!.resolve([]);
    await flush();
    expect(h.queries()).toEqual(["old-at-four"]);
    expect(h.recall.inFlight).toBe(0);
  });

  it("refuses a reopened object's C for the same id at the bound", async () => {
    const h = atBound(3);
    const old = {};
    const reopened = {};
    h.recall.offer(old, 1, 1, "old-at-four", h.run, () => true, undefined, "sat");
    h.recall.stop(old);
    h.recall.offer(reopened, 1, 2, "reopened-at-four", h.run, () => true, undefined, "sat");
    h.recall.pump(reopened);
    h.flights[0]!.resolve([]);
    await flush();
    expect(h.queries()).toEqual(["old-at-four"]);
    expect(h.recall.busyFor("sat")).toBe(false);
  });

  it("refuses a C blocked by its own B when the pool is already at four", async () => {
    const h = atBound(4);
    let blocked = true;
    const session = {};
    h.recall.offer(session, 1, 1, "blocked-at-four", h.run, () => true, () => blocked, "sat");
    expect(h.flights).toHaveLength(0);
    // Its own B settles (the pool drops to three) and the block clears: the refusal is final.
    h.otherFlights(3);
    blocked = false;
    h.recall.pump(session);
    await flush();
    expect(h.queries()).toEqual([]);
  });

  it("invalidates an older below-bound waiter when the newest same-id request is refused", async () => {
    const h = atBound(1);
    const old = {};
    const older = {};
    const newer = {};
    h.recall.offer(old, 1, 1, "old-at-two", h.run, () => true, undefined, "sat");
    h.recall.offer(older, 1, 2, "older-waiter", h.run, () => true, undefined, "sat");
    h.otherFlights(3); // old C + three prompt flights = the bound
    h.recall.offer(newer, 1, 3, "latest-refused", h.run, () => true, undefined, "sat");
    h.recall.pump(older);
    h.recall.pump(newer);
    h.flights[0]!.resolve([]);
    await flush();
    expect(h.queries()).toEqual(["old-at-two"]);
    expect(h.recall.inFlight).toBe(0);
  });

  it("refuses a no-id C that arrives at the bound", async () => {
    const h = atBound(3);
    const session = {};
    h.recall.offer(session, 1, 1, "old-no-id-at-four", h.run, () => true);
    h.recall.offer(session, 1, 2, "new-no-id-at-four", h.run, () => true);
    h.recall.pump(session);
    h.flights[0]!.resolve([]);
    await flush();
    expect(h.queries()).toEqual(["old-no-id-at-four"]);
    expect(h.recall.inFlight).toBe(0);
  });

  it("runs an admitted below-bound candidate after the pool fills and its own flight settles", async () => {
    const h = atBound(0);
    const session = {};
    h.recall.offer(session, 1, 1, "old-below", h.run, () => true, undefined, "sat");
    h.recall.offer(session, 1, 2, "admitted-waiter", h.run, () => true, undefined, "sat");
    h.otherFlights(3); // the pool fills later: old C + three other flights
    h.flights[0]!.resolve([]);
    await flush();
    expect(h.queries()).toEqual(["old-below", "admitted-waiter"]);
  });

  it("keeps an admitted waiter through a B-first pump at the bound", async () => {
    const h = atBound(0);
    let blocked = false;
    const session = {};
    h.recall.offer(session, 1, 1, "old-c", h.run, () => true, () => blocked, "sat");
    h.recall.offer(session, 1, 2, "waiting-c", h.run, () => true, () => blocked, "sat");
    blocked = true;
    h.otherFlights(3); // B took the slot old C released: the pool is full again
    h.flights[0]!.resolve([]);
    await flush();
    expect(h.queries()).toEqual(["old-c"]); // held for B, not dropped
    blocked = false;
    h.otherFlights(0);
    h.recall.pump(session);
    expect(h.queries()).toEqual(["old-c", "waiting-c"]);
  });
});
