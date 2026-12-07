/**
 * Opt-in background raw recall — the state machine, without a host.
 *
 * WHAT THIS IS FOR. Automatic recall is synchronous: the step waits up to `injectTimeoutMs` for the
 * bank, and on a populated bank that wait is the memory. The alternative implemented here is to ask
 * the bank WITHOUT holding the step, and hand the answer to a later step of the SAME turn (a tool
 * continuation). Nothing crosses turns: a stale answer to an older question is worse than none.
 *
 * The invariants this file pins, because each one is a way the feature could go wrong:
 *  - one request per session per turn, and a new human prompt REPLACES (and aborts) the pending one;
 *  - a result is claimed at most once, only in the turn that asked, only on a later step, only while
 *    the host's step signal is live;
 *  - the end of a turn converts ready → skipped and pending → cancelled, so the status never keeps
 *    claiming "pending" for work that can no longer be delivered;
 *  - a transport can be aborted, and a settle that arrives after the abort changes nothing;
 *  - the number of live transports is bounded, and saturation SKIPS rather than queues.
 */
import { describe, expect, it } from "vitest";
import { BackgroundRecall } from "./background-recall";

interface Deferred {
  query: string;
  signal: AbortSignal;
  resolve(texts: string[]): void;
  reject(error: unknown): void;
}

/** A transport the test drives by hand — barriers, not wall-clock ordering. */
function manualTransport() {
  const calls: Deferred[] = [];
  return {
    calls,
    execute(query: string, signal: AbortSignal): Promise<string[]> {
      return new Promise((resolve, reject) => calls.push({ query, signal, resolve, reject }));
    },
  };
}

const live = () => new AbortController().signal;

describe("a pending request is delivered once, in its own turn", () => {
  it("starts pending, becomes ready, and is claimed exactly once", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 3, step: 1, query: "q1", execute: transport.execute });
    expect(recall.status("s")?.state).toBe("pending");
    expect(recall.claim({ sessionId: "s", turn: 3, step: 2, signal: live() })).toBeUndefined();
    transport.calls[0]!.resolve(["fact one"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(recall.status("s")?.state).toBe("ready");
    const claimed = recall.claim({ sessionId: "s", turn: 3, step: 2, signal: live() });
    expect(claimed?.texts).toEqual(["fact one"]);
    expect(recall.status("s")?.state).toBe("injected");
    // The second ready step of the same turn gets nothing: the body is already in the history.
    expect(recall.claim({ sessionId: "s", turn: 3, step: 3, signal: live() })).toBeUndefined();
  });

  it("never claims across turns", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 3, step: 1, query: "q1", execute: transport.execute });
    transport.calls[0]!.resolve(["fact"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(recall.claim({ sessionId: "s", turn: 4, step: 1, signal: live() })).toBeUndefined();
  });

  it("refuses a claim whose step signal has already aborted", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 1, step: 1, query: "q", execute: transport.execute });
    transport.calls[0]!.resolve(["fact"]);
    await Promise.resolve();
    await Promise.resolve();
    const aborted = new AbortController();
    aborted.abort();
    expect(recall.claim({ sessionId: "s", turn: 1, step: 2, signal: aborted.signal })).toBeUndefined();
    expect(recall.status("s")?.state).toBe("ready");
  });
});

describe("a newer human prompt replaces the pending request", () => {
  it("aborts the old transport and serves only the newest generation", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 5, step: 1, query: "first", execute: transport.execute });
    const first = transport.calls[0]!;
    recall.start({ sessionId: "s", turn: 5, step: 3, query: "second", execute: transport.execute });
    expect(first.signal.aborted).toBe(true);
    // ONE physical flight per session: an abort does not settle a transport, so the newest request
    // waits for the slot instead of racing a second socket.
    expect(transport.calls).toHaveLength(1);
    // The aborted generation resolving late must not resurrect itself, and freeing the slot starts
    // the coalesced newest request.
    first.resolve(["stale"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(transport.calls).toHaveLength(2);
    expect(recall.status("s")?.state).toBe("pending");
    transport.calls[1]!.resolve(["fresh"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(recall.claim({ sessionId: "s", turn: 5, step: 4, signal: live() })?.texts).toEqual(["fresh"]);
  });
});

describe("turn end and disposal stop delivery honestly", () => {
  it("turns a ready answer into `skipped` at the end of its turn", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 2, step: 1, query: "q", execute: transport.execute });
    transport.calls[0]!.resolve(["fact"]);
    await Promise.resolve();
    await Promise.resolve();
    recall.endTurn("s", 2);
    expect(recall.status("s")?.state).toBe("skipped");
    expect(recall.status("s")?.reason).toBe("turn-ended");
    expect(recall.claim({ sessionId: "s", turn: 2, step: 3, signal: live() })).toBeUndefined();
  });

  it("cancels a still-pending transport at turn end, and it stays cancelled when it settles", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 2, step: 1, query: "q", execute: transport.execute });
    recall.endTurn("s", 2);
    const call = transport.calls[0]!;
    expect(call.signal.aborted).toBe(true);
    expect(recall.status("s")?.state).toBe("cancelled");
    call.resolve(["late"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(recall.status("s")?.state).toBe("cancelled");
    expect(recall.claim({ sessionId: "s", turn: 2, step: 2, signal: live() })).toBeUndefined();
  });

  it("ignores an end-of-turn for a DIFFERENT turn", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 6, step: 1, query: "q", execute: transport.execute });
    recall.endTurn("s", 5);
    expect(recall.status("s")?.state).toBe("pending");
    expect(transport.calls[0]!.signal.aborted).toBe(false);
  });

  it("cancels on dispose and forgets the session", () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 1, step: 1, query: "q", execute: transport.execute });
    recall.dispose("s");
    expect(transport.calls[0]!.signal.aborted).toBe(true);
    expect(recall.status("s")).toBeUndefined();
  });
});

describe("bounds and failures", () => {
  it("skips (rather than queues) beyond the host-wide transport bound", () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 1 });
    recall.start({ sessionId: "a", turn: 1, step: 1, query: "q", execute: transport.execute });
    recall.start({ sessionId: "b", turn: 1, step: 1, query: "q", execute: transport.execute });
    expect(transport.calls).toHaveLength(1);
    expect(recall.status("b")?.state).toBe("skipped");
    expect(recall.status("b")?.reason).toBe("saturated");
  });

  it("releases the slot when the transport settles, so the next session is admitted", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 1 });
    recall.start({ sessionId: "a", turn: 1, step: 1, query: "q", execute: transport.execute });
    transport.calls[0]!.resolve([]);
    await Promise.resolve();
    await Promise.resolve();
    recall.start({ sessionId: "b", turn: 1, step: 1, query: "q", execute: transport.execute });
    expect(transport.calls).toHaveLength(2);
    expect(recall.status("b")?.state).toBe("pending");
  });

  it("reports an empty answer as skipped, not as a ready body", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 1, step: 1, query: "q", execute: transport.execute });
    transport.calls[0]!.resolve([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(recall.status("s")?.state).toBe("skipped");
    expect(recall.status("s")?.reason).toBe("empty");
    expect(recall.claim({ sessionId: "s", turn: 1, step: 2, signal: live() })).toBeUndefined();
  });

  it("reports a rejection as failed, with a reason, and delivers nothing", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 1, step: 1, query: "q", execute: transport.execute });
    transport.calls[0]!.reject(new Error("ECONNRESET"));
    await Promise.resolve();
    await Promise.resolve();
    expect(recall.status("s")?.state).toBe("failed");
    // The reason is a category, never the server's body: the status is read by a model.
    expect(recall.status("s")?.reason).toBe("transport");
    expect(recall.claim({ sessionId: "s", turn: 1, step: 2, signal: live() })).toBeUndefined();
  });

  it("classifies a deadline as a timeout, not a cancellation", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 1, step: 1, query: "q", execute: transport.execute });
    transport.calls[0]!.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }));
    await Promise.resolve();
    await Promise.resolve();
    expect(recall.status("s")?.state).toBe("failed");
    expect(recall.status("s")?.reason).toBe("timeout");
  });
});

describe("the configured cadence", () => {
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it("does not ask a second time in a once-per-session session after delivery", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 1, step: 1, query: "q", execute: transport.execute });
    transport.calls[0]!.resolve(["fact"]);
    await settle();
    recall.claim({ sessionId: "s", turn: 1, step: 2, signal: live() });
    recall.start({ sessionId: "s", turn: 2, step: 1, query: "q2", execute: transport.execute });
    expect(transport.calls).toHaveLength(1);
    expect(recall.status("s")?.state).toBe("injected");
  });

  it("re-asks on the next prompt when every turn is configured", async () => {
    const transport = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    recall.start({ sessionId: "s", turn: 1, step: 1, query: "q", everyTurn: true, execute: transport.execute });
    transport.calls[0]!.resolve(["fact"]);
    await settle();
    recall.claim({ sessionId: "s", turn: 1, step: 2, signal: live() });
    recall.start({ sessionId: "s", turn: 2, step: 1, query: "q2", everyTurn: true, execute: transport.execute });
    expect(transport.calls).toHaveLength(2);
    expect(recall.status("s")?.state).toBe("pending");
  });

  it("stops after the same empty and failure budgets the synchronous path uses", async () => {
    const empty = manualTransport();
    const recall = new BackgroundRecall({ maxActive: 4 });
    for (let turn = 1; turn <= 5; turn += 1) {
      recall.start({ sessionId: "empty", turn, step: 1, query: "q", execute: empty.execute });
      empty.calls[turn - 1]!.resolve([]);
      await settle();
    }
    recall.start({ sessionId: "empty", turn: 6, step: 1, query: "q", execute: empty.execute });
    expect(empty.calls).toHaveLength(5);

    const failing = manualTransport();
    for (let turn = 1; turn <= 2; turn += 1) {
      recall.start({ sessionId: "failed", turn, step: 1, query: "q", execute: failing.execute });
      failing.calls[turn - 1]!.reject(new Error("ECONNRESET"));
      await settle();
    }
    recall.start({ sessionId: "failed", turn: 3, step: 1, query: "q", execute: failing.execute });
    expect(failing.calls).toHaveLength(2);
  });
});

/**
 * R2: a newer request REFUSED at the host bound must also invalidate the same session's OLDER
 * queued request. Otherwise the pool refuses the latest steering, then the superseded middle
 * prompt starts when the live flight settles — overwriting the terminal `skipped/saturated`
 * status and sending a body the user already moved past.
 */
describe("R2: a saturated refusal supersedes the same id's queued request", () => {
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };

  it.each([
    { maxActive: 2, occupiers: 1 },
    { maxActive: 4, occupiers: 3 },
  ])(
    "bound $maxActive: the queued middle never runs after the latest is refused",
    async ({ maxActive, occupiers }) => {
      const transport = manualTransport();
      const recall = new BackgroundRecall({ maxActive });
      recall.start({ sessionId: "s", turn: 1, step: 1, query: "old", execute: transport.execute });
      recall.start({ sessionId: "s", turn: 1, step: 2, query: "queued-middle", execute: transport.execute });
      for (let i = 0; i < occupiers; i += 1) {
        recall.start({
          sessionId: `occupier-${i}`,
          turn: 1,
          step: 1,
          query: `occupier-${i}`,
          execute: transport.execute,
        });
      }
      // old + occupiers exactly fill the pool; this newest request is refused, never queued.
      recall.start({ sessionId: "s", turn: 1, step: 3, query: "latest-refused", execute: transport.execute });
      expect(recall.status("s")).toMatchObject({ state: "skipped", reason: "saturated" });

      transport.calls[0]!.resolve([]);
      await settle();
      // `queued-middle` was invalidated by the newer refusal; only the live flights ever ran.
      expect(transport.calls.map((call) => call.query)).toEqual([
        "old",
        ...Array.from({ length: occupiers }, (_, i) => `occupier-${i}`),
      ]);
      expect(recall.status("s")).toMatchObject({ state: "skipped", reason: "saturated", turn: 1, step: 3 });

      for (const call of transport.calls) call.resolve([]);
      await settle();
    }
  );
});
