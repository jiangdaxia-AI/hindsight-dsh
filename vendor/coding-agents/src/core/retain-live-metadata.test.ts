/**
 * Per-turn write-back, at the TRANSPORT boundary: what a retain actually puts on the wire.
 *
 * WHY THIS EXISTS. `retainSessions` (dsh: on by default) writes the completed turn back through
 * `retainLiveSession`; the provenance a memory carries — `agent_identity=dsh` from
 * `retainMetadata`, the built-in `source:chat` / `harness:dsh` tags, the `conversation:<id>`
 * document id — is assembled in several layers. A regression there is invisible: the document
 * still arrives and extraction still runs, it is just untraceable to the agent and session that
 * wrote it.
 *
 * THIS IS A MOCK, NOT A PERSISTENCE PROOF. The client below records the call instead of making
 * one; nothing here shows a server accepted the write, that extraction produced memories, or that
 * `append` mode activated. Those need two real turns and the bank's own records.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { retainLiveSession, type TransportTurn } from "./chat";
import type { HindsightClient } from "./hindsight";
import { buildRetainStamp } from "./retain-stamp";

let dir = "";
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "retain-live-"));
  for (const key of ["HINDSIGHT_DIAG_FILE", "HINDSIGHT_LOG_FILE", "HINDSIGHT_LOG_LEVEL"]) {
    savedEnv[key] = process.env[key];
  }
  process.env.HINDSIGHT_DIAG_FILE = join(dir, "diag.jsonl");
  process.env.HINDSIGHT_LOG_FILE = join(dir, "plugin.log");
  process.env.HINDSIGHT_LOG_LEVEL = "error";
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(dir, { recursive: true, force: true });
});

interface Captured {
  content: string;
  context: string;
  documentId: string;
  tags: string[];
  strategy: string;
  opts: Record<string, unknown>;
}

/** A transport that records one retain and answers the append probe with "no". */
function mockTransport() {
  const calls: Captured[] = [];
  const client = {
    bank: "hermes-personal",
    async retain(
      content: string,
      context: string,
      documentId: string,
      tags: string[],
      strategy: string,
      opts: Record<string, unknown> = {}
    ) {
      calls.push({ content, context, documentId, tags, strategy, opts });
    },
    async supportsAppendRetain() {
      return false;
    },
  } as unknown as HindsightClient;
  return { client, calls };
}

const TURNS: TransportTurn[] = [
  { role: "user", content: "enable recall on every message", timestamp: "2026-12-02T00:00:00Z" },
  { role: "assistant", content: "the knob is autoInjectEveryTurn", timestamp: "2026-12-02T00:00:05Z" },
];

describe("a live write-back's provenance", () => {
  it("carries the configured agent identity, the built-in tags and the session metadata", async () => {
    const { client, calls } = mockTransport();
    const stamp = buildRetainStamp(
      { retainMetadata: { agent_identity: "dsh" } },
      { directory: dir, harness: "dsh", bankId: "hermes-personal", sessionId: "sess-1" }
    );

    await retainLiveSession(client, "sess-1", TURNS, "2026-12-02T00:00:00Z", "dsh", { stamp });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.documentId).toBe("conversation:sess-1");
    expect(call.strategy).toBe("conversation");
    // Configured provenance FIRST, built-ins after — and never displaced by a template.
    expect(call.tags).toEqual(["source:chat", "harness:dsh"]);
    expect(call.opts.metadata).toEqual({
      agent_identity: "dsh",
      source: "chat",
      session_id: "sess-1",
      ref_id: "conversation:sess-1",
      harness: "dsh",
    });
    expect(call.opts.timestamp).toBe("2026-12-02T00:00:00Z");
    // The transcript itself, as JSONL with the REF-ID lead turn.
    expect(call.content.split("\n")).toHaveLength(3);
    expect(call.content).toContain("REF-ID: conversation:sess-1");
    expect(call.content).toContain("enable recall on every message");
  });

  it("does not lose the built-ins when a configured template collides with them", async () => {
    const { client, calls } = mockTransport();
    const stamp = buildRetainStamp(
      { retainMetadata: { agent_identity: "dsh", harness: "spoofed", source: "spoofed" } },
      { directory: dir, harness: "dsh", bankId: "hermes-personal", sessionId: "sess-2" }
    );

    await retainLiveSession(client, "sess-2", TURNS, "2026-12-02T00:00:00Z", "dsh", { stamp });

    expect(calls[0].opts.metadata).toMatchObject({ harness: "dsh", source: "chat" });
  });

  it("writes nothing for an empty transcript", async () => {
    const { client, calls } = mockTransport();
    await retainLiveSession(client, "sess-3", [], "2026-12-02T00:00:00Z", "dsh");
    expect(calls).toHaveLength(0);
  });
});
