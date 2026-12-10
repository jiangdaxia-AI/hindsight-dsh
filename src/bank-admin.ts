/**
 * The settings page's library list, and the one action that removes a library.
 *
 * WHY THIS MODULE EXISTS. `inspect.ts` answers the same question for a human reading text, and it is
 * deliberately read-only: nothing there retains, deletes or reconfigures, so the worst a broken
 * report can do is be wrong. The page needs the same listing in a shape a component can render, plus
 * a delete that the report must never grow. Both live here, and the delete is the only mutating call
 * this plugin makes outside the memory runtime.
 *
 * HOW THE PAGE REACHES IT. The settings document is where this plugin's two halves meet for
 * CONFIGURATION, but a list is not configuration: writing a library list into the profile's config
 * file on every refresh would be a lie about what a setting is, and a delete has no sensible
 * spelling as a config write at all. So the host half registers one exact Fetch route on the Host's
 * connection service — the carrier-neutral route registry the web transport always provides — and
 * the browser half calls it under the same origin and the same session cookie as the page itself.
 * That is a request/response channel, which is what a refresh button and a destructive action need.
 *
 * THREE RULES:
 *
 *  - FAILURE IS A VALUE. An unreachable server is the situation the page exists for, so it becomes
 *    `{ ok: false, code: "unreachable", error }` and the page renders it. A thrown error here would
 *    be an empty card instead of a diagnosis.
 *  - SCOPE IS THE CONFIGURED BANK. The listing shows the bank(s) `bank-policy.ts` allows — this
 *    process's own, plus whatever `manageBanks` names — and nothing else. There is no request
 *    parameter, header or query string that widens that: `?all=1` is ignored rather than honoured,
 *    because "show me every tenant on this server" is not a feature this page should have.
 *  - AN ID ALONE IS NOT AUTHORITY TO DELETE. The body must echo the id in `confirmBankId` (the
 *    page sends it when the user confirms the dialog), the id must be the CURRENT bank, and the
 *    delete re-reads the server's own listing before it sends anything. A typo, a stale row, a
 *    shared bank named in `manageBanks` or a hand-made request cannot remove what was not shown.
 *
 * Tokens never leave this half: only ids, counts and timestamps are serialized.
 */
import { CONVERSATION_PREFIX, type InspectTransport } from "./inspect";
import { assertBankRemovable, BankAccessError, bankPolicyOf, type BankPolicy } from "./bank-policy";
import { type LibrariesResponse, type LibraryRow } from "./library-contract";
import type { HostMemory } from "../vendor/coding-agents/src/core/host-client";

export { LIBRARY_ROUTE, LIBRARY_CLIENT_ROUTE, parseLibrariesResponse } from "./library-contract";
export type { LibrariesFailure, LibrariesPayload, LibrariesResponse, LibraryRow } from "./library-contract";

/** How many banks are asked for in one pass; the server caps this itself. */
const BANK_LIST_LIMIT = 200;
/** Per-request cap, so a hung server cannot hold the page's refresh open forever. */
const REQUEST_TIMEOUT_MS = 15_000;
/** Session counts asked for at once. Enough to be quick over a LAN, few enough not to flood. */
const COUNT_CONCURRENCY = 4;

/** The read/write slice of the server this module needs. `HindsightClient` satisfies it. */
export type BankTransport = InspectTransport;

/** What the handler needs, resolved at CALL time so a save a second ago is the value in force. */
export interface BankAdminDeps {
  /** The server to talk to, built from the current settings. */
  transport(): BankTransport;
  serverMode(): string;
  disabled(): boolean;
  /** The bank this process is configured for; `""` when memory is off here. The only deletable id. */
  currentBank(): string;
  /** Every bank this route may read: the current one plus `manageBanks`. */
  allowedBanks(): readonly string[];
}

/**
 * The route's dependencies for one resolved memory context.
 *
 * One builder instead of a closure inside the host, so the resolver → policy seam (the part that
 * decides "is this bank deletable at all?") is importable and testable against the REAL
 * `resolveHostMemory` rather than a hand-written policy literal.
 *
 * @param memory - the runtime's resolution for this process's directory.
 */
export function bankAdminDepsOf(memory: Pick<HostMemory, "cfg" | "bankId" | "client">): BankAdminDeps {
  const policy = bankPolicyOf(memory.cfg, memory.bankId);
  return {
    transport: () => memory.client,
    serverMode: () => memory.cfg.serverMode,
    disabled: () => memory.cfg.disabled,
    currentBank: () => policy.current,
    allowedBanks: () => policy.allowed,
  };
}

/** The id the server's listing did not contain. Distinct from a transport failure (404 vs 200). */
export class BankNotListedError extends Error {
  readonly bankId: string;

  constructor(bankId: string) {
    super(`no such bank on this server: ${bankId}`);
    this.name = "BankNotListedError";
    this.bankId = bankId;
  }
}

/**
 * The DELETE left the process and did not answer successfully.
 *
 * Deliberately NOT "the bank still exists": a dropped response and a 5xx from a proxy look the
 * same from here, and the request may have been applied. The route resolves it by asking the
 * server again — that is the difference between an honest `unreachable` and a false failure the
 * user "fixes" by deleting a bank that is already gone.
 */
export class BankDeleteError extends Error {
  readonly bankId: string;

  constructor(bankId: string, cause: unknown) {
    super(`the delete request for "${bankId}" failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "BankDeleteError";
    this.bankId = bankId;
  }
}

/** One bank object, mapped onto a row. Malformed entries are dropped rather than guessed at. */
function rowOf(value: unknown): Omit<LibraryRow, "canDelete"> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.bank_id !== "string" || raw.bank_id === "") return undefined;
  const text = (key: string): string | undefined => (typeof raw[key] === "string" ? (raw[key] as string) : undefined);
  return {
    bankId: raw.bank_id,
    // `name` is what the server displays; `display_alias` is a human label a user set on it, which
    // is more informative than either. `bank_id` is the fallback because it always exists.
    label: text("display_alias") ?? text("name") ?? raw.bank_id,
    factCount: typeof raw.fact_count === "number" ? raw.fact_count : 0,
    sessions: null,
    ...(text("created_at") === undefined ? {} : { createdAt: text("created_at") }),
    ...(text("last_write_at") === undefined ? {} : { lastWriteAt: text("last_write_at") }),
  };
}

/** Newest write first; a bank that was never written sorts last rather than first. */
function byRecency(a: LibraryRow, b: LibraryRow): number {
  return (b.lastWriteAt ?? "").localeCompare(a.lastWriteAt ?? "");
}

/** The banks the page may show, before the per-bank counts are filled in. */
export interface LibraryListing {
  libraries: LibraryRow[];
  /** Every bank on the server — a number only; the rows themselves never leave this function. */
  total: number;
  /** How many the server has beyond the managed set. */
  hidden: number;
}

/**
 * Attach each bank's session count, a few at a time.
 *
 * A count is one request per bank and the list endpoint reports no such number, so this is the N+1
 * the page pays for the column. It is paid here rather than in the component so the browser
 * receives finished rows, and it is TOLERANT: a bank whose count fails keeps `null` instead of
 * failing the whole listing, because "this one number is unknown" must not cost the user the list.
 *
 * @param transport - the server to ask.
 * @param rows - the banks to count, mutated in place.
 */
async function attachCounts(transport: BankTransport, rows: LibraryRow[]): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const row = rows[next++];
      if (row === undefined) return;
      try {
        const root = transport.apiUrl.replace(/\/+$/, "");
        const query = new URLSearchParams({ limit: "1", q: CONVERSATION_PREFIX });
        const body = (await (
          await transport.req(
            "GET",
            `${root}/v1/default/banks/${encodeURIComponent(row.bankId)}/documents?${query}`,
            undefined,
            [],
            REQUEST_TIMEOUT_MS,
          )
        ).json()) as { total?: unknown };
        row.sessions = typeof body.total === "number" ? body.total : null;
      } catch {
        row.sessions = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(COUNT_CONCURRENCY, rows.length) }, worker));
}

/**
 * Read the server's libraries for the settings page — the managed ones only.
 *
 * The server's list endpoint answers every bank in one response, so the filter is local and applied
 * before any per-bank request is made: a bank outside `policy.allowed` costs zero requests, and its
 * id and counts never reach the payload. Rows carry `canDelete` so the page never paints a control
 * the route would refuse — only the policy's current bank is removable.
 *
 * @param transport - the resolved server.
 * @param policy - the readable set and the one deletable id. There is deliberately no "all" option.
 * @returns the allowed rows, newest write first, with each bank's session count attached.
 */
export async function listLibraries(
  transport: BankTransport,
  policy: BankPolicy,
): Promise<LibraryListing> {
  const root = transport.apiUrl.replace(/\/+$/, "");
  const body = (await (
    await transport.req("GET", `${root}/v1/default/banks?limit=${BANK_LIST_LIMIT}`, undefined, [], REQUEST_TIMEOUT_MS)
  ).json()) as { banks?: unknown[]; total?: unknown };

  const every = (Array.isArray(body.banks) ? body.banks : [])
    .map(rowOf)
    .filter((row): row is LibraryRow => row !== undefined);
  const libraries = every
    .filter((row) => policy.allowed.includes(row.bankId))
    .map((row) => ({ ...row, canDelete: policy.current !== "" && row.bankId === policy.current }))
    .slice()
    .sort(byRecency);
  await attachCounts(transport, libraries);
  // `total` is the server's own count and the page may show fewer rows than the listing window
  // contains, so `hidden` is derived from `total` — not from `every.length`, which would under-count
  // once a server has more banks than one `limit=200` page.
  const total = typeof body.total === "number" ? body.total : every.length;
  return {
    libraries,
    total,
    hidden: Math.max(0, total - libraries.length),
  };
}

/**
 * Send the delete itself.
 *
 * @param transport - the resolved server.
 * @param bankId - an id the server's own listing just confirmed.
 */
async function deleteBank(transport: BankTransport, bankId: string): Promise<void> {
  const root = transport.apiUrl.replace(/\/+$/, "");
  await transport.req(
    "DELETE",
    `${root}/v1/default/banks/${encodeURIComponent(bankId)}`,
    undefined,
    [],
    REQUEST_TIMEOUT_MS,
  );
}

/**
 * Remove one library, permanently.
 *
 * Two guards, both BEFORE the delete request: the id must be the CURRENT bank (a bank merely shared
 * through `manageBanks` is readable, not destroyable), and it must be one the server's own listing
 * still contains (so a stale row, a typo or a hand-made call cannot remove what the page never
 * showed).
 *
 * @param transport - the resolved server.
 * @param bankId - the bank to remove.
 * @param policy - the managed set and the one deletable bank.
 * @throws BankAccessError for an id outside the policy; Error for an id the server does not list.
 */
export async function removeLibrary(
  transport: BankTransport,
  bankId: string,
  policy: BankPolicy,
): Promise<void> {
  // `assertBankRemovable` is the whole read check too: it accepts only `policy.current`, which is
  // always inside `policy.allowed`. Listing after it is the "does the server still have it" guard.
  assertBankRemovable(policy, bankId);
  const listed = await listLibraries(transport, policy);
  if (!listed.libraries.some((row) => row.bankId === bankId)) {
    throw new BankNotListedError(bankId);
  }
  try {
    await deleteBank(transport, bankId);
  } catch (error) {
    // Named apart from the two pre-flight refusals: this one left the process, so the caller must
    // ask the server what actually happened rather than call it "not found".
    throw new BankDeleteError(bankId, error);
  }
}

/** The JSON response every branch of the route returns. */
function json(body: LibrariesResponse, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** One line describing why a call failed, without ever quoting a credential. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The endpoint as this route may serialize it: the URL origin only.
 *
 * The page renders this string, and DESIGN.md limits endpoint display to the origin — userinfo, a
 * gateway's path, a query string and a fragment can all carry credentials or private routing. The
 * same projection `inspect.ts` and `config-view.ts` apply; these two payloads bypassed it.
 */
function displayEndpointOf(apiUrl: string): string {
  try {
    return new URL(apiUrl).origin;
  } catch {
    return "";
  }
}

/** The listing, as the page reads it, including the facts about the server it came from. */
function payloadOf(
  deps: BankAdminDeps,
  transport: BankTransport,
  listing: LibraryListing,
  deleted?: string,
): LibrariesResponse {
  return {
    ok: true,
    endpoint: displayEndpointOf(transport.apiUrl),
    serverMode: deps.serverMode(),
    disabled: deps.disabled(),
    total: listing.total,
    hidden: listing.hidden,
    fetchedAt: new Date().toISOString(),
    libraries: listing.libraries,
    ...(deleted === undefined ? {} : { deleted }),
  };
}

/**
 * The answer to a delete whose list could not be read back.
 *
 * The DELETE itself answered successfully, so `ok: true` and `deleted` are the truth. Leaving the
 * rows empty and saying why (`refreshError`) is honest about the one thing that is unknown; the page
 * shows the success line and a retry, instead of keeping a row the server no longer has.
 */
function removedWithoutListing(
  deps: BankAdminDeps,
  transport: BankTransport,
  bankId: string,
  error: unknown,
): LibrariesResponse {
  return {
    ok: true,
    endpoint: displayEndpointOf(transport.apiUrl),
    serverMode: deps.serverMode(),
    disabled: deps.disabled(),
    total: 0,
    hidden: 0,
    fetchedAt: new Date().toISOString(),
    libraries: [],
    deleted: bankId,
    refreshError: `the bank was removed, but the list could not be read back: ${reasonOf(error)}`,
  };
}

/**
 * Whether a POST may be a delete: JSON, or no declared type at all.
 *
 * The route sits behind the host's session cookie, and a cross-origin HTML form can post
 * `text/plain` without a CORS preflight. Refusing a declared non-JSON type makes a destructive
 * request from another origin need a preflight the host's origin fence can refuse — and the page's
 * own caller already sends `application/json`. An ABSENT type is allowed because a carrier that
 * rebuilds the buffered request may drop headers; browsers always send one.
 */
function isJson(request: Request): boolean {
  const type = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  return type === "" || type === "application/json";
}

/**
 * Answer one request from the settings page.
 *
 * `GET` lists; `POST` removes. Both answer `200` with a JSON body, INCLUDING failures, because the
 * page's only job on a failure is to say what went wrong — an HTTP status would make the browser's
 * fetch reject and lose the reason before the component could render it. The exceptions are the
 * request-level refusals the page must not mistake for a server problem: a malformed body, a body
 * that is not JSON, or a missing delete confirmation is a 400, a bank outside the policy is a 403,
 * an id the server no longer lists is a 404, and an unknown method is a 405.
 *
 * A failure with no request-level meaning is `unreachable` — the server refused the connection, or
 * it answered the listing with an error. That includes a failed DELETE: it left the process, so the
 * route asks the server again and reports what it found rather than calling a deleted bank "not
 * found" or a live one "gone".
 *
 * `?all=1` is accepted and IGNORED: it used to widen the listing to every bank on the server, which
 * is exactly what this route must not do. Honouring the query would make the widening a client
 * decision; ignoring it keeps the decision in `bank-policy.ts`.
 *
 * @param request - the Fetch request the connection service routed here.
 * @param deps - the currently resolved server and settings.
 * @returns the page's answer.
 */
export async function handleLibraryRequest(request: Request, deps: BankAdminDeps): Promise<Response> {
  try {
    // Inside the try: resolving settings must fail as a value like everything else here, or a
    // config that cannot be read becomes a rejected promise instead of a card that says so.
    const policy: BankPolicy = { current: deps.currentBank(), allowed: deps.allowedBanks() };
    const transport = deps.transport();

    if (request.method === "GET") {
      return json(payloadOf(deps, transport, await listLibraries(transport, policy)));
    }

    if (request.method !== "POST") {
      return json({ ok: false, code: "bad-request", error: `unsupported method ${request.method}` }, 405);
    }

    if (!isJson(request)) {
      return json(
        { ok: false, code: "bad-request", error: "a delete must be sent as content-type: application/json" },
        400,
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, code: "bad-request", error: "the request body is not JSON" }, 400);
    }
    const payload = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    // `confirmBankId` is the explicit guard: a delete must name the bank twice, so a request built
    // by accident (a stale row, a copied id, a client that forgot the dialog) is refused instead of
    // destroying a bank. The page sends it when the user confirms; nothing here infers it.
    if (
      payload.action !== "delete" ||
      typeof payload.bankId !== "string" ||
      payload.bankId === "" ||
      payload.confirmBankId !== payload.bankId
    ) {
      return json(
        {
          ok: false,
          code: "bad-request",
          error: 'expected {"action":"delete","bankId":"…","confirmBankId":"…"} with the id repeated',
        },
        400,
      );
    }
    try {
      await removeLibrary(transport, payload.bankId, policy);
    } catch (error) {
      // Two refusals BEFORE anything was deleted: a bank outside this profile's policy (403) and an
      // id the server is not showing (404). Answering with a request-level status keeps the page
      // from blaming the network for either.
      if (error instanceof BankAccessError) {
        return json({ ok: false, code: "refused", error: reasonOf(error) }, 403);
      }
      if (error instanceof BankNotListedError) {
        return json({ ok: false, code: "refused", error: reasonOf(error) }, 404);
      }
      // From here on the DELETE may have been applied even though it failed to answer, so the
      // server's own listing decides — not the shape of the error.
      if (error instanceof BankDeleteError) {
        let after: LibraryListing | undefined;
        try {
          after = await listLibraries(transport, policy);
        } catch {
          after = undefined;
        }
        if (after !== undefined) {
          if (!after.libraries.some((row) => row.bankId === payload.bankId)) {
            // It landed. Answer with the post-state, not with a failure the user cannot act on.
            return json(payloadOf(deps, transport, after, payload.bankId));
          }
          return json({ ok: false, code: "unreachable", error: reasonOf(error) });
        }
        return json({
          ok: false,
          code: "unreachable",
          error: `${reasonOf(error)}; whether the bank still exists could not be confirmed`,
        });
      }
      // The listing that precedes the delete failed: nothing was destroyed.
      return json({ ok: false, code: "unreachable", error: reasonOf(error) });
    }
    // The answer to a delete is the state AFTER it, so the page repaints from one round trip
    // instead of firing a second refresh that could fail on its own.
    try {
      return json(payloadOf(deps, transport, await listLibraries(transport, policy), payload.bankId));
    } catch (error) {
      return json(removedWithoutListing(deps, transport, payload.bankId, error));
    }
  } catch (error) {
    return json({ ok: false, code: "unreachable", error: reasonOf(error) });
  }
}
