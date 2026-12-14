import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "./locales";
import { HINDSIGHT_TOOL_CATALOGUE, TOOL_DEFAULT_FIELDS } from "../tool-settings";
import { enumLabel, inputTypeLabel, parameterDescription, parameterLabel, parameterReference, toolRunError } from "./tool-localization";

describe("localized tool explanations", () => {
  it("resolves every catalogue and default parameter in all locales", () => {
    for (const dictionary of Object.values(DICTIONARIES)) {
      const t = (key: string) => (dictionary as Record<string, string>)[key] ?? key;
      for (const tool of HINDSIGHT_TOOL_CATALOGUE) {
        const names = new Set([...Object.keys(tool.parameters), ...Object.keys(TOOL_DEFAULT_FIELDS[tool.id] ?? {})]);
        for (const name of names) {
          expect(parameterDescription(t, tool.id, name)).not.toMatch(/^toolsParam\./);
          expect(parameterLabel(t, name)).not.toMatch(/^toolsRun\./);
          const reference = parameterReference(t, tool.id, name, (tool.parameters as Record<string, string>)[name], TOOL_DEFAULT_FIELDS[tool.id]?.[name]);
          expect(reference).not.toMatch(/toolsParam\.|toolInputType\./);
          expect(reference).not.toContain("(required)");
          expect(reference).not.toContain("(optional)");
        }
      }
    }
  });
  it("keeps numeric bounds and localizes the required/type labels", () => {
    const t = (key: string) => key;
    expect(parameterReference(t, "hindsight_recall_facts", "max_tokens", "integer (optional; 1–1000000)")).toContain("1–1000000");
    expect(parameterReference(t, "hindsight_search_pages", "query", "string (required)")).toBe("toolsParam.query · toolInputType.string · toolInputType.required");
    expect(parameterReference(t, "hindsight_search_pages", "limit", undefined, { type: "integer", min: 1, max: 100 })).toContain("1–100");
    expect(inputTypeLabel(t, ["array", "string"])).toBe("toolInputType.array / toolInputType.string");
  });
  it("keeps enum API literals beside translated JSON-reference labels", () => {
    const t = (key: string) => (DICTIONARIES.ru as Record<string, string>)[key] ?? key;
    for (const [name, values] of Object.entries({ kind: ["all", "code", "preference", "experience"], types: ["observation", "world", "experience"], budget: ["low", "mid", "high"] })) {
      const field = TOOL_DEFAULT_FIELDS.hindsight_recall_facts?.[name];
      const reference = parameterReference(t, "hindsight_recall_facts", name, undefined, field);
      for (const value of values) {
        expect(reference).toContain(name === "budget" ? value : `(${value})`);
        if (name === "budget") expect(reference).not.toContain(`${value} (${value})`);
      }
      if (name === "types") expect(reference).toContain("1–3");
    }
  });
  it("uses safe future-parameter and unknown-error fallbacks, not untranslated keys", () => {
    const t = (key: string) => key;
    expect(parameterDescription(t, "future_tool", "future_field")).toBe("toolsParam.generic");
    expect(toolRunError(t, "new_server_error", "execution_failed")).toBe("toolsRun.error.execution_failed");
    expect(toolRunError(t, undefined, "unavailable")).toBe("toolsRun.error.unavailable");
    expect(toolRunError(t, "busy", "execution_failed")).toBe("toolsRun.error.busy");
    expect(enumLabel(t, "low")).toBe("toolDefaultValue.low");
    expect(enumLabel(t, false)).toBe("switchOff");
  });
});
