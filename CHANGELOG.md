# Changelog

## Unreleased

### Changed

- **Attention-only Autorecall, explicitly enabled.** `contextualEnabled` is the
  sole automatic-retrieval master and remains off by default; all eight existing
  event triggers remain off by default. Session Attention is mandatory, not a
  separate opt-in mode. Main settings show the master, source admission and all
  event triggers/thresholds, including an enabled-with-no-triggers warning.
  Collapsible advanced settings hold the query bound, selection/connection and
  the existing optional native final-score floor. Policy summaries are labelled
  Draft; Overview separately reports saved effective state, preserving unknowns.
- **No legacy automatic retrieval or compatibility UI.** Removed AutoInject
  automatic reflect/page searches, A/B/C channels and cadence without migration.
  Removed `autoInject`, `autoInjectEveryTurn`, `autoInjectEveryTurns`,
  `injectQueryMaxChars`, `reflectPatienceMs`, `reflectTimeoutMs`, `autoReflect`,
  `recallOptions`, `recallOmit`, `injectTimeoutMs`, `contextualAttentionEnabled`
  and the contextual reranker-floor options. `contextualWindow` and internal
  `windowSize` are also removed: the observer keeps a fixed 12-entry cap; actual
  semantic history uses `contextualAttentionMaxEntries` and renewal uses final
  query participation IDs. Old values do not enable automation. Roster refresh
  instead has an internal fixed 7000 ms deadline.
- Manual recall/reflect (including `reflectToolTimeoutMs` and manual recall tags),
  knowledge-page tools, automatic page roster/preamble refresh, explicit standing
  `sessionContext`, retain, compaction, banks and connection/routing are preserved.
  This does not change bank ranking, tune thresholds or deploy anything.

### Fixed

- Attention errors fall back **only** to the latest nonempty source-permitted
  user question, whole within the final query bounds. Missing or oversized whole
  user text means no search; assistant/tool history and last-N are not fallbacks.
- Current READMEs no longer describe removed automatic modes as active. The
  2026-12-18 verification snapshot is explicitly historical evidence for `c7d80c1`,
  not current rework tests, performance or deployment evidence.

## Historical released entries

The entries below describe their named releases at the time. Removed settings,
compatibility behavior and old automatic retrieval modes are historical, not the
current configuration contract; see Unreleased and the current README.

## 0.5.0 — 2026-12-15

### Added

- **Contextual automatic recall.** Automatic recall now runs from a persistent typed session buffer
  — permitted user text, assistant text and short scoped tool titles — with one bounded labelled
  query and a durable journal. Eight independent triggers (new user text, new assistant text, new
  tool title, first non-empty context, window renewal, new entries, step end, turn end) each carry
  their own `off`/`low`/`mid`/`high` level, and `contextualEnabled` is the master switch, off by
  default. One physical search runs at a time; results survive the turn and are offered on the next
  natural model step. Sources only decide what enters the buffer — enabling one never requests a
  recall.
- **Optional minimum reranker score.** `contextualMinRerankerScoreEnabled` (default off) and
  `contextualMinRerankerScore` (0–1, default 0) send the request-local
  `min_scores: { reranker: value }`. When off, the filter is omitted even if a threshold is saved.
- **A live session-context view and recall-window console** on the settings page.
- Upstream parity: modern and legacy pages API, canonical tools with legacy aliases, credential
  redaction (including custom headers), session context/cadence/guidance settings, durable
  idempotent retention and replay, scoped provenance and filtering, git-log append, and two packaged
  companion skills under `skill/`.

### Changed

- **The previous automatic recall surface is gone, without migration.** The A/B/C channels
  (`sync`, `backgroundPrompt`, `backgroundAssistant`), their depth and max-token settings, and
  `autoRecallTypes`, `autoRecallBudget`, `autoRecallMaxTokens`, `backgroundRecall`,
  `recallMode`, `contextualBudget` and `contextualSources` are removed; old values are not read and
  do not enable anything. `autoInject` is now `reflect` | `pages` | `none`. Manual recall/reflect,
  knowledge pages, retention, compaction and bank management are unchanged.
- **Implicit bank identity includes a root hash.** With no `bankId`, `mapPathToBank` or
  `bankIdTemplate`, the bank id is `coding-agent::<name>-<root-hash>`, so two repositories sharing
  a basename no longer share memory. Nothing is probed, adopted or migrated. The DSH settings
  default keeps `bankIdTemplate: "coding-agent::{gitProject}"`, so profiles set up through the
  settings page keep their current bank names.
- The settings page was reworked: Overview / Recall / Retain / Tools / Connection, with connection
  settings validated only when they change and settings writes planned only from explicit edits.

### Fixed

- Contextual recall results are bounded and background failures are exposed.
- Contextual storage is released on plugin reload; queued owner initialization is drained across
  mode transitions.
- The first contextual user event is admitted before the initial pre-step.
- Settings and tool help clarified in English, Russian and Chinese.

## 0.4.5 — 2026-12-11

### Fixed

- **DSH history import finds the newest session file.** The importer looked for exactly
  `session.jsonl.zstd` and `session.jsonl`, so a harness that had moved to a versioned
  `session.vN.jsonl` imported nothing at all. It now takes the highest generation (compressed wins
  an equal-version tie) and skips the events a forked session inherits from its parent, so a fork is
  imported as what it added rather than as a copy of the session it came from.

### Changed

- **A survey no longer borrows another agent's CLI.** The survey picked a recipe by trying
  `claude-code`, `codex`, `antigravity-cli`, `opencode` in order when the current harness had none,
  which spawned a foreign CLI against this session's history. It now uses the current harness's own
  recipe or none: `dsh` has no supported recipe yet, so a survey on dsh logs
  `skipped: current harness has no supported CLI recipe` and returns without running. Honest
  skipping replaces a cross-harness guess; the survey feature is unchanged for the harnesses that do
  have a recipe.

## 0.4.4 — 2026-12-10

### Fixed

- **An unreadable recall class or depth is reported honestly without making the page unsavable.**
  The effective card used to map a `recallOptions.types` this build cannot spell to `observation`
  and an unreadable `budget` to `low`, claiming values the file never held and contradicting
  `statusPolicyOf` beside it. It now marks them in `missing[]` — the existing "unknown" chip renders
  them, so no locale key is invented — while the two fields stay schema-valid. The opaque original
  rides through `recallOptionsBase` untouched, and a recall-group Save claims only the control the
  user actually edited: the previous group claim wrote the value in force back for its siblings, so
  a profile carrying an unreadable value could not save *anything* (`Config` rejects `"unknown"`).
  The pre-channel budget keeps its provenance through `paths` and `banks` resolution, so an explicit
  channel depth no longer reconstructs an opaque value as `low`.

### Changed

- **The settings page is grouped into four local views** — Overview / Memory / Connection /
  Diagnostics — over the same controller, staged draft and Save/Discard form. Overview keeps the
  status line, the effective behaviour and the libraries together; the detailed controls move to the
  other three. Navigation is the host `Button`, the single 640px breakpoint is unchanged, and the
  effective card keeps its `superseded` and `effectiveNotApplicable` markers with assertions. The
  layout-order decision is documented in DESIGN.md separately from the implementation.

## 0.4.3 — 2026-12-10

### Fixed

- **An unanswered count is no longer printed as a zero.** `collectRecords`, `collectBank` and
  `collectBanks` answered `— (the server did not answer)` while the record counters beside them said
  "0 facts" for a bank the report had not read, and a failed knowledge-page read said "none yet".
  The counters are `number | null` now, the page prints `—` for the same case, and an answered zero
  stays `0`.
- **A server's own error body can no longer carry this client's token.** `req()` built its `Error`
  from the response body verbatim, so a gateway that echoes the request's `Authorization` header put
  the live bearer token into plugin.log, `diag.jsonl` and a model-facing tool error — contradicting
  the "never log or report the VALUE" promise `apiToken` makes. The token and the header spelling are
  replaced; the status and the server's own words survive.
- **A cleared recall cap reads as `0` on the effective card.** The page writes "no cap" as an ABSENT
  `max_tokens` plus `recallOmit`, which is exactly what `statusPolicyOf` calls `cap none`;
  `legacy.maxTokens` mapped that same absence to the runtime's 2000 default, so the card and the
  status report disagreed about a deliberate 0.
- **The bind line reports this directory's target.** It printed a bare `loadConfig`, so a
  `banks.<id>` or `paths` section that renames the bank, moves the endpoint or switches memory off
  for this directory was invisible while memory in that directory used it — the same contradiction
  #24 and #54 removed from the other surfaces. It now resolves through `resolveHostMemory`, and
  `src/bind-line-scope.test.ts` drives the real `apply()` and the real log line.
- **The library and config routes serialize only the endpoint's origin.** URL credentials in userinfo
  reached the page; the effective payload already reduced to the origin, so the two disagreed.
- **A model pick resolves only inside the route it names.** A choice was matched across routes, so a
  pick on one gateway could be spent against another's credential.
- **The page no longer claims recall defaults while the effective read failed** — it waits for an
  answer instead of projecting schema defaults over a working server.
- **`status` applies the runtime's every-turn gate**, so the reported cadence is the one the runtime
  would honour rather than the raw setting.
- **The spawn-credential file is `0600` on every write, not only on creation.** A file left wider by
  an older build, a rotation or a manual touch kept that mode while receiving the live token.
- **`status` requires an answered zero operations for "synced"**, instead of reading an unread
  counter as "nothing pending".
- **The bank listing is read to the end before calling banks foreign**, and a short page no longer
  ends the walk (a server that caps the page below the client's limit looked like a complete list).
- **A 200 that is not a listing is an error, not an empty answer** — for `hasDocuments` and for the
  operations reader, so "unreadable" stops being spelled `0` / `false`.
- **A restart is observed**: setup waits for the old instance to stop before judging the new one, so
  a healthy port on the OLD process no longer reads as "already running".
- **`isServerHealthy` reads the documented `/health` body.** Any 2xx used to count, so a proxy page
  answering 200 adopted the port.
- **The session cache writes the synthesis `0600` inside a `0700` directory**, on every write.
- **`resetStagedField` clears the `saveBlocked` refusal it just made**, so the page cannot stay
  blocked after the user fixed the field.
- **The setup answer is identified by the status changing**, not by a timestamp the two sides can
  disagree about.
- **The settings service and the status publisher are assigned from the settings injection.** They
  were only assigned in the `settings`+`credentials`+`llm` injection, so a settings-only composition
  — exactly the broken state one-click setup exists to fix — consumed the request, never
  acknowledged it and published nothing.
- **`injectTimeoutMs` and `seedLimit` go through the same typo guard** as the other numeric fields.
- **`apiPort` is bounded by the page's own hard limits** before the write.
- **The move dialog resolves this directory's banks section** for its "before" side.
- **A superseded daemon-model refresh is dropped** instead of re-pinning the retired model.
- **An unrepresentable event time is omitted** from the transcript instead of aborting it.

## 0.4.2 — 2026-12-09

### Fixed

- **A settings write issued during an HMR reload can no longer be lost.** Every settings write goes
  through `settleSettingsWrite` because `configEditor.edit` serializes itself under dsh-hmr's
  exclusive transaction, and that transaction is an `AsyncLocalStorage` store that follows every
  async continuation created inside it. The old escape was a `setInterval` created at module load,
  on the theory that "the plugin is imported outside any transaction" — true at boot, false on every
  reload, which imports the module from *inside* `runExclusive`. A reloaded instance therefore
  inherited the store forever and every retry was refused. The live log on this machine carried 180
  `settings write never landed` lines, 155 of them `publish modelChoices` — so a model picked on the
  settings page could fail to persist, and a retired `setupStatus` kept the page reporting a setup
  that was not running.

  The drainer now runs off a `MessagePort` — async-resource context is captured when the resource is
  created, so a port built before the transaction delivers its messages with an empty store no
  matter which context posts to it (verified against `node:async_hooks`; `setTimeout`,
  `setImmediate`, `queueMicrotask`, `process.nextTick`, an outside-promise `then()` and an `fs`
  callback all still read it). The port is cached on `globalThis` so a reloaded module instance
  reuses the clean one instead of building a poisoned replacement. If a process is forced to load
  the plugin for the first time from inside a reload, the retry budget is unchanged and the warning
  now names that cause and its remedy instead of reporting only the symptom.

## 0.4.1 — 2026-12-09

### Fixed

- **A cleared recall cap reaches the wire as NO `max_tokens` in every mode.** 0.4.0 dropped the key
  from the body and recorded the omission in `recallOmit`, but armed that list inside the channel
  branch alone — where the synchronous channel happened to rewrite the body. A profile with no
  channel key, which is every profile that predates 0.4.0, therefore sent the client's default 2000
  for a cap the settings page had deliberately cleared, and a hand-written `"max_tokens": 0` went
  out as a literal zero-token cap. The omission is now stated by the layer that chose it and honoured
  in `resolveConfig` and in the bank/path merge.
- **`hindsight status` reports the three recall channels.** Since 0.4.0 the report was built only
  from `recallOptions` / `autoInjectEveryTurn`, which describe ONE automatic body, so a profile with
  all three channels off and one with a background depth printed the byte-identical policy line.
  The resolved channels now have their own `channels` line and `--json` field, `max_tokens: 0`
  prints `cap none` instead of `cap unknown`, and "all off" says so instead of printing a budget.
- **The settings page keeps a recall `types` array it cannot spell.** The control is one closed
  Select; the runtime accepts any subset of the fact classes. Because a save touching any automatic
  recall control writes all three (they are one object on the wire), an unrelated edit rewrote
  `types` with the Select's approximation — `["observation","world","procedure"]` lost `procedure`,
  and `["procedure"]` was rewritten as `["observation"]`. An inexpressible array now rides through
  the existing passthrough, and the key is claimed only when the user actually picks a combo.
- **`hindsight doctor` reports the newest bind event, not any failure in the tail.** The verdict was
  "FAILED" whenever the 256 KB tail contained any older `failed to bind` line, even when a later
  `memory plugin bound` proved the plugin came up; the live log carried 224 stale failures against
  3665 successful binds. A failure that comes after the last success is still reported.
- **The configuration-in-force card resolves for this process's directory.** It called `loadConfig`
  alone — the global file — while the library card on the same page and every session resolve
  `loadConfig → deriveBankId → applyBankConfig`. A `banks.<id>` / `paths.<dir>` section that moved
  the endpoint, renamed the bank or switched memory off was invisible to the card that claims to
  show the configuration IN FORCE.
- **A self-hosted save that names no endpoint is refused.** The guard compared the RESOLVED endpoint
  with the empty string, and `resolveConfig` always returns a non-empty URL, so the branch was
  unreachable: switching cloud → self-hosted without typing a URL saved `serverMode: self-hosted`
  while the runtime kept the Cloud endpoint — a 401 without a token, or this profile's own server
  token sent to someone else's server. The host now answers `apiUrlExplicit` explicitly, and the
  page refuses only when it has that answer.
- **`hidden` bank counts come from the server's total.** `collectBanks` derived it from the listing
  window, so a 300-bank server answered one `limit=200` page and printed 199 where `bank-admin` —
  on the same response — derived 299. The report contradicted its own header.
- **Daemon unpinning walks past a key the profile never had.** `hindsight-embed profile remove-env`
  exits 1 for a key the profile does not carry, which is the ordinary case for a subscription pick
  that has no BASE_URL; the loop stopped there and left MODEL (and everything after it) pinned, so
  the next daemon came back on the retired model while the page showed the new resolution. A real
  failure still stops the loop.
- **A setup request the host will not run is acknowledged.** A nonce already in the document at bind
  was adopted into `lastRequest` and then neither re-run (deliberate) nor cleared, so after a crash
  it survived in the saved profile as if it were a preference, and a `setupStatus` left at
  `running` kept the page showing a run whose process was gone. One reconcile at bind clears the
  stale nonce and retires the dead status; a click during a long run is now acknowledged instead of
  swallowed.
- **An unanswered count is reported as unknown, not zero.** `collectRecords` / `collectBank` used
  `?? 0`, so a failed `GET /v1/default/banks` or a bank past the first page printed "0 facts" and
  "documents 0" for a bank the report never read — in the same output as its own "the server did
  not answer". A populated bank looked empty.
- **The daemon endpoint is part of the model identity.** The restart comparison used
  provider + model, and every custom endpoint reaches the daemon through the `openai` provider, so
  two gateways advertising the same model id gave the same key: moving between them found the port
  healthy, answered `needsRestart: false`, and left the daemon calling the old endpoint. The
  recorded status now carries a sanitized endpoint identity (`scheme://host[:port]/path`, with
  userinfo, query and fragment dropped), so no credential can reach the settings document; a status
  written by an older version keeps the old fail-open behaviour.

### Changed

- **`hindsight inspect --json`: the record counters are `number | null`.** `facts`, `documents` and
  `pages` (and the bank detail's counters) now carry `null` for "the server did not answer" instead
  of a fabricated `0`. This is a shape change for shell consumers: a `jq` expression doing
  arithmetic on these fields will see `null` where it used to see a wrong number. The text report
  prints `—` for the same case, and an answered zero is still `0`.

## 0.4.0 — 2026-12-08

### Added

- **Three independent recall channels, each with its own depth and cap.** `syncRecallDepth`,
  `backgroundPromptDepth` and `backgroundAssistantDepth` take `off|low|mid|high`, with
  `syncRecallMaxTokens`, `backgroundPromptMaxTokens` and `backgroundAssistantMaxTokens` capping
  each channel's fact text (`0` sends no `max_tokens`). Setting one never changes another. Channel
  A is the awaited retrieval before a step's first model call; B asks the bank for the same user
  prompt without holding that step; C asks about committed intermediate tool-call text of the same
  turn. B and C share one PHYSICAL flight per session (B first): an abort does not settle a
  transport, so a request that arrives while another is still landing is coalesced (latest wins)
  and starts when the slot frees, never as a second socket — but only while the host pool has room.
  At the four-transport bound EVERY request is skipped, never queued, whichever session it belongs
  to; and a session closed and reopened under the same persistent id waits for its old transport to
  settle before asking again. C coalesces to the latest text and keeps at most two unread results.
  Delivery is only on a later natural step of the same turn — no extra inference and no
  turn-stopping wait.
- **Cross-channel fact dedup.** Facts delivered on one session-turn are deduplicated across A/B/C
  by trimmed, whitespace-collapsed, NFC-normalized text; a wholly duplicate answer reports
  `skipped`/`duplicate` instead of being injected again. A partially duplicate A keeps its new
  facts and drops only the repeated ones, and the ledger records a fact only once the step's block
  is actually delivered.
- **Settings page: three depth selectors with their own caps**, effective values from the resolved
  config, an explanation of when each channel applies, and the legacy `backgroundRecall` /
  automatic depth / cap controls kept visible and marked superseded (EN and ZH).

### Fixed

- A `max_tokens` of 0 now survives the real client constructor: the body carries no `max_tokens`
  at all instead of the client's default 2000 (`recallOmit`).
- A legacy whole-page settings document (`adopted: true`) no longer claims the six new keys. It
  carries their schema defaults, so projecting them reset A to `low`, turned B/C off and capped
  everything at 2000 on the first unrelated save; only this build's per-field manifest claims a
  channel key now.
- Channel keys in a `banks.<id>` or `paths` section are applied. They resolve into
  `recallChannels`/`recallOptions`, so the generic per-field override loop could not carry them.
- A scoped section that REPLACES `recallOptions` now records the values it set as that scope's
  legacy policy. It was passed the body instead of the raw envelope, so it recorded the defaults
  `low/2000`; the next partial resolve then rebuilt every channel the scope did not name from that
  record, and the effective view showed budgets the bank was not using.
- A `banks.<id>`/`paths` section that sets `backgroundRecall` or `backgroundRecallFromAssistant`
  now re-derives its channel depths from that opt-in. Only channel and `recallOptions` patches used
  to trigger the recalculation, and it read the global booleans, so a bank could say
  `backgroundRecall: true` and still resolve B to `off`.
- A disposed session keeps its PHYSICAL background flight until the transport really settles, so
  closing and reopening the same persistent session id cannot open a second socket over the first.
- A partially duplicate channel-A answer drops only the repeated facts and keeps the new ones; a
  wholly duplicate one no longer takes the knowledge-page preamble/roster it was joined to, and a
  fact is marked delivered only after the block actually goes in.
- With none of the six keys present, the background channels send the configured
  `recallOptions` body again instead of being forced to `budget: "low"`.
- The effective view reports the file's legacy budget/cap (not the rewritten synchronous body), and
  marks a legacy key superseded only when no channel still inherits it.
- A ready C result is appended beside channel A instead of replacing it, so a late synthesis that
  AutoInject already marked delivered is not lost; A is also filtered through the per-turn ledger,
  so a steer inside one turn does not re-inject facts that turn already carries.
- B is cancelled by the host's step signal and by a `turn/end` event, not only by
  `agent/turn-stopping`/disposal, so an error or cancelled turn does not hold a transport.
- A cold-bank deferral is reported to the adapter (`AutoInjectDelivery.deferred`), so the B fired
  before the awaited A is cancelled instead of landing on a turn that asked for no memory.

### Compatibility

- **A configuration that carries none of the six keys keeps 0.3.1's depths, caps and channel
  topology**: depths and caps come from `recallOptions`, and the two background booleans decide
  B/C. The shared scheduler rules (one physical request per session, skip at the bound,
  abort/`turn/end` cancellation, A/B/C dedup) apply in that mode too, so only its topology — not
  its overlap timing — is unchanged. A key that is present overrides only its own channel; an
  explicit `off` is preserved, all three off disables automatic memory, and `autoInject: "none"`
  keeps its meaning.
- Any channel key also opts that configuration into independent channel scheduling: A runs
  alongside B, and B no longer substitutes it. The background channels' own depths/caps are
  unchanged by this; it is the same switch that makes the new keys meaningful.

## 0.3.1 — 2026-12-07

### Fixed

- **The recall caps save as bounded integers, and a blank field removes the override.** `-1`, `1.5`,
  `not a number` or `1000001` used to be saved; the page now refuses the write, names the field and
  marks it `aria-invalid`, before any mutation. `0` stays what it always meant on the page — send no
  cap — which is not the same fact as "the runtime will not send `max_tokens`", and the docs now say
  so rather than making the two agree silently.
- **A change to the planned memory target is confirmed after normalization.** A fixed bank replaced
  by a template, or the reverse, changes what every session resolves to; the dialog now compares the
  resolved target instead of the raw field text, and cancelling leaves the configuration untouched.
- **A control that does not apply is disabled and explained, without clearing its saved value.** A
  cadence set before switching the automatic source away still applies when the source returns;
  inapplicable is not the same as unset.
- **Deduplicated background context is reported separately from a new delivery.** A block skipped
  because a live copy is still in the model-visible surface was reported as `injected`; it now
  reports `duplicate`, and the every-turn cadence keeps searching.

### Changed

- **The effective-configuration card shows more of the profile and names where each value comes
  from.** Provenance is read from the actual projected layer rather than inferred by comparing
  values to defaults, a field the response did not carry reads as unknown rather than `false`, and
  `apiUrl` is reduced to its origin so credentials in a URL never reach a page that gets pasted into
  bug reports. The confirmation dialog's fallback target gets the same treatment.

### Experimental

- **`assistantRecall`: complete the recall from finished assistant text** (off by default, no
  persisted-data or configuration change). With it on, a completed assistant message carrying a tool
  call is the text a later natural step recalls against, read in order: up to two unread results per
  session, one active search, only the latest waiting text, and a new search waits while both result
  slots are full. Results are injected only on a later natural step of the **same** turn; ending the
  turn or disposing the agent discards unread and pending work, and no extra model step is added.
  Still an experiment, not a contract: it was not re-verified against a real DSH loop after its own
  follow-up, and the synchronous path remains the default.

## 0.3.0 — 2026-12-04

### Added

- **Recall can select fact classes, and the explicit call has its own depth and cap.** The tool
  accepted only the semantic presets (`all` / `code` / `preference` / `experience`), where `code` is
  a provenance *tag* filter — so "world facts about X", or a mixed set, had no spelling. It now
  takes the API's own `types` selector (1–3 of `observation | world | experience`), orthogonal to
  the presets: sending both is refused before any request is built. `recallToolBudget` and
  `recallToolMaxTokens` set the explicit call's depth and cap (per-call arguments still win), and
  with them unset the wire body is byte-identical to before. The settings page renders both halves.
- **The settings page writes only the settings it owns.** One Save used to pin every field the page
  rendered — including schema defaults the user never chose — so a later edit of the shared config
  file stopped reaching memory. The page now names what it supplies in an `ownedFields` manifest, in
  the same mutation as the values, and every other field stays the file's. Nothing writes the old
  whole-page marker any more; a document an older build adopted still projects as a whole page.
- **Out-of-range values are refused before the write.** A port outside 1..65535, a recall cap beyond
  its ceiling, or `injectTimeoutMs` under the schema floor is named, marked `aria-invalid`, and not
  saved — instead of breaking the next profile load.
- **An empty field says what it means, and Reset goes to the factory default.** Five states (factory
  value, inherited, set here, set here at default, unknown) with a chip and a `Default:` /
  `In force:` helper; the placeholder is never the value in force. Reset used to copy the live
  configuration back; it now stages `DEFAULT_SETTINGS` and discloses the change.
- **The configuration-in-force read has honest states** (`loading` / `ready` / `older-host` /
  `unreadable` / `unknown`), with a Retry, and `missing[]` so "no key" is not rendered as `0`/`off`.
- **An unsaved edit survives the dialog closing and a page reload.** Drafts live in `sessionStorage`
  (namespaced, 24 h TTL, fingerprinted against the revision and layer) and never hold the token or a
  confirmation. The leave guard moved to the page, so closing the host dialog no longer disarms it.
- **`/hindsight status` and `hindsight-dsh status`** report the retrieval policy in force and the
  current bank's readiness. The subcommand was advertised by the help and answered "unknown option":
  the grammar now accepts it. One bounded `GET /stats`; a counter the server omitted prints `—`, not
  `0`; the body is allowlisted and never echoed, so a token or a path in it cannot reach either
  surface.
- **Opt-in background recall (dsh).** `backgroundRecall: false` by default. With `autoInject:
  "recall"`, dsh asks the bank for the turn's raw recall without holding the first step and delivers
  the answer on a later step of the **same** turn. A one-step answer may get no memory; nothing is
  carried into the next turn, and a new prompt supersedes the older request. Both once-per-session
  and every-message cadences follow the existing settings. Requires dsh's `turn`/`step`/`signal`; a
  host without them keeps the synchronous path. Transport cancellation closes the socket, and a 429
  is terminal for this request.
- **`hindsight_recall_status` (dsh)**, a session-scoped read-only report of the last background
  request: pending, ready, delivered, skipped (empty / turn ended / newer prompt / no free transport),
  cancelled or failed. No prompts, bodies, credentials or paths.
- **Settings → Hindsight → Background recall**, enabled only when the automatic source is `recall`,
  with en/zh copy.

### Changed

- **The connection, endpoint and bank controls are staged and confirmed** before a save that would
  move memory.
- `recallOptions` keys the page does not render travel through a save verbatim (`recallOptionsBase`),
  so a hand-configured `include` is not dropped by an unrelated click.

- **Opt-in background recall (dsh).** `backgroundRecall: false` by default. With `autoInject: "recall"`, dsh asks the bank for the turn's raw recall without holding the first step and delivers the answer on a later step of the **same** turn. A one-step answer may get no memory; nothing is carried into the next turn, and a new prompt supersedes the older request. Both once-per-session and every-message cadences follow the existing settings. Requires dsh's `turn`/`step`/`signal`; a host without them keeps the synchronous path. Transport cancellation closes the socket, and a 429 is terminal for this request.
- **`hindsight_recall_status` (dsh)**, a session-scoped read-only report of the last background request: pending, ready, delivered, skipped (empty / turn ended / newer prompt / no free transport), cancelled or failed. No prompts, bodies, credentials or paths.
- **Settings → Hindsight → Background recall**, enabled only when the automatic source is `recall`, with en/zh copy.

## 0.2.7 — 2026-12-03

### Fixed

- **Injected recall is deduped by what the model actually receives, not by the last block.** The
  adapter remembered only the previous injected block, so a turn sequence A → B → A appended A a
  second time even though a live copy of A was still in the model-visible surface. It now remembers
  up to eight distinct bodies, each with the message it was injected as, and asks
  `session.surface.nodes` whether that message is still live; a host without the surface falls back
  to the compaction ledger, and a host with neither keeps the previous skip rather than guessing.
  Re-injecting after compaction removed the copy is the intended path, not a defect.
- **A reachability probe no longer repaints the library list.** "Check now" shares the library
  route, and applying its answer wrote the list it was not asked to change — re-rendering, and on a
  slower server re-ordering or blanking, rows the user was reading.
- **The config route's failure answer no longer carries a filesystem path.** A failed read used to
  answer `<home>/.hindsight/coding-agent.json: EACCES`; the page renders that string and users paste
  it into bug reports, so anything path-shaped becomes the code `config-unreadable`.
- **`reflectTimeoutMs` / `reflectToolTimeoutMs` reject non-positive values.** A typo (or a negative
  `HINDSIGHT_REFLECT_*`) reached `AbortSignal.timeout()` and made every reflect fail with a
  `RangeError`. Both now resolve through the same guard `recallTimeoutMs` already had, without
  changing any default: an invalid tool value still inherits a raised hook deadline and never lowers
  the tool below its own default.
- **The page retries a transient effective-config read once.** The read races the host half's start,
  so a single failure used to leave the page rendering the settings document for the rest of the
  session even after the host came up. One bounded retry (1.5 s), skipped for a 404 (an older host
  half will not grow the route), cancelled on unmount.

## 0.2.6 — 2026-12-02

### Fixed

- After a save the section re-reads the configuration in force, so the "from the shared config file"
  line turns into "these are the values this page saved" instead of describing the state before the
  click.

## 0.2.5 — 2026-12-02

### Fixed

- The Connection controls show the configuration in force until this page saves its own: the mode
  select and the bank/endpoint fields no longer render the host schema's local-daemon defaults over
  a working self-hosted server, and an empty field shows the value in force as its placeholder.

## 0.2.4 — 2026-12-02

### Changed

- The Hindsight settings section is rebuilt around the native dsh surface (see `DESIGN.md`): a
  status summary of the configuration in force, then Connection, Automatic memory, Advanced and
  Diagnostics, with the local-service setup card shown only in daemon mode.
- Switching the connection mode, the endpoint or the bank is staged and confirmed before it is
  saved; a draft that would move memory cannot be written silently.
- A manual reachability check and the saved/error states report what was actually observed, and a
  dirty draft warns before the page is left.

## 0.2.3 — 2026-12-02

### Fixed

- The `injectTimeoutMs` schema field no longer rejects its own default. Schemastery validates a
  step as a multiple OFFSET BY `min`, so `.step(1000).min(500)` refused 7000 and the whole Loader
  entry failed to activate — memory off, no tools, no page. A regression test now validates the
  defaults through the schema itself.

## 0.2.2 — 2026-12-02

### Fixed

- The settings page shows the configuration memory is **actually using**. A new read-only route
  (`GET /api/hindsight/config`) returns the values a session would get from `loadConfig` — the
  shared `~/.hindsight/coding-agent.json` included — and the page renders them, so a profile that
  never saved the page no longer displays the local-daemon defaults (port 9077, no bank) over a
  working self-hosted server. Opening the page issues that one GET and writes nothing.
- Saving one control no longer rewrites the settings it never showed. The page's layer now projects
  only the keys the document carries (no `DEFAULT_SETTINGS` fill-in), and the first save adopts with
  the resolved values in tow, so `autoInject`, `autoInjectEveryTurn`, `injectTimeoutMs`,
  `retainSessions`, `retainMetadata` and any key the page does not render survive the click.
- A setup run only moves memory to a local service when the click asked for it. The mode switch is
  the card's own "switch to the local service" button; an idle page or a stray click writes nothing.

### Added

- The page exposes `autoInjectEveryTurn` and `injectTimeoutMs`, so per-message recall and its
  budget can be read and changed where the rest of the memory behaviour lives.

## 0.2.1 — 2026-12-02

### Added

- `autoInjectEveryTurn` (harness config, dsh): repeat the configured retrieval source
  (`autoInject: "pages"` / `"recall"`) on **every user turn** instead of once per session. Retrieval
  only — no LLM call, the synthesis slot is untouched, nothing is cached, and a turn that times out
  is retried by the next one’s own prompt. Ignored when `autoInject` is `"reflect"`. The per-turn
  notice is emitted once, and dsh’s `lastInjected` dedup still keeps a single copy of an unchanged
  block in history.

## 0.2.0 — 2026-12-02

### Changed

- `hindsight_recall_facts` now waits 120 s by default (was a hard-coded 20 s, below the measured
  21–25 s latency of `budget: "mid"` recall on a populated bank) and is configurable with
  `recallTimeoutMs` / `HINDSIGHT_RECALL_TIMEOUT_MS`. Values that cannot be a deadline fall back to
  the default instead of failing the call.
- **Breaking:** `/hindsight banks --all` is gone (exit 2, no request). Every admin surface —
  `/hindsight banks`, `bank <id>`, `documents <id>`, the CLI and the settings page — is scoped to
  the bank this profile resolves to, plus ids named in the new `manageBanks` /
  `HINDSIGHT_MANAGE_BANKS` setting. `?all=1` on the settings route is ignored.
- Deleting a bank is narrower than reading it: only the profile's current bank can be removed, the
  request must repeat the id in `confirmBankId`, and the row carries `canDelete` so the card renders
  no delete control for a bank reached through `manageBanks`. A switched-off context (`optInOnly`
  outside its list, a `disabled` path/bank section) now has no current bank at all, so it can
  neither read nor delete its would-be bank.

### Fixed

- The library delete route no longer reports connection or server failures as `404 refused`. A
  failure before the delete is `unreachable` (rendered by the card); a DELETE that errored after it
  left the process is resolved by re-reading the server, so a delete that landed is reported as
  done; a delete whose read-back listing fails still reports success with a `refreshError`.
- The delete POST rejects a declared non-JSON content type, so a cross-origin form post cannot
  reach the destructive route without a preflight.
- `hidden` in the library listing is derived from the server's total instead of the 200-row window,
  so it no longer under-counts a server with more banks than one page.

### Documentation

- The settings card is documented as describing the dsh process's working directory (GUI launches
  use that directory), with `manageBanks` as the read-only remedy.
