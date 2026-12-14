import { randomUUID } from "node:crypto";
import { HINDSIGHT_TOOL_IDS } from "./tool-settings";

/** Explicit owner action only. GET returns metadata, never invokes a tool. */
export const MANUAL_TOOL_RUN_ROUTE = "/api/hindsight/tools/run";
export const MANUAL_TOOL_RUN_BYTES = 128 * 1024;
type Schema = Record<string, unknown>;
export interface ManualRunAgent {
  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>;
}
export interface ManualRunServices {
  agents: {
    get(id: string): ManualRunAgent | undefined;
    withInitiator<T>(agent: ManualRunAgent, task: () => T): T;
  };
  tools: {
    schemas(agent: ManualRunAgent): Array<{ name: string; parameters: Schema }>;
    executable(name: string, agent: ManualRunAgent): unknown;
    execute(options: { agent: ManualRunAgent; signal: AbortSignal; calls: Array<{ type: "tool-call"; id: string; name: string; arguments: string }> }): Promise<{ results: ReadonlyArray<{ callId: string; result: { isError: boolean; value?: unknown } }> }>;
  };
}
export interface ManualRunDeps extends ManualRunServices {
  authorize(request: Request): boolean;
  disabledTools(): readonly string[];
}
const allowed = new Set<string>(HINDSIGHT_TOOL_IDS);
function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
function fail(error: string, status: number): Response { return reply({ ok: false, error }, status); }
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
function safeJson(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (Array.isArray(value)) return value.every(item => safeJson(item, depth + 1));
  if (object(value)) return Object.entries(value).every(([key, item]) => !["__proto__", "prototype", "constructor"].includes(key) && safeJson(item, depth + 1));
  return value === null || ["string", "boolean", "number"].includes(typeof value);
}
/** Validate the actual flat runtime projection, including its numeric/array bounds.
 * Unknown schema dialects fail closed rather than silently discarding constraints. */
export function validManualToolArgs(schema: Schema, args: unknown, depth = 0): boolean {
  if (depth > 8 || !object(schema)) return false;
  const known = new Set(["type", "properties", "required", "additionalProperties", "description", "enum", "items", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "title"]);
  if (Object.keys(schema).some(key => !known.has(key))) return false;
  if (Array.isArray(schema.enum) && !schema.enum.includes(args)) return false;
  switch (schema.type) {
    case "object": {
      if (!object(args) || !object(schema.properties)) return false;
      if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) return false;
      if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(key => typeof key !== "string" || !Object.hasOwn(args, key)))) return false;
      return Object.entries(args).every(([key, value]) => Object.hasOwn(schema.properties as object, key) && validManualToolArgs((schema.properties as Record<string, Schema>)[key], value, depth + 1));
    }
    case "string": return typeof args === "string";
    case "boolean": return typeof args === "boolean";
    case "integer": case "number":
      return typeof args === "number" && Number.isFinite(args) && (schema.type !== "integer" || Number.isSafeInteger(args))
        && (typeof schema.minimum !== "number" || args >= schema.minimum) && (typeof schema.maximum !== "number" || args <= schema.maximum)
        && (typeof schema.exclusiveMinimum !== "number" || args > schema.exclusiveMinimum) && (typeof schema.exclusiveMaximum !== "number" || args < schema.exclusiveMaximum);
    case "array": return Array.isArray(args) && object(schema.items)
      && (typeof schema.minItems !== "number" || args.length >= schema.minItems) && (typeof schema.maxItems !== "number" || args.length <= schema.maxItems)
      && args.every(item => validManualToolArgs(schema.items as Schema, item, depth + 1));
    default: return false;
  }
}
async function boundedBody(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("content-length")) > MANUAL_TOOL_RUN_BYTES) return undefined;
  if (!request.body) return "";
  const reader = request.body.getReader();
  let bytes = 0; const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > MANUAL_TOOL_RUN_BYTES) { await reader.cancel(); return undefined; }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}
function outputResponse(callId: string, value: unknown): Response {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  // JSON escaping can expand bytes six-fold; bound the final serialized response, not JS length.
  let low = 0, high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const bytes = Buffer.byteLength(JSON.stringify({ ok: true, callId, output: text.slice(0, mid), truncated: mid < text.length }));
    if (bytes <= MANUAL_TOOL_RUN_BYTES) low = mid; else high = mid - 1;
  }
  return reply({ ok: true, callId, output: text.slice(0, low), truncated: low < text.length });
}
export async function handleManualToolRunRequest(request: Request, deps: ManualRunDeps): Promise<Response> {
  try {
    if (!deps.authorize(request)) return fail("forbidden", 403);
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return fail("forbidden", 403);
    if (request.method !== "POST" && request.method !== "GET") return fail("method_not_allowed", 405);
    let body: Record<string, unknown>;
    if (request.method === "GET") {
      if ([...url.searchParams.keys()].some(key => key !== "sessionId") || url.searchParams.getAll("sessionId").length !== 1) return fail("invalid_request", 400);
      body = { sessionId: url.searchParams.get("sessionId") };
    } else {
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return fail("invalid_request", 400);
      const text = await boundedBody(request);
      if (text === undefined) return fail("request_too_large", 413);
      try { body = JSON.parse(text); } catch { return fail("invalid_request", 400); }
      if (!object(body) || !safeJson(body) || Object.keys(body).some(key => !["sessionId", "tool", "args"].includes(key)) || Object.keys(body).length !== 3 || !object(body.args)) return fail("invalid_request", 400);
    }
    if (typeof body.sessionId !== "string" || !body.sessionId.trim() || body.sessionId.length > 256) return fail("invalid_request", 400);
    const agent = deps.agents.get(body.sessionId);
    if (!agent) return fail("session_not_found", 404);
    const disabledTools = deps.disabledTools();
    if (!Array.isArray(disabledTools)) return fail("unavailable", 503);
    const schemas = () => deps.tools.schemas(agent).filter(tool => allowed.has(tool.name) && !disabledTools.includes(tool.name) && !!deps.tools.executable(tool.name, agent));
    if (request.method === "GET") {
      const result = { ok: true, tools: schemas().map(({ name, parameters }) => ({ name, parameters })), disabledTools: disabledTools.filter(id => allowed.has(id)) };
      return Buffer.byteLength(JSON.stringify(result)) <= MANUAL_TOOL_RUN_BYTES ? reply(result) : fail("unavailable", 503);
    }
    if (typeof body.tool !== "string" || !allowed.has(body.tool)) return fail("invalid_request", 400);
    if (request.signal.aborted) return fail("cancelled", 499);
    let entered = false;
    try {
      return await agent.runMaintenance(async maintenanceSignal => {
        entered = true;
        const signal = AbortSignal.any([maintenanceSignal, request.signal]);
        if (signal.aborted) return fail("cancelled", 499);
        // Re-read live policy inside the idle lock: a settings save may have raced body parsing.
        if (deps.disabledTools().includes(body.tool as string)) return fail("tool_unavailable", 403);
        const schema = schemas().find(tool => tool.name === body.tool);
        if (!schema) return fail("tool_unavailable", 403);
        if (!validManualToolArgs(schema.parameters, body.args)) return fail("invalid_args", 400);
        const callId = randomUUID();
        const result = await deps.agents.withInitiator(agent, () => deps.tools.execute({ agent, signal, calls: [{ type: "tool-call", id: callId, name: body.tool as string, arguments: JSON.stringify(body.args) }] }));
        if (signal.aborted) return fail("cancelled", 499);
        const execution = result.results.find(item => item.callId === callId)?.result;
        // Native errors may carry remote credentials; never echo their messages or info.
        if (!execution || execution.isError) return fail("execution_failed", 502);
        return outputResponse(callId, execution.value);
      });
    } catch { return request.signal.aborted ? fail("cancelled", 499) : fail(entered ? "execution_failed" : "busy", entered ? 502 : 409); }
  } catch { return request.signal.aborted ? fail("cancelled", 499) : fail("unavailable", 503); }
}
