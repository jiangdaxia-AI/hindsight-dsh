/**
 * REGRESSION (a server echoing the credential) — the client's own token never reaches an error.
 *
 * THE CONTRACT. `hindsight.ts` documents `apiToken` as "the credential in use, for diagnostics.
 * Never log or report the VALUE — booleans only", and its 401 hint is deliberately boolean-only;
 * `inspect.ts` states "Tokens are never printed". `req()` built its Error from the response body
 * verbatim, so a gateway/proxy that echoes the request's `Authorization` header put the live bearer
 * token into every sink that keeps plugin/tool output: plugin.log, diag.jsonl and model-facing
 * tool errors.
 *
 * The client is the only component that knows the value, so it is the only one that can remove it.
 * A real 127.0.0.1 server echoes the request's own header; the error is observed through the real
 * `retain()` caller. Dummy token, localhost only.
 */
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";

const TOKEN = "tok-tr02-5e1f";
let server: Server | undefined;
let base = "";

/** Answer every request with `status` and a body built from the request's Authorization header. */
function serve(status: number, body: (authorization: string) => string): Promise<void> {
  server = createServer((req, res) => {
    res.writeHead(status, { "content-type": "text/plain" });
    res.end(body(req.headers.authorization ?? "(none)"));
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
async function thrownBy(client: HindsightClient): Promise<string> {
  try {
    await client.retain("content", "context", "doc-1", ["source:chat"], "combined");
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected retain() to reject");
}
afterEach(stop);

describe("a 4xx body that echoes the request's Authorization header", () => {
  it("does not put the configured token into the thrown error", async () => {
    await serve(400, (authorization) => `gateway rejected Authorization: ${authorization}`);
    const message = await thrownBy(new HindsightClient({ apiUrl: base, apiToken: TOKEN, bank: "b" }));
    expect(message).toContain("400");
    expect(message).not.toContain(TOKEN);
  });

  // CONTROL: the diagnostic value of the error survives — status and the server's own words.
  it("keeps the status and the non-secret detail of the body", async () => {
    await serve(400, () => "gateway rate limited this key: retry in 30s");
    const message = await thrownBy(new HindsightClient({ apiUrl: base, apiToken: TOKEN, bank: "b" }));
    expect(message).toContain("400");
    expect(message).toContain("gateway rate limited this key: retry in 30s");
  });

  // CONTROL: the 401 hint reports booleans and never the value.
  it("keeps the 401 hint boolean-only", async () => {
    await serve(401, () => "unauthorized");
    const message = await thrownBy(new HindsightClient({ apiUrl: base, apiToken: TOKEN, bank: "b" }));
    expect(message).toContain("the configured apiToken was rejected");
    expect(message).not.toContain(TOKEN);
  });

  // CONTROL: a client with no token has nothing to redact and still reports the body.
  it("keeps a tokenless client's error unchanged", async () => {
    await serve(400, () => "no credential supplied");
    const message = await thrownBy(new HindsightClient({ apiUrl: base, bank: "b" }));
    expect(message).toContain("no credential supplied");
  });
});
