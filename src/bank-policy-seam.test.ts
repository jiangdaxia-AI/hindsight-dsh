/**
 * The resolver → policy seam, against the REAL resolver.
 *
 * `bank-policy.test.ts` builds a policy from hand-written `bankId`/`manageBanks` literals, so it
 * cannot see what the runtime actually hands over. That is where the review's second defect lived:
 * `applyBankConfig` keeps the DERIVED id when a context is switched off (`optInOnly` outside its
 * list, `paths.<dir>.disabled`, `banks.<id>.disabled`) and returns `disabled: true` beside it, so a
 * policy built from the id alone made every per-repo opt-out deletable.
 *
 * This file calls `resolveHostMemory` — the same function the host and CLI use — with the resolved
 * config as its host-override layer, so the config file never has to exist. `HINDSIGHT_CONFIG`
 * points at a path inside a temp directory BEFORE the runtime is imported (see `beforeAll`), so a
 * real `~/.hindsight/coding-agent.json` on the machine running the tests cannot leak in.
 *
 * Every dynamic import is deliberate: module-level imports would evaluate `CONFIG_PATH` before the
 * environment is set.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RawConfig } from "../vendor/coding-agents/src/core/config";
import type { BankAdminDeps } from "./bank-admin";

const root = mkdtempSync(join(tmpdir(), "dsh-bank-seam-"));
const directory = join(root, "a-repository");

let resolveHostMemory: typeof import("../vendor/coding-agents/src/core/host-client").resolveHostMemory;
let bankAdminDepsOf: typeof import("./bank-admin").bankAdminDepsOf;
let handleLibraryRequest: typeof import("./bank-admin").handleLibraryRequest;

beforeAll(async () => {
  process.env.HINDSIGHT_CONFIG = join(root, "no-such-config.json");
  ({ resolveHostMemory } = await import("../vendor/coding-agents/src/core/host-client"));
  ({ bankAdminDepsOf, handleLibraryRequest } = await import("./bank-admin"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  delete process.env.HINDSIGHT_CONFIG;
});

/** The deps the host would build for this directory, from the real resolver. */
function seam(overrides: RawConfig): { bankId: string; deps: BankAdminDeps; disabled: boolean } {
  const memory = resolveHostMemory("dsh", directory, overrides);
  return { bankId: memory.bankId, deps: bankAdminDepsOf(memory), disabled: memory.cfg.disabled };
}

/** A delete request exactly as the page sends it. */
function deleteRequest(bankId: string): Request {
  return new Request("http://dsh.internal/api/hindsight/libraries", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "delete", bankId, confirmBankId: bankId }),
  });
}

describe("a live context", () => {
  it("policies the resolved bank as current and readable", () => {
    const { bankId, deps, disabled } = seam({ bankId: "coding-agent::seam" });
    expect(disabled).toBe(false);
    expect(bankId).toBe("coding-agent::seam");
    expect(deps.currentBank()).toBe("coding-agent::seam");
    expect(deps.allowedBanks()).toEqual(["coding-agent::seam"]);
  });
});

describe("a switched-off context keeps no delete authority", () => {
  const CASES: Array<[string, Pick<RawConfig, "optInOnly" | "optInPaths" | "paths" | "banks">]> = [
    ["optInOnly outside its list", { optInOnly: true, optInPaths: [join(root, "some-other-repo")] }],
    ["paths.<dir>.disabled", { paths: { [directory]: { disabled: true } } }],
    ["banks.<id>.disabled", { banks: { "coding-agent::seam": { disabled: true } } }],
  ];

  for (const [name, off] of CASES) {
    it(`${name}: the resolver keeps the id, the policy refuses it`, async () => {
      const { bankId, deps, disabled } = seam({ bankId: "coding-agent::seam", ...off });
      // This is the resolved state that used to fool the policy: disabled, with the id still set.
      expect(disabled).toBe(true);
      expect(bankId).toBe("coding-agent::seam");
      expect(deps.currentBank()).toBe("");
      expect(deps.allowedBanks()).toEqual([]);
      // And the route refuses the delete before it builds a request.
      const asked: string[] = [];
      const answer = await handleLibraryRequest(deleteRequest("coding-agent::seam"), {
        ...deps,
        transport: () => ({
          apiUrl: "http://127.0.0.1:1/",
          req: async (method, url) => {
            asked.push(`${method} ${url}`);
            return new Response("{}");
          },
        }),
      });
      expect(answer.status).toBe(403);
      expect(asked).toEqual([]);
    });
  }

  it("a global disabled switch is the same answer", () => {
    const { deps, disabled } = seam({ bankId: "coding-agent::seam", disabled: true });
    expect(disabled).toBe(true);
    expect(deps.currentBank()).toBe("");
    expect(deps.allowedBanks()).toEqual([]);
  });

  it("still reads an explicit manageBanks grant, and still cannot delete it", () => {
    const { deps } = seam({
      bankId: "coding-agent::seam",
      disabled: true,
      manageBanks: ["team-knowledge"],
    });
    expect(deps.currentBank()).toBe("");
    expect(deps.allowedBanks()).toEqual(["team-knowledge"]);
  });
});
