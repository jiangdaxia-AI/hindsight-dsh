/**
 * REGRESSION (DSH-TM-04) — an unreadable operations page must not certify a drained queue.
 *
 * THE CONTRACT. `SyncStatus.activeOps` is "extraction ops still running; null if the server can't
 * report", and `synced` is only true for an ANSWERED zero. `HindsightClient.activeOperations`
 * returned a definitive 0 for any 200 whose body was not a listing (`ops = j.operations ?? j.items
 * ?? []`, inside `catch { return 0 }`), so `hindsight_sync_status` and `/hindsight` reported
 * ingestion complete while extractions could still be running — the same false "synced" the
 * deployed consumer fix was written to prevent, reached through the producer instead.
 *
 * A real local socket drives the client so status handling and JSON parsing are the production
 * ones.
 */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";

let url = "";
let status = 200;
let body = "{}";
const server: Server = createServer((_req, res) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body);
});
const client = (): HindsightClient => new HindsightClient({ apiUrl: url, bank: "coding-agent::tm04" });

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  status = 200;
  body = "{}";
});

describe("DSH-TM-04 activeOperations does not invent a drained queue", () => {
  it("answers unknown, not zero, for a 200 with no operation list", async () => {
    body = JSON.stringify({ operations_summary: "busy but unlisted" });
    await expect(client().activeOperations()).resolves.toBeNull();
    body = JSON.stringify({ answer: "nope" });
    await expect(client().activeOperations()).resolves.toBeNull();
    body = "not json at all";
    await expect(client().activeOperations()).resolves.toBeNull();
  });

  it("control: an answered list still counts only non-terminal operations", async () => {
    body = JSON.stringify({ operations: [{ status: "completed" }, { status: "running" }] });
    await expect(client().activeOperations()).resolves.toBe(1);
    body = JSON.stringify({ items: [{ status: "queued" }, { status: "failed" }] });
    await expect(client().activeOperations()).resolves.toBe(1);
    body = JSON.stringify({ operations: [], total: 0 });
    await expect(client().activeOperations()).resolves.toBe(0);
  });
});
