/**
 * REGRESSION (the spawn-credential file's mode) — "0600" holds for an EXISTING file too.
 *
 * THE CONTRACT. host.ts promises "the 0600 file they read at their spawn boundary" and
 * spawn-credentials.ts "a 0600 file under ~/.hindsight/". The token was moved out of inherited
 * environment variables precisely so only that private file carries it.
 *
 * THE BUG. `writeFileSync(path, body, { mode: 0o600 })` applies the mode only when the file is
 * CREATED. A file left at 0644/0666 by an older build, a rotation or a manual touch kept its wider
 * mode while receiving the live bearer token, and nothing in the tree called chmod.
 *
 * Linux/macOS only: `mode` is not a security statement on win32. The content is asserted too, so a
 * chmod cannot "fix" this by damaging the payload.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "hindsight-mode-"));
const path = join(dir, ".spawn-credentials");
const TOKEN = "tok-tr09-9a2c";
const mode = () => statSync(path).mode & 0o777;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  if (statSync(path, { throwIfNoEntry: false })) unlinkSync(path);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Load the host module with the credential path pointed at this test's directory, then publish. */
async function publish(): Promise<void> {
  vi.resetModules();
  vi.stubEnv("HINDSIGHT_SPAWN_CREDENTIALS", path);
  const host = await import("./host");
  host.publishSpawnCredentials(TOKEN);
}

describe.skipIf(process.platform === "win32")("publishSpawnCredentials", () => {
  it("enforces 0600 on a pre-existing wider file without changing its content", async () => {
    writeFileSync(path, "{}");
    // `mode` at creation is masked by the umask; state the wider mode explicitly.
    chmodSync(path, 0o666);
    expect(mode()).toBe(0o666);
    await publish();
    expect(mode()).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ apiToken: TOKEN });
  });

  // CONTROL: a newly created file is private from the start.
  it("creates a new file at 0600", async () => {
    await publish();
    expect(mode()).toBe(0o600);
  });

  // CONTROL: an already-private file stays 0600.
  it("keeps an already-private file at 0600", async () => {
    writeFileSync(path, "{}", { mode: 0o600 });
    await publish();
    expect(mode()).toBe(0o600);
  });

  // CONTROL: a cleared token still clears the file (the refresh path this rides on).
  it("clears the file when the token is cleared", async () => {
    writeFileSync(path, JSON.stringify({ apiToken: "old" }), { mode: 0o600 });
    vi.resetModules();
    vi.stubEnv("HINDSIGHT_SPAWN_CREDENTIALS", path);
    const host = await import("./host");
    host.publishSpawnCredentials(undefined);
    expect(readFileSync(path, "utf8")).toBe("");
    expect(mode()).toBe(0o600);
  });
});
