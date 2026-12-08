/**
 * A cleared recall cap must reach the wire as NO `max_tokens`, in every mode.
 *
 * WHY THIS FILE EXISTS. The README, the settings schema and the page's own help all promise that a
 * cap of 0 sends no `max_tokens` at all, so the server's default applies. The client merges
 * `DEFAULT_RECALL_OPTIONS` (which carries `max_tokens: 2000`) under whatever body it is handed, so
 * "no cap" cannot be expressed by absence alone — `recallOmit` is the list it deletes after that
 * merge. 0.4.0 armed that list only in CHANNEL mode (where the synchronous channel happened to
 * rewrite the body), so:
 *
 *   - a profile with no channel key at all — every profile that predates 0.4.0 — sent 2000 for a
 *     cap the settings page had deliberately cleared (`toRuntimeConfig` omits the key, by design
 *     and by test: a choice is not sent as a sentinel 0);
 *   - a hand-written `"max_tokens": 0` was written straight onto the wire as a literal 0.
 *
 * The resolved body is the only place the omission exists, so the resolver records it in
 * `recallOmit` unconditionally (both in `resolveConfig` and in the bank/path merge), and an
 * explicit 0 is dropped from the body on the way.
 *
 * The client is the REAL `HindsightClient` and the server is a real socket, because the defect was
 * in what the constructor does after the body is handed to it.
 */
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { applyBankConfig, loadConfig, resolveConfig, type RawConfig } from "../vendor/coding-agents/src/core/config";
import { toRuntimeConfig } from "./settings";

const dirs: string[] = [];
let server: Server | undefined;
let base = "";
const bodies: unknown[] = [];

/** A real socket that records the body of every POST and answers one fact. */
function startServer(): Promise<void> {
  if (server) return Promise.resolve();
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        try {
          bodies.push(JSON.parse(raw));
        } catch {
          bodies.push(raw);
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ results: [{ text: "fact" }] }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server!.address();
      base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
      resolve();
    });
  });
}

/** A shared config file holding one harness section, as the plugin's own file would. */
function fileWith(body: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "hindsight-cap-"));
  dirs.push(dir);
  const path = join(dir, "coding-agent.json");
  writeFileSync(path, JSON.stringify({ harnesses: { dsh: { bankId: "probe-bank", apiUrl: base, ...body } } }));
  return path;
}

/** The body the real client puts on the wire for one recall, given a resolved config. */
async function wireBody(cfg: { recallOptions: Record<string, unknown>; recallOmit: string[] }): Promise<Record<string, unknown>> {
  await startServer();
  bodies.length = 0;
  const client = new HindsightClient({
    apiUrl: base,
    bank: "probe-bank",
    recallOptions: cfg.recallOptions,
    recallOmit: cfg.recallOmit,
  });
  await client.recallObservations("q", { timeoutMs: 2000 });
  return bodies[0] as Record<string, unknown>;
}

afterAll(() => {
  server?.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("a cap the settings page cleared reaches the wire as no cap", () => {
  it("omits max_tokens when no channel key is configured", async () => {
    // THE DEFECT: the page's cap 0 is projected as an absent key (deliberately — see
    // settings.test.ts), the file still says 2000, and the client put its own 2000 back.
    const path = fileWith({ recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 } });
    const overrides = toRuntimeConfig({
      ownedFields: JSON.stringify(["autoRecallTypes", "autoRecallBudget", "autoRecallMaxTokens"]),
      autoRecallTypes: "observation" as never,
      autoRecallBudget: "low" as never,
      autoRecallMaxTokens: 0,
      recallOptionsBase: "",
    });
    expect("max_tokens" in (overrides.recallOptions ?? {})).toBe(false);
    // ...so the projection states the omission instead of a sentinel (settings.test.ts pins that
    // the value itself never travels), and the runtime turns that into the client's delete list.
    expect(overrides.recallOmit).toEqual(["max_tokens"]);
    const cfg = loadConfig({ harness: "dsh", path, overrides });
    expect(cfg.recallOmit).toEqual(["max_tokens"]);
    const body = await wireBody(cfg);
    expect("max_tokens" in body).toBe(false);
    // The rest of the choice is still on the wire: this is a cleared CAP, not a cleared policy.
    expect(body.types).toEqual(["observation"]);
    expect(body.budget).toBe("low");
  });

  it("drops a literal 0 from the file instead of sending a zero-token recall", async () => {
    const path = fileWith({ recallOptions: { types: ["observation"], budget: "mid", max_tokens: 0 } });
    const cfg = loadConfig({ harness: "dsh", path });
    expect(cfg.recallOmit).toEqual(["max_tokens"]);
    const body = await wireBody(cfg);
    expect("max_tokens" in body).toBe(false);
    expect(body.budget).toBe("mid");
  });

  it("keeps a cap that IS set, so the fix cannot turn every profile uncapped", async () => {
    const path = fileWith({ recallOptions: { types: ["observation"], budget: "low", max_tokens: 4000 } });
    const cfg = loadConfig({ harness: "dsh", path });
    expect(cfg.recallOmit).toEqual([]);
    const body = await wireBody(cfg);
    expect(body.max_tokens).toBe(4000);
  });

  it("still sends the documented 2000 when nothing ever chose a cap", async () => {
    // The other half of the fix, and the reason it cannot be "an absent key means no cap": a
    // config that never configured one keeps the default it always had. Only a CLEARED cap sends
    // none, and clearing it is what has to be stated — a file's `0`, or the page's omitted key
    // declared through `recallOmit`.
    const path = fileWith({ recallOptions: { types: ["observation"], budget: "low" } });
    const cfg = loadConfig({ harness: "dsh", path });
    expect(cfg.recallOmit).toEqual([]);
    const body = await wireBody(cfg);
    expect(body.max_tokens).toBe(2000);
  });

  it("leaves a config with no automatic body alone", () => {
    const cfg = resolveConfig({ apiUrl: base, bankId: "coding-agent::demo" } as RawConfig);
    expect(cfg.recallOmit).toEqual([]);
    expect("max_tokens" in cfg.recallOptions).toBe(false);
  });

  it("carries the omission through a bank section that only re-derives a channel", async () => {
    // The merge path resolves its own body, so it has to reach the same answer — otherwise a
    // `banks.<id>` section (which every entry point applies) resurrected the client's 2000.
    const cfg = resolveConfig({
      apiUrl: base,
      bankId: "coding-agent::demo",
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 0 },
      banks: { "coding-agent::demo": { backgroundPromptDepth: "low" } },
    } as RawConfig);
    const { cfg: scoped } = applyBankConfig(cfg, "coding-agent::demo");
    expect(scoped.recallOmit).toEqual(["max_tokens"]);
    expect("max_tokens" in scoped.recallOptions).toBe(false);
    const body = await wireBody(scoped);
    expect("max_tokens" in body).toBe(false);
    expect(body.budget).toBe("low");
  });

  it("still omits the cap in channel mode", async () => {
    const cfg = resolveConfig({
      apiUrl: base,
      bankId: "coding-agent::demo",
      recallOptions: { types: ["observation"], budget: "low", max_tokens: 2000 },
      syncRecallDepth: "high",
      syncRecallMaxTokens: 0,
    } as RawConfig);
    expect(cfg.recallOmit).toEqual(["max_tokens"]);
    const body = await wireBody(cfg);
    expect("max_tokens" in body).toBe(false);
    expect(body.budget).toBe("high");
  });
});
