import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { buildRunArgs, ManualToolRunner, savedRunDefaults, SessionToolRunner } from "./newManualToolRunner";
import { DICTIONARIES } from "./locales";

const hooks = vi.hoisted(() => {
  let slots: any[] = [], cursor = 0;
  return {
    reset() { slots = []; cursor = 0; }, render() { cursor = 0; },
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial; return [slots[i], (value: any) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }]; },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
  };
});
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useState: hooks.useState, useRef: hooks.useRef, useEffect: () => {} }));
function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object") return [];
  const element = node as ReactElement<Record<string, any>>;
  return [element, ...nodes(element.props?.children)];
}
const schema = { type: "object", required: ["query"], properties: { query: { type: "string", description: "Real tool query" }, limit: { type: "integer" } } };
const metadata = { ok: true, tools: [{ name: "hindsight_search_pages", parameters: schema }], disabledTools: [] };
const response = (body: unknown, ok = true) => ({ ok, json: async () => body });
let fetchMock: ReturnType<typeof vi.fn>;
const props = { t: (key: string) => key, tool: "hindsight_search_pages", sessionId: "s1", available: true, defaults: { limit: 7 } };
function render(overrides = {}) { hooks.render(); return nodes(SessionToolRunner({ ...props, ...overrides })); }
const action = (all: ReturnType<typeof render>, key: string) => all.find(n => n.props.children === key)!;
async function open(overrides = {}) { await render(overrides).find(n => n.type === "button")!.props.onClick(); return render(overrides); }
beforeEach(() => { hooks.reset(); fetchMock = vi.fn().mockResolvedValue(response(metadata)); vi.stubGlobal("fetch", fetchMock); });

describe("manual tool run form", () => {
  it("opening only reads actual schema metadata and prefills saved optional defaults", async () => {
    const all = await open();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/api/hindsight/tools/run?sessionId=s1", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(all.find(n => n.type === "textarea" && n.props.id?.endsWith("query"))?.props.value).toBe("");
    expect(all.find(n => n.type === "textarea" && !n.props.id)?.props.value).toBe('{\n  "limit": 7\n}');
    expect(all.some(n => n.props.children === "toolsParam.query" || (Array.isArray(n.props.children) && n.props.children.includes("toolsParam.query")))).toBe(true);
    expect(all.some(n => n.props.children === "Real tool query")).toBe(false);
    expect(all.some(n => n.type === "pre")).toBe(false);
  });
  it("localizes enum choices but submits the unchanged API value", async () => {
    fetchMock.mockResolvedValueOnce(response({ ...metadata, tools: [{ name: props.tool, parameters: { required: ["budget"], properties: { budget: { type: "string", enum: ["low", "mid", "high"], description: "English API description" } } } }] }));
    let all = await open();
    expect(all.some(n => n.type === "option" && n.props.value === "mid" && n.props.children === "toolDefaultValue.mid")).toBe(true);
    expect(all.some(n => n.props.children === "English API description")).toBe(false);
    all.find(n => n.type === "select")!.props.onChange({ target: { value: "mid" } });
    fetchMock.mockResolvedValueOnce(response({ ok: true, output: "done" }));
    all = render(); await action(all, "toolsRun.execute").props.onClick();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).args.budget).toBe("mid");
  });
  it("preserves arguments and avoids metadata reads when Run is already open", async () => {
    let all = await open();
    all.find(n => n.props.id?.endsWith("query") && n.type === "textarea")!.props.onChange({ target: { value: "keep this query" } });
    all.find(n => n.type === "textarea" && !n.props.id)!.props.onChange({ target: { value: '{"limit":9}' } });
    all = render();
    await all.find(n => n.type === "button")!.props.onClick();
    all = render();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(all.find(n => n.props.id?.endsWith("query") && n.type === "textarea")!.props.value).toBe("keep this query");
    expect(all.find(n => n.type === "textarea" && !n.props.id)!.props.value).toBe('{"limit":9}');
    action(all, "toolsRun.close").props.onClick();
    await render().find(n => n.type === "button")!.props.onClick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("blocks blank required inputs and malformed optional JSON without a POST", async () => {
    let all = await open();
    await action(all, "toolsRun.execute").props.onClick();
    expect(action(render(), "toolsRun.required")).toBeDefined();
    all.find(n => n.props.id?.endsWith("query") && n.type === "textarea")!.props.onChange({ target: { value: "test" } });
    all.find(n => n.type === "textarea" && !n.props.id)!.props.onChange({ target: { value: "{" } });
    all = render(); await action(all, "toolsRun.execute").props.onClick();
    expect(action(render(), "toolsRun.invalidJson")).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("sends explicit arguments once, blocks duplicate clicks, and renders escaped output", async () => {
    let all = await open();
    all.find(n => n.props.id?.endsWith("query") && n.type === "textarea")!.props.onChange({ target: { value: "memory query" } });
    let resolve!: (value: any) => void;
    fetchMock.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    all = render(); const execute = action(all, "toolsRun.execute");
    const pending = execute.props.onClick(); await execute.props.onClick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ sessionId: "s1", tool: "hindsight_search_pages", args: { query: "memory query", limit: 7 } });
    resolve(response({ ok: true, output: "<script>alert(1)</script>", truncated: true })); await pending;
    const result = render().find(n => n.type === "pre")!;
    expect(result.props.children).toBe("<script>alert(1)</script>");
    expect(result.props.dangerouslySetInnerHTML).toBeUndefined();
    expect(action(render(), "toolsRun.truncated")).toBeDefined();
  });
  it("shows busy failures without silently queueing or reporting success", async () => {
    let all = await open();
    all.find(n => n.props.id?.endsWith("query") && n.type === "textarea")!.props.onChange({ target: { value: "query" } });
    fetchMock.mockResolvedValueOnce(response({ ok: false, error: "busy" }, false));
    all = render(); await action(all, "toolsRun.execute").props.onClick();
    expect(action(render(), "toolsRun.error.busy")).toBeDefined();
    expect(render().some(n => n.type === "pre")).toBe(false);
  });
  it("guards unavailable/no-session and remounts on session change", async () => {
    expect(render({ sessionId: null }).find(n => n.type === "button")!.props.disabled).toBe(true);
    await render({ sessionId: null }).find(n => n.type === "button")!.props.onClick();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(render({ available: false }).find(n => n.type === "button")!.props.disabled).toBe(true);
    const a = ManualToolRunner(props), b = ManualToolRunner({ ...props, sessionId: "s2" });
    expect(a.key).not.toBe(b.key);
  });
  it("rejects metadata-disabled tools and ignores late result after close", async () => {
    fetchMock.mockResolvedValueOnce(response({ ...metadata, disabledTools: [props.tool] }));
    await open(); expect(action(render(), "toolsRun.error.unavailable")).toBeDefined();
    expect(render().some(n => n.props.children === "toolsRun.execute")).toBe(false);
    hooks.reset();
    let resolve!: (value: any) => void;
    fetchMock.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const pending = render().find(n => n.type === "button")!.props.onClick();
    action(render(), "toolsRun.close").props.onClick();
    resolve(response(metadata)); await pending;
    expect(render().some(n => n.type === "textarea")).toBe(false);
  });
  it("requires explicit memory-write confirmation", async () => {
    const override = { tool: "hindsight_ingest_document" };
    fetchMock.mockResolvedValueOnce(response({ ...metadata, tools: [{ name: override.tool, parameters: { type: "object", required: ["title", "content"], properties: { title: { type: "string" }, content: { type: "string" } } } }] }));
    const all = await open(override);
    expect(action(all, "toolsRun.execute").props.disabled).toBe(true);
    await action(all, "toolsRun.execute").props.onClick();
    expect(action(render(override), "toolsRun.confirmRequired")).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("uses effective preferences rather than a draft and respects recall fallback defaults", () => {
    const state = { toolDefaults: { hindsight_recall_facts: { max_tokens: 1 } }, effective: { toolDefaults: { hindsight_recall_facts: { max_tokens: 20 } }, recallToolBudget: "mid", recallToolMaxTokens: 99 } };
    expect(savedRunDefaults(state.effective, "hindsight_recall_facts")).toEqual({ max_tokens: 20, budget: "mid" });
    expect(savedRunDefaults(undefined, "hindsight_search_pages")).toEqual({});
    expect(savedRunDefaults({ recallToolMaxTokens: 0 }, "hindsight_recall_facts")).toEqual({});
    expect(savedRunDefaults({ recallToolMaxTokens: 1.5 }, "hindsight_recall_facts")).toEqual({});
    expect(savedRunDefaults({ recallToolMaxTokens: Infinity }, "hindsight_recall_facts")).toEqual({});
    expect(savedRunDefaults({ recallToolMaxTokens: 512 }, "hindsight_recall_facts")).toEqual({ max_tokens: 512 });
  });
  it("rejects nonobjects, empty strings, invalid integer ranges and preserves explicit required fields", () => {
    expect(() => buildRunArgs(schema, { query: " " }, "{}" )).toThrow();
    expect(() => buildRunArgs(schema, { query: "real" }, "[]" )).toThrow();
    expect(buildRunArgs(schema, { query: "real" }, '{"query":"override","limit":3}')).toEqual({ query: "real", limit: 3 });
    expect(() => buildRunArgs({ required: ["count"], properties: { count: { type: "integer", minimum: 1 } } }, { count: "0" }, "{}")).toThrow();
  });
  it("supplies host error and required-input labels in every locale", () => {
    for (const dictionary of Object.values(DICTIONARIES)) for (const key of ["execute", "invalidJson", "field.query", "field.page_id", "field.title", "field.content", "error.busy", "error.invalid_args", "error.session_not_found", "error.tool_unavailable"]) expect(dictionary).toHaveProperty(`toolsRun.${key}`);
  });
});
