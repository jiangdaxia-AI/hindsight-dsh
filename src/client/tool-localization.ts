import type { Translate } from "./HindsightSection";

const PARAMETERS = new Set(["query", "title", "content", "summary", "page_id", "span_id", "relates_to_page_id", "document_id", "limit", "budget", "max_tokens", "kind", "types", "timeout_ms", "include_details", "include_environment", "include_descriptions", "include_metadata", "include_paths", "response_format"]);
const INPUT_TYPES = new Set(["string", "integer", "number", "boolean", "array", "object"]);
const ENUM_VALUES = new Set(["all", "code", "preference", "experience", "observation", "world", "low", "mid", "high", "pretty", "compact", "text", "json"]);

/** API identifiers and submitted values stay unchanged; only the explanatory copy is localized. */
export function parameterDescription(t: Translate, tool: string, name: string): string {
  let key = PARAMETERS.has(name) ? name : "generic";
  if (name === "budget" && tool === "hindsight_recall_facts") key = "recall.budget";
  if (name === "budget" && tool === "hindsight_reflect") key = "reflect.budget";
  if (name === "timeout_ms" && tool.startsWith("hindsight_search_")) key = "search.timeout_ms";
  if (name === "timeout_ms" && tool === "hindsight_reflect") key = "reflect.timeout_ms";
  if (name === "page_id" && tool === "hindsight_capture_initiative") key = "capture.page_id";
  return t(`toolsParam.${key}`);
}
export function parameterLabel(t: Translate, name: string): string {
  return PARAMETERS.has(name) ? t(`toolsRun.field.${name}`) : name;
}
export function inputTypeLabel(t: Translate, type?: string | string[]): string {
  return (Array.isArray(type) ? type : type ? [type] : []).map(value => INPUT_TYPES.has(value) ? t(`toolInputType.${value}`) : value).join(" / ");
}
export function enumLabel(t: Translate, value: unknown): string {
  if (typeof value === "boolean") return t(value ? "switchOn" : "switchOff");
  return ENUM_VALUES.has(String(value)) ? t(`toolDefaultValue.${String(value)}`) : String(value);
}
export function enumReferenceLabel(t: Translate, value: unknown): string {
  const label = enumLabel(t, value);
  return label === String(value) ? label : `${label} (${String(value)})`;
}
export function parameterReference(t: Translate, tool: string, name: string, catalogue?: string, field?: { type: string; min?: number; max?: number; values?: readonly string[] }): string {
  const required = catalogue?.includes("(required)") ?? false;
  const type = field ? ({ enum: "string", "enum-array": "array" }[field.type] ?? field.type) : catalogue?.split(" ")[0];
  const range = field && (field.min !== undefined || field.max !== undefined)
    ? `${field.min ?? "—"}–${field.max ?? "—"}` : catalogue?.match(/\d+[–-]\d+/)?.[0];
  const values = field?.values ?? (name === "budget" ? ["low", "mid", "high"] : undefined);
  return [parameterDescription(t, tool, name), inputTypeLabel(t, type), t(`toolInputType.${required ? "required" : "optional"}`), range, values?.map(value => enumReferenceLabel(t, value)).join(", ")].filter(Boolean).join(" · ");
}
const RUN_ERRORS = new Set(["network", "busy", "unavailable", "tool_unavailable", "method_not_allowed", "forbidden", "disabled", "invalid", "invalid_args", "request_too_large", "invalid_request", "not_found", "session_not_found", "execution_failed", "cancelled"]);
export function toolRunError(t: Translate, error: unknown, fallback: "unavailable" | "execution_failed"): string {
  return t(`toolsRun.error.${typeof error === "string" && RUN_ERRORS.has(error) ? error : fallback}`);
}
