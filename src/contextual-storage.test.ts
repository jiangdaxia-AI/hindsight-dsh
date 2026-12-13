import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { DomainFacility } from "@deepseek-ai/dsh-storage-domain";
import { JsonStorageBackend } from "@deepseek-ai/dsh-storage-json";
import { ContextualStorage } from "./contextual-storage";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
describe("public domain JSON single adapter", () => {
  it("real backend durably reopens per-session records; enforces open quotas", async () => {
    const root = await mkdtemp(join(tmpdir(), "contextual-storage-"));
    const backend = new JsonStorageBackend(root), ctx = new Context();
    ctx.provide("storage", { backend: { get: () => backend } } as never);
    const facility = new DomainFacility(ctx, { backend: "json" });
    const storage = new ContextualStorage(facility, 20000);
    const j = await storage.open("session/unsafe:name", 15000);
    await j.append({ type: "entry", entry: { entryId: "u", kind: "user_text", text: "persisted" } });
    await expect(storage.open("second", 15000)).rejects.toThrow("quota");
    await expect(storage.open("session/unsafe:name", 15000)).rejects.toThrow("already open");
    await storage.close("session/unsafe:name");
    const restored = await storage.open("session/unsafe:name", 15000);
    expect(restored.state.entries[0]!.text).toBe("persisted");
    await storage.close("session/unsafe:name");
    const files = await readdir(root); expect(files).toHaveLength(1); expect(files[0]).toMatch(/^contextual_[a-f0-9]+\.json$/);
    await writeFile(join(root, files[0]!), "corrupt", "utf8");
    await expect(storage.open("session/unsafe:name", 15000)).rejects.toThrow();
    await backend.close();
  });
  it("fails visible when facility unsupported or writes fail", async () => {
    await expect(new ContextualStorage({} as never, 1000).open("s", 100)).rejects.toThrow("unsupported");
    const fake = { async open() { return { table: () => ({ entries: () => [], async put() { throw Error("disk full"); } }), async close() {} }; } };
    const storage = new ContextualStorage(fake as never, 10000);
    const j = await storage.open("s", 1000);
    await expect(j.append({ type: "entry", entry: { entryId: "u", kind: "user_text", text: "x" } })).rejects.toThrow("disk full");
    expect(() => j.state).toThrow("disk full"); await storage.close("s");
  });
});
