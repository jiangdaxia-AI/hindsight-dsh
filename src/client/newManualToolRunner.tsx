import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { Translate } from "./HindsightSection";
import { enumLabel, enumReferenceLabel, inputTypeLabel, parameterDescription, parameterLabel, toolRunError } from "./tool-localization";

export interface ToolInputSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, ToolInputSchema>;
  required?: string[];
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
}
const textStyle: CSSProperties = { color: "var(--dsw-alias-label-secondary)", fontSize: 12, overflowWrap: "anywhere" };
const inputStyle: CSSProperties = { width: "100%", boxSizing: "border-box", color: "var(--dsw-alias-label-primary)", background: "var(--dsw-alias-settings-card-fill)", border: "1px solid var(--dsw-alias-border-l2)", borderRadius: 4, padding: 8 };
export const WRITING_TOOLS = new Set(["hindsight_capture_initiative", "hindsight_ingest_document"]);

/** Only effective (saved) preferences enter this argument snapshot. Never accept a settings draft. */
export function savedRunDefaults(effective: { toolDefaults?: Record<string, Record<string, unknown>>; recallToolBudget?: unknown; recallToolMaxTokens?: unknown } | null | undefined, tool: string): Record<string, unknown> {
  const defaults = { ...effective?.toolDefaults?.[tool] };
  if (tool === "hindsight_recall_facts") {
    if (defaults.budget === undefined && effective?.recallToolBudget !== undefined) defaults.budget = effective.recallToolBudget;
    // The settings projection encodes an unset runtime cap as 0; tool arguments require 1+.
    if (defaults.max_tokens === undefined && typeof effective?.recallToolMaxTokens === "number" && Number.isSafeInteger(effective.recallToolMaxTokens) && effective.recallToolMaxTokens > 0) defaults.max_tokens = effective.recallToolMaxTokens;
  }
  return defaults;
}

export function buildRunArgs(schema: ToolInputSchema, fields: Record<string, string>, advanced: string): Record<string, unknown> {
  const extras: unknown = JSON.parse(advanced);
  if (!extras || typeof extras !== "object" || Array.isArray(extras)) throw new Error("json");
  const args = { ...extras } as Record<string, unknown>;
  for (const name of schema.required ?? []) {
    const descriptor = schema.properties?.[name] ?? {};
    const raw = fields[name] ?? "";
    if (!raw.trim()) throw new Error("required");
    const value: unknown = descriptor.type === "string" ? raw : JSON.parse(raw);
    if (descriptor.type === "string" && typeof value !== "string") throw new Error("required");
    if ((descriptor.type === "integer" || descriptor.type === "number") && (typeof value !== "number" || !Number.isFinite(value) || (descriptor.type === "integer" && !Number.isInteger(value)) || (descriptor.minimum !== undefined && value < descriptor.minimum) || (descriptor.maximum !== undefined && value > descriptor.maximum))) throw new Error("required");
    if (descriptor.type === "boolean" && typeof value !== "boolean") throw new Error("required");
    if (descriptor.enum && !descriptor.enum.includes(value)) throw new Error("required");
    args[name] = value;
  }
  return args;
}

/** Opening a row only fetches schema metadata; execution always requires a second explicit action. */
export function ManualToolRunner(props: { t: Translate; tool: string; sessionId?: string | null; available: boolean; defaults: Record<string, unknown> }) {
  return <SessionToolRunner key={`${props.tool}:${props.sessionId ?? ""}`} {...props} />;
}

export function SessionToolRunner({ t, tool, sessionId, available, defaults }: { t: Translate; tool: string; sessionId?: string | null; available: boolean; defaults: Record<string, unknown> }) {
  const [open, setOpen] = useState(false);
  const [schema, setSchema] = useState<ToolInputSchema | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [advanced, setAdvanced] = useState("{}");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [output, setOutput] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; request.current?.abort(); }, []);
  const close = () => {
    generation.current++;
    request.current?.abort();
    locked.current = false;
    setBusy(false);
    setOpen(false);
    setOutput(null);
  };
  const load = async () => {
    if (open || !sessionId || !available || locked.current) return;
    locked.current = true;
    const current = ++generation.current;
    setOpen(true); setBusy(true); setMessage(""); setOutput(null); setSchema(null); setConfirmed(false);
    const controller = new AbortController(); request.current = controller;
    try {
      const response = await fetch(`/api/hindsight/tools/run?sessionId=${encodeURIComponent(sessionId)}`, { signal: controller.signal });
      const body = await response.json();
      if (current !== generation.current) return;
      if (!response.ok || !body.ok) { setMessage(toolRunError(t, body.error, "unavailable")); return; }
      const found = body.tools?.find((entry: { name: string }) => entry.name === tool);
      if (!found || body.disabledTools?.includes(tool)) { setMessage(t("toolsRun.error.unavailable")); return; }
      const descriptor = found.parameters as ToolInputSchema;
      setSchema(descriptor);
      const required = new Set(descriptor.required ?? []);
      setFields(Object.fromEntries([...required].map(name => [name, ""])));
      setAdvanced(JSON.stringify(Object.fromEntries(Object.entries(defaults).filter(([name]) => !required.has(name))), null, 2));
    } catch (error) {
      if (current === generation.current && !controller.signal.aborted) setMessage(t("toolsRun.error.network"));
    } finally { if (current === generation.current) { locked.current = false; setBusy(false); } }
  };
  const execute = async () => {
    if (locked.current || !schema || !sessionId || !available) return;
    if (WRITING_TOOLS.has(tool) && !confirmed) { setMessage(t("toolsRun.confirmRequired")); return; }
    let args: Record<string, unknown>;
    try { args = buildRunArgs(schema, fields, advanced); }
    catch (error) { setMessage(t(error instanceof SyntaxError || (error instanceof Error && error.message === "json") ? "toolsRun.invalidJson" : "toolsRun.required")); return; }
    locked.current = true; setBusy(true); setMessage(""); setOutput(null);
    const current = ++generation.current;
    const controller = new AbortController(); request.current = controller;
    try {
      const response = await fetch("/api/hindsight/tools/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId, tool, args }), signal: controller.signal });
      const body = await response.json();
      if (current !== generation.current) return;
      if (!response.ok || !body.ok) { setMessage(toolRunError(t, body.error, "execution_failed")); return; }
      setOutput(typeof body.output === "string" ? body.output : JSON.stringify(body.output));
      setMessage(t(body.truncated ? "toolsRun.truncated" : "toolsRun.done"));
    } catch (error) {
      if (current === generation.current && !controller.signal.aborted) setMessage(t("toolsRun.error.network"));
    } finally { if (current === generation.current) { locked.current = false; setBusy(false); } }
  };
  const title = t("toolsRun.open", { tool: t(`toolName.${tool}`) });
  return <div data-manual-tool-runner={tool} style={{ minWidth: 0 }}>
    <button type="button" title={!sessionId ? t("toolsRun.noSession") : !available ? t("toolsRun.error.unavailable") : title} aria-label={title} aria-expanded={open} aria-controls={`hindsight-run-${tool}`} disabled={!sessionId || !available || busy} onClick={load} style={{ ...inputStyle, minWidth: 24, width: 24, height: 24, padding: 0, cursor: "pointer" }}>▷</button>
    {open ? <div id={`hindsight-run-${tool}`} role="group" aria-label={title} style={{ ...textStyle, padding: "8px 0", display: "grid", gap: 8 }}>
      <p style={{ margin: 0 }}>{t("toolsRun.savedDefaults")}</p>
      {!sessionId ? <p>{t("toolsRun.noSession")}</p> : null}
      {schema ? <>
        {(schema.required ?? []).map(name => {
          const descriptor = schema.properties?.[name] ?? {};
          const id = `hindsight-run-${tool}-${name}`;
          const label = parameterLabel(t, name);
          const description = parameterDescription(t, tool, name);
          return <label key={name} htmlFor={id} style={{ display: "grid", gap: 4 }}>
            <span>{label} <code>({name})</code> *</span>
            <span id={`${id}-hint`}>{description}{descriptor.minimum !== undefined || descriptor.maximum !== undefined ? ` · ${t("toolDefaultsRange", { min: descriptor.minimum ?? "—", max: descriptor.maximum ?? "—" })}` : ""}</span>
            {descriptor.enum ? <select id={id} required disabled={busy} value={fields[name] ?? ""} aria-describedby={`${id}-hint`} onChange={event => setFields(old => ({ ...old, [name]: event.target.value }))} style={inputStyle}>
              <option value="">{t("toolsRun.choose")}</option>{descriptor.enum.map(value => <option key={String(value)} value={descriptor.type === "string" ? String(value) : JSON.stringify(value)}>{enumLabel(t, value)}</option>)}
            </select> : <textarea id={id} required disabled={busy} rows={name === "content" ? 5 : 2} value={fields[name] ?? ""} aria-describedby={`${id}-hint`} onChange={event => setFields(old => ({ ...old, [name]: event.target.value }))} style={inputStyle} />}
          </label>;
        })}
        <details><summary>{t("toolsRun.advanced")}</summary>
          <dl style={{ margin: "8px 0", display: "grid", gap: 6 }}>
            {Object.entries(schema.properties ?? {}).filter(([name]) => !(schema.required ?? []).includes(name)).map(([name, descriptor]) => <div key={name}>
              <dt>{parameterLabel(t, name)} <code>({name})</code>{descriptor.type ? ` · ${inputTypeLabel(t, descriptor.type)}` : ""}</dt>
              <dd style={{ margin: "2px 0" }}>{parameterDescription(t, tool, name)}{descriptor.minimum !== undefined || descriptor.maximum !== undefined ? ` · ${t("toolDefaultsRange", { min: descriptor.minimum ?? "—", max: descriptor.maximum ?? "—" })}` : ""}{descriptor.enum ? ` (${descriptor.enum.map(value => enumReferenceLabel(t, value)).join(", ")})` : ""}</dd>
            </div>)}
          </dl>
          <label style={{ display: "grid", gap: 4 }}>{t("toolsRun.optionalJson")}
            <textarea rows={6} disabled={busy} value={advanced} onChange={event => setAdvanced(event.target.value)} style={{ ...inputStyle, fontFamily: "var(--ds-font-family-code)" }} />
          </label>
        </details>
        {WRITING_TOOLS.has(tool) ? <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} /> {t("toolsRun.writeConfirm")}</label> : null}
        <Button type="button" size="sm" disabled={busy || !available || !sessionId || (WRITING_TOOLS.has(tool) && !confirmed)} onClick={execute}>{t(busy ? "toolsRun.running" : "toolsRun.execute")}</Button>
      </> : busy ? <p role="status">{t("toolsRun.loading")}</p> : null}
      {message ? <p role="status" style={{ margin: 0 }}>{message}</p> : null}
      {output !== null ? <pre aria-label={t("toolsRun.result")} style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 280, overflow: "auto" }}>{output}</pre> : null}
      <p style={{ margin: 0 }}>{t("toolsRun.closeHint")}</p>
      <Button type="button" variant="ghost" size="sm" onClick={close}>{t("toolsRun.close")}</Button>
    </div> : null}
  </div>;
}
