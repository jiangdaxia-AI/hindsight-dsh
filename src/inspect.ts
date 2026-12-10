/**
 * What the plugin already recorded, and whether this session's memory is working.
 *
 * Memory is otherwise invisible from the outside: the plugin writes to a bank on a server, and the
 * only ways to see what landed were the agent's own `hindsight_*` tools (the model has to ask) and
 * hand-written curl. This module answers the two questions a user asks while debugging — "which
 * projects have been recorded?" and "is the memory here actually on?" — from the same server the
 * plugin talks to, plus the logs it writes.
 *
 * Two rules hold everywhere:
 *
 * - READ-ONLY. Nothing here retains, deletes or reconfigures; the worst a call can do is a GET.
 * - FAILURE-TOLERANT. One unreachable endpoint must not blank the report: a failed lookup becomes
 *   `—` and the rest still prints. The one situation the report is needed in is the one where
 *   something is broken, so "the server did not answer" has to be a line in the output, not an
 *   exception thrown instead of it.
 *
 * Tokens are never printed; the endpoint is named, the credential is not.
 */
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { CONFIG_PATH, type Config } from "../vendor/coding-agents/src/core/config";
import { DEFAULT_RECALL_OPTIONS } from "../vendor/coding-agents/src/core/hindsight";
import type { RecallChannelDepth } from "../vendor/coding-agents/src/core/recall-channels";
import { diagFilePath } from "../vendor/coding-agents/src/core/diag";
import { logFilePath, logsDir } from "../vendor/coding-agents/src/core/log";
import { syncStatus, type StatusClient, type SyncStatus } from "../vendor/coding-agents/src/core/status";
import { usageFilePath } from "../vendor/coding-agents/src/core/usage";
import { assertBankReadable, bankPolicyOf, isBankAllowed, type BankPolicy } from "./bank-policy";

/** One request's hard cap, so an inspection can never hang the UI or the shell that asked. */
const REQUEST_TIMEOUT_MS = 10_000;
/** Banks asked for in one pass; the server caps this itself, it is only a sane number to name. */
const BANK_LIST_LIMIT = 200;
/** Bytes read from the tail of a rotated log — enough for the last bind and the last error. */
const LOG_TAIL_BYTES = 256 * 1024;
/** Operation statuses that are DONE, so "active" counts only what is still running. */
const TERMINAL_OPERATIONS = new Set(["completed", "failed", "cancelled", "error"]);
/**
 * The id prefix of a retained conversation.
 *
 * The runtime keeps ONE document per session, keyed `conversation:<sessionId>` (see
 * `vendor/coding-agents/src/core/chat.ts`), so the number of documents carrying this prefix IS the
 * number of sessions this bank remembers. Exported because the settings page's library list counts
 * exactly the same thing the report does.
 */
export const CONVERSATION_PREFIX = "conversation:";
/** Documents listed when neither the command nor the CLI says how many. */
const DEFAULT_DOCUMENT_LIMIT = 20;
/** Ceiling on `--limit`: a report nobody can read is not a report, and the server caps nothing. */
const MAX_DOCUMENT_LIMIT = 500;
/** The fact classes the recall API accepts in `types` — the same enum the tools offer. */
const CANONICAL_FACT_TYPES = new Set(["observation", "world", "experience"]);
/** The recall API's budgets. Anything else in a stored override is unreadable, not "mid". */
const RECALL_BUDGETS = new Set(["low", "mid", "high"]);

const HELP_TEXT = `hindsight — this project's memory

  /hindsight                          what this repository has recorded, and whether memory is working
  /hindsight banks                    the bank(s) this profile manages (its own, plus manageBanks)
  /hindsight bank <bank_id>           one managed bank in detail: documents, pages, running extractions
  /hindsight documents <bank_id>      that bank's documents, newest write first
  /hindsight status                   readiness: resolved memory policy, this bank's records, honestly partial
  /hindsight doctor                   plugin self-check: bind line, daemon, config, logs
  /hindsight help                     this text

  documents flags: --limit <n> (default ${DEFAULT_DOCUMENT_LIMIT}, max ${MAX_DOCUMENT_LIMIT})
                   --tags <a,b>  only documents carrying ALL of them
                   --q <text>    substring of the document id

The same reports are available from a shell:

  hindsight-dsh [status|banks|bank <bank_id>|documents <bank_id>|doctor]
                [--limit <n>] [--tags <a,b>] [--q <text>] [--cwd <dir>] [--json]

Banks outside this profile's own (and whatever manageBanks names) are not readable
here: this reports on the project it runs in, not on the server's other tenants.`;

export { HELP_TEXT };

/** A row of the bank listing, as the list endpoint already reports it: no extra request needed. */
export interface BankRow {
  bankId: string;
  /** The listing's fact count, or `null` when that answer did not include it. */
  factCount: number | null;
  createdAt?: string;
  lastWriteAt?: string;
  mission?: string;
}

export interface BanksResponse {
  total: number;
  banks: BankRow[];
}

export interface BankDetail extends Omit<BankRow, "factCount"> {
  /** The bank's fact count, or `null` when the listing did not answer or did not include it. */
  factCount: number | null;
  /** Document count, or `null` when that request did not answer. */
  documents: number | null;
  /** Page names in the bank's knowledge base; `null` when the tree read did not answer. */
  pages: string[] | null;
  /** Running extractions; `null` when the server could not be asked. */
  activeOps: number | null;
}

/** One document as the listing reports it: the identity, when it last moved, and its provenance. */
export interface DocumentRow {
  id: string;
  updatedAt?: string;
  createdAt?: string;
  tags: string[];
}

/** What documents to ask for. Every field is optional; the server's own defaults are sane. */
export interface DocumentQuery {
  limit?: number;
  tags?: string[];
  q?: string;
}

export interface DocumentsResponse {
  /** Rows matching the filter — not the bank's size, which is what `documentCount` reports. */
  total: number;
  items: DocumentRow[];
}

/** The RFC 3339 instant the bank last accepted a memory write, when the server reports one. */
export type BankStats = {
  /** `nodes_by_fact_type` restricted to the three canonical classes; a class the server did not
   *  report (or reported as a non-integer) is `null` — never 0, which is a real count. */
  nodes: { observation: number | null; world: number | null; experience: number | null };
  totalDocuments: number | null;
  pendingOperations: number | null;
  lastMemoryWriteAt: string | null;
};

/** Why a stats read produced no report. `not-found` is deliberately NOT "empty bank": an older
 *  server, a different deployment and a bank that has never been written to all answer 404. */
export type BankStatsUnavailable = "not-found" | "rate-limited" | "unreadable";

/** The read-only slice of the server this module needs. */
export interface InspectApi {
  banks(): Promise<BanksResponse>;
  /** How many documents the bank holds, for the summary lines. */
  documentCount(bankId: string): Promise<number | null>;
  documents(bankId: string, query?: DocumentQuery): Promise<DocumentsResponse>;
  pages(bankId: string): Promise<string[]>;
  activeOperations(bankId: string): Promise<number | null>;
  health(): Promise<boolean>;
  /** The bank's own counters, for `status`. Exactly one GET, no widening. */
  stats(bankId: string): Promise<BankStats | BankStatsUnavailable>;
}

/**
 * The slice of `HindsightClient` this module uses.
 *
 * Structural rather than a client import, so the reports are testable against a stub and this
 * module stays free of the whole memory runtime's types. `HindsightClient` satisfies it as it is,
 * which is what keeps authentication, 401 token refresh, retries and the request timeout in ONE
 * place instead of reimplemented here.
 */
export interface InspectTransport {
  readonly apiUrl: string;
  req(method: string, url: string, body?: unknown, tolerate?: number[], timeoutMs?: number): Promise<Response>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A ceiling on pages read: a report nobody can read is not a report, and a broken server must not hang one. */
const MAX_BANK_PAGES = 50;

/**
 * Read the server's bank listing across its documented pages.
 *
 * The list endpoint's `total` counts every bank and explicitly ignores `limit`/`offset` (Hindsight's
 * own paging contract), so ONE `?limit=200` page cannot answer "which banks on this server are this
 * profile's": every managed bank past the first page used to be subtracted from `total` and printed
 * as another profile's memory. This reads the next page by `offset` until the reported total is
 * covered, then both surfaces derive their count from the managed set actually read.
 *
 * Progress-safe by construction: the loop ends on a short page (the server's own last page), on the
 * reported total, when a page adds no new bank id (a server that ignores `offset` must not spin),
 * and at {@link MAX_BANK_PAGES}. The first request keeps the historical `?limit=200` URL.
 *
 * @param transport - the authenticated transport both listing surfaces share.
 * @param map - the caller's row mapper; its `bankId` is the de-duplication key.
 */
export async function listBankRows<T extends { bankId: string }>(
  transport: InspectTransport,
  map: (value: unknown) => T | undefined,
): Promise<{ total: number; rows: T[] }> {
  const root = transport.apiUrl.replace(/\/+$/, "");
  const rows: T[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let page = 0, offset = 0; page < MAX_BANK_PAGES; page += 1) {
    const query = offset === 0 ? `?limit=${BANK_LIST_LIMIT}` : `?limit=${BANK_LIST_LIMIT}&offset=${offset}`;
    const body = (await (
      await transport.req("GET", `${root}/v1/default/banks${query}`, undefined, [], REQUEST_TIMEOUT_MS)
    ).json()) as { banks?: unknown[]; total?: unknown };
    if (typeof body.total === "number" && Number.isFinite(body.total)) total = Math.max(total, body.total);
    const raw = Array.isArray(body.banks) ? body.banks : [];
    let fresh = 0;
    for (const value of raw) {
      const row = map(value);
      if (row === undefined || seen.has(row.bankId)) continue;
      seen.add(row.bankId);
      rows.push(row);
      fresh += 1;
    }
    if (raw.length < BANK_LIST_LIMIT) break;
    if (total > 0 && rows.length >= total) break;
    if (fresh === 0) break;
    offset += raw.length;
  }
  return { total: total || rows.length, rows };
}

/** Map one bank object from the API onto the report's row, dropping anything malformed. */
function rowOf(value: unknown): BankRow | undefined {
  if (!isRecord(value) || typeof value.bank_id !== "string" || value.bank_id === "") return undefined;
  const text = (key: string): string | undefined => (typeof value[key] === "string" ? (value[key] as string) : undefined);
  return {
    bankId: value.bank_id,
    // An ABSENT `fact_count` is a count the server did not answer — 0 is a real count. Coercing
    // the omission to 0 presented a bank that never answered as empty.
    factCount: typeof value.fact_count === "number" ? value.fact_count : null,
    createdAt: text("created_at"),
    lastWriteAt: text("last_write_at"),
    mission: text("mission"),
  };
}

/** Map one document object from the API onto the report's row, dropping anything malformed. */
function documentOf(value: unknown): DocumentRow | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || value.id === "") return undefined;
  const tags = Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === "string") : [];
  return {
    id: value.id,
    updatedAt: typeof value.updated_at === "string" ? value.updated_at : undefined,
    createdAt: typeof value.created_at === "string" ? value.created_at : undefined,
    tags,
  };
}

/** Build the API over anything that can make an authenticated request. */
export function createInspectApi(transport: InspectTransport): InspectApi {
  const root = transport.apiUrl.replace(/\/+$/, "");
  const bankUrl = (bankId: string, suffix = ""): string =>
    `${root}/v1/default/banks/${encodeURIComponent(bankId)}${suffix}`;
  const json = async <T>(url: string): Promise<T> =>
    (await transport.req("GET", url, undefined, [], REQUEST_TIMEOUT_MS)).json() as Promise<T>;

  return {
    async banks(): Promise<BanksResponse> {
      const listed = await listBankRows(transport, rowOf);
      return { total: listed.total, banks: listed.rows };
    },

    async documentCount(bankId: string): Promise<number | null> {
      // One document per pass, for the total the list endpoint does not report. A body without a
      // numeric `total` did not answer the question: null, not the 0 that reads as "empty bank".
      const body = await json<{ total?: unknown }>(bankUrl(bankId, "/documents?limit=1"));
      return typeof body.total === "number" ? body.total : null;
    },

    async documents(bankId: string, query: DocumentQuery = {}): Promise<DocumentsResponse> {
      // `tags` is a REPEATED query key, not a comma-separated one: the server parses it as a list,
      // and a joined value is looked up as a single literal tag — which matches nothing, silently.
      const params = new URLSearchParams({ limit: String(query.limit ?? DEFAULT_DOCUMENT_LIMIT) });
      const tags = query.tags ?? [];
      for (const tag of tags) params.append("tags", tag);
      // Every named tag must be present: a filter whose tags are ORed answers a different question
      // than the one asked, and the bank already carries provenance tags an OR would blur.
      if (tags.length > 0) params.set("tags_match", "all_strict");
      if (query.q) params.set("q", query.q);
      const body = await json<{ items?: unknown[]; total?: unknown }>(bankUrl(bankId, `/documents?${params}`));
      const items = (Array.isArray(body.items) ? body.items : [])
        .map(documentOf)
        .filter((row): row is DocumentRow => row !== undefined);
      return { total: typeof body.total === "number" ? body.total : items.length, items };
    },

    async pages(bankId: string): Promise<string[]> {
      const body = await json<{ roots?: unknown[] }>(bankUrl(bankId, "/knowledge-base/tree"));
      // THE TREE NESTS. A page filed in a folder is a CHILD of a folder node, never a root, so
      // reading only the roots reported 5 pages for a bank that held 7: the two initiative pages
      // live in the `Initiatives` folder (2026-10-15, bank coding-agent::hindsight-dsh), and the
      // report that exists to answer "what does this bank remember" answered 5 of 7 while
      // `hindsight_sync_status` — which walks the tree properly — said 7.
      //
      // So this walks the whole tree, in the same pre-order `HindsightClient.listPages` uses, and
      // reads only `kind === "page"` nodes with a usable name. An explicit stack rather than
      // recursion: the shape arrives from a server, and no payload it can send should end this in
      // a stack overflow. Children are pushed in reverse so `pop()` yields them in tree order.
      const pending: unknown[] = (Array.isArray(body.roots) ? [...body.roots] : []).reverse();
      const names: string[] = [];
      while (pending.length > 0) {
        const node = pending.pop();
        if (!isRecord(node)) continue;
        if (node.kind === "page" && typeof node.name === "string" && node.name !== "") names.push(node.name);
        const children = Array.isArray(node.children) ? node.children : [];
        for (let i = children.length - 1; i >= 0; i -= 1) pending.push(children[i]);
      }
      return names;
    },

    async activeOperations(bankId: string): Promise<number | null> {
      const body = await json<{ operations?: unknown[]; items?: unknown[] }>(bankUrl(bankId, "/operations"));
      const ops = [
        ...(Array.isArray(body.operations) ? body.operations : []),
        ...(Array.isArray(body.items) ? body.items : []),
      ];
      return ops.filter((op) => {
        const status = isRecord(op) && typeof op.status === "string" ? op.status.toLowerCase() : "";
        return status !== "" && !TERMINAL_OPERATIONS.has(status);
      }).length;
    },

    async health(): Promise<boolean> {
      try {
        const body = await json<{ status?: unknown }>(`${root}/health`);
        return body.status === "healthy";
      } catch {
        return false;
      }
    },

    async stats(bankId: string): Promise<BankStats | BankStatsUnavailable> {
      // The one request this report makes. `req` normally sleeps and retries a 429, which for a
      // report the user is staring at would turn "the server is rate limiting me" into a silent
      // pause; 429 and 404 are therefore TOLERATED and classified here. A single 401 refresh still
      // happens inside `req`, under this same deadline.
      let response: Response;
      try {
        response = await transport.req(
          "GET",
          bankUrl(bankId, "/stats"),
          undefined,
          [404, 429],
          REQUEST_TIMEOUT_MS
        );
      } catch {
        return "unreadable";
      }
      if (response.status === 404) return "not-found";
      if (response.status === 429) return "rate-limited";
      if (!response.ok) return "unreadable";
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return "unreadable";
      }
      if (!isRecord(body)) return "unreadable";
      // EVERY field is allowlisted and read independently: a counter the server left out stays
      // unknown, and only a JSON integer is a count. `true` and "3" are not numbers here — a
      // report that coerces them invents data the server never claimed.
      const count = (value: unknown): number | null =>
        typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
      const byType = isRecord(body.nodes_by_fact_type) ? body.nodes_by_fact_type : {};
      return {
        nodes: {
          observation: count(byType.observation),
          world: count(byType.world),
          experience: count(byType.experience),
        },
        totalDocuments: count(body.total_documents),
        pendingOperations: count(body.pending_operations),
        lastMemoryWriteAt:
          typeof body.last_memory_write_at === "string" && body.last_memory_write_at !== ""
            ? body.last_memory_write_at
            : null,
      };
    },
  };
}

/** Everything a report is built from. */
export interface InspectDeps {
  api: InspectApi;
  /** Which banks this context may read, and the one it may remove — see `bank-policy.ts`. */
  policy: BankPolicy;
  /** The resolved memory config (endpoint, mode, bank template) — never its token. */
  cfg: Config;
  /** The directory this report is about: a session's cwd, or `--cwd`. */
  directory: string;
  /** The bank `directory` resolves to; `""` when memory is off there (disabled or opted out). */
  bankId: string;
  /** `hindsight_sync_status` for `directory`; absent when no bank resolved. */
  sync?(): Promise<SyncStatus>;
  /** Files the reports read. Injectable so a test never touches the real config or logs. */
  files?: { plugin: string; diag: string; usage: string; config?: string };
}

export type InspectRequest =
  | { kind: "overview" }
  | { kind: "banks" }
  | { kind: "bank"; bankId: string }
  | { kind: "documents"; bankId: string; limit: number; tags: string[]; q?: string }
  | { kind: "status" }
  | { kind: "doctor" }
  | { kind: "help" }
  | { kind: "invalid"; word: string };

/**
 * One wording for an invalid request, shared by the command and the CLI.
 *
 * An empty `word` is a subcommand with nothing after it — a different mistake from a typo, and
 * `unknown option ""` would read like a bug in the command rather than in the input. Both front
 * doors said this independently before; one spelling here means they cannot drift.
 */
export function describeInvalid(request: Extract<InspectRequest, { kind: "invalid" }>): string {
  return request.word === "" ? "missing an argument" : `unknown option "${request.word}"`;
}

/**
 * Build a report's deps from the runtime's own resolver output — the shape both front doors share.
 *
 * The command and the CLI each used to assemble this by hand, and the two copies drifted (the
 * command resolved with the page's overrides, the CLI without). One builder keeps them honest:
 * whoever calls it passes the overrides it resolved, and the bank/sync wiring is spelled once.
 *
 * @param memory - `resolveHostMemory`'s answer for the directory being reported on.
 * @param directory - the directory the report is about.
 */
export function inspectDepsOf(
  memory: { cfg: Config; bankId: string; client: InspectTransport & StatusClient },
  directory: string
): InspectDeps {
  return {
    api: createInspectApi(memory.client),
    policy: bankPolicyOf(memory.cfg, memory.bankId),
    cfg: memory.cfg,
    directory,
    bankId: memory.bankId,
    // No resolved bank means nothing to summarise (disabled, or opted out in this directory).
    ...(memory.bankId === "" ? {} : { sync: () => syncStatus(memory.client, memory.bankId, directory) }),
  };
}

/**
 * Read the arguments of `/hindsight`, or of the CLI's positional words.
 *
 * The grammar is the command's own (cordis hands the raw text after the name), so it is parsed here
 * once and shared with the shell entry point — one behaviour, two front doors.
 */
export function parseInspectInput(raw: string): InspectRequest {
  const words = raw.trim().split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) return { kind: "overview" };
  const [head, second, ...rest] = words;

  if (head === "help" || head === "--help" || head === "-h") return { kind: "help" };
  if (head === "banks") {
    // `--all` used to widen this to every bank on the server. It is refused at the grammar, so the
    // answer is the same for both front doors and no request is ever built for it: the readable set
    // is decided by `bank-policy.ts`, never by a flag.
    if (second === undefined) return { kind: "banks" };
    return { kind: "invalid", word: second };
  }
  if (head === "bank") {
    if (second === undefined || rest.length > 0) return { kind: "invalid", word: words.slice(1).join(" ") };
    return { kind: "bank", bankId: second };
  }
  if (head === "documents") {
    if (second === undefined) return { kind: "invalid", word: "" };
    // The flags come AFTER the bank id, and a bank id is one word even though it contains `::`.
    let limit = DEFAULT_DOCUMENT_LIMIT;
    let tags: string[] = [];
    let q: string | undefined;
    for (let i = 2; i < words.length; i++) {
      const word: string | undefined = words[i];
      if (word === "--limit") {
        const value: string | undefined = words[++i];
        const parsed = value === undefined ? Number.NaN : Number(value);
        if (!Number.isInteger(parsed) || parsed < 1) return { kind: "invalid", word: value ?? "--limit" };
        limit = Math.min(parsed, MAX_DOCUMENT_LIMIT);
      } else if (word === "--tags") {
        const value: string | undefined = words[++i];
        if (value === undefined) return { kind: "invalid", word: "--tags" };
        tags = value
          .split(",")
          .map((tag) => tag.trim())
          .filter((tag) => tag !== "");
        if (tags.length === 0) return { kind: "invalid", word: value };
      } else if (word === "--q") {
        const value: string | undefined = words[++i];
        if (value === undefined) return { kind: "invalid", word: "--q" };
        q = value;
      } else {
        return { kind: "invalid", word: word ?? "" };
      }
    }
    return { kind: "documents", bankId: second, limit, tags, ...(q === undefined ? {} : { q }) };
  }
  if (head === "doctor") return { kind: "doctor" };
  if (head === "status") {
    // Advertised by the CLI help since it was written, and always fell through to `invalid`. A
    // word after it is refused like every other trailing word — no bank selector, no flag surface.
    if (second === undefined) return { kind: "status" };
    return { kind: "invalid", word: words.slice(1).join(" ") };
  }
  return { kind: "invalid", word: words.join(" ") };
}

export interface Overview {
  apiUrl: string;
  serverMode: Config["serverMode"];
  disabled: boolean;
  daemonHealthy: boolean;
  directory: string;
  bankId: string;
  records: { facts: number | null; documents: number | null; pages: number | null; lastWriteAt?: string } | null;
  sync: SyncStatus | null;
  projects: { total: number; mine: number } | null;
  configFile: string;
  logsDir: string;
}

/** The resolved automatic-retrieval policy, typed to an allowlist. `"unknown"` means the shared
 *  config carries something this build cannot read — reported as such, never coerced to a default. */
export interface StatusPolicy {
  autoInject: Config["autoInject"];
  everyTurn: boolean;
  /** `null` = every fact type (the API's `types: null`), an array = exactly those classes. */
  types: string[] | null | "unknown";
  budget: "low" | "mid" | "high" | "unknown";
  maxTokens: number | null | "unknown";
}

/** One delivery path's resolved depth and cap. */
export interface StatusChannel {
  /** `off` means this path never runs — an explicit choice, not a missing value. */
  depth: RecallChannelDepth;
  /** `null` = no `max_tokens` is sent at all, so the server's own default applies. */
  maxTokens: number | null;
}

/**
 * The three recall channels, as the runtime resolved them.
 *
 * WHY THIS EXISTS. Since 0.4.0 the automatic policy is not ONE body: three paths deliver memory
 * (the awaited pre-step retrieval, the unheld background prompt, the background assistant text)
 * and each has its own depth, which may be `off`. This report used to answer "is memory working?"
 * from `recallOptions`/`autoInjectEveryTurn` alone, so a profile with every channel off and one
 * with the background prompt channel on printed the BYTE-IDENTICAL policy line, and `--json` had
 * no field that could carry `backgroundPrompt: "low"` at all. That is the one question this
 * command exists for, so the channels travel as their own data.
 *
 * It is a SIBLING of `policy`, never folded into it: `policy` is the pre-channel automatic body
 * (what A sends when no channel key is set, and what an unconfigured file still describes), and
 * merging the two is exactly how the report started claiming a budget no channel was using.
 */
export interface StatusChannels {
  /** At least one of the six channel keys was present in the resolved config. */
  configured: boolean;
  /** Every channel resolved to `off`: explicit "no automatic memory". */
  allOff: boolean;
  sync: StatusChannel;
  backgroundPrompt: StatusChannel;
  backgroundAssistant: StatusChannel;
}

/** `status`: what this directory's memory is configured to do, and what the current bank reports.
 *
 *  `state` is the server half only. `disabled`/`no-bank` describe a context that never asked (no
 *  request is made); `unavailable` is an answer that could not be read, and carries the reason.
 *  `bank` is `null` in all three of those cases — a report with no read must not fabricate one. */
export interface MemoryStatusReport {
  state: "available" | "unavailable" | "disabled" | "no-bank";
  reason?: BankStatsUnavailable | "off" | "opt-out";
  directory: string;
  bankId: string;
  endpoint: string;
  serverMode: Config["serverMode"];
  policy: StatusPolicy;
  /** The three delivery paths; the half `policy` alone cannot describe. */
  channels: StatusChannels;
  bank: BankStats | null;
}

export interface BanksReport {
  /** Every bank the server reports, including the ones this profile does not manage. */
  total: number;
  /** The managed rows, newest write first — the only banks this report can show. */
  shown: BankRow[];
  /** How many of the server's banks are outside this profile's managed set. */
  hidden: number;
}

export interface DoctorReport {
  configFile: string;
  configPresent: boolean;
  plugin: { serverMode: Config["serverMode"]; apiUrl: string; disabled: boolean; hostOverrides: boolean };
  daemonHealthy: boolean;
  /** The last bind line, or the last bind FAILURE — the one thing this report exists to surface. */
  bind: { at?: string; error?: string; logBytes?: number } | null;
  diag: { at?: string; event?: string } | null;
  usage: { at?: string; bank?: string } | null;
  files: { plugin: string; diag: string; usage: string };
  banks: { total: number; mine: number } | null;
}

/** The log files a report reads, defaulting to the ones this harness writes. */
function logFiles(deps: InspectDeps): { plugin: string; diag: string; usage: string } {
  return (
    deps.files ?? {
      plugin: logFilePath(),
      diag: diagFilePath(),
      usage: usageFilePath(),
    }
  );
}

/** THE config file this install reads, unless a test names another. */
function configFileOf(deps: InspectDeps): string {
  return deps.files?.config ?? CONFIG_PATH;
}

/** Read at most `maxBytes` from the END of a file; undefined when it cannot be read. */
function readTail(path: string, maxBytes = LOG_TAIL_BYTES): string | undefined {
  try {
    const { size } = statSync(path);
    const length = Math.min(maxBytes, size);
    if (length === 0) return "";
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, size - length);
      return buffer.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/** The last bind event in one tail: a load, or a failed load. */
function lastBindEvent(text: string | undefined): { kind: "bound" | "failed"; line: string } | undefined {
  if (!text) return undefined;
  let last: { kind: "bound" | "failed"; line: string } | undefined;
  for (const line of text.split("\n")) {
    // One scan, LAST match wins: the verdict is about the newest event, not about any event.
    if (line.includes("the plugin failed to bind")) last = { kind: "failed", line };
    else if (line.includes("memory plugin bound")) last = { kind: "bound", line };
  }
  return last;
}

/** The `ts` of the last parseable JSON line, with one field from it. */
function lastJsonField(text: string | undefined, field: string): { at?: string; value?: string } | null {
  if (!text) return null;
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line === undefined || line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) continue;
      return {
        at: typeof parsed.ts === "string" ? parsed.ts : undefined,
        value: typeof parsed[field] === "string" ? (parsed[field] as string) : undefined,
      };
    } catch {
      /* a half-written line at the tail is normal; keep walking back */
    }
  }
  return null;
}

/** `2026-10-14T07:01:44.123Z` → `2026-10-14 15:01` in the reader's own timezone. */
function stamp(iso?: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `1400` → `1400`, `124656` → `122 KB`. */
function bytes(n?: number): string {
  if (n === undefined) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Pad every column but the last, so a copied line still lines up. */
function columns(rows: string[][]): string[] {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return rows.map((row) =>
    row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0))).join("  ").trimEnd(),
  );
}

/** Trim one line of prose to something a report can show. */
function oneLine(text: string | undefined, max = 100): string {
  if (!text) return "—";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

async function collectRecords(
  deps: InspectDeps,
  listed: BanksResponse | null,
): Promise<Overview["records"]> {
  const row = listed?.banks.find((bank) => bank.bankId === deps.bankId);
  const [documents, pages] = await Promise.all([
    deps.api.documentCount(deps.bankId).catch(() => null),
    deps.api.pages(deps.bankId).catch(() => null),
  ]);
  return {
    // `null` means the server did not answer; 0 is a count the server did report.
    facts: row ? row.factCount : null,
    lastWriteAt: row?.lastWriteAt,
    documents: documents ?? null,
    pages: pages ? pages.length : null,
  };
}

export async function collectOverview(deps: InspectDeps): Promise<Overview> {
  const [daemonHealthy, listed] = await Promise.all([
    deps.api.health().catch(() => false),
    deps.api.banks().catch(() => null),
  ]);
  const [records, sync] = await Promise.all([
    deps.bankId !== "" ? collectRecords(deps, listed) : Promise.resolve(null),
    deps.sync
      ? deps.sync().then(
          (value) => value,
          () => null,
        )
      : Promise.resolve(null),
  ]);
  return {
    apiUrl: deps.cfg.apiUrl,
    serverMode: deps.cfg.serverMode,
    disabled: deps.cfg.disabled,
    daemonHealthy,
    directory: deps.directory,
    bankId: deps.bankId,
    records,
    sync,
    projects: listed
      ? { total: listed.total, mine: listed.banks.filter((bank) => isBankAllowed(deps.policy, bank.bankId)).length }
      : null,
    configFile: configFileOf(deps),
    logsDir: logsDir(),
  };
}

/** One `status` report. See {@link MemoryStatusReport}. */
export async function collectStatus(deps: InspectDeps): Promise<MemoryStatusReport> {
  const policy = statusPolicyOf(deps.cfg);
  const base = {
    directory: deps.directory,
    bankId: deps.bankId,
    endpoint: deps.cfg.apiUrl,
    serverMode: deps.cfg.serverMode,
    policy,
    // Resolved beside the legacy body, never derived from it: an all-off channel set and a
    // pre-channel profile can print the same body while behaving differently.
    channels: statusChannelsOf(deps.cfg),
    bank: null,
  } as const;
  // BEFORE any request: the two contexts where nothing may be asked at all. `bankId` is empty for
  // both an opt-out directory and a disabled bank, which is exactly the condition under which every
  // other report already stays silent — this one says so instead of looking broken.
  if (deps.cfg.disabled) return { ...base, state: "disabled", reason: "off" };
  if (deps.bankId === "") return { ...base, state: "no-bank", reason: "opt-out" };
  const stats = await deps.api.stats(deps.bankId);
  if (typeof stats === "string") return { ...base, state: "unavailable", reason: stats };
  return { ...base, state: "available", bank: stats };
}

/** Read the automatic recall policy out of the resolved config, without inventing values. */
export function statusPolicyOf(cfg: Config): StatusPolicy {
  const raw = cfg.recallOptions ?? {};
  const fallback = DEFAULT_RECALL_OPTIONS;
  const typesRaw = raw.types === undefined ? fallback.types : raw.types;
  let types: StatusPolicy["types"];
  if (typesRaw === null) types = null;
  else if (
    Array.isArray(typesRaw) &&
    typesRaw.length > 0 &&
    typesRaw.every((value) => typeof value === "string" && CANONICAL_FACT_TYPES.has(value))
  ) {
    types = [...(typesRaw as string[])];
  } else types = "unknown";

  const budgetRaw = raw.budget === undefined ? fallback.budget : raw.budget;
  const budget =
    typeof budgetRaw === "string" && RECALL_BUDGETS.has(budgetRaw)
      ? (budgetRaw as StatusPolicy["budget"])
      : "unknown";

  const capRaw = raw.max_tokens === undefined ? fallback.max_tokens : raw.max_tokens;
  // A cap of 0 is a CHOICE this plugin documents ("send no `max_tokens`, the server decides"), so it
  // prints as `none`; only a value that cannot be a cap is `unknown`. The same rule the settings
  // page's projection uses, so the two front doors cannot disagree about a deliberate 0.
  //
  // An ABSENT key is `none` only when the resolved config says the omission was chosen
  // (`recallOmit` — the page's "no cap" is written as an absent key, and a channel cap of 0 arms
  // the same list). Falling back to the runtime default there would print a 2000-token cap the
  // automatic recall deliberately does not send, which is this report's own failure mode.
  const maxTokens =
    raw.max_tokens === undefined && cfg.recallOmit?.includes("max_tokens") === true
      ? null
      : typeof capRaw === "number" && Number.isInteger(capRaw) && capRaw > 0
        ? capRaw
        : capRaw === null || capRaw === 0
          ? null
          : "unknown";

  return {
    autoInject: cfg.autoInject,
    // The runtime re-asks a RETRIEVAL source only; `reflect` and `none` keep their once-per-session
    // slot whatever the saved flag says (see the gate in auto-inject.ts, and the page marks the row
    // not applicable for them). Copying the raw flag claimed a per-message retrieval that cannot run.
    everyTurn:
      cfg.autoInjectEveryTurn === true && (cfg.autoInject === "pages" || cfg.autoInject === "recall"),
    types,
    budget,
    maxTokens,
  };
}

/** One channel's row, from a resolved policy; an absent cap is `null` (nothing is sent). */
function statusChannelOf(policy: { depth: RecallChannelDepth; maxTokens?: number }): StatusChannel {
  return { depth: policy.depth, maxTokens: policy.maxTokens ?? null };
}

/**
 * The three channels of a resolved config. See {@link StatusChannels}.
 *
 * `resolveConfig` always supplies `recallChannels`. The fallback is here because this report is
 * assembled in front of a network call and must never be the thing that throws: a caller holding
 * only the pre-channel fields (an older host, a partial fixture) gets the topology those fields
 * describe, which is exactly the 0.3.1 behaviour.
 */
export function statusChannelsOf(cfg: Config): StatusChannels {
  const channels = cfg.recallChannels;
  if (channels) {
    return {
      configured: channels.configured,
      allOff: channels.allOff,
      sync: statusChannelOf(channels.sync),
      backgroundPrompt: statusChannelOf(channels.backgroundPrompt),
      backgroundAssistant: statusChannelOf(channels.backgroundAssistant),
    };
  }
  const raw = cfg.recallOptions ?? {};
  const depth: RecallChannelDepth =
    typeof raw.budget === "string" && RECALL_BUDGETS.has(raw.budget) ? (raw.budget as RecallChannelDepth) : "low";
  const cap =
    typeof raw.max_tokens === "number" && Number.isInteger(raw.max_tokens) && raw.max_tokens > 0 ? raw.max_tokens : null;
  const promptOn = cfg.backgroundRecall === true;
  const assistantOn = promptOn && cfg.backgroundRecallFromAssistant === true;
  return {
    configured: false,
    allOff: false,
    sync: { depth, maxTokens: cap },
    // B and C REPLACE each other in the pre-channel topology: opting into the assistant text is not
    // also opting into the prompt one, which is why C's opt-in resolves B to `off`.
    backgroundPrompt: { depth: promptOn && !assistantOn ? "low" : "off", maxTokens: cap },
    backgroundAssistant: { depth: assistantOn ? "low" : "off", maxTokens: cap },
  };
}

/** One channel as a word, for the text report: depth plus cap, or the fact that it does not run. */
function channelText(label: string, channel: StatusChannel): string {
  return channel.depth === "off"
    ? `${label} off`
    : `${label} ${channel.depth}, ${channel.maxTokens === null ? "cap none" : `cap ${channel.maxTokens}`}`;
}

export function formatStatus(report: MemoryStatusReport): string {
  const target = report.bankId === "" ? "(no bank — disabled or opted out here)" : report.bankId;
  const state =
    report.state === "available"
      ? "available"
      : report.state === "unavailable"
        ? `unavailable (${report.reason ?? "unknown"})`
        : report.state === "disabled"
          ? "disabled (memory is off for this directory)"
          : "no-bank (not opted in here)";
  const policy = report.policy;
  const types =
    policy.types === "unknown"
      ? "types unknown"
      : policy.types === null
        ? "types all"
        : `types ${policy.types.join("+")}`;
  const cap = policy.maxTokens === "unknown" ? "cap unknown" : policy.maxTokens === null ? "cap none" : `cap ${policy.maxTokens} tokens`;
  const channels = report.channels;
  // With channel A off NOTHING is sent, so the legacy body below is the file's record rather than a
  // policy in force: a budget printed beside "all channels off" would be the same lie this line
  // exists to end.
  const policyNote = channels.configured && channels.sync.depth === "off" ? " · channel A off, not sent" : "";
  const channelsLine = channels.allOff
    ? "  channels  all off — automatic memory off"
    : `  channels  ${channelText("sync", channels.sync)} · ${channelText("background prompt", channels.backgroundPrompt)} · ${channelText("background assistant", channels.backgroundAssistant)}`;
  const lines = [
    `hindsight status · ${report.directory}`,
    `  repo      ${target}`,
    `  memory    ${state}`,
    `  policy    ${policy.autoInject}${policy.everyTurn ? " · every message" : " · first prompt"} · ${types} · budget ${policy.budget} · ${cap}${policyNote}`,
    channelsLine,
  ];
  if (report.bank) {
    const count = (value: number | null) => (value === null ? "—" : String(value));
    lines.push(
      `  facts     observations ${count(report.bank.nodes.observation)} · world ${count(report.bank.nodes.world)} · experience ${count(report.bank.nodes.experience)}`,
    );
    lines.push(
      `  records   documents ${count(report.bank.totalDocuments)} · pending ${count(report.bank.pendingOperations)} · last write ${stamp(report.bank.lastMemoryWriteAt ?? undefined)}`,
    );
  } else {
    lines.push(`  facts     — (nothing was read; this is not an empty bank)`);
  }
  return lines.join("\n");
}

export async function collectBanks(deps: InspectDeps): Promise<BanksReport> {
  const listed = await deps.api.banks();
  // Read-only filter over one listing the server answers whole: the rows outside the policy are
  // dropped here and never reach the caller. The listing endpoint itself takes no bank filter, so
  // this is where "what may I see" becomes "what is shown".
  const managed = listed.banks.filter((bank) => isBankAllowed(deps.policy, bank.bankId));
  const shown = managed.slice().sort((a, b) => (b.lastWriteAt ?? "").localeCompare(a.lastWriteAt ?? ""));
  // `hidden` is the server's own total minus the rows this report can show. Using the listing
  // window length would under-count every bank beyond the first page; `total` is already the
  // number `formatBanks` prints, and the sibling library surface derives it the same way.
  return { total: listed.total, shown, hidden: Math.max(0, listed.total - shown.length) };
}

export async function collectBank(deps: InspectDeps, bankId: string): Promise<BankDetail> {
  // Before the first request: an id outside the policy must cost no network traffic at all.
  assertBankReadable(deps.policy, bankId);
  const listed = await deps.api.banks().catch(() => null);
  const row = listed?.banks.find((bank) => bank.bankId === bankId);
  const [documents, pages, activeOps] = await Promise.all([
    deps.api.documentCount(bankId).catch(() => null),
    deps.api.pages(bankId).catch(() => null),
    deps.api.activeOperations(bankId).catch(() => null),
  ]);
  return {
    bankId,
    // The listing carries the fact count: no row means no answer, not an empty bank.
    factCount: row ? row.factCount : null,
    createdAt: row?.createdAt,
    lastWriteAt: row?.lastWriteAt,
    mission: row?.mission,
    documents: documents ?? null,
    // A rejected tree read is "could not ask", not "no pages": `[]` here printed "none yet" for a
    // bank the report never read.
    pages: pages ?? null,
    activeOps,
  };
}

/** One listing of a bank's documents, with the filter that produced it kept for the header. */
export interface DocumentsReport {
  bankId: string;
  /** Rows matching the filter on the server — not the bank's size. */
  total: number;
  shown: DocumentRow[];
  limit: number;
  tags: string[];
  q?: string;
}

export async function collectDocuments(
  deps: InspectDeps,
  request: { bankId: string; limit: number; tags: string[]; q?: string },
): Promise<DocumentsReport> {
  assertBankReadable(deps.policy, request.bankId);
  const { total, items } = await deps.api.documents(request.bankId, {
    limit: request.limit,
    tags: request.tags,
    ...(request.q === undefined ? {} : { q: request.q }),
  });
  return {
    bankId: request.bankId,
    total,
    shown: items,
    limit: request.limit,
    tags: request.tags,
    ...(request.q === undefined ? {} : { q: request.q }),
  };
}

export async function collectDoctor(deps: InspectDeps): Promise<DoctorReport> {
  const files = logFiles(deps);
  const pluginText = readTail(files.plugin);
  // The LAST bind event, whatever its kind. A failure earlier in the tail (a test run shares this
  // log, and so does every restart) says nothing about the plugin that is running NOW; the older
  // code preferred any failure over a later success and reported a healthy plugin as "FAILED".
  const bindEvent = lastBindEvent(pluginText);
  let logBytes: number | undefined;
  try {
    logBytes = statSync(files.plugin).size;
  } catch {
    logBytes = undefined;
  }
  const diag = lastJsonField(readTail(files.diag), "event");
  const usage = lastJsonField(readTail(files.usage), "bank");
  const listed = await deps.api.banks().catch(() => null);
  return {
    configFile: configFileOf(deps),
    configPresent: existsSync(configFileOf(deps)),
    plugin: {
      serverMode: deps.cfg.serverMode,
      apiUrl: deps.cfg.apiUrl,
      disabled: deps.cfg.disabled,
      hostOverrides: (process.env.HINDSIGHT_HOST_OVERRIDES ?? "").trim() !== "",
    },
    daemonHealthy: await deps.api.health().catch(() => false),
    bind: bindEvent?.kind === "failed"
      ? { error: oneLine(bindEvent.line.split("failed to bind:").at(-1), 160), logBytes }
      : bindEvent?.kind === "bound"
        ? { at: bindEvent.line.match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/)?.[0], logBytes }
        : { logBytes },
    diag: diag ? { at: diag.at, event: diag.value } : null,
    usage: usage ? { at: usage.at, bank: usage.value } : null,
    files,
    banks: listed
      ? { total: listed.total, mine: listed.banks.filter((bank) => isBankAllowed(deps.policy, bank.bankId)).length }
      : null,
  };
}

/** One line of `hindsight_sync_status`, for the overview. */
function syncLine(sync: SyncStatus): string {
  const deepen = sync.gitDiffTarget === null ? `${sync.gitDiffDocs}` : `${sync.gitDiffDocs}/${sync.gitDiffTarget}`;
  const survey =
    sync.surveyBaseline === null
      ? "survey none"
      : `survey ${sync.surveyCommitsBehind === null ? sync.surveyDocs : `${sync.surveyCommitsBehind} behind`}`;
  return [
    sync.synced ? "synced" : "not synced yet",
    `gitlog ${sync.gitlogPresent ? "yes" : "no"}`,
    `deepen ${deepen}`,
    `chats ${sync.chatDocs}`,
    `pages ${sync.pagesCount}`,
    survey,
    `ops ${sync.activeOps === null ? "—" : sync.activeOps}`,
  ].join(" · ");
}

export function formatBanks(report: BanksReport): string {
  const head = `Hindsight banks · ${report.shown.length} managed here (of ${report.total} on this server)`;
  if (report.shown.length === 0) {
    return `${head}\nno bank managed here yet — open a repository with the plugin installed and its first session seeds one`;
  }
  const rows: string[][] = [["BANK", "FACTS", "CREATED", "LAST WRITE"]];
  for (const bank of report.shown) {
    rows.push([bank.bankId, bank.factCount === null ? "—" : String(bank.factCount), stamp(bank.createdAt), stamp(bank.lastWriteAt)]);
  }
  // A COUNT, not a listing and not a way to widen: the other banks on the server are other
  // profiles' memories, and this report can neither show them nor offer a flag that would.
  const tail = report.hidden > 0 ? `\n${report.hidden} more bank(s) on this server are not managed by this profile` : "";
  return [head, "", ...columns(rows), tail].join("\n").trimEnd();
}

export function formatOverview(overview: Overview): string {
  const lines = ["hindsight · dsh memory"];
  const endpoint = overview.disabled
    ? "memory is OFF for this directory"
    : `${overview.serverMode} · ${overview.apiUrl}`;
  lines.push(`  plugin    ${endpoint}${overview.daemonHealthy ? " · daemon healthy" : " · daemon NOT answering"}`);
  const target = overview.bankId === "" ? "(no bank — disabled or opted out here)" : overview.bankId;
  lines.push(`  repo      ${overview.directory} → ${target}`);
  if (overview.records) {
    const sync = overview.sync;
    const count = (value: number | null) => (value === null ? "—" : String(value));
    lines.push(
      `  records   ${count(overview.records.facts)} facts · ${count(overview.records.documents)} documents · ` +
        `${count(overview.records.pages)} knowledge pages · last write ${stamp(overview.records.lastWriteAt)}`,
    );
    if (sync) lines.push(`  sync      ${syncLine(sync)}`);
    else lines.push(`  sync      — (nothing answered; the session has not seeded this bank yet?)`);
  } else {
    lines.push(`  records   — memory is off for this directory`);
  }
  lines.push(
    overview.projects
      ? `  projects  ${overview.projects.mine} bank(s) managed here, ${overview.projects.total} total — /hindsight banks`
      : `  projects  — (the server did not answer)`,
  );
  lines.push(`  config    ${overview.configFile}`);
  lines.push(`  logs      ${overview.logsDir}`);
  return lines.join("\n");
}

export function formatBank(bank: BankDetail): string {
  const lines = [
    `bank       ${bank.bankId}`,
    `created    ${stamp(bank.createdAt)}`,
    `written    ${stamp(bank.lastWriteAt)}   (${bank.factCount === null ? "—" : bank.factCount} facts)`,
    `documents  ${bank.documents === null ? "—" : bank.documents}`,
    `operations ${bank.activeOps === null ? "— (the server did not answer)" : `${bank.activeOps} still running`}`,
  ];
  if (bank.pages === null) lines.push(`pages      — (the server did not answer)`);
  else if (bank.pages.length === 0) lines.push(`pages      none yet`);
  else {
    const names = bank.pages.slice(0, 6).join(", ");
    lines.push(`pages      ${bank.pages.length} — ${names}${bank.pages.length > 6 ? ", …" : ""}`);
  }
  if (bank.mission) lines.push(`mission    ${oneLine(bank.mission, 160)}`);
  return lines.join("\n");
}

export function formatDocuments(report: DocumentsReport): string {
  const filters = [
    report.tags.length > 0 ? `tags ${report.tags.join(" + ")} (all)` : undefined,
    report.q === undefined ? undefined : `q "${report.q}"`,
  ].filter((part): part is string => part !== undefined);
  const head = `Hindsight documents · ${report.bankId}${filters.length > 0 ? ` · ${filters.join(" · ")}` : ""}`;
  if (report.shown.length === 0) {
    return `${head}\nno documents match — nothing in this bank carries those filters`;
  }
  const rows: string[][] = [["UPDATED", "DOCUMENT", "TAGS"]];
  for (const document of report.shown) {
    rows.push([stamp(document.updatedAt), document.id, document.tags.join(" ") || "—"]);
  }
  const more =
    report.total > report.shown.length
      ? `\nshowing ${report.shown.length} of ${report.total} — raise --limit (max ${MAX_DOCUMENT_LIMIT})`
      : "";
  return [head, "", ...columns(rows), more].join("\n").trimEnd();
}

export function formatDoctor(report: DoctorReport): string {
  const files = report.files;
  const bind = report.bind?.error
    ? `FAILED — ${report.bind.error}  (see ${files.plugin}; restart dsh after a rebuild)`
    : report.bind?.at
      ? `last "memory plugin bound" ${stamp(report.bind.at)} · plugin.log ${bytes(report.bind.logBytes)}`
      : `NO "memory plugin bound" in ${files.plugin} — this plugin is not binding`;
  return [
    "hindsight doctor",
    `  config    ${report.configFile} (${report.configPresent ? "present" : "absent — defaults + environment"})`,
    `  plugin    ${report.plugin.disabled ? "disabled" : report.plugin.serverMode} · ${report.plugin.apiUrl}` +
      `${report.plugin.hostOverrides ? " · host overrides published" : ""}`,
    `  daemon    ${report.daemonHealthy ? "healthy" : "NOT answering"}`,
    `  bind      ${bind}`,
    `  diag      ${report.diag ? `last event ${report.diag.event ?? "?"} at ${stamp(report.diag.at)}` : "no events"}`,
    `  usage     ${report.usage ? `last turn ${stamp(report.usage.at)} in ${report.usage.bank ?? "?"}` : "no turns recorded"}`,
    `  banks     ${report.banks ? `${report.banks.mine} managed here (${report.banks.total} total)` : "— (the server did not answer)"}`,
    `  logs      ${files.plugin} · ${files.diag} · ${files.usage}`,
  ].join("\n");
}

export type InspectData =
  | { kind: "overview"; overview: Overview }
  | { kind: "banks"; banks: BanksReport }
  | { kind: "bank"; bank: BankDetail }
  | { kind: "documents"; documents: DocumentsReport }
  | { kind: "status"; status: MemoryStatusReport }
  | { kind: "doctor"; doctor: DoctorReport };

/**
 * Gather one report. Returns `null` for the requests that carry no data (help, a bad argument) —
 * the callers print the usage text for those.
 */
export async function collectInspect(deps: InspectDeps, request: InspectRequest): Promise<InspectData | null> {
  switch (request.kind) {
    case "overview":
      return { kind: "overview", overview: await collectOverview(deps) };
    case "banks":
      return { kind: "banks", banks: await collectBanks(deps) };
    case "bank":
      return { kind: "bank", bank: await collectBank(deps, request.bankId) };
    case "documents":
      return { kind: "documents", documents: await collectDocuments(deps, request) };
    case "status":
      return { kind: "status", status: await collectStatus(deps) };
    case "doctor":
      return { kind: "doctor", doctor: await collectDoctor(deps) };
    default:
      return null;
  }
}

/** Render collected data as the text both front doors show. */
export function formatInspect(data: InspectData): string {
  switch (data.kind) {
    case "overview":
      return formatOverview(data.overview);
    case "banks":
      return formatBanks(data.banks);
    case "bank":
      return formatBank(data.bank);
    case "documents":
      return formatDocuments(data.documents);
    case "status":
      return formatStatus(data.status);
    case "doctor":
      return formatDoctor(data.doctor);
  }
}

/** Collect and render in one step, for callers that only want the text. */
export async function runInspect(deps: InspectDeps, request: InspectRequest): Promise<string> {
  const data = await collectInspect(deps, request);
  return data === null ? HELP_TEXT : formatInspect(data);
}
