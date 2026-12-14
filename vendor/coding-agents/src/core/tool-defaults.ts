/** JSON-native, dependency-free policy descriptors shared by runtime and native settings UI. */
export interface ToolDefaultField {
  type: "boolean" | "enum" | "integer" | "enum-array";
  values?: readonly string[];
  min?: number;
  max?: number;
  default?: unknown;
}
const bool = (value: boolean): ToolDefaultField => ({ type: "boolean", default: value });
const integer = (min: number, max: number): ToolDefaultField => ({ type: "integer", min, max });
const enumeration = (values: string[], value?: string): ToolDefaultField => ({ type: "enum", values, ...(value === undefined ? {} : { default: value }) });
const search = { limit: integer(1, 100), timeout_ms: integer(500, 600000) };
const list = { limit: integer(1, 1000), include_descriptions: bool(true) };
const read = { include_metadata: bool(true) };
const write = { response_format: enumeration(["pretty", "compact"], "pretty") };
export const TOOL_DEFAULT_FIELDS: Record<string, Record<string, ToolDefaultField>> = {
  hindsight_sync_status: { include_details: bool(true) },
  hindsight_diagnose: { include_environment: bool(true) },
  hindsight_search_pages: search,
  hindsight_search_knowledge_pages: search,
  hindsight_list_pages: list,
  hindsight_list_knowledge_pages: list,
  hindsight_read_page: read,
  hindsight_read_knowledge_page: read,
  // Depth/cap remain canonical recallToolBudget/recallToolMaxTokens, never duplicated here.
  hindsight_recall_facts: {
    kind: enumeration(["all", "code", "preference", "experience"]),
    types: { type: "enum-array", values: ["observation", "world", "experience"], min: 1, max: 3 },
  },
  hindsight_reflect: { budget: enumeration(["low", "mid", "high"]), timeout_ms: integer(500, 600000) },
  hindsight_capture_initiative: write,
  hindsight_ingest_document: write,
  hindsight_list_compacted: { limit: integer(1, 1000), include_paths: bool(true) },
  hindsight_read_compacted: { response_format: enumeration(["text", "json"], "text") },
};
export type ToolDefaults = Record<string, Record<string, unknown>>;
export function normalizeToolDefaults(value: unknown): ToolDefaults {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("toolDefaults must be an object");
  for (const key of Object.keys(value)) if (!Object.hasOwn(TOOL_DEFAULT_FIELDS, key)) throw new Error(`Unknown toolDefaults tool: ${key}`);
  const result: ToolDefaults = {};
  for (const [tool, fields] of Object.entries(TOOL_DEFAULT_FIELDS)) {
    const source = (value as ToolDefaults)[tool];
    if (source === undefined) continue;
    if (!source || typeof source !== "object" || Array.isArray(source)) throw new Error(`Invalid defaults for ${tool}`);
    for (const key of Object.keys(source)) if (!Object.hasOwn(fields, key)) throw new Error(`Unknown default ${tool}.${key}`);
    const selected: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(fields)) {
      const v = source[key];
      if (field.type === "boolean" && typeof v === "boolean") selected[key] = v;
      if (field.type === "integer" && typeof v === "number" && Number.isSafeInteger(v) && v >= field.min! && v <= field.max!) selected[key] = v;
      if (field.type === "enum" && typeof v === "string" && field.values!.includes(v)) selected[key] = v;
      if (field.type === "enum-array" && Array.isArray(v) && v.length >= field.min! && v.length <= field.max! && new Set(v).size === v.length && v.every(x => typeof x === "string" && field.values!.includes(x))) selected[key] = [...v];
    }
    for (const key of Object.keys(source)) if (!Object.hasOwn(selected, key)) throw new Error(`Invalid default ${tool}.${key}`);
    if (selected.types !== undefined && selected.kind !== undefined) throw new Error("Recall defaults must choose kind OR types");
    if (Object.keys(selected).length) result[tool] = selected;
  }
  return result;
}
export function mergeToolDefaults(tool: string, args: Record<string, unknown>, defaults: unknown): Record<string, unknown> {
  const configured = { ...(normalizeToolDefaults(defaults)[tool] ?? {}) };
  if (tool === "hindsight_recall_facts" && (args.kind !== undefined || args.types !== undefined)) {
    delete configured.kind;
    delete configured.types;
  }
  return { ...configured, ...Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)) };
}
