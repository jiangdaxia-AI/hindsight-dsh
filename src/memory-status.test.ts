/**
 * `/hindsight status` — the read-only readiness report.
 *
 * The invariants this file exists for:
 *
 *  1. The subcommand is REAL. It was advertised by the CLI help while `parseInspectInput` fell
 *     through to `invalid`, so the one surface a user reaches for when memory looks wrong answered
 *     "unknown option".
 *  2. NO WIDENING. A disabled context, an opted-out directory and a bank-less context answer before
 *     any request is built — the report must cost zero network traffic there.
 *  3. ZERO IS NOT UNKNOWN. A counter the server reported as 0 is printed as 0; one it did not report
 *     (or reported as a string) is printed as unknown, never as an empty bank.
 *  4. NO SECRETS. A response body carrying a token or a path must not reach the report.
 */
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import {
  collectInspect,
  collectStatus,
  formatInspect,
  parseInspectInput,
  type InspectApi,
  type InspectDeps,
  type InspectTransport,
  createInspectApi,
} from "./inspect";
import { bankPolicyOf } from "./bank-policy";

/** One executed request, as the transport saw it. */
interface Call {
  method: string;
  url: string;
  tolerate: number[];
  timeoutMs: number | undefined;
}

function respond(status: number, body: unknown): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function depsOf(
  api: InspectApi,
  over: Partial<InspectDeps> & { disabled?: boolean; bankId?: string } = {}
): InspectDeps {
  const cfg = resolveConfig({
    apiUrl: "http://127.0.0.1:9077",
    bankId: "coding-agent::demo",
    ...(over.disabled === true ? { disabled: true } : {}),
    ...(over.cfg ? { ...over.cfg, sessionContext: over.cfg.sessionContext.map(ref => `${ref.kind}:${ref.ref}`) } : {}),
  });
  const bankId = over.bankId === undefined ? "coding-agent::demo" : over.bankId;
  return {
    api,
    policy: bankPolicyOf(cfg, bankId),
    cfg,
    directory: "/work/demo",
    bankId,
    ...over,
    ...(over.cfg ? { cfg } : {}),
  };
}

function transportOf(handler: (call: Call) => Response): {
  transport: InspectTransport;
  calls: Call[];
} {
  const calls: Call[] = [];
  return {
    calls,
    transport: {
      apiUrl: "http://127.0.0.1:9077",
      async req(method, url, _body, tolerate = [], timeoutMs) {
        const call = { method, url, tolerate, timeoutMs };
        calls.push(call);
        return handler(call);
      },
    },
  };
}

describe("the status subcommand is part of the grammar", () => {
  it("parses /hindsight status on both front doors", () => {
    expect(parseInspectInput("status")).toEqual({ kind: "status" });
    // The CLI hands argv words through the same parser; a bare word is the same request.
    expect(parseInspectInput("status ")).toEqual({ kind: "status" });
  });

  it("still refuses trailing words instead of guessing", () => {
    expect(parseInspectInput("status --all").kind).toBe("invalid");
    expect(parseInspectInput("status coding-agent::other").kind).toBe("invalid");
  });

  it("advertises status in the shared help text", async () => {
    const { HELP_TEXT } = await import("./inspect");
    expect(HELP_TEXT).toContain("/hindsight status");
    expect(HELP_TEXT).toContain("hindsight-dsh [status|banks|");
  });
});

describe("a disabled or bank-less context answers before any request", () => {
  it("reports disabled and never calls the transport", async () => {
    const { transport, calls } = transportOf(() => respond(200, {}));
    const report = await collectStatus(
      depsOf(createInspectApi(transport), { disabled: true })
    );
    expect(report.state).toBe("disabled");
    expect(report.bank).toBeNull();
    expect(calls).toEqual([]);
  });

  it("reports no-bank (opt-out) and never calls the transport", async () => {
    const { transport, calls } = transportOf(() => respond(200, {}));
    const report = await collectStatus(depsOf(createInspectApi(transport), { bankId: "" }));
    expect(report.state).toBe("no-bank");
    expect(report.bank).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("an enabled context reads one bounded stats document", () => {
  const body = {
    bank_id: "coding-agent::demo",
    total_nodes: 9,
    nodes_by_fact_type: { observation: 2, world: 0, experience: 7, other: 4 },
    total_documents: 3,
    pending_operations: 0,
    last_memory_write_at: "2026-12-01T10:00:00Z",
    // Fields outside the allowlist must not reach the report.
    observation_scopes: { secretish: true },
    api_token: "tok-should-not-appear",
  };

  it("issues exactly one GET on the current bank, with the inspect deadline", async () => {
    const { transport, calls } = transportOf(() => respond(200, body));
    await collectStatus(depsOf(createInspectApi(transport)));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toBe(
      "http://127.0.0.1:9077/v1/default/banks/coding-agent%3A%3Ademo/stats"
    );
    // No query string: this report never asks the server to filter, widen or explain.
    expect(calls[0]?.url).not.toContain("?");
    expect(calls[0]?.timeoutMs).toBe(10_000);
    // A rate limit is an ANSWER for this report ("unavailable"), not a reason to sleep and retry.
    expect(calls[0]?.tolerate).toContain(429);
    expect(calls[0]?.tolerate).toContain(404);
  });

  it("keeps zero, unknown and unreported counters apart", async () => {
    const { transport } = transportOf(() => respond(200, body));
    const report = await collectStatus(depsOf(createInspectApi(transport)));
    expect(report.state).toBe("available");
    expect(report.bank?.nodes).toEqual({ observation: 2, world: 0, experience: 7 });
    expect(report.bank?.totalDocuments).toBe(3);
    expect(report.bank?.pendingOperations).toBe(0);
    expect(report.bank?.lastMemoryWriteAt).toBe("2026-12-01T10:00:00Z");
  });

  it("does not turn a missing or malformed field into zero", async () => {
    const { transport } = transportOf(() =>
      respond(200, {
        nodes_by_fact_type: { observation: "lots", world: 4 },
        total_documents: null,
        pending_operations: 1.5,
      })
    );
    const report = await collectStatus(depsOf(createInspectApi(transport)));
    expect(report.state).toBe("available");
    expect(report.bank?.nodes).toEqual({ observation: null, world: 4, experience: null });
    expect(report.bank?.totalDocuments).toBeNull();
    expect(report.bank?.pendingOperations).toBeNull();
    expect(report.bank?.lastMemoryWriteAt).toBeNull();
  });

  it("reports a 404 as unavailable, never as an empty bank", async () => {
    const { transport } = transportOf(() => new Response("not found", { status: 404 }));
    const report = await collectStatus(depsOf(createInspectApi(transport)));
    expect(report.state).toBe("unavailable");
    expect(report.reason).toBe("not-found");
    expect(report.bank).toBeNull();
  });

  it("reports a rate limit as unavailable without retrying", async () => {
    const { transport, calls } = transportOf(
      () => new Response("slow down", { status: 429, headers: { "retry-after": "1" } })
    );
    const report = await collectStatus(depsOf(createInspectApi(transport)));
    expect(report.state).toBe("unavailable");
    expect(report.reason).toBe("rate-limited");
    expect(calls).toHaveLength(1);
    expect(report.bank).toBeNull();
  });

  it("reports an unreadable answer as unavailable", async () => {
    const { transport } = transportOf(() => respond(200, "this is not json"));
    const report = await collectStatus(depsOf(createInspectApi(transport)));
    expect(report.state).toBe("unavailable");
    expect(report.reason).toBe("unreadable");
  });

  it("reports a local-settings view even when the server could not be read", async () => {
    const { transport } = transportOf(() => {
      throw new Error("ECONNREFUSED 127.0.0.1:9077");
    });
    const report = await collectStatus(depsOf(createInspectApi(transport)));
    expect(report.state).toBe("unavailable");
    // The truthful local half survives: a network failure must not blank the policy.
    expect(report.policy.autoInject).toBe("reflect");
    expect(report.bankId).toBe("coding-agent::demo");
  });
});

describe("the resolved automatic policy is typed, not echoed", () => {
  it("reports the runtime's defaults", async () => {
    const { transport } = transportOf(() => respond(404, ""));
    const report = await collectStatus(depsOf(createInspectApi(transport)));
    expect(report.policy).toEqual({
      autoInject: "reflect",
      everyTurn: false,
      types: ["observation"],
      budget: "low",
      maxTokens: 2000,
    });
  });

  it("reports configured values, and null types as every type", async () => {
    const { transport } = transportOf(() => respond(404, ""));
    const cfg = resolveConfig({
      apiUrl: "http://127.0.0.1:9077",
      bankId: "coding-agent::demo",
      autoInject: "recall",
      autoInjectEveryTurn: true,
      recallOptions: { types: null, budget: "high", max_tokens: 4096 },
    });
    const deps = depsOf(createInspectApi(transport), { cfg });
    const report = await collectStatus(deps);
    expect(report.policy).toEqual({
      autoInject: "recall",
      everyTurn: true,
      types: null,
      budget: "high",
      maxTokens: 4096,
    });
  });

  it("reports an unreadable override as unknown rather than guessing", async () => {
    const { transport } = transportOf(() => respond(404, ""));
    const cfg = resolveConfig({
      bankId: "coding-agent::demo",
      recallOptions: { types: ["world", 7], budget: "deep", max_tokens: -2 },
    });
    const report = await collectStatus(depsOf(createInspectApi(transport), { cfg }));
    expect(report.policy.types).toBe("unknown");
    expect(report.policy.budget).toBe("unknown");
    expect(report.policy.maxTokens).toBe("unknown");
  });

  it("honours a bank override resolved before the report", async () => {
    const { transport } = transportOf(() => respond(404, ""));
    const cfg = resolveConfig({
      bankId: "coding-agent::demo",
      recallOptions: { budget: "mid" },
    });
    // `applyBankConfig` already ran upstream; this asserts the report reads the resolved object.
    const report = await collectStatus(depsOf(createInspectApi(transport), { cfg }));
    expect(report.policy.budget).toBe("mid");
  });
});

describe("rendering", () => {
  const deps = (api: InspectApi): InspectDeps => depsOf(api);

  it("prints states, the policy line and per-class counts", async () => {
    const { transport } = transportOf(() =>
      respond(200, {
        nodes_by_fact_type: { observation: 12, world: 3 },
        total_documents: 4,
        pending_operations: 0,
        last_memory_write_at: "2026-12-01T10:00:00Z",
      })
    );
    const data = await collectInspect(deps(createInspectApi(transport)), { kind: "status" });
    expect(data?.kind).toBe("status");
    const text = formatInspect(data!);
    expect(text).toContain("memory    available");
    expect(text).toContain("types observation · budget low · cap 2000 tokens");
    expect(text).toContain("observations 12");
    expect(text).toContain("world 3");
    // Not reported is unknown — a dash, not a zero.
    expect(text).toContain("experience —");
    expect(text).toContain("pending 0");
  });

  it("says what is unknown instead of printing a fabricated scoreboard", async () => {
    const { transport } = transportOf(() => new Response("", { status: 404 }));
    const data = await collectInspect(deps(createInspectApi(transport)), { kind: "status" });
    const text = formatInspect(data!);
    expect(text).toContain("memory    unavailable (not-found)");
    expect(text).not.toContain("observations 0");
    // The policy half is still printed: it is local truth, not a server claim.
    expect(text).toContain("reflect");
  });

  it("never prints a token or a path from the response body", async () => {
    const { transport } = transportOf(() =>
      respond(200, {
        nodes_by_fact_type: { observation: 1 },
        api_token: "tok-sentinel-9f2",
        note: "/home/someone/.hindsight/coding-agent.json",
      })
    );
    const data = await collectInspect(deps(createInspectApi(transport)), { kind: "status" });
    const text = formatInspect(data!);
    const json = JSON.stringify(data);
    for (const sentinel of ["tok-sentinel-9f2", "/home/someone", "coding-agent.json"]) {
      expect(text).not.toContain(sentinel);
      expect(json).not.toContain(sentinel);
    }
  });
});

describe("the legacy reports are untouched", () => {
  it("still defaults to the overview", async () => {
    const { transport, calls } = transportOf((call) =>
      call.url.endsWith("/health") ? respond(200, { status: "healthy" }) : respond(200, {})
    );
    await collectInspect(depsOf(createInspectApi(transport)), { kind: "overview" });
    // The overview asks more than one question; status is the ONE-request report.
    expect(calls.length).toBeGreaterThan(1);
  });
});
