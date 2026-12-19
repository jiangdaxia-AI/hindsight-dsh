# Autorecall rework contract

Status: current Attention-only implementation contract for `feat/session-attention-mvp`
in `hindsight-dsh-session-attention`. The user-authorized scope below supersedes
this document's original requirement to preserve automatic reflect/page searches.
Original baseline investigations are historical evidence, not current verification.
Engineering defaults are not user-approved tuning recommendations. No installation,
publish, merge to main, restart, production Save or secret inspection is authorized.

## 1. Scope and invariants

Only the contextual engine with mandatory Session Attention performs automatic **retrieval**. Remove old AutoInject automatic reflect/page searches as well as A/B/C synchronous/prompt-background/assistant-background recall paths, their policy resolution, settings, diagnostics and exclusively associated documentation/localization/tests. No compatibility mode, UI, migration, alias or conversion of removed settings. Old values must not enable new automation. `contextualEnabled` is the sole autorecall master, default false; no separate Attention enable switch remains. All existing triggers remain off by default and require explicit user enablement.

Preserve manual recall (`hindsight_recall_facts` with its independent budget/cap), manual reflect, knowledge page tools/search/CRUD, retain/session write-back, seeding, code facts, compaction capture/ledger/rehydration, banks/routing, connection/token/setup behavior. Preserve automatic knowledge-page **roster/preamble refresh** and explicit standing `sessionContext` reads; neither is a goal-based automatic page search. Do not preserve automatic reflect synthesis, page search or their fallback retrieval. Shared helpers still serving tools, roster or standing context are not legacy-only merely because an old caller used them. Do not redesign the preserved facilities, tune the bank or change existing optional native final-score behavior.

Sources and triggers are different concepts. `user_text`, `assistant_text`, `tool_title` switches only admit permitted content into ONE session buffer; enabling a source never requests recall. No timer, polling, topic detector, raw tool arguments/results, hidden reasoning, synthetic plugin/user messages, or fallback serialization of arbitrary objects.

## 2. New configuration (engineering naming/default choices)

Use the same surviving flat keys through settings schema, raw/runtime config,
effective-config response/parser, controller, draft and UI. Remove `recallMode`,
`contextualBudget`, the combined `contextualSources` selector and all legacy A/B/C
policy instead of aliasing them. Also remove `autoInject`, `autoInjectEveryTurn`,
`autoInjectEveryTurns`, `autoReflect`, `injectQueryMaxChars`, `reflectTimeoutMs`,
`reflectPatienceMs`, `recallOptions`, `recallOmit`, `injectTimeoutMs`,
`contextualAttentionEnabled`, `contextualMinRerankerScoreEnabled`,
`contextualMinRerankerScore` and `contextualWindow` (internal `windowSize`) from
current config/runtime/UI. There is no migration.
Manual `reflectToolTimeoutMs`, `reflectBudget`, `recallTimeoutMs`,
`recallToolBudget`, `recallToolMaxTokens` and shared manual recall/reflect tags
survive. Roster refresh uses an internal fixed 7000 ms deadline, not a new setting.

| Key | Type/range | Engineering default |
| --- | --- | --- |
| `contextualEnabled` | boolean, independent of global plugin enable | **false** |
| `contextualUserText` | boolean | true |
| `contextualAssistantText` | boolean | true |
| `contextualToolTitle` | boolean | true |
| `contextualQueryChars` | integer 18..100000, Unicode code points including labels/separators | 2000 |
| `contextualTriggerNewUser` | off/low/mid/high | off |
| `contextualTriggerNewAssistant` | off/low/mid/high | off |
| `contextualTriggerToolTitle` | off/low/mid/high | off |
| `contextualTriggerFirstNonempty` | off/low/mid/high | off |
| `contextualTriggerWindowRenewal` | off/low/mid/high | off |
| `contextualTriggerNewEntries` | off/low/mid/high | off |
| `contextualTriggerStepEnd` | off/low/mid/high | off |
| `contextualTriggerTurnEnd` | off/low/mid/high | off |
| `contextualRenewalPercent` | number 1..100, configurable X | 100 |
| `contextualNewEntries` | integer 1..1000, configurable K | 3 |
| `contextualAttentionEndpoint` | trusted HTTP(S) `/v1` embedding base, redirects rejected | `http://127.0.0.1:8891/v1` |
| `contextualAttentionModel` | nonblank embedding model identifier | `qwen3-embedding-0.6b-q8` |
| `contextualAttentionApiKey` | optional secret for that endpoint only | unset |
| `contextualAttentionTimeoutMs` | integer 1..60000, total preparation deadline | 10000 |
| `contextualAttentionMaxEntries` | integer 1..512, candidate history | 256 |
| `contextualAttentionFocusEntries` | integer 1..16 and ≤ selected | 3 |
| `contextualAttentionSelectedEntries` | integer focus..candidate history | 12 |
| `contextualMinFinalScoreEnabled` | boolean, native request-local final floor | false |
| `contextualMinFinalScore` | finite nonnegative number, explicit zero retained | 0 |

Attention remains the existing extractive, session-local semantic selector; do not
introduce a new model/deployment, learned weights, bank or post-filter. Selection
controls must satisfy `focus ≤ selected ≤ candidate history`. Optional native
`min_scores.final` is unchanged and omitted when off. It is not a probability or
universal 0–1 score. No threshold tuning or bank/reranker changes are authorized.

`low/mid/high` specify transport budget, not source admission or extra thresholds. Renewal X and new-entry K are **configurable thresholds**, with engineering initial values 100% and 3, not hardcoded constants and not inferred from budget. Query minimum 18 follows the current builder's invariant in `contextual-query.ts:16-17`: the longest source label `[assistant_text] ` has 17 Unicode code points and requires at least one content point. If implementation deliberately supports a smaller bound, use min1 with an empty bounded query/no request rather than throwing or sending a label-only query; cover this alternative with a builder test. Master false means no new capture/search/delivery; global disable continues to disable the whole plugin. With master true and all triggers off, collect permitted entries but never search. All sources off produces an accessible warning, not a secretly enabled source or a search. Editing/saving sliders, enabling master, editing sources/Attention/query bounds, opening settings, loading journals, and rehydrating a session do not initiate searches. The next genuine allowed event may evaluate its applicable triggers.

## 3. Buffer, bounded query, trigger semantics

Session-owned identity is an opaque stable event ID (`event-seq` / tool call ID), not a content hash. Replayed events do not count as new admissions. Allow only nonblank user-authored text, committed assistant text, and existing vetted short tool summaries. Each entry admitted while its source is on participates in the common ordered journal. The observer alone retains a fixed 12-entry diagnostic cap; it is not a retrieval/trigger window or user setting. Disabling a source excludes it from future queries; do not relabel old entries as another source. Retain the contextual journal/storage safety quotas, namespace isolation and fail-closed capture-gap behavior.

Every automatic search prepares context through mandatory Session Attention over
the retained permitted journal, with candidate history bounded by
`contextualAttentionMaxEntries`, not a selectable last-N retrieval mode. Preserve the existing semantic selection,
whole latest-user anchoring, chronological role labels, whole human entries and
bounded complete assistant units. Final query bounds include Unicode code points
and the verified server cost envelope. If the whole latest selected user question
cannot fit, abstain rather than truncating away its middle or negation.

On embedding/preparation failure, the **only** fallback is the latest nonempty,
source-permitted user question, whole and role-labelled within both final bounds.
No user question or an oversized whole question means no search. Never serialize
last-N assistant/tool history or arbitrary objects as a fallback; never launch
an embedding retry without a new permitted natural event.

I is the set of actual nonempty participating entry IDs **after all selection and
bounds**. Neither trigger thresholds nor success marking may use the observer buffer or
all embedded candidates in place of I. Diagnostics remain content-free.

For each backend/bank namespace, P is I of the latest successful query; S is the union of IDs participating in successful queries in that namespace. Define fresh = I minus S. Every dispatch requires nonempty I. Successful final wire snapshots, ordered identities and effective low/mid/high budget suppress exact equal/lower-depth repeats. A genuine configured event may search a changed wire snapshot or upgrade depth even with the same identities. Retaining S prevents an older successfully searched entry becoming 'new' merely because the latest P changed; it is not a substitute for wire/depth repeat suppression. Successful empty results mark I exactly like a nonempty success. Errors, invalid/oversized responses and failed journal success commits do not mark I, do not advance P, and do not create an immediate retry loop.

Evaluate event triggers only for the corresponding genuine newly admitted entry, and after admission. `new user`, `new assistant`, `tool title`: source-specific event matches, but the query still uses one common mandatory-Attention selection rather than a source-only query. A disabled source cannot create its corresponding admitted-entry trigger. Generic admission triggers:

- `first nonempty`: I exists and there has not yet been a successful query in this namespace (errors permit a later natural event to qualify again).
- `window renewal`: P exists and `100 * |P minus I| / |P| >= X`. Thus the denominator is participants of the last successful **bounded** query, not the observer cap, raw transcript or pre-bound candidates. Before first success, use first-nonempty or another trigger; renewal alone does not bootstrap.
- `K new entries`: `|fresh| >= K`, counting only currently bounded participating IDs.
- `step end` / `turn end`: the matching real committed boundary signal; no aliasing abort, pre-step, close, settle, teardown or disposal into a trigger.

**Engineering choice:** first-nonempty, renewal and K are evaluated on a new admitted-entry event; boundaries evaluate their own trigger. When more than one trigger qualifies for the same evaluation, request once using the maximum enabled budget (`high > mid > low`). Preserve a diagnostic reason set if useful; do not issue one request per reason. These explicit choices resolve the sketch without inventing topic detection or timing.

## 4. Scheduling and delivery

Exactly one physical recall request per session owner at a time. Events during flight are buffered and qualifying evaluations coalesce; do not abort/restart the request. Freeze request query, I, namespace, transport and chosen budget at dispatch. On completion, consume at most one coalesced recheck against current bounds and unsearched context; evaluate only reasons accumulated from natural events and recompute conditions after success marking. A disabled trigger at recheck cannot launch work. Failed requests may consume an already queued natural-event evaluation but may not self-schedule infinite retries.

No cancellation tied to turn AbortSignal, no unsolicited model wake or extra model turn. A result becomes pending and is delivered only at an existing natural pre-model opportunity, with existing contextual durable prepare/admit/release checkpoint protocol and fact-ID namespace deduplication. Retain one-session-owner enforcement, durable flush plus read-back acknowledgement, teardown draining, no late commit from a disposed generation, quotas and fail-closed capture gaps. Config updates are not triggers and do not create another concurrent owner while a physical flight drains.

## 5. Settings UX

Use the existing five native settings views: Overview / Recall / Retain / Tools /
Connection. Recall contains sole Attention Autorecall. The main area shows the
master, mandatory-Attention and latest-user-only fallback explanation, three
source switches, eight off/low/mid/high triggers and X/K thresholds. Show an
accessible warning when enabled with no active trigger. Collapsible Advanced
holds the query bound, Attention selection/connection (including secret) and
the existing optional native final floor. No configurable window remains: the
observer cap is fixed at 12, separate from semantic candidate history and final
query participation. The policy summary is explicitly Draft, not runtime;
Overview derives saved state from the effective payload and preserves unknowns. No legacy compatibility controls,
Attention toggle, reranker floor, automatic reflect/pages or cadence UI remains.
Keep manual tools, roster/preamble, standing context and non-retrieval settings
in their functional groups. One controller/draft/form, shared Save/Discard,
revision/provenance safety, native DSH primitives, accessible names/help and
keyboard controls remain. No new window, nested tabs or nested scroll pane.
Source admission and settings edits never query memory or enable triggers.

## 6. Historical URL Save investigation and continuing safety invariants

The original baseline guard in `src/client/controller.ts:1108-1130` considered blank form text plus page ownership an endpoint clear. This is a **candidate**, not a proven root cause. Actual baseline reproduction used `/tmp/autorecall-url-repro.test.ts` with the baseline controller and existing FakeScope: saved owned self-hosted URL, URL untouched, unrelated retainSessions edit. Result: PASS, URL field contained saved URL, one retainSessions write, no endpoint block. Five existing endpoint tests also passed. Therefore do not claim that saved-owned/untouched alone reproduces the reported fault, or ship a fictitious fix.

For any Save change, verify the real flow across `src/config-view.ts`, `src/config-contract.ts`, controller hydration, `apiUrlExplicit`, file/inherited endpoint, initially loading/failed effective read, reopening/HMR/draft restoration, and actual settings primitive behavior. Existing test double explicitly describes itself as a transcription of 0.2.0-rc.2, not proof of the current installed runtime. No production Save or secret reading. If no real reproducer exists, report that limitation and retain regression tests rather than claiming root cause.

Acceptance matrix: untouched saved URL; untouched inherited explicit URL; reopen then unrelated save; staged replacement URL with move confirmation; explicit clear with no fallback must be rejected for self-hosted; mode change from implicit cloud/daemon without an explicit URL must remain rejected; explicit fallback inherited endpoint must be honored. Blank untouched/placeholder text is not an edit or a clear. Use actual planned edit/reset intent, not blank display alone. Save must preserve URL provenance, unrelated settings, token (blank secret never deletes), bank/routing and existing explicit target-move confirmation. File secrets must not leak into effective response, console or tests.

## 7. Implementation/deletion map (current scope supersedes original map)

- `vendor/coding-agents/src/core/contextual-recall.ts`: retain the independent trigger policy and mandatory Attention preparation; preserve physical-flight and journal safety. `contextual-query.ts`, `contextual-journal.ts`, `contextual-types.ts`: preserve provenance/ID/success invariants, extend only if needed. Their corresponding `.test.ts` files must cover bounded threshold denominator, S/P, empty success/error, collisions and concurrency.
- `src/contextual-dsh.ts`, `src/contextual-dsh.test.ts`: admission separate from triggers; wire committed step/end and turn/end without making reconciliation itself a trigger. Preserve natural preStep/beforeModel durable delivery. `src/contextual-storage.ts` and `.test.ts`: preserve storage ownership/domain guarantees.
- `vendor/coding-agents/src/dsh.ts`: remove A/B/C hooks, prompt/assistant background scheduling and legacy recall fallback; retain roster/preamble/standing-context, session retention, tools, compaction and lifecycle; remove automatic page search and reflect. `src/host.ts`: contextual policy/config/lifecycle integration, no legacy mode selector/fallback.
- `vendor/coding-agents/src/core/runtime.ts`, `config.ts`: replace legacy automatic recall policy/state/getters/config/env projection; preserve manual calls and all out-of-scope runtime methods. `core/auto-inject.ts`, `inject.ts`, `hook.ts`, `knowledge-injection.ts`: audit imports, remove obsolete automatic reflect/page/recall behavior and retain only helpers still needed for roster/preamble, standing context or tools. Deletion is determined by live callers, not the filename; do not delete preserved facilities wholesale.
- Legacy-only candidate deletions, after import audit: `vendor/coding-agents/src/core/recall-channels.ts`, `background-recall.ts`, `assistant-recall.ts`; tests `recall-channels.test.ts`, `recall-channels.assistant.test.ts`, `recall-channels.auto-inject.test.ts`, `recall-channels.background.test.ts`, `background-recall.test.ts`, `assistant-recall.test.ts`; top-level vendor `recall-channels.config.test.ts`, `recall-channels.runtime.test.ts`, `recall-channels.findings.test.ts`, `dsh-background-recall.test.ts`, `dsh-recall-findings.test.ts`, `recall-policy.test.ts`. Mixed tests must retain non-recall coverage rather than be removed just to turn CI green.
- `src/fields.ts`, `settings.ts`, `config-view.ts`, `config-contract.ts`: remove A/B/C depth/cap, `autoRecallTypes/Budget/MaxTokens`, `recallOptionsBase`, `recallPolicyOwned`, old automatic-recall ownership/superseded markers and old mode/source selector; preserve manual `recallToolBudget/MaxTokens`, connection ownership, token/bank and surviving non-retrieval settings. Remove all automatic keys listed in §2 from raw/runtime/environment/effective/controller/draft/UI surfaces. Shared manual tags remain; removed keys never map into new keys.
- `src/client/controller.ts`, `HindsightSection.tsx`, `locales.ts`, `draft-store.ts`: replace obsolete automatic UI/state/draft whitelist/effective projection; use main plus collapsible Advanced inside Recall; preserve URL Save safety. `primitives.d.ts`, `__stubs__/primitives.ts` may need accurate slider/test-double additions, not an invented production API.
- Rewrite obsolete assertions in `src/contextual-e2e.test.ts`, `channel-roundtrip.test.ts`, `recall-cap-wire.test.ts`, `cap0-effective-display.test.ts`, `recall-types-passthrough.test.ts`, `recall-claim-without-effective.test.ts`, `regression-tm12-unreadable-recall.test.ts`, `settings*.test.ts`, `config-view.test.ts`; preserve unrelated passthrough/ownership assertions. Update client rendered/controller/section/locale/default/revision/safety tests rather than dropping coverage.
- `README.md`, `README.zh-CN.md`, `DESIGN.md`, `CHANGELOG.md`, `cordis.patch.yml`, `scripts/check-contract.mjs` and tests, `scripts/pin-runtime.mjs` and runtime snapshot references: audit old A/B/C/mode/config claims and remove only obsolete recall claims. Do not alter unrelated runtime pin without evidence. Rebuild generated `dist/host.js`/`lib/client.js` with package build, not manual patches. Historical screenshots depicting old controls must not be presented as current UI.

## 8. Verification and handoff

Existing package scripts (`package.json:61-69`): `pnpm test`, `pnpm run typecheck`, `pnpm run build`, `pnpm run check-runtime`, `pnpm run check-contract`. Run all for integration; record exact exit codes. A runtime-pin failure must be investigated, not bypassed via record-runtime without separate justification. Focused examples: `pnpm test -- src/contextual-dsh.test.ts src/contextual-e2e.test.ts src/contextual-storage.test.ts vendor/coding-agents/src/core/contextual-recall.test.ts vendor/coding-agents/src/core/contextual-query.test.ts vendor/coding-agents/src/core/contextual-journal.test.ts`; `pnpm test -- src/selfhosted-endpoint.test.ts src/client/controller.test.ts src/client/rendered-states.test.ts src/client/settings-safety.test.ts`.

Add direct regressions for every trigger on/off, enabled-source/nontrigger, all triggers off collecting, all sources off warning, query bounds excluding unselected or unpacked entries, namespace/bank isolation, Unicode/provenance, repeated historical event, config edits no dispatch, one physical flight/coalesced collision max budget, success-empty, error no marking, boundary no new context, no abort/wake, pending next-natural-step delivery and durable admission. Retain manual tool budget/cap and reflect tests, knowledge tools/runtime/roster/preamble/standing-context tests, retain/compaction/storage tests, bank routing and token safety tests. Add mandatory-Attention and latest-user-only failure regressions (source disabled, no user, whole question too large), removed-key no-enable tests and proof that settings edits remain inert. Do not keep obsolete automatic reflect/page tests as a compatibility contract. UI integration must demonstrate existing URL with refresh and no production mutation, narrow viewport and keyboard controls; a rebuilt artifact alone is not visual verification.

The latest user-authorized Attention-only scope overrides historical preservation of automatic reflect/page search. Coordinate field removals, X/K semantics and surviving roster/tool/standing-context dependencies before parallel implementation. Report actual commands, exit codes and limitations; historical test counts/performance or a rebuilt artifact are not evidence of current tests or deployment.
