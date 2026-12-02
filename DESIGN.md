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
card grid. The one place the section raises its voice is the status summary —
because "is memory actually working, and against what?" is the question that
brought the user here.

## Signature Element

A single **status summary**: one line of truth ("Memory is on · shared server
http://127.0.0.1:8888 · bank hermes-personal · from the shared config file"),
followed by the behaviours that matter in one scannable grid (recall every
message, write-back, wait budget). It replaces the old page's "... is not set
up yet" card, which described a local daemon that this deployment does not use.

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
| hover | `--dsw-alias-interactive-bg-hover` | `#ffffff14` |
| success | `--dsw-alias-state-success-primary` | `#22c55e` |
| danger | `--dsw-alias-state-error-primary` | `#f25a5a` |
| warning | `--dsw-alias-state-warn-primary` | `#f59e0b` |

Proportion discipline 90/10: the section is text and dividers; colour appears
only in state dots and the primary button. Contrast: body text on both
surfaces is AA or better by the host's own pairing; no new colour pair is
introduced, so no new contrast claim is made beyond the host's.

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

Base unit 4px. One column, full width of the settings pane, sections stacked
with 12px gaps. Inside a section: rows of 12px vertical padding, label left,
control right, hint under the label at 12px. The section owns no fixed width;
at 375px the label/control rows stack (control under its label) because the
host's own form rows do the same; at 768 and 1440 the rows stay two-column.
The settings dialog owns scroll; this section never creates its own scroll
area.

Order: status summary → Connection → Automatic memory → Advanced →
Diagnostics. Progressive disclosure: Advanced is collapsed (`<details>`) and
Diagnostics is a collapsed disclosure too, so the default view answers
"is it working, on what, with which behaviours" in one screen.

## Elevation & Depth

No elevation system. Sections are 0.5px strokes on the host's card fill; no
shadows, no blur, no gradients. Depth is not part of this surface's language.

## Shapes

Host radius scale: `--dsw-radius-sm` 8px (controls), `--dsw-radius-md` 12px,
`--dsw-radius-lg` 16px (sections), panel 28px (the dialog, not ours). One knob:
the host's radius variable; this section defines none of its own.

## Components

- **StatusSummary** — one status dot + one line of truth, then a two/three
  column `dl` of label/value pairs: mode, endpoint, bank, recall source,
  every-message, budget, write-back. States: `loading` (skeleton line,
  `aria-busy`), `ready`, `error` (danger dot + reason + retry), `stale` (a
  saved value not yet confirmed).
- **Section** — the host `Card`: title, optional trailing action, rows.
- **Row** — label + hint left, control right. Hover: none (rows are not
  clickable). Focus: the control's own ring.
- **SwitchRow** — host `Switch` with a visible label; the label is the
  accessible name, the hint is `aria-describedby`.
- **ValueField** — host `SettingsValueField`; label tied by `id`, invalid state
  after commit (`aria-invalid` + message), reset link per field.
- **SecretField** — host `SettingsSecretField`; never shows the stored value,
  only "configured / not configured".
- **Buttons** — host `Button`: primary for Save, outline for Cancel/Retry,
  ghost for refresh. One primary action visible at a time.
- **ConfirmDialog** — host `RiskConfirmation` for switching the connection away
  from the configured server and for deleting a bank. Both name the action.
- **Saved/Cancel bar** — appears only when the draft is dirty; Save is
  `aria-disabled` while saving and reads "Saving…"; Cancel restores the draft.
- **StatusLine** — inline result of a save: success (short, auto-fades by being
  replaced on the next change), failure (persistent, with the reason).
- **Diagnostics** — read-only: endpoint reachability (checked on demand), bank
  list with fact/session counts, last write time, and the destructive bank
  removal, separated and confirmed.

Every control carries an accessible name; every error is text, never colour
alone; every destructive action is confirmed and visually separated.

## Motion & Interaction

No entrance animations. Two transitions only: the dirty bar's appearance and
the switch knob, both 120ms `ease-out`. `prefers-reduced-motion: reduce` removes
both (instant state change). Nothing animates on data arrival; a re-render is
the feedback.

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
(reason: tens of rows at most); closing the HOST's Settings dialog with a dirty
draft cannot be intercepted by a section (the dialog is the host's component),
so the guard is `beforeunload` for the page plus the always-visible dirty bar
(reason: the alternative is remounting the host dialog).

## Research Log

- Host surface: read the live dsh Settings dialog (General/Models/Plugins) and
  the host primitives in use at 0.2.3-alpha.2; tokens above measured from the
  running page's computed styles, not from documentation.
- Existing section: the shipped Hindsight page was read as the functional
  baseline (what it can read/write and what it got wrong); its layout is
  replaced, its controller seams are kept.
- Not consulted: no external design system, no component registry, no palette
  generator — this section must not look like anything but dsh.
