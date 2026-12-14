import { normalizeToolDefaults } from "../vendor/coding-agents/src/core/tool-defaults";
export { TOOL_DEFAULT_FIELDS, normalizeToolDefaults, type ToolDefaults, type ToolDefaultField } from "../vendor/coding-agents/src/core/tool-defaults";

/** JSON-only tool preferences shared by the host and client (no runtime dependencies). */
export const HINDSIGHT_TOOL_IDS = [
  "hindsight_sync_status", "hindsight_diagnose",
  "hindsight_search_pages", "hindsight_search_knowledge_pages",
  "hindsight_list_pages", "hindsight_list_knowledge_pages",
  "hindsight_read_page", "hindsight_read_knowledge_page",
  "hindsight_recall_facts", "hindsight_reflect", "hindsight_capture_initiative",
  "hindsight_ingest_document", "hindsight_list_compacted", "hindsight_read_compacted",
] as const;
export type HindsightToolId = (typeof HINDSIGHT_TOOL_IDS)[number];

/** Stable canonical order, no unknown ids, no aliases silently expanded to other tools. */
export function normalizeDisabledTools(value: unknown): HindsightToolId[] {
  const selected = new Set(Array.isArray(value) ? value.filter(item => typeof item === "string") : []);
  return HINDSIGHT_TOOL_IDS.filter(id => selected.has(id));
}

export function sameDisabledTools(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeDisabledTools(a)) === JSON.stringify(normalizeDisabledTools(b));
}

/** Read-only catalogue; parameter summaries describe inputs, never invoke tools. */
export const HINDSIGHT_TOOL_CATALOGUE = [
  {
    "id": "hindsight_sync_status",
    "description": "Report whether this repo's memory bank is in sync: gitlog seed present, how much recent history has been deepened with full diffs, conversations ingested, knowledge pages created, and extractions still running. `synced: true` means the seeded memory is fully queryable. Ingestion is automatic and background — if not synced, it is in progress; nothing to run.",
    "parameters": {}
  },
  {
    "id": "hindsight_diagnose",
    "description": "Report safe Hindsight runtime diagnostics for this coding-agent session: resolved bank, workspace, harness, config location, API endpoint, and non-secret environment overrides. Use this when memory, hooks, MCP tools, or configuration appear not to work. Tokens and other secret values are never returned.",
    "parameters": {}
  },
  {
    "id": "hindsight_search_knowledge_pages",
    "description": "Search this repository's Hindsight knowledge pages for content relevant to a query — hybrid full-text + semantic search, server-side. Call this when the user's question may be answered by the project's accumulated knowledge (architecture, conventions, decisions, initiatives) rather than by reading code. Returns ranked candidates with opening-text snippets, which are not guaranteed matching passages or evidence of relevance; read a full page with hindsight_read_knowledge_page. Credit memory sources visibly when using returned knowledge.",
    "parameters": {
      "query": "string (required)"
    }
  },
  {
    "id": "hindsight_list_knowledge_pages",
    "description": "List this repository's Hindsight knowledge pages — curated, continuously-updated summaries of the project's durable knowledge (architecture, components, conventions, key decisions, and in-flight initiatives). Returns each page's id, title, and a one-line description of what it covers. Call this at the start of any non-trivial task, and again periodically in long sessions, to see what the project already knows before you read code or ask the user. The list changes as work is captured, so re-check it occasionally.",
    "parameters": {}
  },
  {
    "id": "hindsight_read_knowledge_page",
    "description": "Read the full content of one knowledge page by its id (from hindsight_list_knowledge_pages). Call this whenever a listed page is relevant to what you're about to do — e.g. read Conventions before writing new code, Component map before changing a subsystem, or an initiative's page before continuing that feature. A page may contain [[page:<id>]] links to related pages; follow one by calling this tool again with that id. Prefer reading a page over re-deriving the same understanding from source.",
    "parameters": {
      "page_id": "string (required)"
    }
  },
  {
    "id": "hindsight_recall_facts",
    "description": "Search this repository's memory for FACTS, narrowed either to one PRESET or to canonical fact classes. Presets: \"code\" (what the code actually implements, grounded in code-grounded facts), \"preference\" (settled beliefs about how this project should be built — conventions, rules, corrections), \"experience\" (what was done in past sessions), or \"all\". Or name the classes yourself with `types`: any 1–3 of \"observation\" (consolidated beliefs), \"world\" (objective facts) and \"experience\" (what was done). `types` and `kind` are alternatives; send one. Use it when you already know WHICH kind of answer you need: hindsight_reflect reasons across everything and is far slower, while this returns the matching facts directly. Note that preferences and code facts share one underlying fact type in the memory model — \"preference\" returns consolidated beliefs, and \"code\" is the one that filters by provenance tag, so it returns nothing until code-fact ingestion has been enabled.",
    "parameters": {
      "query": "string (required)",
      "kind": "string (optional; all, code, preference, experience)",
      "types": "array (optional; 1–3 observation, world, experience; alternative to kind)",
      "budget": "string (optional; low, mid, high)",
      "max_tokens": "integer (optional; 1–1000000)"
    }
  },
  {
    "id": "hindsight_reflect",
    "description": "Deep memory reasoning: an agentic synthesis over this repository's FULL memory (git decisions, past sessions, ingested knowledge) that answers WHY questions — the past decision and exact rule/values that explain a behavior, bug, or convention. Slower than hindsight_search_knowledge_pages (several seconds): reach for it when pages are too shallow and you need the root cause or the decided literals. When the answer informs your reply, credit it visibly with a blockquote header: \"> 🧠 **From Hindsight memory** — <summary>\".",
    "parameters": {
      "query": "string (required)"
    }
  },
  {
    "id": "hindsight_capture_initiative",
    "description": "Record a new feature or initiative as a tracked knowledge page, so future sessions know it exists and can build on it — and keep that page tracking the plan as it moves.\n\nWHEN TO CALL:\n- Starting one: right after the user approves a plan or finishes brainstorming a new feature/capability and you are about to start implementing — BEFORE you write any code. Leave relates_to_page_id empty.\n- Plan changed: call it AGAIN — mid-implementation is fine and expected — whenever the goal, scope, or rationale of an initiative you already captured materially changes (an approach is dropped, scope grows or shrinks, the why is rewritten). Pass relates_to_page_id = that initiative's page id so the change lands on the existing page. Never mint a second page for the same initiative.\n\nWHEN TO SKIP: bug fixes, small tweaks, refactors, chores, and trivial course-corrections that leave the goal intact are not initiatives — skip them.\n\n- title: short, specific name (e.g. 'Newsletter refinement chat'). On a recapture, reuse the initiative's existing title.\n- summary: 2-3 sentences on what you're building and why — the CURRENT intent, not the originally approved plan (on a recapture, say what changed and why).\n- relates_to_page_id: leave empty for a new initiative. Set it to an existing initiative's page id — from hindsight_list_knowledge_pages, or the id this tool returned earlier — to record a plan change or an enhancement to it.\n\nReturns the page id. The page is generated for you — you never format one yourself.",
    "parameters": {
      "title": "string (required)",
      "summary": "string (required)",
      "page_id": "string (optional; alias of relates_to_page_id)",
      "relates_to_page_id": "string (optional)"
    }
  },
  {
    "id": "hindsight_ingest_document",
    "description": "Save an external document or a block of durable notes/findings into this repository's memory so it informs future recall and pages. Use for design notes, research, or reference material you want remembered — not for the conversation you're already in (that's captured automatically at session end). This is ALSO the correction mechanism: when you verify that a retrieved memory is wrong or outdated, ingest a document titled 'Correction: <topic>' stating what memory claimed, what is actually true, and the evidence — the newer fact supersedes the stale one in future retrieval.",
    "parameters": {
      "title": "string (required)",
      "content": "string (required)",
      "document_id": "string (optional)"
    }
  },
  {
    "id": "hindsight_list_compacted",
    "description": "List the spans of THIS session that context compaction removed from your view, without reading any of them. Each entry gives the span id, its size and the files it touched. Call it when you need to know whether something was dropped before you tell the user a detail is unavailable or re-decide something an earlier turn may have settled. Reading is a separate, more expensive call: hindsight_read_compacted.",
    "parameters": {}
  },
  {
    "id": "hindsight_read_compacted",
    "description": "Read back the verbatim text of one compacted span, by the id hindsight_list_compacted returned. Use it before re-deciding anything the span may already have settled, and before asserting that a detail is gone — compaction removed it from your VIEW, not from the record. Cheaper and more exact than searching: this returns the span itself.",
    "parameters": {
      "span_id": "string (required)"
    }
  },
  {
    "id": "hindsight_search_pages",
    "description": "Search this repository's Hindsight knowledge pages for content relevant to a query — hybrid full-text + semantic search, server-side. Call this when the user's question may be answered by the project's accumulated knowledge (architecture, conventions, decisions, initiatives) rather than by reading code. Returns ranked candidates with opening-text snippets, which are not guaranteed matching passages or evidence of relevance; read a full page with hindsight_read_knowledge_page. Credit memory sources visibly when using returned knowledge.",
    "parameters": {
      "query": "string (required)"
    }
  },
  {
    "id": "hindsight_list_pages",
    "description": "List this repository's Hindsight knowledge pages — curated, continuously-updated summaries of the project's durable knowledge (architecture, components, conventions, key decisions, and in-flight initiatives). Returns each page's id, title, and a one-line description of what it covers. Call this at the start of any non-trivial task, and again periodically in long sessions, to see what the project already knows before you read code or ask the user. The list changes as work is captured, so re-check it occasionally.",
    "parameters": {}
  },
  {
    "id": "hindsight_read_page",
    "description": "Read the full content of one knowledge page by its id (from hindsight_list_knowledge_pages). Call this whenever a listed page is relevant to what you're about to do — e.g. read Conventions before writing new code, Component map before changing a subsystem, or an initiative's page before continuing that feature. A page may contain [[page:<id>]] links to related pages; follow one by calling this tool again with that id. Prefer reading a page over re-deriving the same understanding from source.",
    "parameters": {
      "page_id": "string (required)"
    }
  }
] as const;

/** Validate rather than coerce: an invalid selector must never become a broader search. */
export function validToolDefaults(value: unknown): boolean {
  try { normalizeToolDefaults(value); return true; } catch { return false; }
}
export function sameToolDefaults(a: unknown, b: unknown): boolean {
  try { return JSON.stringify(normalizeToolDefaults(a)) === JSON.stringify(normalizeToolDefaults(b)); }
  catch { return false; }
}
