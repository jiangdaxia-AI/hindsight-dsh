/**
 * REGRESSION (DSH-TM-06) — one /health URL, one meaning of "healthy".
 *
 * THE CONTRACT. The report's reader (`inspect.createInspectApi.health`) requires the documented
 * body `{"status":"healthy"}`; doctor prints "daemon NOT answering" otherwise. The daemon/setup
 * gate (`isServerHealthy`) returned `res.ok`, so a 200 whose body said `starting`/`degraded` — or
 * any unrelated service answering `/health` — counted as a healthy Hindsight daemon: setup reported
 * "started/ok" (and `ensureDaemon` adopted the port) while `/hindsight doctor` simultaneously said
 * the daemon was not answering, and the session then ran memoryless.
 *
 * A real local server is the seam: the two surfaces must answer the same question the same way.
 */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isServerHealthy } from "../vendor/coding-agents/src/core/daemon";
import { createInspectApi, type InspectTransport } from "./inspect";

let url = "";
let status = 200;
let body = "{}";
const server: Server = createServer((_req, res) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body);
});
const report = () =>
  createInspectApi({
    apiUrl: url,
    req: (async (_method: string, u: string) => fetch(u)) as InspectTransport["req"],
  }).health();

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

describe("DSH-TM-06 the daemon gate and the report agree on what healthy means", () => {
  it("does not call a 200 that says 'starting' a healthy daemon", async () => {
    body = JSON.stringify({ status: "starting" });
    await expect(report()).resolves.toBe(false);
    await expect(isServerHealthy(url)).resolves.toBe(false);
  });

  it("does not call an unrelated 200 answer healthy", async () => {
    body = JSON.stringify({ ok: true, service: "something-else" });
    await expect(isServerHealthy(url)).resolves.toBe(false);
    body = "not json";
    await expect(isServerHealthy(url)).resolves.toBe(false);
    status = 503;
    body = JSON.stringify({ status: "degraded" });
    await expect(isServerHealthy(url)).resolves.toBe(false);
  });

  it("control: the documented body is healthy on both surfaces", async () => {
    body = JSON.stringify({ status: "healthy" });
    await expect(isServerHealthy(url)).resolves.toBe(true);
    await expect(report()).resolves.toBe(true);
  });
});
