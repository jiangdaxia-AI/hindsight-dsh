import { describe, expect, it, vi } from "vitest";
import { type HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { retainLiveSession, type TransportTurn } from "../vendor/coding-agents/src/core/chat";
import { memoryCursorStore, type RetainCursorStore } from "../vendor/coding-agents/src/core/retain-cursor";
import { log } from "../vendor/coding-agents/src/core/log";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
describe("retainLiveSession — incremental write-back", () => {
  it("restarts with durable dirty cursor and reuses lost reply operation, then appends only unseen turns", async () => {
    const root=mkdtempSync(join(tmpdir(),"parity-restart-")); const path=join(root,"cursor.json");
    const store=():RetainCursorStore=>({read:()=>{try{return JSON.parse(readFileSync(path,"utf8"));}catch{return undefined;}},write:(_id,cursor)=>writeFileSync(path,JSON.stringify(cursor),{mode:0o600})});
    try {
      const a=stubClient(); a.retain.mockRejectedValueOnce(new Error("reply lost"));
      await expect(write(a.client,turns(2),store())).rejects.toThrow("reply lost");
      const lost=a.retain.mock.calls[0][5].operationId; expect(store().read("s1")?.dirty).toBe(true);
      const b=stubClient(); await write(b.client,turns(2),store()); expect(b.retain.mock.calls[0][5].operationId).toBe(lost);
      await write(b.client,turns(3),store()); expect(b.retain.mock.calls[1][5].updateMode).toBe("append"); expect(b.retain.mock.calls[1][0]).toContain("turn 2"); expect(b.retain.mock.calls[1][0]).not.toContain("turn 1");
    } finally { if(!root.startsWith(join(tmpdir(),"parity-restart-"))) throw new Error("unexpected temp path"); rmSync(root,{recursive:true,force:true}); }
  });
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const turn = (i: number): TransportTurn => ({ role: "user", content: `turn ${i}` });
  const turns = (n: number) => Array.from({ length: n }, (_, i) => turn(i));

  /** Client double: `supported` is the combined append capability. */
  const stubClient = (supported = true) => {
    const retain = vi.fn().mockResolvedValue(undefined);
    return {
      retain,
      client: {
        retain,
        bank: "coding-agent::repo",
        supportsAppendRetain: async () => supported,
      } as unknown as HindsightClient,
    };
  };

  const write = (client: HindsightClient, turnList: TransportTurn[], cursors: RetainCursorStore) =>
    retainLiveSession(client, "s1", turnList, "2026-01-01T00:00:00Z", "codex", { cursors });
  it("sends a stable v5 operation_id so a resubmitted write is not applied twice", async () => {
    const a = stubClient();
    const b = stubClient();
    await write(a.client, turns(3), memoryCursorStore());
    await write(b.client, turns(3), memoryCursorStore());
    const opId = a.retain.mock.calls[0][5].operationId;
    expect(opId).toMatch(UUID_RE);
    expect(b.retain.mock.calls[0][5].operationId).toBe(opId);
  });

  it("gives a different operation_id to a different payload", async () => {
    const { retain, client } = stubClient();
    const cursors = memoryCursorStore();
    await write(client, turns(2), cursors);
    await write(client, turns(5), cursors);
    expect(retain.mock.calls[0][5].operationId).not.toBe(retain.mock.calls[1][5].operationId);
  });

  it("restores a branch the session returns to, instead of reusing its completed id (#5845)", async () => {
    const { retain, client } = stubClient();
    const cursors = memoryCursorStore();
    const branchA = turns(3);
    const branchB = [turn(0), turn(1), { role: "user", content: "sibling" }];
    await write(client, branchA, cursors);
    await write(client, branchB, cursors);
    await write(client, branchA, cursors);
    const ids = retain.mock.calls.map((call) => call[5].operationId);
    expect(retain.mock.calls.map((call) => call[5].updateMode)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(new Set(ids).size).toBe(3);
  });

  // The id names the whole history, not just the step before: the second B follows a different
  // past than the first, so it is a new operation the server applies (#6988).
  it("gives a branch revisited twice a fresh id each time (A → B → A → B, #6988)", async () => {
    const { retain, client } = stubClient(false);
    const cursors = memoryCursorStore();
    const branchA = turns(3);
    const branchB = [turn(0), turn(1), { role: "user", content: "sibling" }];
    for (const branch of [branchA, branchB, branchA, branchB]) await write(client, branch, cursors);
    const ids = retain.mock.calls.map((call) => call[5].operationId);
    expect(new Set(ids).size).toBe(4);
  });

  // Same for an append: a rewind then the same turn typed again must not be deduped away (#6988).
  it("gives the same turn appended again after a rewind a fresh id (#6988)", async () => {
    const { retain, client } = stubClient();
    const cursors = memoryCursorStore();
    const yes = { role: "user", content: "yes" };
    await write(client, turns(2), cursors);
    await write(client, [...turns(2), yes], cursors);
    await write(client, [turn(0), { role: "user", content: "edited" }], cursors);
    await write(client, [turn(0), { role: "user", content: "edited" }, yes], cursors);
    const calls = retain.mock.calls.map((call) => call[5]);
    expect(calls.map((c) => c.updateMode)).toEqual([undefined, "append", undefined, "append"]);
    expect(calls[3].operationId).not.toBe(calls[1].operationId);
  });

  // An unconfirmed replace keeps its id for a retry of the SAME transcript (#6559), and only that:
  // when both earlier replaces landed with their replies lost, the return to A must not reuse A's
  // first id, or the server dedupes it and the document keeps B (#5845).
  it("does not reuse a failed replace's id once the transcript has changed (#5845, #6559)", async () => {
    const { retain, client } = stubClient();
    const cursors = memoryCursorStore();
    const branchA = turns(3);
    const branchB = [turn(0), turn(1), { role: "user", content: "sibling" }];
    retain.mockRejectedValueOnce(new Error("reply lost"));
    await expect(write(client, branchA, cursors)).rejects.toThrow("reply lost");
    retain.mockRejectedValueOnce(new Error("reply lost"));
    await expect(write(client, branchB, cursors)).rejects.toThrow("reply lost");
    await write(client, branchA, cursors);
    const ids = retain.mock.calls.map((call) => call[5].operationId);
    expect(ids).toHaveLength(3);
    expect(ids[2]).not.toBe(ids[0]);
  });

  // A LATER replace is based on a real position, not the empty first-save base: its retry of the
  // same transcript must still go out as the same operation (#6559).
  it("retries a lost later replace of the same transcript as the same operation (#6559)", async () => {
    const { retain, client } = stubClient();
    const cursors = memoryCursorStore();
    await write(client, turns(3), cursors);
    const rewritten = [turn(0), { role: "user", content: "edited" }, turn(2)];
    retain.mockRejectedValueOnce(new Error("reply lost"));
    await expect(write(client, rewritten, cursors)).rejects.toThrow("reply lost");
    await write(client, rewritten, cursors);
    const calls = retain.mock.calls;
    expect(calls.map((call) => call[5].updateMode)).toEqual([undefined, undefined, undefined]);
    expect(calls[2][5].operationId).toBe(calls[1][5].operationId);
    expect(calls[1][5].operationId).not.toBe(calls[0][5].operationId);
  });
  /** Clients per bank recording what each one was sent: the mode and the turns it carried. */
  const bankClients = () => {
    const sent: { bank: string; mode: string; contents: string[] }[] = [];
    const mk = (bank: string) =>
      ({
        bank,
        supportsAppendRetain: async () => true,
        retain: vi.fn(async (content: string, ...rest: unknown[]) => {
          sent.push({
            bank,
            mode: (rest[4] as { updateMode?: string }).updateMode ?? "replace",
            contents: content
              .split("\n")
              .map((line) => (JSON.parse(line) as TransportTurn).content)
              .filter((c) => c.startsWith("turn")),
          });
        }),
      }) as unknown as HindsightClient;
    return { sent, mk };
  };

  it("starts the new bank's document at the move, not at the session's first turn (#5812)", async () => {
    const { sent, mk } = bankClients();
    const cursors = memoryCursorStore();

    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});

    await write(mk("repo-a"), turns(5), cursors);
    await write(mk("repo-b"), turns(8), cursors); // user cd'd into another repo mid-session
    await write(mk("repo-b"), turns(9), cursors);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][2]).toMatchObject({ from: "repo-a", to: "repo-b", atTurn: 5 });
    warn.mockRestore();
    expect(sent).toEqual([
      {
        bank: "repo-a",
        mode: "replace",
        contents: ["turn 0", "turn 1", "turn 2", "turn 3", "turn 4"],
      },
      // A fresh document in repo-b, holding only what happened since the move.
      { bank: "repo-b", mode: "replace", contents: ["turn 5", "turn 6", "turn 7"] },
      { bank: "repo-b", mode: "append", contents: ["turn 8"] },
    ]);
  });

  it("appends onto the old bank's document when the session comes back, and replaces from its own stretches only", async () => {
    const { sent, mk } = bankClients();
    const cursors = memoryCursorStore();

    await write(mk("repo-a"), turns(2), cursors);
    await write(mk("repo-b"), turns(4), cursors);
    await write(mk("repo-a"), turns(6), cursors); // back: repo-a already holds turns 0-1
    expect(sent.at(-1)).toEqual({ bank: "repo-a", mode: "append", contents: ["turn 4", "turn 5"] });

    // A replace (here: the previous write was never confirmed) rebuilds repo-a from ITS stretches.
    cursors.write("s1", { ...cursors.read("s1")!, dirty: true });
    await write(mk("repo-a"), turns(7), cursors);
    expect(sent.at(-1)).toEqual({
      bank: "repo-a",
      mode: "replace",
      contents: ["turn 0", "turn 1", "turn 4", "turn 5", "turn 6"],
    });
  });

  it("never replays the old bank's buffered appends into the new bank", async () => {
    const { sent, mk } = bankClients();
    const cursors = memoryCursorStore();
    await write(mk("repo-a"), turns(2), cursors);
    const pending = { content: JSON.stringify(turn(1)), operationId: "op-a", at: Date.now() };
    cursors.write("s1", { ...cursors.read("s1")!, pending: [pending] });

    await write(mk("repo-b"), turns(3), cursors);
    expect(sent.at(-1)).toEqual({ bank: "repo-b", mode: "replace", contents: ["turn 2"] });
    expect(cursors.read("s1")?.pending).toBeUndefined();
  });
});
