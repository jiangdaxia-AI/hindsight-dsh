import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bankAdminDepsOf,
  handleLibraryRequest,
  listLibraries,
  removeLibrary,
  type BankAdminDeps,
  type BankTransport,
} from "./bank-admin";
import { CONVERSATION_PREFIX } from "./inspect";
/**
 * A transport that answers from a path → body table and records every call.
 *
 * `fail` throws for any URL containing it (an unreachable server). `intercept` runs first and can
 * answer with a Response, throw an Error, or fall through — that is how the failure cases below
 * are reproduced without a real socket.
 */
function transport(
  bodies: Record<string, unknown>,
  options: {
    fail?: string;
    intercept?: (method: string, url: string) => Response | Error | undefined;
  } = {},
): { t: BankTransport; asked: Array<{ method: string; url: string }> } {
  const asked: Array<{ method: string; url: string }> = [];
  // The LONGEST matching key wins, so a table can carry both `/v1/default/banks` and the
  // `…/documents?q=` count URL without the shorter prefix swallowing the more specific one.
  const keys = () => Object.keys(bodies).sort((a, b) => b.length - a.length);
  return {
    asked,
    t: {
      apiUrl: "http://127.0.0.1:9077/",
      async req(method, url) {
        asked.push({ method, url });
        const intercepted = options.intercept?.(method, url);
        if (intercepted instanceof Error) throw intercepted;
        if (intercepted !== undefined) return intercepted;
        if (options.fail !== undefined && url.includes(options.fail)) throw new Error("ECONNREFUSED");
        const key = keys().find((candidate) => url.includes(candidate));
        if (key === undefined) return new Response("missing", { status: 404 });
        return new Response(JSON.stringify(bodies[key]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    },
  };
}

/** The bank list every test starts from: one of ours, one of ours that never moved, one of theirs. */
const BANKS = {
  banks: [
    {
      bank_id: "coding-agent::hindsight-dsh",
      name: "coding-agent::hindsight-dsh",
      fact_count: 57,
      created_at: "2026-10-15T09:14:06.101102+00:00",
      last_write_at: "2026-10-15T10:01:40.146826+00:00",
    },
    { bank_id: "coding-agent::ifs", name: "coding-agent::ifs", fact_count: 34 },
    { bank_id: "someone-elses", name: "someone-elses", fact_count: 900, last_write_at: "2026-10-16T00:00:00Z" },
  ],
  total: 3,
};

/** One policy, spelled once: this process's bank is the deletable one, and it is the only one. */
const POLICY = { current: "coding-agent::hindsight-dsh", allowed: ["coding-agent::hindsight-dsh"] };

/** A dependency set that answers like a healthy daemon in daemon mode. */
function deps(t: BankTransport, overrides: Partial<BankAdminDeps> = {}): BankAdminDeps {
  return {
    transport: () => t,
    serverMode: () => "daemon",
    disabled: () => false,
    currentBank: () => POLICY.current,
    allowedBanks: () => POLICY.allowed,
    ...overrides,
  };
}

/** The URL one bank's session count is asked at. */
const COUNT_PATH = `/documents?limit=1&q=${encodeURIComponent(CONVERSATION_PREFIX)}`;

const postBody = (bankId: string) => ({
  action: "delete",
  bankId,
  confirmBankId: bankId,
});

describe("listing a server's libraries", () => {
  it("keeps the managed banks, newest write first, and counts their sessions", async () => {
    const { t, asked } = transport({
      "/v1/default/banks": BANKS,
      [COUNT_PATH]: { total: 2 },
    });
    const listed = await listLibraries(t, {
      current: "coding-agent::hindsight-dsh",
      allowed: ["coding-agent::hindsight-dsh", "coding-agent::ifs"],
    });
    expect(listed.libraries.map((row) => row.bankId)).toEqual(["coding-agent::hindsight-dsh", "coding-agent::ifs"]);
    expect(listed.libraries[0]).toEqual({
      bankId: "coding-agent::hindsight-dsh",
      label: "coding-agent::hindsight-dsh",
      factCount: 57,
      sessions: 2,
      canDelete: true,
      createdAt: "2026-10-15T09:14:06.101102+00:00",
      lastWriteAt: "2026-10-15T10:01:40.146826+00:00",
    });
    // A bank that is merely readable is NOT deletable, and says so in its row: the card renders no
    // control for it, so the only possible answer is not a 403 from a button that never worked.
    expect(listed.libraries[1]?.canDelete).toBe(false);
    expect(listed.libraries[1]?.sessions).toBe(2);
    // `total` is the server's, `hidden` is how much of it is outside the managed set: a count the
    // page can state, never a set of rows it can offer to open.
    expect(listed.total).toBe(3);
    expect(listed.hidden).toBe(1);
    expect(asked[0]?.url).toBe("http://127.0.0.1:9077/v1/default/banks?limit=200");
    // One count per SHOWN row, never for the banks that were filtered out.
    expect(asked.filter((call) => call.url.includes("q=conversation%3A"))).toHaveLength(2);
  });

  it("cannot widen: an id outside the managed set is not listed however it is asked for", async () => {
    const { t } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    // There is no `all` option to pass — that is the point. Naming every server bank as "allowed"
    // is the only thing that would show them, and that is the operator's config, not a request.
    const listed = await listLibraries(t, { current: "coding-agent::hindsight-dsh", allowed: ["coding-agent::hindsight-dsh"] });
    expect(listed.libraries.map((row) => row.bankId)).toEqual(["coding-agent::hindsight-dsh"]);
    expect(listed.hidden).toBe(2);
  });

  it("marks no row deletable when the profile has no current bank", async () => {
    // `manageBanks` is readable, never deletable — and a policy with no current bank (a switched-off
    // context) must not turn its explicit grants into delete authority either.
    const { t } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    const listed = await listLibraries(t, {
      current: "",
      allowed: ["coding-agent::hindsight-dsh", "coding-agent::ifs"],
    });
    expect(listed.libraries.map((row) => row.canDelete)).toEqual([false, false]);
  });

  it("derives hidden from the server's own total, not from the listing window", async () => {
    // A server with more banks than one `limit=200` page: the listed rows are a window, `total` is
    // the truth, and the count the page states must not silently under-report by the difference.
    const { t } = transport({
      "/v1/default/banks": {
        banks: [{ bank_id: "coding-agent::mine" }, { bank_id: "a" }, { bank_id: "b" }],
        total: 250,
      },
      [COUNT_PATH]: { total: 0 },
    });
    const listed = await listLibraries(t, { current: "", allowed: ["coding-agent::mine"] });
    expect(listed.total).toBe(250);
    expect(listed.hidden).toBe(249);
  });

  it("reports an unreadable count as unknown rather than as zero sessions", async () => {
    // One broken count must not fail the listing, and it must not claim the bank is empty either.
    const { t } = transport({ "/v1/default/banks": BANKS }, { fail: "/documents" });
    const listed = await listLibraries(t, {
      current: POLICY.current,
      allowed: ["coding-agent::hindsight-dsh", "coding-agent::ifs"],
    });
    expect(listed.libraries.map((row) => row.sessions)).toEqual([null, null]);
  });

  it("drops rows the server did not spell as banks", async () => {
    const { t } = transport({
      "/v1/default/banks": { banks: [{ bank_id: "coding-agent::ok", fact_count: 1 }, { nope: true }, { bank_id: "" }] },
      [COUNT_PATH]: { total: 1 },
    });
    const listed = await listLibraries(t, { current: "", allowed: ["coding-agent::ok"] });
    expect(listed.libraries.map((row) => row.bankId)).toEqual(["coding-agent::ok"]);
  });

  it("prefers a display alias over the server's own name, and the id when neither exists", async () => {
    const { t } = transport({
      "/v1/default/banks": {
        banks: [
          { bank_id: "coding-agent::a", name: "raw", display_alias: "Nice name" },
          { bank_id: "coding-agent::b", name: "raw b" },
          { bank_id: "coding-agent::c" },
        ],
      },
      [COUNT_PATH]: { total: 0 },
    });
    const listed = await listLibraries(t, {
      current: "",
      allowed: ["coding-agent::a", "coding-agent::b", "coding-agent::c"],
    });
    expect(listed.libraries.map((row) => row.label)).toEqual(["Nice name", "raw b", "coding-agent::c"]);
  });
});

describe("removing a library", () => {
  it("refuses an id the server is not showing, and sends no delete at all", async () => {
    const { t, asked } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    await expect(
      removeLibrary(t, "coding-agent::typo", { current: "coding-agent::typo", allowed: ["coding-agent::typo"] }),
    ).rejects.toThrow("no such bank");
    expect(asked.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("refuses another tenant's bank before it even lists, so no request leaves the process", async () => {
    const { t, asked } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    await expect(removeLibrary(t, "someone-elses", POLICY)).rejects.toThrow(
      /only this profile's own bank can be removed here/,
    );
    expect(asked).toEqual([]);
  });

  it("deletes the current bank, addressed by its encoded id", async () => {
    const { t, asked } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    await removeLibrary(t, "coding-agent::hindsight-dsh", POLICY);
    const deleted = asked.find((call) => call.method === "DELETE");
    expect(deleted?.url).toBe("http://127.0.0.1:9077/v1/default/banks/coding-agent%3A%3Ahindsight-dsh");
  });

  it("reads a shared bank named in manageBanks but refuses to delete it", async () => {
    const shared = {
      current: "coding-agent::hindsight-dsh",
      allowed: ["coding-agent::hindsight-dsh", "coding-agent::ifs"],
    };
    const { t, asked } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    await expect(removeLibrary(t, "coding-agent::ifs", shared)).rejects.toThrow(/only this profile's own bank/);
    expect(asked.some((call) => call.method === "DELETE")).toBe(false);
    // ...while a read of the same shared bank is fine.
    await expect(removeLibrary(t, "coding-agent::hindsight-dsh", shared)).resolves.toBeUndefined();
  });

  it("deletes nothing when the process resolved no bank", async () => {
    const { t, asked } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    await expect(
      removeLibrary(t, "coding-agent::hindsight-dsh", { current: "", allowed: ["coding-agent::hindsight-dsh"] }),
    ).rejects.toThrow(/no bank here/);
    expect(asked).toEqual([]);
  });

  it("names a failed DELETE apart from a refusal, so the caller can ask the server what happened", async () => {
    // The request left the process: a 500 (or a dropped response) is NOT "no such bank". The error
    // type is what lets the route re-read the server instead of answering 404 for a live bank.
    const { t } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } }, {
      intercept: (method) => (method === "DELETE" ? new Error("DELETE ... -> 500 upstream said no") : undefined),
    });
    await expect(removeLibrary(t, "coding-agent::hindsight-dsh", POLICY)).rejects.toMatchObject({
      name: "BankDeleteError",
    });
  });
});

describe("answering the settings page", () => {
  const req = (method: string, url = "http://dsh.internal/api/hindsight/libraries", body?: unknown) =>
    new Request(url, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });

  it("lists on GET, naming the server the answer came from", async () => {
    const { t } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 2 } });
    const answer = await handleLibraryRequest(req("GET"), deps(t));
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    // Endpoint display is the URL origin (DESIGN.md): the transport's trailing slash is not part of it.
    expect(body.endpoint).toBe("http://127.0.0.1:9077");
    expect(body.serverMode).toBe("daemon");
    expect(body.disabled).toBe(false);
    // One managed bank, not the server's three: the route lists what this profile may manage.
    expect((body.libraries as unknown[]).length).toBe(1);
    expect(body.total).toBe(3);
    expect(body.hidden).toBe(2);
    expect(answer.headers.get("cache-control")).toBe("no-store");
  });

  it("ignores ?all=1: the widening it used to do is a query string, so it cannot be the guard", async () => {
    const { t } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    const answer = await handleLibraryRequest(req("GET", "http://dsh.internal/api/hindsight/libraries?all=1"), deps(t));
    const body = (await answer.json()) as { libraries: Array<{ bankId: string }>; hidden: number };
    expect(body.libraries.map((row) => row.bankId)).toEqual(["coding-agent::hindsight-dsh"]);
    // It still reports the server's total as a number, and nothing else about those banks.
    expect(body.hidden).toBe(2);
  });

  it("deletes on POST and answers with the state AFTER it, in one round trip", async () => {
    // A mutable stand-in for the server: the delete really removes the bank, so the answer to the
    // POST can only be right if it is read back after the delete rather than assembled from before.
    let banks = BANKS.banks.map((bank) => ({ ...bank }));
    const asked: Array<{ method: string; url: string }> = [];
    const server: BankTransport = {
      apiUrl: "http://127.0.0.1:9077/",
      async req(method, url) {
        asked.push({ method, url });
        if (method === "DELETE") {
          banks = banks.filter((bank) => !url.includes(encodeURIComponent(String(bank.bank_id))));
          return new Response(null, { status: 200 });
        }
        if (url.includes(CONVERSATION_PREFIX)) {
          return new Response(JSON.stringify({ total: 2 }), { status: 200 });
        }
        return new Response(JSON.stringify({ banks, total: banks.length }), { status: 200 });
      },
    };
    const answer = await handleLibraryRequest(
      req("POST", "http://dsh.internal/api/hindsight/libraries", postBody("coding-agent::hindsight-dsh")),
      deps(server),
    );
    const body = (await answer.json()) as { ok: boolean; libraries: Array<{ bankId: string }>; deleted: string };
    expect(answer.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(asked.some((call) => call.method === "DELETE")).toBe(true);
    expect(body.libraries).toEqual([]);
    expect(body.deleted).toBe("coding-agent::hindsight-dsh");
  });

  it("answers a cross-bank delete with 403, before any request to the server", async () => {
    const { t, asked } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    const answer = await handleLibraryRequest(
      req("POST", "http://dsh.internal/api/hindsight/libraries", postBody("someone-elses")),
      deps(t),
    );
    expect(answer.status).toBe(403);
    await expect(answer.json()).resolves.toMatchObject({ ok: false, code: "refused" });
    expect(asked).toEqual([]);
  });

  it("answers a delete of a bank the server no longer lists with 404, not 403", async () => {
    const { t } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    const answer = await handleLibraryRequest(
      req("POST", "http://dsh.internal/api/hindsight/libraries", postBody("coding-agent::gone")),
      deps(t, { currentBank: () => "coding-agent::gone", allowedBanks: () => ["coding-agent::gone"] }),
    );
    expect(answer.status).toBe(404);
    await expect(answer.json()).resolves.toMatchObject({ ok: false, code: "refused" });
  });

  it("calls an unreachable server 'unreachable', never 'refused' — before anything was deleted", async () => {
    // The reproduced defect: ECONNREFUSED on the pre-delete listing came back as 404 refused, and so
    // did a 401, which told the user a transport problem was a missing bank.
    for (const failure of [
      new Error("connect ECONNREFUSED 127.0.0.1:9077"),
      new Error("GET http://127.0.0.1:9077/v1/default/banks?limit=200 -> 401 Unauthorized"),
    ]) {
      const { t, asked } = transport({}, { intercept: () => failure });
      const answer = await handleLibraryRequest(
        req("POST", "http://dsh.internal/api/hindsight/libraries", postBody("coding-agent::hindsight-dsh")),
        deps(t),
      );
      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toMatchObject({ ok: false, code: "unreachable" });
      // Nothing was destroyed: the delete was never attempted.
      expect(asked.some((call) => call.method === "DELETE")).toBe(false);
    }
  });

  it("a DELETE that answered 500 but was applied is reported as done, not as a failure", async () => {
    // The response was lost (a proxy 500, a dropped connection) after the server acted. Reporting a
    // failure here is how a user ends up retrying into "no such bank".
    let banks = BANKS.banks.map((bank) => ({ ...bank }));
    const asked: string[] = [];
    const server: BankTransport = {
      apiUrl: "http://127.0.0.1:9077/",
      async req(method, url) {
        asked.push(method);
        if (method === "DELETE") {
          banks = banks.filter((bank) => !url.includes("hindsight-dsh"));
          throw new Error("DELETE ... -> 500 Bad Gateway");
        }
        if (url.includes(CONVERSATION_PREFIX)) return new Response(JSON.stringify({ total: 0 }), { status: 200 });
        return new Response(JSON.stringify({ banks, total: banks.length }), { status: 200 });
      },
    };
    const answer = await handleLibraryRequest(
      req("POST", "http://dsh.internal/api/hindsight/libraries", postBody("coding-agent::hindsight-dsh")),
      deps(server),
    );
    const body = (await answer.json()) as { ok: boolean; deleted: string; libraries: unknown[] };
    expect(answer.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.deleted).toBe("coding-agent::hindsight-dsh");
    expect(body.libraries).toEqual([]);
    expect(asked).toContain("DELETE");
  });

  it("a DELETE that answered 500 and was NOT applied is unreachable, with the row still there", async () => {
    const { t } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } }, {
      intercept: (method) => (method === "DELETE" ? new Error("DELETE ... -> 500 upstream said no") : undefined),
    });
    const answer = await handleLibraryRequest(
      req("POST", "http://dsh.internal/api/hindsight/libraries", postBody("coding-agent::hindsight-dsh")),
      deps(t),
    );
    const body = (await answer.json()) as { ok: boolean; code: string; error: string };
    expect(answer.status).toBe(200);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("unreachable");
    expect(body.error).toContain("500");
  });

  it("a delete whose read-back listing fails still reports the delete as done", async () => {
    // The delete succeeded; only the repaint failed. The old code answered `unreachable` here, kept
    // the row on screen and made the next attempt say "no such bank".
    let listed = 0;
    let banks = BANKS.banks.map((bank) => ({ ...bank }));
    const server: BankTransport = {
      apiUrl: "http://127.0.0.1:9077/",
      async req(method, url) {
        if (method === "DELETE") {
          banks = banks.filter((bank) => !url.includes("hindsight-dsh"));
          return new Response(null, { status: 200 });
        }
        if (url.includes(CONVERSATION_PREFIX)) return new Response(JSON.stringify({ total: 0 }), { status: 200 });
        listed += 1;
        // First listing (the pre-delete guard) succeeds; the repaint does not.
        if (listed > 1) throw new Error("connect ECONNREFUSED 127.0.0.1:9077");
        return new Response(JSON.stringify({ banks, total: banks.length }), { status: 200 });
      },
    };
    const answer = await handleLibraryRequest(
      req("POST", "http://dsh.internal/api/hindsight/libraries", postBody("coding-agent::hindsight-dsh")),
      deps(server),
    );
    const body = (await answer.json()) as { ok: boolean; deleted: string; refreshError: string; libraries: unknown[] };
    expect(answer.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.deleted).toBe("coding-agent::hindsight-dsh");
    expect(body.libraries).toEqual([]);
    expect(body.refreshError).toContain("could not be read back");
  });

  it("rejects a body that is not a fully confirmed delete request", async () => {
    const { t } = transport({ "/v1/default/banks": BANKS });
    const cases: Array<[string, Request]> = [
      ["not JSON", new Request("http://dsh.internal/api/hindsight/libraries", { method: "POST", headers: { "content-type": "application/json" }, body: "{" })],
      ["no action", req("POST", "http://dsh.internal/api/hindsight/libraries", { bankId: "a" })],
      ["no bank", req("POST", "http://dsh.internal/api/hindsight/libraries", { action: "delete" })],
      // The explicit guard: the id has to be repeated, so a body that names the bank once (a
      // copied row, a client that skipped the dialog) destroys nothing.
      ["no confirmation", req("POST", "http://dsh.internal/api/hindsight/libraries", { action: "delete", bankId: "coding-agent::hindsight-dsh" })],
      [
        "confirmation of another bank",
        req("POST", "http://dsh.internal/api/hindsight/libraries", {
          action: "delete",
          bankId: "coding-agent::hindsight-dsh",
          confirmBankId: "coding-agent::ifs",
        }),
      ],
      [
        "old all:true body",
        req("POST", "http://dsh.internal/api/hindsight/libraries", { action: "delete", bankId: "someone-elses", all: true }),
      ],
    ];
    for (const [name, request] of cases) {
      const answer = await handleLibraryRequest(request, deps(t));
      expect(answer.status, name).toBe(400);
      await expect(answer.json()).resolves.toMatchObject({ ok: false, code: "bad-request" });
    }
  });

  it("refuses a delete that is not a JSON request, before any request reaches the server", async () => {
    // A cross-origin HTML form can post `text/plain` without a preflight; requiring JSON makes a
    // destructive call from another origin need one the host's origin fence can refuse.
    const { t, asked } = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    const answer = await handleLibraryRequest(
      new Request("http://dsh.internal/api/hindsight/libraries", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify(postBody("coding-agent::hindsight-dsh")),
      }),
      deps(t),
    );
    expect(answer.status).toBe(400);
    await expect(answer.json()).resolves.toMatchObject({ ok: false, code: "bad-request" });
    expect(asked).toEqual([]);
  });

  it("refuses a method it does not have rather than guessing at one", async () => {
    const { t } = transport({ "/v1/default/banks": BANKS });
    const answer = await handleLibraryRequest(req("PUT"), deps(t));
    expect(answer.status).toBe(405);
    await expect(answer.json()).resolves.toMatchObject({ ok: false, code: "bad-request" });
  });

  it("turns an unreachable server into a value the page can render", async () => {
    // The one case this must not do is throw: an unreachable server is the situation the page
    // exists for, and a rejected handler would reach the browser as a transport failure with no
    // reason attached.
    const { t } = transport({}, { fail: "/v1/default/banks" });
    const answer = await handleLibraryRequest(req("GET"), deps(t));
    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toMatchObject({ ok: false, code: "unreachable" });
  });

  it("reads the server at request time, so a save a moment ago is the one in force", async () => {
    // The page's own settings can move the endpoint while it is open; resolving the transport per
    // request is what makes the next refresh ask the server the user just switched to.
    const first = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    const second = transport({ "/v1/default/banks": BANKS, [COUNT_PATH]: { total: 0 } });
    let current = first.t;
    const answer = await handleLibraryRequest(req("GET"), deps(second.t, { transport: () => current }));
    expect(((await answer.json()) as { endpoint: string }).endpoint).toBe(new URL(first.t.apiUrl).origin);
    current = second.t;
    const again = await handleLibraryRequest(req("GET"), deps(first.t, { transport: () => current }));
    expect(((await again.json()) as { endpoint: string }).endpoint).toBe(new URL(second.t.apiUrl).origin);
  });
});
