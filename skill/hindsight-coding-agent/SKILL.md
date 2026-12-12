---
name: hindsight-coding-agent
description: Use project memory deliberately before substantial work, with evidence and visible attribution.
---

# Hindsight memory in DeepSeek Harness

Use `hindsight_search_pages(query)` to find past architecture, conventions, decisions and initiatives. Results are server-ranked candidates; snippets may be opening text, not matching passages. Read relevant candidates using `hindsight_read_page(page_id)`, and use `hindsight_list_pages` for a roster. Legacy names `hindsight_search_knowledge_pages`, `hindsight_read_knowledge_page`, `hindsight_list_knowledge_pages` are compatible aliases, not separate stores.

Search before substantial implementation, bug investigation, changing tests, explaining decisions, or checking an approved plan. The code shows today’s behavior; memory records what was said then. Verify claims that a fix works against current code/tests.

If retrieved memory contributes to a reply (including merely confirming a claim), visibly credit that part:

> 🧠 **From Hindsight memory (<page>)** — <the specific facts used>

Unhelpful results need no mention. For deeper why questions use `hindsight_reflect` deliberately (slower), and credit its output with `> 🧠 **From Hindsight memory** — <summary>`.

`hindsight_recall_facts` retrieves raw facts. Use canonical `types` or legacy `kind`, not both. `kind=code` requires strict code-fact provenance; it does not mean every fact about code. `budget` and `max_tokens` are independent explicit retrieval controls.

When enabled, `hindsight_capture_initiative(title,summary)` tracks an approved new capability before coding. Re-capture the same page using `page_id` (legacy `relates_to_page_id`) when scope/rationale changes; do not make a duplicate. Skip routine bug fixes and chores. `hindsight_ingest_document` saves external durable notes/corrections; a verified correction should state the old claim, current evidence and replacement fact. Explicit `document_id` deliberately updates a known old document; otherwise the exact original title determines a collision-safe identity. A host configured with `writeTools:false` does not expose these writes; automatic session retention remains a separate setting.

DSH also supplies `hindsight_list_compacted` and `hindsight_read_compacted` for exact current-session material removed from the model window. Consult them before claiming a forgotten detail is unavailable. Use `hindsight_recall_status`, `hindsight_sync_status` and `hindsight_diagnose` for honest runtime state, not assumptions that missing memory means no prior decision.
