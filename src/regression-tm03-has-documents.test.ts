/**
 * REGRESSION (DSH-TM-03) — "the bank is empty" must not be invented from an answer it could not read.
 *
 * THE CONTRACT. `HindsightClient.hasDocuments()`'s own doc: a bank that does not exist yet (404)
 * holds none; "any other failure throws, so a caller can tell 'empty' from 'unknown'". A 200 whose
 * body is not the listing (an older/renamed server, a proxy page, a truncated chunk) carries neither
 * `total` nor `items`, and `(j.total ?? j.items?.length ?? 0) > 0` turned that into a definitive
 * "empty". `session-start.ts` consumes it as `bankEmpty` to defer the first prompt's synthesis, so a
 * shape-changed answer silently gave the first turn no memory.
 *
 * A real local socket drives the client, so the request path, status handling and JSON parse are the
 * production ones.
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
const client = (): HindsightClient => new HindsightClient({ apiUrl: url, bank: "coding-agent::tm03" });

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

describe("DSH-TM-03 hasDocuments distinguishes empty from unknown", () => {
  it("rejects a 200 it cannot read instead of answering 'the bank is empty'", async () => {
    body = JSON.stringify({ error: "temporarily unreadable", documents: [] });
    await expect(client().hasDocuments()).rejects.toThrow();
  });

  it("does not turn a body with no listing field into empty either", async () => {
    body = JSON.stringify({ detail: "a proxy page, not the listing" });
    await expect(client().hasDocuments()).rejects.toThrow();
  });

  it("control: a real listing and a 404 are both usable answers", async () => {
    body = JSON.stringify({ items: [{ id: "d1" }], total: 1 });
    await expect(client().hasDocuments()).resolves.toBe(true);
    body = JSON.stringify({ items: [], total: 0 });
    await expect(client().hasDocuments()).resolves.toBe(false);
    status = 404;
    body = JSON.stringify({ error: "no such bank" });
    await expect(client().hasDocuments()).resolves.toBe(false);
  });
});
