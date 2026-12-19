---
name: Hindsight Settings (dsh plugin section)
colors:
  primary: "var(--dsw-alias-label-primary)"
  on-primary: "var(--dsw-alias-bg-base)"
  surface: "var(--dsw-alias-bg-base)"
  on-surface: "var(--dsw-alias-label-primary)"
  surface-raised: "var(--dsw-alias-settings-card-fill)"
  on-surface-raised: "var(--dsw-alias-label-primary)"
  muted: "var(--dsw-alias-label-secondary)"
  subtle: "var(--dsw-alias-label-tertiary)"
  border: "var(--dsw-alias-border-l2)"
  ring: "var(--dsw-focus-ring-width) solid var(--dsw-alias-label-primary)"
  success: "var(--dsw-alias-state-success-primary)"
  danger: "var(--dsw-alias-state-error-primary)"
  warning: "var(--dsw-alias-state-warn-primary)"
typography:
  body: "13px/1.6 var(--dsw-font-family)"
  label: "13px/1.5 500 var(--dsw-font-family)"
  heading: "16px/24px 500 var(--dsw-font-family)"
  caption: "12px/1.5 var(--dsw-font-family)"
  code: "12px var(--ds-font-family-code)"
spacing:
  unit: "4px"
  row: "12px 0"
  section-gap: "12px"
  field-gap: "6px"
rounded:
  sm: "var(--dsw-radius-sm)"
  md: "var(--dsw-radius-md)"
  lg: "var(--dsw-radius-lg)"
  panel: "var(--dsw-radius-panel)"
components:
  section:
    background: "{colors.surface}"
    border: "0.5px solid {colors.border}"
    radius: "{rounded.lg}"
  status-line:
    color: "{colors.on-surface}"
    font: "{typography.body}"
  stat-label:
    color: "{colors.subtle}"
    font: "{typography.caption}"
  stat-value:
    color: "{colors.on-surface}"
    font: "{typography.code}"
  save-button:
    background: "{colors.primary}"
    color: "{colors.on-primary}"
    radius: "{rounded.sm}"
  save-button-disabled:
    color: "{colors.subtle}"
  danger-action:
    color: "{colors.danger}"
---

# Hindsight Settings — design contract

This is the settings section the Hindsight plugin registers INSIDE dsh's own
Settings dialog (`settings.section`, id `hindsight`). It is not a page and not
a product of its own: it keeps the host's settings lifecycle and control primitives.
All five Hindsight views inherit DSH Appearance, typography, radii and control
primitives. There is no independent dark theme, external font, mock page or
standalone preview. The installed plugin in the existing Settings dialog is the
visual integration target.

## Native integration contract

- **Tokens and scope.** `--hd-*` aliases map one way to inherited `--dsw-*`
  tokens; the plugin never redefines host aliases. This avoids cyclic variables
  and follows both light and dark Appearance. Prose inherits the host font;
  technical readouts use `--ds-font-family-code`. Radius aliases reference the
  host scale. No fixed palette, color-scheme override, display font, shadow or
  blur. `HINDSIGHT_CHROME_CSS` and `AUTORECALL_CSS` remain stable export names
  for import compatibility, not a commitment to the former visual theme.
- **Five views.** Overview → Recall → Retain → Tools → Connection. Overview
  summarizes actual status and effective behavior. Recall contains automatic
  recall policy and its read-only live input buffer. Retain groups write-back
  and retention behavior. Tools groups explicit memory tools and their limits.
  Connection groups endpoint, bank, service and diagnostic actions. Existing
  controls, diagnostics, project libraries, provenance and advanced disclosures
  must remain reachable; moving them is not deleting or resetting them.
- **Current retrieval contract.** Attention Autorecall is the sole automatic
  retrieval engine. The master `contextualEnabled` defaults off and requires
  explicit enablement; all existing trigger budgets also default off. Attention
  is mandatory, with no separate enable switch. Remove legacy AutoInject
  reflect/page retrieval, A/B/C channels, cadence and compatibility controls
  without migration; old values do not enable automation. Preserve unrelated
  connection/routing/tool compatibility, ownership and Save/Discard safety.
  Tab changes neither save nor discard edits.
- **Layout.** Keep the responsive policy/readout geometry: one column by default,
  two columns only when the plugin container reaches 960px; the side readout is
  380–440px wide and may be sticky on wide screens. At narrow widths everything
  wraps into reading order. At a 480px container the trigger label and segmented
  budget may share a row. Labels, URLs, bank ids and live records wrap. The host
  owns page scrolling; a wide readout may scroll within a bounded viewport.
- **Only host exception.** At viewport widths ≥1248px, the existing settings
  dialog marker plus `:has([data-hindsight-page])` may widen that
  dialog to at most 1476px, bounded by 16px viewport margins. Geometry stays
  stable across plugin tabs to avoid repeated ancestor relayout; it stops applying
  when the Hindsight page is unmounted. No other host/global selectors,
  no hashed host class dependencies. Without container queries or `:has()`, the
  default stacked layout remains usable.
- **Native controls.** `SettingsForm`, `Switch`, `SettingsValueField`,
  `FieldNote`, `Button` and the controller continue owning writing, errors,
  effective values, origins, resets and Save/Discard. No custom footer palette
  or switch appearance. Loading/read-only/saving retain host locks; failed saves
  keep the draft. Unknown origins remain unknown. No optimistic writes.
- **Recall policy and progressive disclosure.** The main area contains the
  master, required-Attention/fallback explanation, three source switches, eight
  independent `off | low | mid | high` event triggers and X/K thresholds. Show an
  accessible warning when the master is on but every trigger is off. A collapsible
  Advanced area contains the query bound, Attention selection and connection
  (including the secret credential) and the unchanged optional native
  `min_scores.final` floor. The bottom policy summary is explicitly Draft, not
  runtime state; Overview separately derives saved state from the effective
  payload and preserves unknown markers. No configurable diagnostic/retrieval
  window remains: the observer cap is fixed at 12 and candidate history uses
  `contextualAttentionMaxEntries`. Budget collisions use the maximum,
  not the sum. There is no reranker-floor control, alternate automatic mode or
  legacy compatibility UI. Valid surviving settings retain their values and
  ownership; regrouping never enables a trigger or launches a search.
  On Attention failure the only fallback is the latest nonempty source-permitted
  user question, whole within both query bounds. No user or an oversized whole
  question means no search; never pack assistant/tool history or use last-N.
  Preserve manual recall/reflect, knowledge-page tools, automatic roster/preamble
  refresh, standing `sessionContext`, retain and compaction. Roster refresh uses
  an internal fixed 7000 ms deadline, not a configurable injection timeout.
- **Tool preferences.** Each of the fourteen tool registrations exposes native,
  descriptor-driven optional defaults, with explicit per-call arguments taking
  precedence. Required content, queries and target identifiers are never stored
  as defaults. Recall kind/types are one alternative selector group; its existing
  depth/token settings remain canonical. Unset preferences preserve existing
  behavior; per-parameter reset removes an override. Invalid drafts stay visible
  and block Save, including after draft restoration. New preferences require
  explicit ownership even on legacy adopted profiles. Unknown effective values
  must not be presented as known factory values. Native schemas are JSON-safe;
  strict unknown-key and cross-field validation runs before writes and at runtime
  configuration boundaries. Tool controls never invoke the tool.
  The catalogue uses three plain groups (search/reading, writing, diagnostics).
  All fourteen tools retain their own availability switches and technical IDs,
  with localized human-readable titles. A uniform Configure disclosure shows
  editable defaults first; the API argument reference is collapsed separately
  below them. Recall depth/token controls use the same disclosure and their
  canonical storage fields, never duplicate tool-default keys. Repeated generic
  hints are omitted, while ranges, units, validation and effective/draft provenance
  remain accessible. Save/Discard remains shared; opening a tool changes no setting.
  A minimal Run affordance opens a separate argument form using live schemas and
  saved defaults, never the settings draft. Only its explicit Execute action runs
  a tool; writing tools additionally require an acknowledgement. The owner-only
  GET/POST manual-run route uses an existing Agent's maintenance lane and the
  native scoped tool executor, including policy/approval handling. It never
  creates or resumes an Agent, bypasses availability, or fabricates a model step.
  Busy sessions are rejected rather than raced; requests/results are bounded,
  native error details are sanitized, and closing cancels observation without
  claiming to undo writes already performed.
- **Live input observer.** The side panel observes actual session input records
  and W/I state. The local viewer is off on each settings mount and performs no
  reads until explicitly started; this never disables the automatic recall engine.
  Leaving Recall or hiding the document aborts observation. Recall's native form
  mounts on first visit and remains hidden between tabs; styles remain mounted
  for the section lifetime to avoid repeated insertion and control remount work.
  It is read-only: it does not search facts, generate simulated
  memory hits, modify configuration or trigger recall. Do not equate observed
  input with a successful backend search or injected memory. Show unavailable,
  empty and error states honestly. Panel hooks are `.hd-live-head`,
  `.hd-live-list`, `.hd-live-entry`, `.hd-live-meta`, `.hd-live-text`,
  `.hd-live-status`, `.hd-live-actions`; use `.hd-live-panel` or `.hd-preview`
  alongside `.hd-policy` inside `.hd-layout`.
  The visible list contains only entries selected in the canonical current query
  (`I`), not all journal/window entries or a focused entry outside that selection.
  A minimal `✓ low/mid/high` annotation means that source ID participated in the
  latest successful recall carrying a recorded dispatch budget in this session
  and namespace; it does not assert fact delivery or a separate request per entry.
  Pending, failed and cancelled requests do not create completion annotations.
  Long-text disclosures preserve the clicked summary's scroll anchor and use a
  bounded inner text scroller; full text remains lazily mounted.
- **Journal budget compatibility (buffer branch).** New `started` records carry
  the actual optional dispatch `budget`. The new reader accepts legacy records
  without inventing their budgets. Older strict readers reject this extra field:
  deployment/downgrade must account for journal backup or retained reader support.
  No existing journal is rewritten or migrated by this change.
- **Accessibility.** Preserve visible keyboard focus, native accessible names,
  text errors, Unicode wrapping, 44px main touch targets and at least 24px
  secondary targets. Switch hit areas may extend without repainting the host
  control. Records are readable without hover-only truncation. No automatic
  announcements for every streaming record. Reduced motion disables optional
  record transitions; no new animation is required for live updates.
- **Verification.** Focused source tests check one-way aliases, absence of forced
  palette/font/footer styling, scope and responsive safeguards. Integration must
  still verify the installed plugin in the existing GUI at desktop and narrow
  widths, light/dark Appearance, tab preservation and live observer states.
  Source tests alone do not prove contrast, actual viewport geometry, live data
  delivery or accessibility in the paired browser; never claim those unobserved.

## Overview

Audience: one technical user of this dsh profile who shares a Hindsight server
with other harnesses (Hermes runs beside dsh on the same bank). They are not
setting up a product; they are checking that dsh is still pointed at the right
memory, and changing one or two behaviours.

Three adjectives the surface must read as: **quiet, exact, trustworthy**.

Taste direction: native DSH settings, quiet text and dividers. Keep the host
control primitives, font, radius and Appearance tokens throughout. The status
summary answers “is memory actually working, and against what?” without turning
this section into a separate branded application.

## Signature Element

A single **status summary**: one line of truth ("Memory is on · shared server
http://127.0.0.1:8888 · bank hermes-personal · from the shared config file"),
followed by the behaviours that matter in one scannable grid (Autorecall
master/trigger policy, write-back, explicit tool limits). It replaces the old
page's "... is not set up yet" card, which described a local daemon that this deployment does not use.

## Colors

The host supplies all values, including light/dark variants. These are live
references, not a fixed palette to copy or override:

| role | token |
|---|---|
| body text | `--dsw-alias-label-primary` |
| secondary | `--dsw-alias-label-secondary` |
| hints / labels | `--dsw-alias-label-tertiary` |
| page ground | `--dsw-alias-bg-base` |
| section fill | `--dsw-alias-settings-card-fill` |
| section stroke | `--dsw-alias-settings-card-stroke` |
| divider | `--dsw-alias-border-l2` |
| hover / selection | `--dsw-alias-interactive-bg-hover` |
| success | `--dsw-alias-state-success-primary` |
| danger | `--dsw-alias-state-error-primary` |
| warning | `--dsw-alias-state-warn-primary` |

Proportion discipline 90/10: the section is text and dividers; colour appears
primarily in status and actions. Use inherited host pairings rather than a new
palette. Contrast must be checked in the actual active Appearance; token reuse
alone is not evidence that every nested surface pairing meets AA.

Light theme: same token names, values supplied by the host's light appearance.
Not re-measured here — recorded as `not_observed` until captured.

## Typography

The host stack, untouched: `--dsw-font-family` for prose, `--ds-font-family-code`
for endpoints, bank ids and numeric values (they are copied and compared).
One scale: 16/24 heading, 13/1.6 body and labels (500 for labels), 12/1.5
captions and hints. No display face, no letter-spacing games. CJK: the same
stack already carries PingFang SC / Hiragino Sans GB / Microsoft YaHei; line
height 1.6 and `overflow-wrap: anywhere` on ids and URLs.

## Layout

Base unit 4px. Ordinary sections are stacked with 12px gaps. Recall can use
the container-responsive policy/readout columns described above; no other view
needs a card grid. Field labels and hints retain the host's metrics. On narrow
screens control rows can wrap and readouts stack without horizontal scrolling.

Reading order is Overview → Recall → Retain → Tools → Connection. The view index
uses host `Button` controls. Selecting a view changes only visible groups, never
the controller, draft, confirmation, ownership or Save contract: all five views
share one Save/Discard footer and unsaved edits survive view changes. Existing
surviving technical and advanced controls remain available in the relevant view.
Legacy automatic retrieval and reranker-floor controls are intentionally removed,
not hidden as a compatibility mode.

## Elevation & Depth

No elevation system. Sections are 0.5px strokes on the host's card fill; no
shadows, no blur, no gradients. Depth is not part of this surface's language.

## Shapes

Host radius scale: `--dsw-radius-sm` 8px (controls), `--dsw-radius-md` 12px,
`--dsw-radius-lg` 16px (sections), panel 28px (the dialog, not ours). One knob:
the host's radius variable; this section defines none of its own.

## Field states

Every field is in exactly one state, and the page renders that state — a chip, a
`Default:`/`In force:` line, and (for a value field) a reset control whose label
names the value it will write:

| State | Chip | Helper |
|---|---|---|
| `factory` — no layer supplies it | `Default` | `Default: 7000 ms` |
| `inherited` — the shared file supplies it | `From shared config` | `In force: 40000 ms — shared config` |
| `page` — this page supplies it | `Set here` | `In force: <value> — this page` |
| `page-default` — reset, not yet saved | `Set here (default)` | `In force: 7000 ms — this page` |
| `unknown` — the key is absent / unreadable | `Unknown` | `In force: unknown` |

The placeholder is never the value in force: it is empty in every state, so an
empty field cannot read as filled and a reset field cannot read as inherited.
A Reset that would change the value in force is previewed unconditionally
(`Will change: 40000 ms → 7000 ms`); clearing a blank factory value says the
shared config stays in force instead of asking for a confirmation that would
write nothing.

### Provenance and per-field ownership

"Set here" is per field, not per page. A Save writes the values the user
changed and a manifest (`ownedFields`) naming exactly those keys; the projection
onto the runtime carries only the manifest's keys. Every field the page did not
save stays the shared config file's — now, and after a later edit of that file.
One reset or one switched control therefore claims one setting: opening the page
is not consent, and neither is a single save. The status card says which half is
in charge ("Read from the shared config file, plus the settings saved on this
page"), and the note after a save names the same consequence for the fields it
saved instead of claiming the whole page. A document written by an older build
(`adopted: true`) is still a legacy whole-page layer: present general fields
can project without a manifest, but blank connection strings are omitted and
removed automatic-policy fields and ownership markers do not project or enable
automation. Explicit recall tool scalars remain separate from Autorecall. The
status card shows the resolved profile snapshot before repository/bank rules,
and labels actual page projections. Other values can come from shared config,
environment, or built-in defaults; the card does not infer a particular lower
layer by comparing values. Endpoint display is limited to the URL origin.

## Components

- **StatusSummary** — the page's ONLY `role="status"`: one status dot, one line
  of truth, then a two/three column `dl` of label/value pairs (Autorecall
  enablement/trigger policy, tool limits, write-back) and the separate global
  `Memory enabled` switch.
  States: `loading` (skeleton, `aria-busy`), `ready`, `older-host` (neutral:
  this build has no config route), `unreadable` (danger dot + reason + Retry),
  `unknown` (an answer that is not this route's payload).
- **Section** — the host `Card`: title, optional trailing action, rows.
- **Row** — label + hint left, control right. Hover: none (rows are not
  clickable). Focus: the control's own ring.
- **SwitchRow / SelectRow** — host `Switch` (and a select built to the value
  field's metrics) with a visible label; the label is the accessible name, the
  hint and the field note are `aria-describedby`, and a reset control puts the
  control back on its factory default.
- **ValueField** — host `SettingsValueField`; label tied by `id`, invalid state
  after commit (`aria-invalid` + message), reset link labelled with the target
  value, and the chip/helper line under it.
- **SecretField** — host `SettingsSecretField`; never shows the stored value,
  only "configured / not configured".
- **Buttons** — host `Button`: primary for Save, outline for Cancel/Retry,
  ghost for refresh. One primary action visible at a time.
- **ConfirmDialog** — the inline move confirmation (`role="alertdialog"`,
  `aria-modal`, Apply focused, Escape cancels, focus returns to the field) for a
  bank/endpoint/mode change, a template rename while no bank is set, and turning
  opt-in off; the host `RiskConfirmation` for deleting a bank. All name the
  action and show `from → to`.
- **Saved/Cancel bar** — the host's; Save is `aria-disabled` while saving and
  reads "Saving…"; Cancel restores the draft.
- **SaveFeedback** — at the bottom of the page, next to the host's Save: the
  blocked reason (`pending` / `invalid` / read-only), `No changes to save` when
  the plan is empty (never "Saved"), `Saved` when a write landed, and the note
  naming the settings the page now supplies (a save never adopts the fields it
  did not write).
- **Diagnostics** — read-only: endpoint reachability (checked on demand), bank
  list with fact/session counts, last write time, and the destructive bank
  removal, separated and confirmed.

Every control carries an accessible name; every error is text, never colour
alone; every destructive action is confirmed and visually separated.

## Motion & Interaction

Host controls retain their native motion. Optional existing record transitions
are scoped to Recall and disabled by `prefers-reduced-motion: reduce`; live data
updates do not require animation or automatic announcements. A re-render is
sufficient feedback.

## Do's and Don'ts

- Do show the configuration IN FORCE (host-resolved), labelled with where it
  comes from; don't render this plugin's schema defaults.
- Do keep local-service setup out of an external deployment entirely; a
  self-hosted/cloud user must never see "set up the local service".
- Do confirm a connection or bank change that would move memory elsewhere.
- Do keep Save explicit; don't save on blur, and don't treat opening the page as
  consent to anything.
- Don't invent colours, radii, shadows or type; don't add a logo, mascot, or
  gradient; don't nest cards inside cards; don't use a card grid as layout.
- Don't truncate the endpoint or bank id without a `title`.

## Accessibility Constraints & Accepted Debt

Honored: host primitives for every interactive element (their focus ring and
keyboard behaviour come with them); one `<form>` submit; labels tied to
controls; hints and errors via `aria-describedby`; `aria-invalid` after commit;
status changes announced through an existing live region; focus returns to the
opening control when a dialog closes; 24×24 minimum pointer targets (host
buttons), 44 for the primary action on touch widths.

Accepted debt: the endpoint reachability probe is a manual "Check" action, so a
dead server is reported as "last checked" rather than live (reason: no polling
loop from a settings page); the diagnostics table is a list, not sortable
(reason: tens of rows at most); the HOST's Settings dialog still cannot be
intercepted before it closes — it renders only the active section and offers no
before-close hook (`SettingsSectionOwnerProps` carries `close` only). The guard
therefore lives on the page controller (`watchDirty` + `beforeunload`), not on
the section, so closing the dialog no longer disarms it; the unsaved draft is
mirrored to `sessionStorage` (never the token or a confirmation) and restored by
the next controller, so a reload keeps the work and still asks before a bank or
endpoint move lands. Reason: the alternative is patching or remounting the
host's dialog.

## Research Log

- Host surface: read the live dsh Settings dialog (General/Models/Plugins) and
  the host primitives in use at 0.2.3-alpha.2; tokens above measured from the
  running page's computed styles, not from documentation.
- Existing section: the shipped Hindsight page was read as the functional
  baseline (what it can read/write and what it got wrong); its layout is
  replaced, its controller seams are kept.
- Not consulted: no external design system, no component registry, no palette
  generator — this section must not look like anything but dsh.
