# Autorecall rework contract

Status: implementation contract for the autorecall-rework team. Audited checkout: `hindsight-dsh-contextual-recall-mvp`, baseline branch `main`, package 0.4.5. This document distinguishes agreed product behavior from **engineering choices**. Historical sketch values are not user-approved defaults. No installation, publish, merge to main, restart, production Save or secret inspection is authorized.

## 1. Scope and invariants

Only the new contextual engine performs automatic **recall**. Remove the old A/B/C synchronous/prompt-background/assistant-background recall paths, their policy resolution, settings, diagnostics and exclusively associated documentation/localization/tests. No compatibility mode, migration, alias, or conversion of old settings. Old values must not enable new automation. Remove the legacy/contextual selector: contextual is the only recall engine, independently enabled.

Preserve manual recall (`hindsight_recall_facts` with its independent budget/cap), manual reflect, knowledge page tools/search/CRUD, retain/session write-back, seeding, code facts, compaction capture/ledger/rehydration, banks/routing, connection/token/setup behavior. Preserve automatic **non-recall** knowledge-page/reflect/standing-context behavior currently sharing auto-injection wiring; separate it from recall rather than deleting the functionality. Shared helpers are not legacy-only merely because an old recall caller uses them. Do not redesign any of these preserved facilities.

Sources and triggers are different concepts. `user_text`, `assistant_text`, `tool_title` switches only admit permitted content into ONE session buffer; enabling a source never requests recall. No timer, polling, topic detector, raw tool arguments/results, hidden reasoning, synthetic plugin/user messages, or fallback serialization of arbitrary objects.

## 2. New configuration (engineering naming/default choices)

Use the same flat keys through settings schema, raw/runtime config, effective-config response/parser, controller, draft and UI. Remove `recallMode`, `contextualBudget`, and the old combined `contextualSources` selector instead of aliasing them.

| Key | Type/range | Engineering default |
| --- | --- | --- |
| `contextualEnabled` | boolean, independent of global plugin enable | **false** |
| `contextualUserText` | boolean | true |
| `contextualAssistantText` | boolean | true |
| `contextualToolTitle` | boolean | true |
| `contextualWindow` | integer 1..1000, N buffer entries | 12 |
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

`low/mid/high` specify transport budget, not source admission or extra thresholds. Renewal X and new-entry K are **configurable thresholds**, with engineering initial values 100% and 3, not hardcoded constants and not inferred from budget. Query minimum 18 follows the current builder's invariant in `contextual-query.ts:16-17`: the longest source label `[assistant_text] ` has 17 Unicode code points and requires at least one content point. If implementation deliberately supports a smaller bound, use min1 with an empty bounded query/no request rather than throwing or sending a label-only query; cover this alternative with a builder test. Master false means no new capture/search/delivery; global disable continues to disable the whole plugin. With master true and all triggers off, collect permitted entries but never search. All sources off produces an accessible warning, not a secretly enabled source or a search. Editing/saving sliders, enabling master, editing sources/window/char bounds, opening settings, loading journals, and rehydrating a session do not initiate searches. The next genuine allowed event may evaluate its applicable triggers.

## 3. Buffer, bounded query, trigger semantics

Session-owned identity is an opaque stable event ID (`event-seq` / tool call ID), not a content hash. Replayed events do not count as new admissions. Allow only nonblank user-authored text, committed assistant text, and existing vetted short tool summaries. Each entry admitted while its source is on participates in the common ordered buffer; the current window W is the newest N currently permitted nonblank entries. Disabling a source excludes it from future queries; do not relabel old entries as another source. Retain the contextual journal/storage safety quotas, namespace isolation and fail-closed capture-gap behavior.

Build one common query from W with `buildContextualQuery`: oldest blocks dropped first, remaining newest block shortened deterministically, source labels retained, Unicode code-point bound and any verified server cost bound applied once in the final builder. I is the set of actual nonempty participating entry IDs **after all bounds**. Neither trigger thresholds nor success marking may use pre-bound W in place of I.

For each backend/bank namespace, P is I of the latest successful query; S is the union of IDs participating in successful queries in that namespace. Define fresh = I minus S. Every dispatch requires nonempty I and fresh nonempty. **Engineering choice:** retaining S prevents an older successfully searched entry becoming 'new' merely because the latest P changed. Successful empty results mark I exactly like a nonempty success. Errors, invalid/oversized responses and failed journal success commits do not mark I, do not advance P, and do not create an immediate retry loop.

Evaluate event triggers only for the corresponding genuine newly admitted entry, and after admission. `new user`, `new assistant`, `tool title`: source-specific event matches, but the query still uses the entire common buffer. A disabled source cannot create its corresponding admitted-entry trigger. Generic admission triggers:

- `first nonempty`: I exists and there has not yet been a successful query in this namespace (errors permit a later natural event to qualify again).
- `window renewal`: P exists and `100 * |P minus I| / |P| >= X`. Thus the denominator is participants of the last successful **bounded** query, not N, the raw transcript or pre-bound W. Before first success, use first-nonempty or another trigger; renewal alone does not bootstrap.
- `K new entries`: `|fresh| >= K`, counting only currently bounded participating IDs.
- `step end` / `turn end`: the matching real committed boundary signal; no aliasing abort, pre-step, close, settle, teardown or disposal into a trigger.

**Engineering choice:** first-nonempty, renewal and K are evaluated on a new admitted-entry event; boundaries evaluate their own trigger. When more than one trigger qualifies for the same evaluation, request once using the maximum enabled budget (`high > mid > low`). Preserve a diagnostic reason set if useful; do not issue one request per reason. These explicit choices resolve the sketch without inventing topic detection or timing.

## 4. Scheduling and delivery

Exactly one physical recall request per session owner at a time. Events during flight are buffered and qualifying evaluations coalesce; do not abort/restart the request. Freeze request query, I, namespace, transport and chosen budget at dispatch. On completion, consume at most one coalesced recheck against current bounds and unsearched context; evaluate only reasons accumulated from natural events and recompute conditions after success marking. A disabled trigger at recheck cannot launch work. Failed requests may consume an already queued natural-event evaluation but may not self-schedule infinite retries.

No cancellation tied to turn AbortSignal, no unsolicited model wake or extra model turn. A result becomes pending and is delivered only at an existing natural pre-model opportunity, with existing contextual durable prepare/admit/release checkpoint protocol and fact-ID namespace deduplication. Retain one-session-owner enforcement, durable flush plus read-back acknowledgement, teardown draining, no late commit from a disposed generation, quotas and fail-closed capture gaps. Config updates are not triggers and do not create another concurrent owner while a physical flight drains.

## 5. Settings UX

Add `Autorecall` as a peer of Overview/Memory/Connection/Diagnostics inside the existing Hindsight settings page. No new window, nested tabs or nested scroll pane. Keep one controller/draft/form across views. Move only automatic recall controls to this view: master, three independent source switches, N and query chars, eight labeled off/low/mid/high trigger sliders, configurable X% renewal and K new-entry thresholds. Keep manual tools and non-recall settings in their existing functional groups. Native DSH primitives/style, semantic accessible names/help, keyboard-operable sliders (arrow/Home/End), visible selected value, focus visibility, responsive single-column layout. Preserve draft/save/discard/revision safety. Do not preview by querying memory on slider edits.

## 6. URL Save investigation and acceptance

The existing guard in `src/client/controller.ts:1108-1130` considers blank form text plus page ownership an endpoint clear. This is a **candidate**, not a proven root cause. Actual baseline reproduction used `/tmp/autorecall-url-repro.test.ts` with current controller and existing FakeScope: saved owned self-hosted URL, URL untouched, unrelated retainSessions edit. Result: PASS, URL field contained saved URL, one retainSessions write, no endpoint block. Five existing endpoint tests also passed. Therefore do not claim that saved-owned/untouched alone reproduces the reported fault, or ship a fictitious fix.

UI implementer must investigate the real Save flow across `src/config-view.ts`, `src/config-contract.ts`, controller hydration, `apiUrlExplicit`, file/inherited endpoint, initially loading/failed effective read, reopening/HMR/draft restoration, and actual settings primitive behavior. Existing test double explicitly describes itself as a transcription of 0.2.0-rc.2, not proof of the current installed runtime. No production Save or secret reading. If no real reproducer exists, report that limitation and retain regression tests rather than claiming root cause.

Acceptance matrix: untouched saved URL; untouched inherited explicit URL; reopen then unrelated save; staged replacement URL with move confirmation; explicit clear with no fallback must be rejected for self-hosted; mode change from implicit cloud/daemon without an explicit URL must remain rejected; explicit fallback inherited endpoint must be honored. Blank untouched/placeholder text is not an edit or a clear. Use actual planned edit/reset intent, not blank display alone. Save must preserve URL provenance, unrelated settings, token (blank secret never deletes), bank/routing and existing explicit target-move confirmation. File secrets must not leak into effective response, console or tests.

## 7. Exact implementation/deletion map

- `vendor/coding-agents/src/core/contextual-recall.ts`: replace current implicit add=>check/full-renewal behavior with independent trigger policy; preserve physical-flight and journal safety. `contextual-query.ts`, `contextual-journal.ts`, `contextual-types.ts`: preserve provenance/ID/success invariants, extend only if needed. Their corresponding `.test.ts` files must cover bounded threshold denominator, S/P, empty success/error, collisions and concurrency.
- `src/contextual-dsh.ts`, `src/contextual-dsh.test.ts`: admission separate from triggers; wire committed step/end and turn/end without making reconciliation itself a trigger. Preserve natural preStep/beforeModel durable delivery. `src/contextual-storage.ts` and `.test.ts`: preserve storage ownership/domain guarantees.
- `vendor/coding-agents/src/dsh.ts`: remove A/B/C hooks, prompt/assistant background scheduling and legacy recall fallback; retain page/reflect/standing-context, session retention, tools, compaction and lifecycle. `src/host.ts`: contextual policy/config/lifecycle integration, no legacy mode selector/fallback.
- `vendor/coding-agents/src/core/runtime.ts`, `config.ts`: replace legacy automatic recall policy/state/getters/config/env projection; preserve manual calls and all out-of-scope runtime methods. `core/auto-inject.ts`, `inject.ts`, `hook.ts`, `knowledge-injection.ts`: mixed-purpose, surgically separate legacy recall branches from preserved non-recall injection. Do NOT delete wholesale. `core/legacy.ts` is not automatically disposable based on filename.
- Legacy-only candidate deletions, after import audit: `vendor/coding-agents/src/core/recall-channels.ts`, `background-recall.ts`, `assistant-recall.ts`; tests `recall-channels.test.ts`, `recall-channels.assistant.test.ts`, `recall-channels.auto-inject.test.ts`, `recall-channels.background.test.ts`, `background-recall.test.ts`, `assistant-recall.test.ts`; top-level vendor `recall-channels.config.test.ts`, `recall-channels.runtime.test.ts`, `recall-channels.findings.test.ts`, `dsh-background-recall.test.ts`, `dsh-recall-findings.test.ts`, `recall-policy.test.ts`. Mixed tests must retain non-recall coverage rather than be removed just to turn CI green.
- `src/fields.ts`, `settings.ts`, `config-view.ts`, `config-contract.ts`: remove A/B/C depth/cap, `autoRecallTypes/Budget/MaxTokens`, `recallOptionsBase`, `recallPolicyOwned`, old automatic-recall ownership/superseded markers and old mode/source selector; preserve manual `recallToolBudget/MaxTokens`, connection ownership, token/bank and non-recall settings. `autoInject`, cadence, timeout, raw recall options/tags may be shared: remove recall-specific meaning/wiring, not preserved page/reflect/manual dependencies. Do not map these keys into new keys.
- `src/client/controller.ts`, `HindsightSection.tsx`, `locales.ts`, `draft-store.ts`: replace recall UI/state/draft whitelist/effective projection; add Autorecall peer; investigate URL Save. `primitives.d.ts`, `__stubs__/primitives.ts` may need accurate slider/test-double additions, not an invented production API.
- Rewrite obsolete assertions in `src/contextual-e2e.test.ts`, `channel-roundtrip.test.ts`, `recall-cap-wire.test.ts`, `cap0-effective-display.test.ts`, `recall-types-passthrough.test.ts`, `recall-claim-without-effective.test.ts`, `regression-tm12-unreadable-recall.test.ts`, `settings*.test.ts`, `config-view.test.ts`; preserve unrelated passthrough/ownership assertions. Update client rendered/controller/section/locale/default/revision/safety tests rather than dropping coverage.
- `README.md`, `README.zh-CN.md`, `DESIGN.md`, `CHANGELOG.md`, `cordis.patch.yml`, `scripts/check-contract.mjs` and tests, `scripts/pin-runtime.mjs` and runtime snapshot references: audit old A/B/C/mode/config claims and remove only obsolete recall claims. Do not alter unrelated runtime pin without evidence. Rebuild generated `dist/host.js`/`lib/client.js` with package build, not manual patches. Historical screenshots depicting old controls must not be presented as current UI.

## 8. Verification and handoff

Existing package scripts (`package.json:61-69`): `pnpm test`, `pnpm run typecheck`, `pnpm run build`, `pnpm run check-runtime`, `pnpm run check-contract`. Run all for integration; record exact exit codes. A runtime-pin failure must be investigated, not bypassed via record-runtime without separate justification. Focused examples: `pnpm test -- src/contextual-dsh.test.ts src/contextual-e2e.test.ts src/contextual-storage.test.ts vendor/coding-agents/src/core/contextual-recall.test.ts vendor/coding-agents/src/core/contextual-query.test.ts vendor/coding-agents/src/core/contextual-journal.test.ts`; `pnpm test -- src/selfhosted-endpoint.test.ts src/client/controller.test.ts src/client/rendered-states.test.ts src/client/settings-safety.test.ts`.

Add direct regressions for every trigger on/off, enabled-source/nontrigger, all triggers off collecting, all sources off warning, query chars excluding old window entries, namespace/bank isolation, Unicode/provenance, repeated historical event, config edits no dispatch, one physical flight/coalesced collision max budget, success-empty, error no marking, boundary no new context, no abort/wake, pending next-natural-step delivery and durable admission. Retain manual tool budget/cap tests, knowledge tools/runtime/page-injection tests, retain/compaction/storage tests, bank routing and token safety tests. UI integration must demonstrate existing URL with refresh and no production mutation, narrow viewport and keyboard controls; a rebuilt artifact alone is not visual verification.

No unresolved product blocker is identified if these explicitly labeled engineering choices are accepted by the captain. Changes to X/K semantics, source defaults, field names or non-recall preservation must be coordinated before parallel implementation; they are not historical user decisions.
