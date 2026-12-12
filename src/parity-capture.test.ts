import { afterEach, describe, expect, it, vi } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function fixture(create: unknown = { id: "real-page" }, retainStatus = 202) {
  const fetch = vi.fn((url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/tree")) return Promise.resolve(json({ roots: [] }));
    if (path.endsWith("/folders")) return Promise.resolve(json({ id: "folder" }));
    if (path.endsWith("/memories")) return Promise.resolve(json({ operation_id: "op" }, retainStatus));
    if (path.endsWith("/pages") && init.method === "POST") return Promise.resolve(json(create));
    throw new Error(`unexpected synthetic route ${path}`);
  });
  vi.stubGlobal("fetch", fetch);
  return { fetch, c: new HindsightClient({ apiUrl: "https://synthetic.invalid", bank: "test" }) };
}
describe("P07 A04 initiative integrity", () => {
  it("rejects malformed create without fabricated slug", async () => {
    const { c, fetch } = fixture({}); await expect(c.captureInitiative({ title: "plan", summary: "new" })).rejects.toThrow("server page id required");
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/memories"))).toHaveLength(0);
  });
  it("returns real id and updates repeated title rather than creating twice", async () => {
    const { c, fetch } = fixture();
    expect(await c.captureInitiative({ title: "plan", summary: "new" })).toEqual({ page_id: "real-page", action: "created" });
    expect(await c.captureInitiative({ title: "plan", summary: "changed" })).toEqual({ page_id: "real-page", action: "updated" });
    expect(fetch.mock.calls.filter(([url, init]) => url.endsWith("/pages") && init.method === "POST")).toHaveLength(1);
  });
  it("reports partial completion real id and retry never recreates", async () => {
    const { c, fetch } = fixture(undefined, 404);
    await expect(c.captureInitiative({ title: "plan", summary: "new" })).rejects.toThrow(/real-page.*partial completion/);
    await expect(c.captureInitiative({ title: "plan", summary: "new" })).rejects.toThrow(/real-page/);
    expect(fetch.mock.calls.filter(([url, init]) => url.endsWith("/pages") && init.method === "POST")).toHaveLength(1);
  });
  it("coalesces concurrent identical capture", async () => {
    const { c, fetch } = fixture();
    await Promise.all([c.captureInitiative({ title: "plan", summary: "new" }), c.captureInitiative({ title: "plan", summary: "new" })]);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/memories"))).toHaveLength(1);
  });
});
