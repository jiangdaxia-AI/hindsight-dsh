# Changelog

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