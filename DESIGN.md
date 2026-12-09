---
name: Hindsight Settings (dsh plugin section)
colors:
  primary: "var(--dsw-alias-label-primary)"
  on-primary: "var(--dsw-alias-bg-base)"
  surface: "var(--dsw-alias-bg-base)"
  on-surface: "var(--dsw-alias-label-primary)"
  surface-raised: "var(--dsw-alias-settings-card-fill)"
  on-surface-raised: "var(--dsw-alias-label-primary)"
  surface-control: "var(--dsw-alias-bg-layer-3)"
  on-surface-control: "var(--dsw-alias-label-primary)"
  muted: "var(--dsw-alias-label-secondary)"
  subtle: "var(--dsw-alias-label-tertiary)"
  border: "var(--dsw-alias-border-l2)"
  border-control: "var(--dsw-alias-border-l4)"
  ring: "var(--dsw-focus-ring-color)"
  success: "var(--dsw-alias-state-success-primary)"
  danger: "var(--dsw-alias-state-error-primary)"
  warning: "var(--dsw-alias-state-warn-primary)"
typography:
  title: "16px/24px 500 var(--dsw-font-family)"
  body: "13px/1.6 var(--dsw-font-family)"
  label: "13px/1.5 500 var(--dsw-font-family)"
  heading: "13px/20px 600 var(--dsw-font-family)"
  caption: "12px/1.5 var(--dsw-font-family)"
  code: "12px var(--ds-font-family-code)"
spacing:
  unit: "4px"
  pair: "8px"
  group: "12px"
  inset: "16px"
  section-gap: "12px"
  row: "12px 0"
  field-gap: "6px"
rounded:
  xs: "var(--dsw-radius-xs)"
  sm: "var(--dsw-radius-sm)"
  md: "var(--dsw-radius-md)"
  lg: "var(--dsw-radius-lg)"
  xl: "var(--dsw-radius-xl)"
  panel: "var(--dsw-radius-panel)"
components:
  section:
    background: "{colors.surface-raised}"
    text: "{colors.on-surface-raised}"
    border: "0.5px solid var(--dsw-alias-settings-card-stroke)"
    radius: "{rounded.xl}"
    padding: "{spacing.inset}"
  status-line:
    color: "{colors.on-surface}"
    font: "{typography.title}"
  stat-label:
    color: "{colors.subtle}"
    font: "{typography.caption}"
  stat-value:
    color: "{colors.on-surface}"
    font: "{typography.code}"
  nav-item:
    color: "{colors.muted}"
    radius: "{rounded.sm}"
  nav-item-current:
    color: "{colors.on-surface}"
    background: "var(--dsw-alias-interactive-bg-hover)"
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
a product of its own: it inherits the host's theme, type scale, radii, and
control primitives, and it is judged next to General, Models and Plugins.

## Overview

Audience: one technical user of this dsh profile who shares a Hindsight server
with other harnesses (Hermes runs beside dsh on the same bank). They are not
setting up a product; they are checking that dsh is still pointed at the right
memory, and changing one or two behaviours.

Three adjectives the surface must read as: **quiet, exact, trustworthy**.

Taste direction: native host chrome. Every surface is the host's own settings
card, every control a host primitive, no accent of its own, no illustration, no
card grid. The one place the section raises its voice is the status projection —
because "is memory actually working, and against what?" is the question that
brought the user here.

Operating variant: **A — the memory console** (the chosen design). One column,
two independent R20 cards on the first screen (readiness, then the libraries),
a horizontal in-slot index, and four views behind it. The alternative "register"
layout is not shipped and no A/B switch exists.

## Signature Element

A single **status projection**: one live line of truth (ready / set up / failed /
off / external-not-checked / all channels off), the one action that changes that
truth next to it, and — separately underneath — **where** memory writes and
**when** it can reach an answer. The status never edits data. On the first
screen the project libraries sit directly below it, so "what does it remember?"
is answered without opening Diagnostics.

## Colors

Tokens only, all inherited from the host so light and dark follow the user's
Appearance setting. Measured in the dark theme on 2026-12-02:

| role | token | dark value |
|---|---|---|
| body text | `--dsw-alias-label-primary` | `#f9fafb` |
| secondary | `--dsw-alias-label-secondary` | `#cfd3d6` |
| hints / labels | `--dsw-alias-label-tertiary` | `#adb2b8` |
| page ground | `--dsw-alias-bg-base` | `#151517` |
| section fill | `--dsw-alias-settings-card-fill` | `#2c2c2e` |
| section stroke | `--dsw-alias-settings-card-stroke` | `#fff3` |
| divider | `--dsw-alias-border-l2` | `#ffffff1f` |
| control fill | `--dsw-alias-bg-layer-3` | `#26262a` |
| control stroke | `--dsw-alias-border-l4` | `#ffffff2e` |
| hover | `--dsw-alias-interactive-bg-hover` | `#ffffff14` |
| success | `--dsw-alias-state-success-primary` | `#22c55e` |
| danger | `--dsw-alias-state-error-primary` | `#f25a5a` |
| warning | `--dsw-alias-state-warn-primary` | `#f59e0b` |

Proportion discipline 90/10: the section is text and dividers; colour appears
only in state dots, chip tones and the primary button. Contrast: body text on
both surfaces is AA or better by the host's own pairing; no new colour pair is
introduced, so no new contrast claim is made beyond the host's.

`--dsw-alias-label-error` is **not used**: the installed 0.2.3-alpha.2 theme
does not define it. Error text uses `--dsw-alias-state-error-primary`, which
exists in both appearances. An "all three channels off" fact is text, never a
colour-only signal.

Light theme: same token names, values supplied by the host's light appearance.
Not re-measured here — recorded as `not_observed` until captured.

## Typography

The host stack, untouched: `--dsw-font-family` for prose, `--ds-font-family-code`
for endpoints, bank ids and numeric values (they are copied and compared).
One scale: 16/24 page title, 16/24 card heading, 13/1.6 body and labels (500
for labels), 12/1.5 captions, hints and the library id/stamp. No display face,
no letter-spacing games. CJK: the same stack already carries PingFang SC /
Hiragino Sans GB / Microsoft YaHei; line height 1.6 and `overflow-wrap:
anywhere` on ids, URLs and the status line.

## Layout

Base unit 4px. One column, capped at 720px, sections stacked with 12px gaps.
The host settings panel leaves roughly **564px** of content; the page never
assumes the window width. A horizontal in-slot index (Overview · Memory ·
Connection · Diagnostics) wraps instead of overflowing; the active view is
marked `aria-current="page"` on a plain button, so one keyboard pattern covers
the page and no arrow-key emulation is invented.

Breakpoints follow the **slot**, not the window: a container query at 520px
stacks switch/select rows (control under its label), and a 640px media query is
the fallback where container queries are unavailable. At 375px one column, no
long unwrapped line, ids and URLs break anywhere, primary and inputs stay touch
sized. The settings dialog owns scroll; this section never creates its own
scroll area, and no sticky bar covers the last field.

Order: status projection → project libraries (Overview) with a short snapshot of
the configuration in force; the other views are Memory, Connection,
Diagnostics. Advanced host-only values (bank template, port, uv directory, log
level, token) are a collapsed `<details>` inside Connection; the long tail of
memory behaviours is a collapsed `<details>` inside Memory. Save is the host
form's footer and is available from every view.

## Elevation & Depth

No elevation system. Sections are 0.5px strokes on the host's card fill; no
shadows, no blur, no gradients. Depth is not part of this surface's language.
The target confirmation is drawn by the host `Modal` (portal, mask, focus trap),
which owns its own elevation.

## Shapes

Host radius scale: `--dsw-radius-xs` 4px (skeleton), `-sm` 8px (compact/nav),
`-md` 12px (control), `-lg` 16px (group), `-xl` 20px (settings card), panel
28px (the dialog, not ours). One knob: the host's radius variables; this
section defines none of its own.

## Field states

Every control is in exactly one state, derived from DATA, never from the text a
control happens to display. A switch reading `off`, a select reading `off` and a
number reading `0` are values, not proof of where they came from. The page
renders a chip, a `Default:`/`In force:` line, and (for a supported field) a
reset control whose label names the value it will write:

| State | Chip | Helper |
|---|---|---|
| `factory` — the effective read carries no value for it | `Default` | `Default: 7000 ms` |
| `inherited` — a known lower layer supplies it (file/env/default) | `From shared config` | `In force: 40000 ms — shared config / environment / default` |
| `page` — the manifest (or the page projection) supplies it | `Set here` | `In force: <value> — this page` |
| `page-default` — reset, not yet saved | `Set here (default)` | `In force: <value> — this page` |
| `resolved` — resolved, but the host sends no per-key provenance | `Resolved` | `In force: <value> — source not specified` |
| `unknown` — the key is absent / unreadable | `Unknown` | `In force: unknown` |

`resolved` exists so the page never calls a value "shared config" when it could
equally be an environment override or a built-in default; the older-host answer
is honest instead of specific. A staged but unsaved value is shown as
`After save: <value> — this page` on the helper line, while the chip continues
to describe the value in force until Save. The placeholder is never the value
in force: it is empty in every state, so an empty field cannot read as filled
and a reset field cannot read as inherited. A Reset that would change the value
in force is previewed (`Will change: 40000 ms → 7000 ms`).

Automatic recall types, automatic depth and the explicit tool depth write the
canonical keys `autoRecallTypes`, `autoRecallBudget` and `recallToolBudget`;
the control ids stay kebab-cased and are never used as field names.

### Provenance and per-field ownership

"Set here" is per field, not per page. A Save writes the values the user
changed and a manifest (`ownedFields`) naming exactly those keys; the projection
onto the runtime carries only the manifest's keys. Every field the page did not
save stays the shared config file's — now, and after a later edit of that file.
One reset or one switched control therefore claims one setting: opening the page
is not consent, and neither is a single save. The status card says which half is
in charge ("Profile defaults from shared config…", "…with individual page
overrides"), and the note after a save names the same consequence for the fields
it saved instead of claiming the whole page. A document written by an older build
(`adopted: true`) is still a legacy whole-page layer: present general fields can
project without a manifest, but blank connection strings are omitted and recall
policy has its own legacy `recallPolicyOwned` marker. Endpoint display is
limited to the URL origin.

### Three recall channels and the all-off fact

The host resolves the three channels and reports whether **all three are off**
(`recallChannelsAllOff`, optional so an older host half omits it). The page
shows "All three recall channels are off. Automatic memory will not add anything
to the prompt." whenever that fact is authoritative — in Overview and at the top
of Memory — and never claims the first prompt will receive memory in that state.
`autoInject: none` and the global switch are separate reasons and are worded
separately. When the flag is absent, the page derives `all off` only if all three
depths are known; otherwise the fact is unknown rather than guessed.

## Components

- **MemoryOverview** — the page's ONLY `role="status"`, mounted before the first
  answer: one `StateDot` plus a title, a detail line, and the one next action
  (setup / enable and set up / try again / check the server / set up again).
  States: `loading` (skeleton, `aria-busy`), `older-host` (neutral: this build
  has no config route), `unreadable` (danger dot + reason + Retry), `unknown`
  (an answer that is not this route's payload), `ready` (readiness from the
  effective snapshot: off / daemon setup / external probe / all-off). Setup
  steps appear under the title while a run is in flight; a staged-off switch
  offers no "enable and set up", and an external profile offers "Check", never
  a silent switch to the local service.
- **ViewNav** — four plain buttons in one horizontal nav, `aria-current="page"`
  on the active view; switching views keeps the controller, the draft and the
  opener untouched. No SPA route, no nested scroll.
- **Section** — the host-style settings card: title, optional trailing action,
  rows.
- **Row** — label + hint left, control right. Hover: none (rows are not
  clickable). Focus: the control's own ring.
- **SwitchRow / SelectRow** — host `Switch` (and a native select built to the
  value field's metrics) with a visible label; the label is the accessible name,
  the hint and the field note are `aria-describedby`, and a reset control puts
  the control back on its factory default. The select carries the canonical
  field key, not its DOM id.
- **ValueField** — host `SettingsValueField`; label tied by `id`, invalid state
  after commit (`aria-invalid` + message), reset link labelled with the target
  value, and the chip/helper line under it. The five token caps share one
  `invalid.tokens` message.
- **SecretField** — host `SettingsSecretField`; never shows the stored value,
  only "configured / not configured". Removal stays an explicit action.
- **LibraryList** — the project libraries in Overview (not behind Diagnostics):
  loading, empty, error, `unavailable` and a list that survived a failed action
  are distinct; a row is deletable only when the host says `canDelete`; deletion
  uses the host `RiskConfirmation` with its acknowledgement checkbox.
- **Buttons** — host `Button`: primary for Save and the one next action, outline
  for Cancel/Retry/Check, ghost for refresh. Every non-submit button inside the
  form declares `type="button"`.
- **ConfirmTarget** — the host `Modal` (verified in the installed
  `0.2.3-alpha.2` primitives): localized title, before/after (`from → to`), the
  other target dimensions changing in the same write, initial focus on Cancel,
  Escape = cancel, Tab contained, focus returned to the initiator. "Apply"
  only authorizes the exact staged change; the write stays the form's Save.
- **SaveFeedback** — next to the host's Save: the blocked reason (`pending` /
  `invalid` / read-only / endpoint / stale / conflict), `No changes to save`
  when the plan is empty (never "Saved"), `Saved` when a write landed, the note
  naming the settings the page now supplies, and — only after a confirmed
  revision mismatch — a `Before / Now / Draft` comparison with "Re-read and
  review my edits" (no write) and "Discard my edits" (no write). A plain refusal
  is never labeled a conflict.
- **DiagnosticsView** — read-only: endpoint reachability (checked on demand,
  with the last check time) and a collapsible technical snapshot of the values
  in force. No second copy of the library list and no second setup status.

Every control carries an accessible name; every error is text, never colour
alone; every destructive action is confirmed and visually separated.

## Motion & Interaction

No entrance animations. Two transitions only: the dirty bar's appearance and
the switch knob, both 120ms `ease-out`. `prefers-reduced-motion: reduce` removes
both (instant state change). Nothing animates on data arrival; a re-render is
the feedback. The host `Modal` owns its own entrance/exit motion.

## Do's and Don'ts

- Do show the configuration IN FORCE (host-resolved), labelled with what is
  known about where it comes from; don't render this plugin's schema defaults or
  infer an origin from a rendered value.
- Do keep the next action beside the status, on the first screen, at 375px.
- Do keep the libraries visible in Overview; Diagnostics is for reachability.
- Do keep local-service setup out of an external profile's actions; a
  self-hosted/cloud user gets "Check", never "set up the local service".
- Do confirm a connection or bank change that would move memory elsewhere, in
  the host's dialog, and bind consent to the exact target.
- Do keep Save explicit; don't save on blur, and don't treat opening the page as
  consent to anything. A rejected save keeps the draft.
- Don't invent colours, radii, shadows or type; don't add a logo, mascot, or
  gradient; don't nest cards inside cards; don't use a card grid as layout.
- Don't truncate the endpoint or bank id without a `title`; wrap them instead.

## Accessibility Constraints & Accepted Debt

Honored: host primitives for every interactive element (their focus ring and
keyboard behaviour come with them); host `Modal` for the target confirmation
(Tab containment, Escape, focus return); one `<form>` submit; labels tied to
controls; hints and errors via `aria-describedby`; `aria-invalid` after commit;
exactly one pre-mounted `role="status"` for the whole page (save notes and
library errors are plain text, not competing live regions); 24×24 minimum
pointer targets (host buttons), 44 for switch rows and the primary action on
touch widths; view switching is a plain button with `aria-current`, in reading
order, no custom key handling.

Accepted debt: the endpoint reachability probe is a manual "Check" action, so a
dead server is reported as "last checked" rather than live (reason: no polling
loop from a settings page); the diagnostics snapshot is a list, not sortable
(reason: tens of rows at most); the HOST's Settings dialog still cannot be
intercepted before it closes — it renders only the active section and offers no
before-close hook (`SettingsSectionOwnerProps` carries `close` only). The guard
therefore lives on the page controller (`watchDirty` + `beforeunload`), not on
the section, so closing the dialog no longer disarms it; the unsaved draft is
mirrored to `sessionStorage` (never the token or a confirmation) and restored by
the next controller, so a reload keeps the work and still asks before a bank or
endpoint move lands. Reason: the alternative is patching or remounting the
host's dialog. A revision conflict is shown as such only when the document's
revision actually changed since the first edit; `scope.mutate` still returns a
boolean, so a plain refusal stays a neutral error.

## Research Log

- Host surface: read the live dsh Settings dialog (General/Models/Plugins) and
  the host primitives in use at `0.2.3-alpha.2`; tokens above measured from the
  running page's computed styles and checked against the theme bundle. `Modal`
  is an export of the installed primitives bundle (read from its own
  destructuring), and `--dsw-alias-label-error` is confirmed absent there.
- Existing section: the shipped Hindsight page was read as the functional
  baseline (what it can read/write and what it got wrong); its layout is
  replaced, its controller seams are kept.
- Design audit: the A/B proposal and DESIGN contract in the audit scratch tree;
  the chosen variant is A, the status/library order and the seven P1 fixes are
  transcribed here rather than left in the mock.
- Not consulted: no external design system, no component registry, no palette
  generator — this section must not look like anything but dsh.
