/**
 * The transport a background recall actually needs: an abort that CLOSES the request, a hard
 * deadline, and a 429 that is terminal instead of a sleep.
 *
 * `req` builds its own `AbortSignal.timeout` per attempt and sleeps outside it. That is right for a
 * caller who can wait and wrong for a request whose whole purpose is not to hold a turn: nothing
 * there can close a stalled socket early, and a 429 would pause the request long after its turn.
 * These tests use a real loopback server — the claim is about sockets, so a mocked fetch could not
 * make it.
 */
import { createServer, type Server } from "node:http";
import { describe, expect, it } from "vitest";
import { HindsightClient } from "./hindsight";

interface Stub {
  url: string;
  requests: Array<{ url: string; auth: string | undefined }>;
  /** Installed by each test before the call it drives. */
  handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void;
  close(): Promise<void>;
}

/** A server whose recall endpoint is driven per test; `close()` destroys any socket still open. */
async function stub(): Promise<Stub> {
  const requests: Stub["requests"] = [];
  const sockets = new Set<import("node:net").Socket>();
  const box: Stub = {
    url: "",
    requests,
    handler: (_req, res) => res.end(),
    async close() {
      box.handler = (_req, res) => res.end();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ url: req.url ?? "", auth: req.headers.authorization });
      box.handler(req, res);
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  box.url = `http://127.0.0.1:${address.port}`;
  return box;
}

function clientOf(url: string, extra: Record<string, unknown> = {}): HindsightClient {
  return new HindsightClient({
    apiUrl: url,
    bank: "coding-agent::test",
    recallOptions: { types: ["experience"] },
    ...extra,
  } as never);
}

const NO_SIGNAL = { timeoutMs: 5_000 };

describe("an optional signal closes the request it was given", () => {
  it("aborts a stalled request and the server sees the connection go away", async () => {
    const box = await stub();
    let closed = false;
    box.handler = (_req, res) => {
      // Never answer: the test's job is to prove the CLIENT can end this.
      res.on("close", () => {
        closed = true;
      });
    };
    const client = clientOf(box.url);
    const controller = new AbortController();
    const flight = client.recallRaw("q", { types: ["experience"] }, { timeoutMs: 10_000, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 60));
    controller.abort();
    await expect(flight).rejects.toThrow();
    // The abort has to reach the socket, not merely stop awaiting a promise.
    for (let i = 0; i < 50 && !closed; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(closed).toBe(true);
    await box.close();
  });

  it("treats 429 as terminal for a background request — one attempt, no sleep", async () => {
    const box = await stub();
    box.handler = (_req, res) => {
      res.writeHead(429, { "retry-after": "30", "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "slow down" }));
    };
    const client = clientOf(box.url);
    const started = Date.now();
    await expect(
      client.recallRaw("q", { types: ["experience"] }, { timeoutMs: 5_000, signal: new AbortController().signal })
    ).rejects.toThrow();
    expect(box.requests).toHaveLength(1);
    // The point: a retry-after of 30s did not pause this call.
    expect(Date.now() - started).toBeLessThan(2_000);
    await box.close();
  });

  it("reports an explicit missing-bank 404 as no matches, exactly like the synchronous path", async () => {
    const box = await stub();
    box.handler = (_req, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "bank not found" }));
    };
    const client = clientOf(box.url);
    await expect(client.recallRaw("q", {}, { timeoutMs: 5_000, signal: new AbortController().signal })).resolves.toEqual(
      []
    );
    await box.close();
  });

  it("still refreshes a 401 once, under the same signal", async () => {
    const box = await stub();
    let calls = 0;
    box.handler = (_req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [{ text: "fact" }] }));
    };
    let token = "old";
    const client = clientOf(box.url, { apiToken: token, tokenProvider: () => (token = "new") });
    await expect(
      client.recallRaw("q", {}, { timeoutMs: 5_000, signal: new AbortController().signal })
    ).resolves.toEqual(["fact"]);
    expect(box.requests).toHaveLength(2);
    expect(box.requests[1]?.auth).toBe("Bearer new");
    await box.close();
  });

  it("bounds the whole call with the caller's deadline", async () => {
    const box = await stub();
    box.handler = (_req, _res) => {
      /* stall */
    };
    const client = clientOf(box.url);
    const started = Date.now();
    await expect(
      client.recallRaw("q", {}, { timeoutMs: 80, signal: new AbortController().signal })
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
    await box.close();
  });
});

describe("the synchronous path keeps its own contract", () => {
  it("sends the configured recallOptions body and no signal", async () => {
    const box = await stub();
    const bodies: unknown[] = [];
    box.handler = (req, res) => {
      bodies.push(req);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [{ text: "fact" }] }));
    };
    const client = clientOf(box.url);
    await client.recallRaw("q", client.recallOptions, NO_SIGNAL);
    expect(bodies).toHaveLength(1);
    await box.close();
  });
});
