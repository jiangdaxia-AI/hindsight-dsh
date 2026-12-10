/**
 * REGRESSION (the library card's endpoint) — only the URL origin reaches the browser.
 *
 * THE CONTRACT. DESIGN.md: "Endpoint display is limited to the URL origin." `config-view.ts` says the
 * same for the effective card ("URL credentials can appear in userinfo, path, query or fragment.
 * Expose only the origin."), and `inspect.ts`'s own `endpointLabel` returns the origin. This module
 * adds a rule of its own: "Tokens never leave this half: only ids, counts and timestamps are
 * serialized."
 *
 * THE BUG. Both library payloads (`payloadOf`, and `removedWithoutListing` on a delete whose repaint
 * failed) sent `transport.apiUrl` verbatim, so a gateway URL such as
 * `https://user:pw@gw.example:8443/gateway/v1?api_key=…` reached the page and every screenshot of it.
 *
 * Both call sites are exercised with real `Request` objects; the control pins that an ordinary
 * endpoint is displayed unchanged.
 */
import { describe, expect, it } from "vitest";
import { handleLibraryRequest, type BankAdminDeps, type BankTransport } from "./bank-admin";

const CREDENTIALED = "https://user:pw@gw.example:8443/gateway/v1?api_key=SEKRIT#frag";
const ORIGIN = "https://gw.example:8443";

function deps(apiUrl: string, req: BankTransport["req"]): BankAdminDeps {
  return {
    transport: () => ({ apiUrl, req }),
    serverMode: () => "self-hosted",
    disabled: () => false,
    currentBank: () => "b",
    allowedBanks: () => ["b"],
  };
}
const listing = async () =>
  new Response(JSON.stringify({ banks: [{ bank_id: "b" }], total: 1 }), { status: 200 });

function getRequest(apiUrl: string, req: BankTransport["req"]): Promise<Response> {
  return handleLibraryRequest(new Request("http://localhost/api/hindsight/libraries"), deps(apiUrl, req));
}

describe("the endpoint the libraries card displays", () => {
  it("is the URL origin on the listing", async () => {
    const body = (await (await getRequest(CREDENTIALED, listing)).json()) as { endpoint: string };
    expect(body.endpoint).toBe(ORIGIN);
  });

  it("is the URL origin on a delete whose repaint failed", async () => {
    let gets = 0;
    const req: BankTransport["req"] = (method) => {
      if (method === "GET") {
        gets += 1;
        // First GET: the pre-delete listing that names the bank. Second GET: the repaint, which fails.
        return gets === 1 ? Promise.resolve(listing()) : Promise.reject(new Error("repaint failed"));
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    };
    const answer = await handleLibraryRequest(
      new Request("http://localhost/api/hindsight/libraries", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "delete", bankId: "b", confirmBankId: "b" }),
      }),
      deps(CREDENTIALED, req),
    );
    const body = (await answer.json()) as { endpoint: string; ok: boolean; deleted: string };
    expect(body.ok).toBe(true);
    expect(body.deleted).toBe("b");
    expect(body.endpoint).toBe(ORIGIN);
  });

  // CONTROL: an ordinary endpoint is displayed unchanged (the origin is the whole URL here).
  it("keeps a plain endpoint unchanged", async () => {
    const body = (await (await getRequest("http://127.0.0.1:8888", listing)).json()) as { endpoint: string };
    expect(body.endpoint).toBe("http://127.0.0.1:8888");
  });
});
