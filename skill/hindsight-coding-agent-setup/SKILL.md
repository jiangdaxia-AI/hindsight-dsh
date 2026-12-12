---
name: hindsight-coding-agent-setup
description: Configure and diagnose the self-contained Hindsight plugin for DeepSeek Harness without exposing credentials.
---

# Hindsight DSH setup and diagnostics

This package carries its runtime and companion skills. The authoritative package README documents DSH Settings → Hindsight, model selection, independent prompt/assistant recall channels, compaction recovery and code-fact extraction. Do not replace the fork runtime with a staged upstream runtime.

Shared configuration is layered environment fallback < config file < harness < path < bank, with explicitly page-owned settings preserved by the DSH controller. An untouched page does not adopt defaults. DSH defaults to daemon only when no connection layer explicitly chooses a server. Cloud endpoints require authentication; diagnostics reveal only URL origin, never userinfo/path/query/fragment or header values.

Additional file/env options include `apiHeaders` (`HINDSIGHT_API_HEADERS`, JSON string map), `writeTools`, `sessionContext` (ordered `page:<id>`, `mental_model:<id>`, or bare model ids), `injectQueryMaxChars`, `autoInjectEveryTurns`, `toolGuideMoments`, `pageScope`, `keepToolInputs`, and `recallTags`/`recallTagsMatch`. Page search is not isolated by recall tags. Do not treat recall tags as an authorization boundary. A strict code preset composes configured tags without admitting untagged facts.

The implicit dynamic bank now includes a canonical-root hash. Same-basename unrelated repositories are isolated; linked worktrees share the main root unless `resolveWorktrees:false`. Existing basename-only banks are never automatically adopted, copied, reset, renamed or deleted. To intentionally keep an old bank use its exact explicit `bankId` or mapping/template after checking sharing implications.

Use `hindsight_diagnose` for resolved non-secret connection/bank facts; `hindsight_sync_status` for seed/page/extraction readiness; `hindsight_recall_status` for delivery channels. An ambiguous proxy404 or malformed response is an error, not empty memory. Exact unsupported `/pages` endpoint404 permits legacy compatibility fallback, while missing bank never permanently disables page support.

Credential changes are read at request boundaries. Intended daemon/Hindsight children receive private credentials; unrelated agent subprocesses do not receive model secrets through plugin-global environment writes. Never paste secrets into diagnostics or test against working banks. Use synthetic fixtures for verification.
