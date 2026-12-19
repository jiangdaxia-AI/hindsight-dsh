/**
 * REGRESSION (DSH-TM-07) — the session cache carries private page metadata and must not be world-readable.
 *
 * THE CONTRACT. The project's posture for this content class already exists: the spawn-credential
 * file is created 0600 and chmod'ed on every write (host.ts), and the runtime docs call bank content
 * private. `writeSessionCache` writes the whole synthesis (`reflectAnswer`) to a predictable
 * `${tmpdir()}/hindsight-<harness>/<sessionId>.json`, but `writeFileAtomic` used default modes: the
 * file landed 0644, another local user could read a session's synthesized memory, and a rewrite even
 * DOWNGRADED an operator-hardened 0600 file because the atomic replace created a fresh default-mode
 * one.
 */
import { chmodSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sessionCacheFile, writeSessionCache } from "../vendor/coding-agents/src/core/session-cache";

const roots: string[] = [];
function freshRoot(): string {
  const root = join(tmpdir(), `tm07-${process.pid}-${Math.random().toString(36).slice(2)}`);
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("DSH-TM-07 the session cache keeps page metadata private", () => {
  it("creates the cache directory 0700 and the cache file 0600", () => {
    const root = freshRoot();
    const file = join(root, "hindsight-dsh", "sess-1.json");
    writeSessionCache(file, { pages: { atTurn: 1, list: [] } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "hindsight-dsh")).mode & 0o777).toBe(0o700);
  });

  it("does not downgrade a file an operator already hardened", () => {
    const root = freshRoot();
    const file = join(root, "hindsight-dsh", "sess-2.json");
    mkdirSync(join(root, "hindsight-dsh"), { recursive: true });
    writeFileSync(file, "{}", { mode: 0o600 });
    chmodSync(file, 0o600);
    writeSessionCache(file, { pages: { atTurn: 2, list: [] } }); // the next turn's rewrite
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("control: the session path is still the documented per-session file", () => {
    expect(sessionCacheFile("dsh", "sess-3")).toBe(join(tmpdir(), "hindsight-dsh", "sess-3.json"));
  });
});
