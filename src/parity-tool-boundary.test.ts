import { describe, expect, it, vi } from "vitest";
import { buildKnowledgeTools } from "../vendor/coding-agents/src/core/knowledge-tools";

function tools() {
  const client = { retain: vi.fn().mockResolvedValue(undefined), recallRaw: vi.fn().mockResolvedValue({ results: [] }), searchKnowledgePages: vi.fn().mockResolvedValue([]), getPage: vi.fn(), reflect: vi.fn(), captureInitiative: vi.fn() };
  return { client, specs: buildKnowledgeTools(client as any, "synthetic-bank") };
}
describe("A05 A09 A12 shared safe tool boundary", () => {
  it.each([
    ["hindsight_search_knowledge_pages", { query: 12 }],
    ["hindsight_search_knowledge_pages", { query: "  " }],
    ["hindsight_read_knowledge_page", { page_id: "  " }],
    ["hindsight_reflect", { query: "\n" }],
    ["hindsight_recall_facts", { query: " " }],
    ["hindsight_capture_initiative", { title: "", summary: "x" }],
    ["hindsight_ingest_document", { title: "x", content: " " }],
  ])("rejects %s malformed direct arguments before HTTP", async (name, args) => {
    const { client, specs } = tools();
    const result = await specs.find(s => s.name === name)!.handler(args);
    expect(result.isError).toBe(true);
    for (const fn of Object.values(client)) expect(fn).not.toHaveBeenCalled();
  });
  it("hashes every original title, including ASCII punctuation and case", async () => {
    const { client, specs } = tools(); const tool = specs.find(s => s.name === "hindsight_ingest_document")!;
    for (const title of ["A B", "A-B", "a b", "中文", "A B"]) await tool.handler({ title, content: "durable" });
    const ids = client.retain.mock.calls.map((c: any[]) => c[2]);
    expect(new Set(ids.slice(0, 4)).size).toBe(4); expect(ids[0]).toBe(ids[4]);
    expect(ids[0]).toMatch(/^a-b--[a-f0-9]{64}$/);
  });
  it("requires strict code provenance", async () => {
    const { client, specs } = tools();
    await specs.find(s => s.name === "hindsight_recall_facts")!.handler({ query: "code", kind: "code" });
    expect(client.recallRaw).toHaveBeenCalledWith("code", expect.objectContaining({ types: ["world"], tags: ["knowledge:code-fact"], tags_match: "all_strict" }), expect.anything());
  });
  it("rejects conflicting recapture identities", async () => {
    const { client, specs } = tools();
    const result = await specs.find(s => s.name === "hindsight_capture_initiative")!.handler({ title: "x", summary: "y", page_id: "a", relates_to_page_id: "b" });
    expect(result.isError).toBe(true); expect(client.captureInitiative).not.toHaveBeenCalled();
  });
});
