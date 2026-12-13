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
    await restored.append({ type: "started", searchId: "s", namespace: { backendContextIdentity: "b", bankId: "bank" }, query: { wireQuery: "[user_text] persisted", I: ["u"], provenanceSpans: [{ entryId: "u", start: 12, end: 21 }] } });
    await restored.append({ type: "success", searchId: "s", facts: [{ id: "f", text: "fact" }] });
    for (let i = 0; i < 50; i++) {
      try { await restored.append({ type: "entry", entry: { entryId: `v${i}`, kind: "user_text", text: "x".repeat(500) } }); } catch { break; }
    }
    await restored.append({ type: "prepared", deliveryId: "d", searchId: "s", messageId: "m", ids: ["f"] });
    await storage.close("session/unsafe:name");
    const prepared = await storage.open("session/unsafe:name", 15000);
    expect(prepared.state.prepared.has("d")).toBe(true);
    await prepared.append({ type: "released", deliveryId: "d" });
    await prepared.append({ type: "prepared", deliveryId: "e", searchId: "s", messageId: "m2", ids: ["f"] });
    await prepared.append({ type: "admitted", deliveryId: "e" });
    await storage.close("session/unsafe:name");
    const admitted = await storage.open("session/unsafe:name", 15000);
    expect(admitted.state.delivered.size).toBe(1); expect(admitted.state.pending).toEqual([]);
    await storage.close("session/unsafe:name");
    const files = await readdir(root); expect(files).toHaveLength(1); expect(files[0]).toMatch(/^contextual_[a-f0-9]+\.json$/);
    await writeFile(join(root, files[0]!), "corrupt", "utf8");
    await expect(storage.open("session/unsafe:name", 15000)).rejects.toThrow();
    await backend.close();
  });
  it("real JSON reopen preserves opaque preparation IDs across independent admissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "contextual-collision-"));
    const backend = new JsonStorageBackend(root), ctx = new Context();
    ctx.provide("storage", { backend: { get: () => backend } } as never);
    const storage = new ContextualStorage(new DomainFacility(ctx, { backend: "json" }), 100000);
    let j = await storage.open("collision", 100000);
    const reopen = async () => { await storage.close("collision"); j = await storage.open("collision", 100000); };
    await j.append({ type: "entry", entry: { entryId: "u", kind: "user_text", text: "text" } });
    for (const id of ["a", "b"]) {
      await j.append({ type: "started", searchId: id, namespace: { backendContextIdentity: "server", bankId: id }, query: { wireQuery: "[user_text] text", I: ["u"], provenanceSpans: [{ entryId: "u", start: 12, end: 16 }] } });
      await j.append({ type: "success", searchId: id, facts: [{ id: "fact", text: id }] }); await reopen();
    }
    await j.append({ type: "prepared", deliveryId: "restore-admitted", searchId: "a", messageId: "m", ids: ["fact"] }); await reopen();
    await j.append({ type: "prepared", deliveryId: "real-b", searchId: "b", messageId: "n", ids: ["fact"] }); await reopen();
    await j.append({ type: "admitted", deliveryId: "real-b" }); await reopen();
    expect(j.state.prepared.has("restore-admitted")).toBe(true);
    expect(j.state.delivered).toEqual(new Set([JSON.stringify(["server", "b", "fact"])]));
    expect(j.state.pending[0].facts[0].text).toBe("a"); expect(j.state.searches.size).toBe(2); expect(j.state.entries).toHaveLength(1);
    await storage.close("collision"); await backend.close();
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
