/**
 * REGRESSION (the operations read failed) — unknown extractions are not "no extractions".
 *
 * THE CONTRACT. status.ts: "`synced` … requires gitlog seeded, pages created, and no extraction
 * operation still active", and `activeOps: number | null; // extraction ops still running; null if
 * the server can't report`. The one documented exception is a server without the page surface — not
 * a server that failed to answer about operations. `hindsight_sync_status` is model-facing: `synced`
 * is the completion marker for the required memory.
 *
 * THE BUG. `synced` was computed with `(activeOps ?? 0) === 0`, so a rejected `/operations` read
 * (null = "could not ask") was treated as "none running": with gitlog and a page present the tool
 * certified a drain it never observed, while extractions could still be in flight.
 *
 * A real client against a real 127.0.0.1 server whose /operations route fails.
 */
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { syncStatus } from "../vendor/coding-agents/src/core/status";

const BANK = "coding-agent::sync-unknown";
let server: Server | undefined;
let base = "";

function serve(operations: { status: number; body: unknown }): Promise<void> {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    const hit = url.includes("/operations")
      ? operations
      : url.includes("tags=source%3Agit")
        ? { status: 200, body: { items: [{ id: "gitlog:repo" }], total: 1 } }
        : url.includes("/knowledge-base/tree") || url.includes("/pages/tree")
          ? { status: 200, body: { roots: [{ id: "kp-1", kind: "page", name: "Decisions" }] } }
          : { status: 200, body: { items: [], total: 0 } };
    res.writeHead(hit.status, { "content-type": "application/json" });
    res.end(JSON.stringify(hit.body));
  });
  return new Promise((resolve) => {
    server!.listen(0, "127.0.0.1", () => {
      const address = server!.address();
      base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
      resolve();
    });
  });
}
function stop(): Promise<void> {
  return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
}
afterEach(stop);

describe("sync completion when the operations check failed", () => {
  it("is not claimed while the extractions are unknown", async () => {
    await serve({ status: 500, body: { error: "operations route down" } });
    const status = await syncStatus(new HindsightClient({ apiUrl: base, bank: BANK }), BANK);
    expect(status.activeOps).toBeNull();
    // Only the ops answer is missing: gitlog and a page are both there.
    expect(status.gitlogPresent).toBe(true);
    expect(status.pagesCount).toBeGreaterThan(0);
    expect(status.synced).toBe(false);
  });

  // CONTROL: an answered zero operations with gitlog and a page IS synced.
  it("is claimed when the server reports no active extraction", async () => {
    await serve({ status: 200, body: { operations: [{ status: "completed" }] } });
    const status = await syncStatus(new HindsightClient({ apiUrl: base, bank: BANK }), BANK);
    expect(status.activeOps).toBe(0);
    expect(status.synced).toBe(true);
  });

  // CONTROL: an answered one active operation is not synced either.
  it("is not claimed while an extraction runs", async () => {
    await serve({ status: 200, body: { operations: [{ status: "running" }] } });
    const status = await syncStatus(new HindsightClient({ apiUrl: base, bank: BANK }), BANK);
    expect(status.activeOps).toBe(1);
    expect(status.synced).toBe(false);
  });
});
