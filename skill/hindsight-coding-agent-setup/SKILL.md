---
name: hindsight-coding-agent-setup
description: Configure and diagnose the self-contained Hindsight plugin for DeepSeek Harness without exposing credentials.
---

# Hindsight DSH setup and diagnostics

This package carries its runtime and companion skills. The authoritative package README documents DSH Settings → Hindsight, model selection, sole Attention Autorecall, compaction recovery and code-fact extraction. Do not replace the fork runtime with a staged upstream runtime.

Shared configuration is layered environment fallback < config file < harness < path < bank, with explicitly page-owned settings preserved by the DSH controller. An untouched page does not adopt defaults. DSH defaults to daemon only when no connection layer explicitly chooses a server. Cloud endpoints require authentication; diagnostics reveal only URL origin, never userinfo/path/query/fragment or header values.

Additional file/env options include `apiHeaders` (`HINDSIGHT_API_HEADERS`, JSON string map), `writeTools`, `sessionContext` (ordered `page:<id>`, `mental_model:<id>`, or bare model ids), `toolGuideMoments`, `pageScope`, `keepToolInputs`, and `recallTags`/`recallTagsMatch`. Page search is not isolated by recall tags. Do not treat recall tags as an authorization boundary. A strict code preset composes configured tags without admitting untagged facts.

Automatic retrieval has only one engine: Session Attention under `contextualEnabled` (default false). The user must explicitly enable that master and desired natural-event triggers; all eight triggers default off. Attention has no independent enable option. The Recall main area shows master, sources and all triggers/thresholds, with a warning when enabled but no trigger is active. Collapsible advanced controls hold selection/connection, query bound and the existing optional native final-score floor. The policy summary is explicitly Draft; Overview separately shows saved effective state with unknown markers. No configurable last-N window remains: observer cap is fixed at 12 and semantic history uses `contextualAttentionMaxEntries`. No settings change starts a search.

Legacy AutoInject automatic reflect/page searches, A/B/C channels, cadence and compatibility controls are removed without migration. Old values cannot enable automation. There is no configurable `injectTimeoutMs`, automatic reflect patience/deadline or automatic `recallOptions` policy. Manual recall/reflect (`reflectToolTimeoutMs`), knowledge-page tools, automatic page roster/preamble refresh (internal fixed 7000 ms deadline), standing `sessionContext`, retention and compaction remain. Manual recall tags are preserved; bank ranking is unchanged.

On an Attention error, fallback is only the latest nonempty source-permitted user question, whole within the final query bounds. No permitted user or an oversized whole question means no search; never fall back to last-N assistant/tool context. Removing the contextual reranker-floor options does not change manual recall or backend bank configuration. Do not tune the surviving optional native final-score floor as part of setup.

The implicit dynamic bank now includes a canonical-root hash. Same-basename unrelated repositories are isolated; linked worktrees share the main root unless `resolveWorktrees:false`. Existing basename-only banks are never automatically adopted, copied, reset, renamed or deleted. To intentionally keep an old bank use its exact explicit `bankId` or mapping/template after checking sharing implications.

Use `hindsight_diagnose` for resolved non-secret connection/bank facts; `hindsight_sync_status` for seed/page/extraction readiness; `hindsight_recall_status` for session recall delivery state. An ambiguous proxy404 or malformed response is an error, not empty memory. Exact unsupported `/pages` endpoint404 permits legacy compatibility fallback, while missing bank never permanently disables page support.

Credential changes are read at request boundaries. Intended daemon/Hindsight children receive private credentials; unrelated agent subprocesses do not receive model secrets through plugin-global environment writes. Never paste secrets into diagnostics or test against working banks. Use synthetic fixtures for verification.
