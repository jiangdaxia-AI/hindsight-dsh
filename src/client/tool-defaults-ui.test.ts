import { describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { ToolDefaultsEditor } from "./HindsightSection";
import type { CardState } from "./controller";
import { DICTIONARIES } from "./locales";
import { TOOL_DEFAULT_FIELDS } from "../../vendor/coding-agents/src/core/tool-defaults";

function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object") return [];
  const element = node as ReactElement<Record<string, any>>;
  return [element, ...nodes(element.props?.children)];
}
function editor(tool: string, selected: Record<string, unknown> = {}, current: Record<string, unknown> = {}) {
  const stage = vi.fn();
  const state = { effectiveRead: "ready", toolDefaults: { [tool]: selected }, effective: { toolDefaults: { [tool]: current } } } as unknown as CardState;
  const tree = ToolDefaultsEditor({ t: key => key, state, tool, disabled: false, onStage: stage });
  return { stage, tree, all: nodes(tree) };
}
describe("native tool default preferences", () => {
  it("renders real descriptor controls for all fourteen tools and no required argument defaults", () => {
    expect(Object.keys(TOOL_DEFAULT_FIELDS)).toHaveLength(14);
    for (const [tool, fields] of Object.entries(TOOL_DEFAULT_FIELDS)) {
      const { all } = editor(tool);
      expect(all.some(n => n.props["data-tool-defaults"] === tool)).toBe(true);
      for (const key of Object.keys(fields).filter(key => key !== "kind" && key !== "types")) {
        expect(all.some(n => n.props["data-tool-default-field"] === key)).toBe(true);
      }
      expect(all.some(n => n.type === "textarea")).toBe(false);
      expect(all.some(n => ["query", "content", "page_id", "span_id"].includes(n.props["data-tool-default-field"]))).toBe(false);
    }
  });
  it("stages boolean and enum preferences and clears without writing factory values", () => {
    const bool = editor("hindsight_sync_status", { include_details: false });
    const select = bool.all.find(n => n.type === "select")!;
    select.props.onChange({ target: { value: "true" } });
    expect(bool.stage).toHaveBeenLastCalledWith("toolDefaults", { hindsight_sync_status: { include_details: true } });
    select.props.onChange({ target: { value: "" } });
    expect(bool.stage).toHaveBeenLastCalledWith("toolDefaults", {});
    const format = editor("hindsight_ingest_document");
    format.all.find(n => n.type === "select")!.props.onChange({ target: { value: "compact" } });
    expect(format.stage).toHaveBeenCalledWith("toolDefaults", { hindsight_ingest_document: { response_format: "compact" } });
  });
  it("preserves out-of-range and browser-invalid number drafts rather than saving stale values", () => {
    const { all, stage } = editor("hindsight_search_pages", { limit: 25 });
    const input = all.find(n => n.type === "input" && n.props.id.endsWith("-limit"))!;
    expect(input.props).toMatchObject({ type: "number", min: 1, max: 100, step: 1 });
    input.props.onChange({ target: { value: "101", validity: { badInput: false } } });
    expect(stage).toHaveBeenLastCalledWith("toolDefaults", { hindsight_search_pages: { limit: 101 } });
    input.props.onChange({ target: { value: "", validity: { badInput: true } } });
    expect(stage).toHaveBeenLastCalledWith("toolDefaults", { hindsight_search_pages: { limit: "invalid" } });
    expect(editor("hindsight_search_pages", { limit: 101 }).all.some(n => n.props.role === "alert")).toBe(true);
  });
  it("switches mutually exclusive fact modes explicitly and preserves all by default", () => {
    const initial = editor("hindsight_recall_facts");
    const mode = initial.all.find(n => n.type === "select")!;
    expect(mode.props.value).toBe("inherit");
    expect(initial.all.some(n => n.props["data-tool-default-field"] === "budget")).toBe(false);
    mode.props.onChange({ target: { value: "types" } });
    expect(initial.stage).toHaveBeenCalledWith("toolDefaults", { hindsight_recall_facts: { types: ["world"] } });
    const selected = editor("hindsight_recall_facts", { types: ["world"] });
    selected.all.find(n => n.type === "select")!.props.onChange({ target: { value: "kind" } });
    expect(selected.stage).toHaveBeenCalledWith("toolDefaults", { hindsight_recall_facts: { kind: "all" } });
  });
  it("does not claim factory behavior when an older host omits effective defaults", () => {
    const state = { effectiveRead: "ready", toolDefaults: {}, effective: { missing: ["toolDefaults"] } } as unknown as CardState;
    const all = nodes(ToolDefaultsEditor({ t: key => key, state, tool: "hindsight_sync_status", disabled: false, onStage: vi.fn() }));
    expect(all.some(n => n.props["data-tool-default-origin"] === "unknown")).toBe(true);
    expect(all.some(n => n.props["data-tool-default-origin"] === "factory")).toBe(false);
  });
  it("identifies empty fact classes and unparsed integer drafts visibly", () => {
    expect(editor("hindsight_recall_facts", { types: [] }).all.some(n => n.props.role === "alert")).toBe(true);
    expect(editor("hindsight_search_pages", { limit: "1e2" }).all.some(n => n.props.role === "alert")).toBe(true);
  });
  it("connects every native control to existing hint and source-note IDs", () => {
    for (const tool of Object.keys(TOOL_DEFAULT_FIELDS)) {
      for (const selected of tool === "hindsight_recall_facts" ? [{}, { kind: "all" }, { types: ["world"] }] : [{}]) {
        const { all } = editor(tool, selected);
        const ids = new Set(all.map(n => n.props.id).filter(Boolean));
        for (const control of all.filter(n => n.type === "select" || n.type === "input")) {
          const references = String(control.props["aria-describedby"] ?? "").split(" ");
          if (control.props.type === "number" || control.props.type === "checkbox" || control.props.id.endsWith("-filter")) {
            expect(references.some(id => id.endsWith("-hint"))).toBe(true);
          }
          expect(references.some(id => id.endsWith("-note"))).toBe(true);
          for (const id of references) expect(ids.has(id)).toBe(true);
        }
      }
    }
  });
  it("resets only one parameter while retaining sibling tools and drafts", () => {
    const stage = vi.fn();
    const state = { effectiveRead: "ready", toolDefaults: {
      hindsight_search_pages: { limit: 101, timeout_ms: 500 }, hindsight_diagnose: { include_environment: false },
    }, effective: { toolDefaults: {} } } as unknown as CardState;
    const all = nodes(ToolDefaultsEditor({ t: key => key, state, tool: "hindsight_search_pages", disabled: false, onStage: stage }));
    all.find(n => n.props["aria-label"] === "toolDefaultsReset: toolDefault.limit")!.props.onClick();
    expect(stage).toHaveBeenCalledExactlyOnceWith("toolDefaults", {
      hindsight_search_pages: { timeout_ms: 500 }, hindsight_diagnose: { include_environment: false },
    });
    expect(state.toolDefaults?.hindsight_search_pages?.limit).toBe(101);
  });
  it("keeps disabled controls and avoids repeated generic per-field hints", () => {
    const stage = vi.fn();
    const state = { toolDefaults: { hindsight_sync_status: { include_details: false } }, effectiveRead: "ready", effective: { toolDefaults: {} } } as unknown as CardState;
    const all = nodes(ToolDefaultsEditor({ t: key => key, state, tool: "hindsight_sync_status", disabled: true, onStage: stage }));
    expect(all.filter(n => n.type === "select" || n.props["aria-label"]).every(n => n.props.disabled)).toBe(true);
    expect(all.filter(n => n.type === "p" && n.props.children === "toolDefaultsHint")).toHaveLength(1);
    expect(stage).not.toHaveBeenCalled();
  });
  it("shows upstream rather than a fabricated factory and after-save only for changed drafts", () => {
    const unchanged = editor("hindsight_search_pages");
    const current = unchanged.all.find(n => n.props["data-tool-default-origin"] === "upstream")!;
    expect(current).toBeDefined();
    expect(JSON.stringify(current.props.children)).toContain("toolDefaultsUpstream");
    expect(JSON.stringify(unchanged.tree)).not.toContain("afterSave");
    expect(JSON.stringify(editor("hindsight_search_pages", { limit: 8 }).tree)).toContain("afterSave");
  });
  it("localizes descriptor labels, enum choices, units and reset wording in all locales", () => {
    for (const dictionary of Object.values(DICTIONARIES)) {
      for (const fields of Object.values(TOOL_DEFAULT_FIELDS)) for (const [name, field] of Object.entries(fields)) {
        expect(dictionary).toHaveProperty(`toolDefault.${name}`);
        for (const value of field.values ?? []) expect(dictionary).toHaveProperty(`toolDefaultValue.${value}`);
      }
      expect(dictionary.toolDefaultsMilliseconds).toBeTruthy();
      expect(dictionary.toolDefaultsReset).toBeTruthy();
    }
  });
});
