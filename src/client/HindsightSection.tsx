/**
 * The Settings → Hindsight page: one memory console over one draft.
 *
 * THE PAGE HAS ONE JOB. Local memory either works or it does not, and the user should be able to
 * find that out and fix it without learning what a daemon, a port, a `uvx` or an extraction model
 * is. So the first screen opens with ONE status projection — the truthful readiness of the
 * effective configuration, not the settings document — and the one action that changes it next to
 * the status. Under it: where memory writes, when it can reach an answer, and the project
 * libraries the server holds.
 *
 * FOUR VIEWS, ONE FORM. Overview, Memory, Connection and Diagnostics are a local `useState` over
 * the same controller snapshot, the same staged draft and the same `SettingsForm`. Switching a
 * view does not remount the form, clear the draft, or move focus out of the page. The index is a
 * plain button row (`aria-current="page"`), not a second navigation system.
 *
 * WHAT THIS FILE OWNS. Reading order, wording, and the semantic grouping of controls. It owns no
 * visual language: host cards, host switches, host fields and host buttons. Text,
 * number and secret fields go straight to the library's primitives; switches and selects have no
 * field descriptor in the shipped library, so their rows are built here to the same metrics, with
 * the library's `Switch` and a native `<select>` styled to the value field. The library's
 * `RiskConfirmation` confirms a bank delete; an alertdialog confirms a target move with
 * Apply-first focus, keyboard containment, Escape and focus return.
 *
 * The panel is ~800px wide with a 188px navigation column and 24px side padding, so this page lives
 * in roughly 564px: one column, full-width controls, a wrapping index, and nothing that needs a
 * second column to exist.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  Button,
  type FieldState,
  IconRefreshOutlineRegular,
  IconTrashOutlineRegular,
  RiskConfirmation,
  SettingsForm,
  SettingsSecretField,
  SettingsValueField,
  StateDot,
  Switch,
  Tag,
  Tooltip,
} from "@deepseek-ai/dsh-client-ui-primitives";

import {
  RECALL_BUDGETS,
  RECALL_CHANNEL_DEPTHS,
  RECALL_TYPE_COMBOS,
  SECRET_FIELD,
  appliedChoice,
  llmChoiceKey,
} from "../fields";
import type { LibraryRow } from "../library-contract";
import type { CardState, LibrariesState } from "./controller";

/** The four in-slot views. Not a router, not a nested scroll area. */
export type View = "overview" | "memory" | "connection" | "diagnostics";
const VIEWS: readonly View[] = ["overview", "memory", "connection", "diagnostics"];

/** The free-text and numeric settings fields this page renders through the library's field control. */
type ValueFieldName =
  | "contextualWindow" | "contextualQueryChars"
  | "apiUrl"
  | "apiPort"
  | "uvDir"
  | "bankId"
  | "bankIdTemplate"
  | "injectTimeoutMs"
  | "autoRecallMaxTokens"
  | "recallToolMaxTokens"
  | "syncRecallMaxTokens"
  | "backgroundPromptMaxTokens"
  | "backgroundAssistantMaxTokens";

/** The page's copy reader, which substitutes `{name}` placeholders. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The props the slot renderer hands this section: injected actions, the store hook, and `t`. */
export interface SectionProps {
  t: Translate;
  useHindsightCard: <S>(selector: (state: CardState) => S) => S;
  edit: (field: string, text: string) => void;
  resetField: (field: string) => void;
  /** Put a switch/select back on its factory default (there is no hosted reset for those). */
  resetStagedField: (field: string) => void;
  /** Delete the stored token; a blank secret field never does that on its own. */
  removeToken: () => void;
  /** Ask again after the effective read failed. */
  retryEffective: () => void;
  save: () => void;
  discard: () => void;
  stage: (field: string, value: unknown) => void;
  /** `switchToLocal` is the card's "switch to the local service" click, and the only one that may
   *  move memory off the configured server. The shipped views never call it: an external profile
   *  is offered a check, not a silent move. */
  runSetup: (switchToLocal?: boolean) => void;
  /** Stage a change that MOVES memory (mode, endpoint, bank) and ask before saving it. */
  requestStage: (field: "serverMode" | "bankId" | "apiUrl", value: string) => void;
  confirmPending: () => void;
  cancelPending: () => void;
  checkEndpoint: () => void;
  refreshLibraries: (all?: boolean) => void;
  askRemove: (bankId: string) => void;
  cancelRemove: () => void;
  confirmRemove: () => void;
}

const labelStyle: CSSProperties = { color: "var(--dsw-alias-label-primary)", fontSize: 13, fontWeight: 500, lineHeight: 1.5 };
// Every hint and draft line is a flex item or sits in a narrow slot; an unbreakable URL/id must not
// widen the card. `anywhere` (unlike `break-word`) also lowers the min-content size, so the flex row
// can shrink instead of pushing the page sideways.
const hintStyle: CSSProperties = {
  color: "var(--dsw-alias-label-tertiary)",
  fontSize: 12,
  lineHeight: 1.5,
  margin: 0,
  overflowWrap: "anywhere",
  minWidth: 0,
};
const titleStyle: CSSProperties = {
  color: "var(--dsw-alias-label-primary)",
  fontSize: 16,
  fontWeight: 500,
  lineHeight: "24px",
  margin: "0 0 4px",
};
const introStyle: CSSProperties = { color: "var(--dsw-alias-label-tertiary)", fontSize: 13, lineHeight: 1.6, margin: "0 0 16px" };
const cardStyle: CSSProperties = {
  border: "0.5px solid var(--dsw-alias-settings-card-stroke)",
  background: "var(--dsw-alias-settings-card-fill)",
  borderRadius: "var(--dsw-radius-xl)",
  maxWidth: "100%",
  minWidth: 0,
  padding: "2px 16px 6px",
  margin: "0 0 12px",
};
const cardTitleStyle: CSSProperties = {
  color: "var(--dsw-alias-label-primary)",
  fontSize: 16,
  fontWeight: 500,
  lineHeight: "24px",
  margin: 0,
  padding: "12px 0 2px",
};
/** The card's first line: its title on the left, one trailing action on the right. */
const cardHeadStyle: CSSProperties = { alignItems: "center", display: "flex", gap: 8, justifyContent: "space-between" };
const rowStyle: CSSProperties = { display: "flex", alignItems: "flex-start", gap: 16, padding: "12px 0", minWidth: 0 };
const effectiveRowStyle: CSSProperties = { display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 };
const effectiveValueStyle: CSSProperties = {
  color: "var(--dsw-alias-label-primary)",
  fontFamily: "var(--ds-font-family-code)",
  fontSize: 12,
  margin: 0,
  overflowWrap: "anywhere",
  minWidth: 0,
};
/** Technical rows are one column: a long label next to a long value cannot fit two columns at 564px. */
const snapshotListStyle: CSSProperties = { display: "grid", gap: 8, margin: "6px 0 8px", padding: 0 };
const snapshotRowStyle: CSSProperties = { display: "grid", gap: 2, gridTemplateColumns: "minmax(0, 1fr)", minWidth: 0 };
const controlRowStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, padding: "12px 0", minWidth: 0 };
const textRowStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, minWidth: 0, flex: 1 };
/** The chip plus the one helper line under a field. */
const noteRowStyle: CSSProperties = { alignItems: "center", display: "flex", flexWrap: "wrap", gap: 6, margin: "2px 0 6px", minWidth: 0 };
const pageStyle: CSSProperties = { maxWidth: 720, width: "100%", minWidth: 0 };
const noticeStyle: CSSProperties = {
  background: "var(--dsw-alias-interactive-bg-hover)",
  borderLeft: "2px solid var(--dsw-alias-state-warn-primary)",
  borderRadius: "0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0",
  color: "var(--dsw-alias-label-secondary)",
  fontSize: 12,
  lineHeight: 1.6,
  margin: "4px 0 12px",
  padding: "10px 12px",
  overflowWrap: "anywhere",
};
const allOffStyle: CSSProperties = {
  ...noticeStyle,
  borderLeftColor: "var(--dsw-alias-label-tertiary)",
};
const statusHeadStyle: CSSProperties = { alignItems: "center", display: "flex", gap: 8, paddingTop: 12, minWidth: 0 };
const statusTitleStyle: CSSProperties = {
  color: "var(--dsw-alias-label-primary)",
  fontSize: 16,
  fontWeight: 500,
  lineHeight: "24px",
  minWidth: 0,
  overflowWrap: "anywhere",
};
const statusDetailStyle: CSSProperties = { ...hintStyle, marginTop: 6, overflowWrap: "anywhere" };
const stepRowStyle: CSSProperties = { alignItems: "flex-start", display: "flex", gap: 8, margin: "6px 0 0" };
const stepMarkStyle: CSSProperties = { flex: "none", fontSize: 11, lineHeight: "18px", width: 10 };
const advancedStyle: CSSProperties = { margin: "4px 0 0" };
const advancedSummaryStyle: CSSProperties = {
  color: "var(--dsw-alias-label-secondary)",
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 500,
  lineHeight: "20px",
  padding: "10px 0",
};
/** Visually hidden but announced: the loading line, which the skeletons cannot say themselves. */
const srOnlyStyle: CSSProperties = {
  clip: "rect(0 0 0 0)",
  clipPath: "inset(50%)",
  height: 1,
  overflow: "hidden",
  position: "absolute",
  whiteSpace: "nowrap",
  width: 1,
};
const summaryListStyle: CSSProperties = {
  display: "grid",
  gap: "6px 16px",
  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
  margin: "6px 0 8px",
  padding: 0,
};
const summaryTermStyle: CSSProperties = { ...hintStyle, margin: 0 };
const summaryValueStyle: CSSProperties = { ...effectiveValueStyle, margin: 0 };

/** The library list's own chrome: rows, their two lines, and the skeletons that stand in for them. */
const libraryListStyle: CSSProperties = { listStyle: "none", margin: "10px 0 0", padding: 0 };
const libraryRowStyle: CSSProperties = {
  borderTop: "0.5px solid var(--dsw-alias-border-l2)",
  display: "flex",
  flexDirection: "column",
  gap: 4,
  padding: "12px 0",
  minWidth: 0,
};
const libraryHeadStyle: CSSProperties = { alignItems: "center", display: "flex", gap: 8, minWidth: 0 };
const libraryNameStyle: CSSProperties = {
  ...labelStyle,
  flex: 1,
  minWidth: 0,
  overflowWrap: "anywhere",
  whiteSpace: "normal",
};
const libraryBadgesStyle: CSSProperties = { alignItems: "center", display: "inline-flex", flex: "none", gap: 6 };
const libraryMetaStyle: CSSProperties = { alignItems: "baseline", display: "flex", flexWrap: "wrap", gap: "2px 8px", minWidth: 0 };
const libraryIdStyle: CSSProperties = {
  color: "var(--dsw-alias-label-tertiary)",
  flex: "1 1 160px",
  fontFamily: "var(--ds-font-family-code)",
  fontSize: 12,
  lineHeight: "18px",
  minWidth: 0,
  overflowWrap: "anywhere",
};
const libraryStampStyle: CSSProperties = {
  color: "var(--dsw-alias-label-tertiary)",
  flex: "none",
  fontSize: 12,
  fontVariantNumeric: "tabular-nums",
  lineHeight: "18px",
};
/**
 * The one-line failure shown ABOVE a list that is still on screen.
 *
 * Distinct from the block below because the two mean different things: no list at all needs the
 * reason and a retry, while a list that survived a failed action only needs the reason — replacing
 * it would read as "the delete worked". It is plain text: the page has exactly one live region.
 */
const libraryErrorLineStyle: CSSProperties = { alignItems: "center", display: "flex", flexWrap: "wrap", gap: 8, padding: "10px 0 0", minWidth: 0 };
const skeletonBarStyle: CSSProperties = {
  background: "var(--dsw-alias-bg-skeleton)",
  borderRadius: "var(--dsw-radius-xs)",
  height: 14,
  width: "46%",
};
const skeletonBarShortStyle: CSSProperties = { ...skeletonBarStyle, height: 10, width: "64%" };

/**
 * The styling of a select, chosen to land on the same pixels the library's own inputs occupy — same
 * height, radius, border token, fill and font — because a select sitting among them is the same
 * control and should not read as a different kit. Disabled copies the library's treatment too:
 * tertiary label, no pointer.
 */
function selectStyleOf(disabled: boolean): CSSProperties {
  return {
    appearance: "none",
    backgroundImage: CHEVRON,
    backgroundPosition: "right 12px center",
    backgroundRepeat: "no-repeat",
    backgroundSize: "12px 12px",
    backgroundColor: "var(--dsw-alias-bg-layer-3)",
    border: "0.5px solid var(--dsw-alias-border-l4)",
    borderRadius: "var(--dsw-radius-md)",
    boxSizing: "border-box",
    color: disabled ? "var(--dsw-alias-label-tertiary)" : "var(--dsw-alias-label-primary)",
    cursor: disabled ? "default" : "pointer",
    font: "inherit",
    fontSize: 13,
    // Matches the height the library's inputs measure in this theme, borders included.
    height: 36,
    padding: "0 32px 0 12px",
    width: "100%",
  };
}
/** The chevron the Models page draws on its own selects, so a select here is the same control. */
const CHEVRON =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")";

/** One group of rows, outlined the way the Models page outlines its cards. */
function Card({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section style={cardStyle}>
      {title === undefined ? null : action === undefined ? (
        <h3 style={cardTitleStyle}>{title}</h3>
      ) : (
        <div style={cardHeadStyle}>
          <h3 style={cardTitleStyle}>{title}</h3>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * Which of the six states a field is in (see DESIGN.md, "Field states").
 *
 * Derived from DATA: ownership from the manifest / page projection, absence from `missing`, a
 * resolved value with no per-key provenance as `resolved`. A switch reading `off`, a select reading
 * `off` or a number reading `0` is a value, never proof of where it came from (UI-01).
 */
type FieldOrigin = "factory" | "inherited" | "page" | "page-default" | "resolved" | "unknown";

/** One value as a control or a helper line spells it. */
function formatFieldValue(t: Translate, name: string, value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "boolean") return value ? t("switchOn") : t("switchOff");
  if (name === "injectTimeoutMs") return `${String(value)} ms`;
  return String(value);
}

/** Which state one field is in. */
function fieldOriginOf(state: CardState, name: string): FieldOrigin {
  if (state.unknownEffective.includes(name)) return "unknown";
  if (state.factoryResets.includes(name)) return "page-default";
  const eff = state.effective as unknown as Record<string, unknown> | undefined;
  const pageFields = state.effective?.pageFields;
  if (state.ownedFields.includes(name)) return "page";
  if (Array.isArray(pageFields) && pageFields.includes(name)) return "page";
  if (state.effectiveRead !== "ready" || eff === undefined) return "unknown";
  if (eff[name] === undefined) return "factory";
  // Resolved by SOMETHING. Without the host's per-key manifest, naming a particular lower layer
  // (shared file vs environment vs built-in default) would be a guess.
  return Array.isArray(pageFields) ? "inherited" : "resolved";
}

/**
 * The chip and the one helper line that make a field's provenance readable.
 *
 * Every control carries one. A staged value is previewed separately (`After save`), so the chip
 * keeps describing what is in force until Save commits the draft.
 */
function FieldNote({
  t,
  state,
  name,
  origin,
  draft,
}: {
  t: Translate;
  state: CardState;
  name: string;
  origin: FieldOrigin;
  draft?: string;
}) {
  const eff = (state.effective as unknown as Record<string, unknown> | undefined)?.[name];
  const inForceText = formatFieldValue(t, name, eff) || t("emptyValue");
  const factoryText =
    formatFieldValue(t, name, (state.factoryDefaults as Record<string, unknown>)[name]) || t("emptyValue");
  const helper =
    origin === "factory"
      ? `${t("defaultLabel")}: ${factoryText}`
      : origin === "unknown"
        ? `${t("inForceNow")} ${t("unknownValue")}`
        : origin === "resolved"
          ? `${t("inForceNow")} ${inForceText} — ${t("sourceUnspecified")}`
          : origin === "inherited"
            ? `${t("inForceNow")} ${inForceText} — ${t("lowerLayer")}`
            : `${t("inForceNow")} ${inForceText} — ${t("thisPage")}`;
  return (
    <div style={noteRowStyle} id={`hindsight-${name}-note`} data-field-note={name} data-origin={origin}>
      <Tag tone={origin === "unknown" ? "quiet" : origin === "page" || origin === "page-default" ? "info" : "neutral"}>
        {t(`chip.${origin}`)}
      </Tag>
      <p style={hintStyle} data-field-note-line={name}>
        {helper}
      </p>
      {draft === undefined || draft === "" || draft === inForceText ? null : (
        <p style={hintStyle} data-draft-note={name}>
          {`${t("afterSave")} ${draft} — ${t("thisPage")}`}
        </p>
      )}
    </div>
  );
}

/**
 * The carrier for a description the field's own control cannot hold.
 *
 * `SettingsValueField` computes `aria-describedby` itself — `<id>-message` and `<id>-help`, nothing
 * else — so the provenance note beside it is carried by an unnamed group with a description, not by
 * a second label.
 */
function describedCarrier(describedBy: string): { role: "group"; "aria-describedby": string } {
  return { role: "group", "aria-describedby": describedBy };
}

/** A switch row: what it does on the left, the control on the right, top-aligned. */
function SwitchRow({
  t,
  state,
  field,
  label,
  hint,
  checked,
  disabled,
  onChange,
  onReset,
}: {
  t: Translate;
  state: CardState;
  field: string;
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  onReset?: () => void;
}) {
  const origin = fieldOriginOf(state, field);
  const eff = (state.effective as unknown as Record<string, unknown> | undefined)?.[field];
  const draft =
    typeof eff === "boolean" && checked !== eff ? (checked ? t("switchOn") : t("switchOff")) : undefined;
  return (
    <div style={rowStyle} data-switch-row={field}>
      <div style={textRowStyle}>
        <div style={labelStyle}>{label}</div>
        <p style={hintStyle} id={`hindsight-${field}-hint`}>
          {hint}
        </p>
        <FieldNote t={t} state={state} name={field} origin={origin} draft={draft} />
      </div>
      <div style={{ alignItems: "center", display: "flex", flexWrap: "wrap", gap: 8 }}>
        {onReset === undefined ? null : (
          <Button variant="ghost" size="sm" type="button" aria-label={`${t("resetToFactory")}: ${label}`} onClick={onReset} disabled={disabled}>
            {t("resetShort")}
          </Button>
        )}
        <Switch
          checked={checked}
          label={label}
          disabled={disabled}
          describedBy={`hindsight-${field}-hint hindsight-${field}-note`}
          onChange={onChange}
          aria-describedby={`hindsight-${field}-hint hindsight-${field}-note`}
        />
      </div>
    </div>
  );
}

/** A select row, built to the metrics of a value field so the two interleave as one list. */
function SelectRow({
  t,
  state,
  field,
  id,
  label,
  hint,
  value,
  options,
  optionLabel,
  disabled,
  onChange,
  onReset,
}: {
  t: Translate;
  state: CardState;
  /** The CANONICAL settings key. The DOM id is separate and never used as a field name. */
  field: string;
  id: string;
  label: string;
  hint: string;
  value: string;
  options: readonly string[];
  optionLabel: (option: string) => string;
  disabled: boolean;
  onChange: (next: string) => void;
  onReset?: () => void;
}) {
  const origin = fieldOriginOf(state, field);
  const eff = (state.effective as unknown as Record<string, unknown> | undefined)?.[field];
  const draft = typeof eff === "string" && eff !== "" && value !== eff ? optionLabel(value) : undefined;
  return (
    <div style={controlRowStyle} data-select-row={field}>
      <label style={labelStyle} htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        style={selectStyleOf(disabled)}
        value={value}
        disabled={disabled}
        aria-describedby={`hindsight-${field}-hint hindsight-${field}-note`}
        aria-invalid={state.invalidFields.includes(field) ? true : undefined}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {optionLabel(option)}
          </option>
        ))}
      </select>
      <p style={hintStyle} id={`hindsight-${field}-hint`}>
        {hint}
      </p>
      <FieldNote t={t} state={state} name={field} origin={origin} draft={draft} />
      {onReset === undefined ? null : (
        <div>
          <Button variant="ghost" size="sm" type="button" aria-label={`${t("resetToFactory")}: ${label}`} onClick={onReset} disabled={disabled}>
            {t("resetShort")}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * `2026-10-15T10:01:40.146826+00:00` → `2026-10-15 18:01`, in the reader's own timezone.
 */
function stamp(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** `12` → "12 sessions", `1` → "1 session"; no count is its own phrase rather than a wrong zero. */
function sessionLabel(t: Translate, sessions: number | null): string {
  if (sessions === null) return t("librarySessionsUnknown");
  return sessions === 1 ? t("librarySessionsOne") : t("librarySessions", { n: sessions });
}

/** The fact count, pluralised the same way the session count is. */
function factLabel(t: Translate, facts: number): string {
  return facts === 1 ? t("libraryFactsOne") : t("libraryFacts", { n: facts });
}

/** One library: what it is, how much is in it, when it last moved, and the way out. */
function LibraryListItem({
  t,
  row,
  disabled,
  onRemove,
}: {
  t: Translate;
  row: LibraryRow;
  disabled: boolean;
  onRemove: () => void;
}) {
  const removeLabel = `${t("libraryRemove")}: ${row.label}`;
  return (
    <li style={libraryRowStyle}>
      <div style={libraryHeadStyle}>
        <span style={libraryNameStyle} title={row.label}>
          {row.label}
        </span>
        <span style={libraryBadgesStyle}>
          <Tag tone={row.sessions === null ? "quiet" : "neutral"}>{sessionLabel(t, row.sessions)}</Tag>
          <Tag tone="quiet">{factLabel(t, row.factCount)}</Tag>
        </span>
        {/* Only the current bank is removable (`canDelete` from the host); a bank reachable through
            `manageBanks` gets no control, because the route would answer it with a 403. */}
        {row.canDelete ? (
          <Tooltip label={t("libraryRemove")} side="left">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              icon={<IconTrashOutlineRegular size={14} />}
              aria-label={removeLabel}
              disabled={disabled}
              onClick={onRemove}
            />
          </Tooltip>
        ) : null}
      </div>
      <div style={libraryMetaStyle}>
        {/* The id is what a user needs to match this against `/hindsight banks` or the CLI. */}
        <code style={libraryIdStyle} title={row.bankId}>
          {row.bankId}
        </code>
        <span style={libraryStampStyle}>
          {row.lastWriteAt === undefined
            ? t("libraryNeverWritten")
            : `${t("libraryLastWrite")} ${stamp(row.lastWriteAt)}`}
        </span>
      </div>
    </li>
  );
}

/** Three placeholder rows, in the shape of a real one, while the first listing is in flight. */
function LibrarySkeletons() {
  return (
    <ul style={libraryListStyle} aria-hidden="true">
      {[0, 1, 2].map((key) => (
        <li key={key} style={libraryRowStyle}>
          <div style={skeletonBarStyle} />
          <div style={skeletonBarShortStyle} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The library card: what this server remembers, and the one destructive action on the page.
 *
 * It lives in Overview, directly under the status projection, because "what does it remember?" is
 * the second question the page exists to answer. Diagnostics keeps only the reachability probe.
 */
function LibrariesCard({
  t,
  state,
  onRefresh,
  onAskRemove,
  onCancelRemove,
  onConfirmRemove,
}: {
  t: Translate;
  state: LibrariesState;
  /** The fresh effective snapshot after a save has not landed yet: no delete against an old target. */
  onRefresh: () => void;
  onAskRemove: (bankId: string) => void;
  onCancelRemove: () => void;
  onConfirmRemove: () => void;
}) {
  // The acknowledgement belongs to ONE opening of the dialog: reopening it for another library must
  // not inherit a tick the user gave for the previous one.
  const [acknowledged, setAcknowledged] = useState(false);
  const confirming = state.confirming;
  useEffect(() => {
    setAcknowledged(false);
  }, [confirming]);
  // First look only. Re-mounting the page (a trip to another settings tab and back) keeps the list
  // it already has; the refresh button is there for staleness, so the page does not re-ask the
  // server every time it is looked at.
  useEffect(() => {
    if (state.status === "idle") onRefresh();
  }, [state.status, onRefresh]);

  const loading = state.status === "loading" || state.status === "idle";
  const busy = state.deleting !== undefined;
  const confirmingRow = confirming === undefined ? undefined : state.rows.find((row) => row.bankId === confirming);
  const retry = (
    <Button
      variant="outline"
      size="sm"
      type="button"
      onClick={() => {
        onRefresh();
      }}
    >
      {t("librariesRetry")}
    </Button>
  );
  return (
    <Card
      title={t("libraries")}
      action={
        <Tooltip label={t("librariesRefresh")} side="left">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            icon={<IconRefreshOutlineRegular size={14} />}
            aria-label={t("librariesRefresh")}
            disabled={loading}
            onClick={() => {
              onRefresh();
            }}
          />
        </Tooltip>
      }
    >
      <p style={{ ...hintStyle, margin: "2px 0 0" }}>{t("librariesHint")}</p>
      {state.endpoint ? (
        <p style={{ ...hintStyle, margin: "6px 0 0" }}>
          {`${t("librariesEndpoint")} · `}
          <code style={{ fontFamily: "var(--ds-font-family-code)", overflowWrap: "anywhere" }}>{state.endpoint}</code>
        </p>
      ) : null}
      {state.removedLabel === undefined ? null : (
        <p style={{ ...hintStyle, color: "var(--dsw-alias-state-success-primary)", margin: "6px 0 0" }} aria-live="polite">
          {t("libraryRemoved", { name: state.removedLabel })}
        </p>
      )}

      {/* A failure that kept its rows reports itself as a LINE, so the list stays where it was. */}
      {state.error === undefined || state.rows.length === 0 ? null : (
        <div style={libraryErrorLineStyle}>
          <StateDot state="error" />
          <p style={{ ...hintStyle, color: "var(--dsw-alias-state-error-primary)", flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
            {`${t("librariesFailed")} — ${state.error}`}
          </p>
          {retry}
        </div>
      )}

      {loading ? (
        <>
          <p style={srOnlyStyle} aria-live="polite">
            {t("librariesLoading")}
          </p>
          <LibrarySkeletons />
        </>
      ) : state.status === "unavailable" ? (
        <p style={noticeStyle}>
          <strong>{t("librariesUnavailable")}</strong>
          {" — "}
          {t("librariesUnavailableHint")}
        </p>
      ) : state.rows.length === 0 ? (
        state.status === "error" ? (
          <div style={{ ...rowStyle, alignItems: "center" }}>
            <StateDot state="error" />
            <div style={textRowStyle}>
              <div style={labelStyle}>{t("librariesFailed")}</div>
              <p style={{ ...hintStyle, overflowWrap: "anywhere" }}>{state.error}</p>
            </div>
            {retry}
          </div>
        ) : (
          <div style={{ ...rowStyle, alignItems: "center" }}>
            <StateDot state="idle" />
            <div style={textRowStyle}>
              <div style={labelStyle}>{t("librariesEmpty")}</div>
              <p style={hintStyle}>{t("librariesEmptyHint")}</p>
            </div>
          </div>
        )
      ) : (
        <ul style={libraryListStyle}>
          {state.rows.map((row) => (
            <LibraryListItem
              key={row.bankId}
              t={t}
              row={row}
              // Locked per row: the bank being deleted (whose confirm button became the in-flight
              // delete) and nothing else — a delete in flight must not block the rest of the list,
              disabled={busy && row.bankId === state.deleting}
              onRemove={() => {
                onAskRemove(row.bankId);
              }}
            />
          ))}
        </ul>
      )}

      {loading || state.status === "unavailable" || state.hidden === 0 ? null : (
        <div style={{ ...rowStyle, paddingBottom: 8 }}>
          <p style={{ ...hintStyle, alignSelf: "center" }}>{t("librariesHidden", { n: state.hidden })}</p>
        </div>
      )}

      <RiskConfirmation
        open={confirming !== undefined}
        title={t("libraryRemoveTitle")}
        description={t("libraryRemoveBody", {
          name: confirmingRow?.label ?? confirming ?? "",
          facts: confirmingRow ? factLabel(t, confirmingRow.factCount) : "—",
          sessions: confirmingRow ? sessionLabel(t, confirmingRow.sessions) : "—",
        })}
        acknowledgeLabel={t("libraryRemoveAcknowledge")}
        cancelLabel={t("libraryRemoveCancel")}
        closeLabel={t("libraryRemoveCancel")}
        confirmLabel={t("libraryRemoveConfirm")}
        acknowledged={acknowledged}
        onAcknowledgedChange={setAcknowledged}
        onCancel={onCancelRemove}
        onConfirm={onConfirmRemove}
      />
    </Card>
  );
}

/** What the status projection says right now. */
interface Readiness {
  state: "done" | "ongoing" | "warning" | "error" | "idle";
  title: string;
  detail?: string;
  remedy?: string;
  action?: { label: string; kind: "setup" | "check" };
  running: boolean;
}

/**
 * Derive the ONE status from the effective snapshot.
 *
 * Priority (see proposal §"Чтение, запись и конфликт"): no answer yet → unknown/older host/read
 * error → off by confirmed config → daemon setup / external probe → the all-off fact as a separate
 * line. `enabled` is deliberately NOT read here: the switch is part of the status card, but whether
 * memory is "on" comes from the value in force, never from the draft.
 */
function readinessOf(t: Translate, state: CardState, daemon: boolean): Readiness {
  if (daemon && state.setupUnavailable) {
    return {
      state: "warning",
      title: t("setupOutdated"),
      detail: t("setupOutdatedHint"),
      action: { label: t("setupRetry"), kind: "setup" },
      running: false,
    };
  }
  if (daemon && state.setupUnanswered) {
    return {
      state: "error",
      title: t("setupUnanswered"),
      detail: t("setupUnansweredHint"),
      action: { label: t("setupRetry"), kind: "setup" },
      running: false,
    };
  }
  if (daemon && (state.setupPending || state.setup?.phase === "running")) {
    return {
      state: "ongoing",
      title: t("setupRunning"),
      detail: state.setup?.step ? t(`setupStep.${state.setup.step}`) : t("setupRunningHint"),
      action: { label: t("setupRunningButton"), kind: "setup" },
      running: true,
    };
  }
  if (!state.enabledInForce) {
    return {
      state: "warning",
      title: t("statusOff"),
      detail: daemon ? t("setupDisabledHint") : t("enabledHint"),
      ...(daemon && !state.enabledStagedOff
        ? { action: { label: t("enableAndSetUp"), kind: "setup" as const } }
        : {}),
      ...(state.enabledStagedOff ? { remedy: t("stagedOffHint") } : {}),
      running: false,
    };
  }
  if (daemon) {
    if (state.setup?.phase === "ok") {
      const service = state.setup.service;
      // `||`, not `??`: an empty-string model must fall back to the provider.
      const model = [service?.model || service?.provider, service?.source].filter(Boolean).join(" · ");
      const applied = appliedChoice(service?.source);
      const picked = state.llmChoice.trim();
      const pending = picked !== "" && applied !== undefined && applied !== picked;
      return {
        state: "done",
        title: t("setupReady"),
        detail: [service?.url, model].filter(Boolean).join(" · "),
        ...(pending ? { remedy: t("setupModelNotApplied") } : {}),
        action: { label: t("setupRestart"), kind: "setup" },
        running: false,
      };
    }
    if (state.setup?.phase === "failed") {
      const code = state.setup.code ?? "error";
      return {
        state: "error",
        title: t("setupFailed"),
        detail: [t(`setupReason.${code}`), state.setup.detail].filter(Boolean).join("："),
        remedy: code === "model-missing" ? t("setupModelRemedy") : code === "uv-missing" ? t("setupUvRemedy") : undefined,
        action: { label: t("setupRetry"), kind: "setup" },
        running: false,
      };
    }
    return {
      state: "idle",
      title: t("setupNotReady"),
      detail: state.enabledStagedOff ? t("stagedOffHint") : t("setupIntro"),
      ...(state.enabledStagedOff ? {} : { action: { label: t("setupStart"), kind: "setup" as const } }),
      running: false,
    };
  }
  if (state.check.status === "checking") {
    return { state: "ongoing", title: t("checking"), detail: t("checkIdle"), running: false };
  }
  if (state.check.status === "ok") {
    return {
      state: "done",
      title: t("checkOk"),
      detail: state.check.at === undefined ? undefined : t("checkedAt", { value: stamp(new Date(state.check.at).toISOString()) }),
      action: { label: t("checkAgain"), kind: "check" },
      running: false,
    };
  }
  if (state.check.status === "error") {
    return {
      state: "error",
      title: t("checkFailed"),
      detail: [state.check.error, state.check.at === undefined ? undefined : t("checkedAt", { value: stamp(new Date(state.check.at).toISOString()) })]
        .filter(Boolean)
        .join(" · "),
      action: { label: t("checkAgain"), kind: "check" },
      running: false,
    };
  }
  return {
    state: "idle",
    title: t("statusOn"),
    detail: `${t(`serverMode.${state.serverModeInForce}`)} · ${t("connectionNotChecked")}`,
    action: { label: t("checkNow"), kind: "check" },
    running: false,
  };
}

/** The effective `autoInject`, which the draft must not rewrite in the status projection. */
function effectiveAutoInject(state: CardState): string {
  const value = (state.effective as unknown as Record<string, unknown> | undefined)?.autoInject;
  return typeof value === "string" && value !== "" ? value : state.autoInject;
}

/** Derive all-off only from three complete resolved depths; otherwise it is unknown. */
function recallAllOffOf(state: CardState): boolean | undefined {
  const eff = state.effective;
  if (eff === undefined) return undefined;
  const depths = [eff.syncRecallDepth, eff.backgroundPromptDepth, eff.backgroundAssistantDepth];
  const known = depths.every((depth) => (RECALL_CHANNEL_DEPTHS as readonly string[]).includes(depth));
  return known ? depths.every((depth) => depth === "off") : undefined;
}

/**
 * The status card: the page's ONLY `role="status"`, its one next action, and the master switch.
 *
 * The elapsed counter ticks in the browser rather than being written by the host: a status write
 * edits the profile file, and a progress bar is not worth a file write per second.
 */
function MemoryOverview({
  t,
  state,
  allOff,
  daemon,
  disabled,
  onRunSetup,
  onCheck,
  onRetry,
  onToggleEnabled,
}: {
  t: Translate;
  state: CardState;
  allOff: boolean | undefined;
  daemon: boolean;
  disabled: boolean;
  onRunSetup: () => void;
  onCheck: () => void;
  onRetry: () => void;
  onToggleEnabled: (next: boolean) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const running = daemon && (state.setupPending || state.setup?.phase === "running");
  useEffect(() => {
    if (!running && !state.setupUnanswered) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [running, state.setupUnanswered]);
  const elapsedSeconds =
    state.setupStartedAt === undefined ? 0 : Math.max(0, Math.round((now - state.setupStartedAt) / 1_000));
  const shown = (state.setup?.steps ?? []).filter((step) => step.ok);
  const autoInject = effectiveAutoInject(state);
  // Exactly one live region, mounted before the first answer: the loading branch keeps it too.
  if (state.effectiveRead === "loading") {
    return (
      <Card>
        <div style={statusHeadStyle} aria-busy="true" data-status-state="loading">
          <StateDot state="ongoing" />
          <span style={statusTitleStyle} role="status">
            {t("statusLoading")}
          </span>
        </div>
        <div style={skeletonBarStyle} />
      </Card>
    );
  }
  if (state.effectiveRead === "older-host" || state.effectiveRead === "unreadable" || state.effectiveRead === "unknown" || state.effective === undefined) {
    const older = state.effectiveRead === "older-host";
    return (
      <Card>
        <div style={statusHeadStyle} data-status-state={older ? "older-host" : state.effectiveRead}>
          <StateDot state={older ? "idle" : "warning"} />
          <span style={statusTitleStyle} role="status">
            {older ? t("statusOlderHost") : t("statusReadFailed")}
          </span>
        </div>
        <p style={statusDetailStyle}>{older ? t("statusOlderHostHint") : t("statusReadFailedHint")}</p>
        {older ? null : (
          <div style={{ ...rowStyle, paddingBottom: 4 }}>
            <Button variant="outline" size="sm" type="button" onClick={onRetry}>
              {t("statusRetry")}
            </Button>
          </div>
        )}
        <SwitchRow
          t={t}
          state={state}
          field="enabled"
          label={t("enabled")}
          hint={t("enabledHint")}
          checked={state.enabled}
          disabled={disabled}
          onChange={(next) => onToggleEnabled(next)}
        />
      </Card>
    );
  }
  const view = readinessOf(t, state, daemon);
  const showAllOff = allOff === true && autoInject !== "none" && state.enabledInForce;
  return (
    <Card>
      <div style={statusHeadStyle} data-status-state={view.state}>
        <StateDot state={view.state} />
        <span style={statusTitleStyle} role="status">
          {view.title}
        </span>
      </div>
      {view.detail ? <p style={statusDetailStyle}>{view.detail}</p> : null}
      {view.running && elapsedSeconds > 0 ? (
        <p style={statusDetailStyle}>{`${t("setupElapsed")} ${elapsedSeconds}s`}</p>
      ) : null}
      {view.running
        ? shown.map((step) => (
            <div key={step.id} style={stepRowStyle}>
              <span aria-hidden="true" style={{ ...stepMarkStyle, color: "var(--dsw-alias-state-success-primary)" }}>✓</span>
              <p style={hintStyle}>
                {t(`setupStep.${step.id}`)}
                {step.detail ? ` — ${step.detail}` : ""}
              </p>
            </div>
          ))
        : null}
      {view.remedy ? <p style={statusDetailStyle}>{view.remedy}</p> : null}
      {showAllOff ? (
        <p style={allOffStyle} data-all-off="true">
          {t("allChannelsOff")}
        </p>
      ) : null}
      {autoInject === "none" && state.enabledInForce ? (
        <p style={allOffStyle} data-automatic-off="true">
          {t("automaticOff")}
        </p>
      ) : null}
      {view.action ? (
        <div style={{ ...rowStyle, paddingBottom: 4 }} data-status-action="true">
          <Button
            variant="primary"
            type="button"
            disabled={view.running || disabled}
            onClick={() => {
              if (view.action?.kind === "check") onCheck();
              else onRunSetup();
            }}
          >
            {view.action.label}
          </Button>
        </div>
      ) : null}
      <SwitchRow
        t={t}
        state={state}
        field="enabled"
        label={t("enabled")}
        hint={t("enabledHint")}
        checked={state.enabled}
        disabled={disabled}
        onChange={(next) => onToggleEnabled(next)}
      />
    </Card>
  );
}

/** A compact, non-editable snapshot: what the status line and the next view refer to. */
function OverviewSummary({ t, state, daemon }: { t: Translate; state: CardState; daemon: boolean }) {
  const eff = state.effective;
  if (eff === undefined) return null;
  const rows: Array<{ field: string; label: string; value: string }> = [
    { field: "serverMode", label: t("serverMode"), value: t(`serverMode.${eff.serverMode}`) },
    ...(!daemon ? [{ field: "apiUrl", label: t("apiUrl"), value: eff.apiUrl || t("emptyValue") }] : []),
    { field: "bankId", label: t("bank"), value: eff.bankId || t("bankPerRepo") },
    { field: "autoInject", label: t("autoInject"), value: t(`autoInject.${eff.autoInject}`) },
    { field: "retainSessions", label: t("retainSessions"), value: eff.retainSessions ? t("switchOn") : t("switchOff") },
  ];
  return (
    <Card title={t("summaryTitle")}>
      <p style={{ ...hintStyle, margin: "2px 0 0" }}>{t("summaryHint")}</p>
      <p style={{ ...hintStyle, margin: "4px 0 0" }} data-provenance="true">
        {eff.source === "page"
          ? t("effectiveFromPage")
          : state.ownedFields.length > 0
            ? t("effectiveMixed")
            : t("effectiveFromFile")}
      </p>
      <dl style={summaryListStyle}>
        {rows.map((row) => (
          <div key={row.field} style={{ minWidth: 0 }} data-effective-field={row.field}>
            <dt style={summaryTermStyle}>{row.label}</dt>
            <dd style={summaryValueStyle}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

/** One value field: the host control, then the chip/helper/preview that explain it. */
function ValueField({
  t,
  state,
  field,
  value,
  numeric,
  disabled,
  onEdit,
  onReset,
}: {
  t: Translate;
  state: CardState;
  field: ValueFieldName;
  value: FieldState;
  numeric: boolean;
  disabled: boolean;
  onEdit: (text: string) => void;
  onReset: () => void;
}) {
  const effRecord = state.effective as unknown as Record<string, unknown> | undefined;
  const factoryText =
    formatFieldValue(t, field, (state.factoryDefaults as Record<string, unknown>)[field]) || t("emptyValue");
  const inForceText = formatFieldValue(t, field, effRecord?.[field]) || t("emptyValue");
  const origin = fieldOriginOf(state, field);
  const reset = state.factoryResets.includes(field);
  const invalid = value.invalid || state.invalidFields.includes(field);
  const draftText = formatFieldValue(t, field, value.text);
  const invalidKey = field === "apiPort" ? "invalid.apiPort" : field === "injectTimeoutMs" ? "invalid.injectTimeoutMs" : "invalid.tokens";
  return (
    <div data-value-field={field} key={field} {...describedCarrier(`hindsight-${field}-note`)}>
      <SettingsValueField
        id={`hindsight-${field}`}
        label={t(field)}
        hint={t(`${field}Hint`)}
        // Never the value in force: a placeholder that carried it made an empty field look filled
        // and a reset field look inherited.
        placeholder=""
        overriddenLabel={t("overridden")}
        resetLabel={`${t("resetToDefault")} (${factoryText})`}
        invalidLabel={t("invalidNumber")}
        disabled={disabled}
        numeric={numeric}
        // Only the id this page renders: the host owns the hint element's id.
        aria-describedby={`hindsight-${field}-note`}
        {...value}
        invalid={invalid}
        aria-invalid={invalid ? true : undefined}
        onEdit={onEdit}
        onReset={onReset}
      />
      <FieldNote t={t} state={state} name={field} origin={origin} draft={draftText} />
      {reset && inForceText !== factoryText ? (
        <p style={{ ...hintStyle, margin: "0 0 6px" }} data-reset-preview={field}>
          {`${t("willChange")}: ${inForceText} → ${factoryText}`}
        </p>
      ) : null}
      {invalid ? (
        <p style={{ ...hintStyle, color: "var(--dsw-alias-state-error-primary)", margin: "0 0 6px" }} role="alert">
          {t(invalidKey)}
        </p>
      ) : null}
    </div>
  );
}

/** The in-slot index. Plain buttons, one keyboard pattern, no custom arrow handling. */
function ViewNav({ t, view, onSelect }: { t: Translate; view: View; onSelect: (next: View) => void }) {
  return (
    <nav data-hindsight-nav="true" aria-label={t("views")} style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
      {VIEWS.map((candidate) => (
        <Button
          variant="ghost"
          size="sm"
          key={candidate}
          type="button"
          data-view={candidate}
          aria-current={candidate === view ? "page" : undefined}
          onClick={() => onSelect(candidate)}
        >
          {t(`view.${candidate}`)}
        </Button>
      ))}
    </nav>
  );
}

/** The move confirmation retains the alertdialog contract and contains keyboard focus. */
function ConfirmTarget({
  t,
  pending,
  onConfirm,
  onCancel,
}: {
  t: Translate;
  pending: NonNullable<CardState["pending"]>;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const previous = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);
    // The Apply button is the first control in the dialog, so focusing the box's first button both
    // lands the user on the affirmative action and keeps the trap inside the card.
    (boxRef.current?.querySelector?.("button") as HTMLElement | null | undefined)?.focus?.();
    const onKey = (event: { key?: string; shiftKey?: boolean; preventDefault?: () => void }) => {
      if (event.key === "Escape") {
        event.preventDefault?.();
        onCancel();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = boxRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])");
      const first = controls?.[0];
      const last = controls?.[controls.length - 1];
      const active = typeof document === "undefined" ? null : document.activeElement;
      if (event.shiftKey ? active === first || !boxRef.current?.contains(active) : active === last || !boxRef.current?.contains(active)) {
        event.preventDefault?.();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    if (typeof document !== "undefined") document.addEventListener?.("keydown", onKey);
    return () => {
      if (typeof document !== "undefined") document.removeEventListener?.("keydown", onKey);
      previous?.focus?.();
    };
  }, [onCancel]);
  const subject =
    pending.field === "bankId"
      ? t("confirmBank")
      : pending.field === "apiUrl"
        ? t("confirmServer")
        : pending.field === "bankIdTemplate"
          ? t("confirmTemplate")
          : pending.field === "optInOnly"
            ? t("confirmOptIn")
            : t("confirmMode");
  return (
    <div ref={boxRef} style={noticeStyle} role="alertdialog" aria-modal="true" aria-label={subject} data-confirm={pending.field} tabIndex={-1}>
      <p style={{ ...labelStyle, margin: 0 }}>{subject}</p>
      <p style={hintStyle} data-confirm-staging-hint="true">{t("confirmStagingHint")}</p>
      <p style={{ ...hintStyle, margin: "4px 0 8px" }}>
        {t("confirmFrom")} <code style={effectiveValueStyle}>{pending.from || "—"}</code> →{" "}
        <code style={effectiveValueStyle}>{pending.to || "—"}</code>
      </p>
      {pending.also?.map(({ field, from, to }) => (
        <p key={field} style={hintStyle}>{t(field)}: <code>{from || "—"}</code> → <code>{to || "—"}</code></p>
      ))}
      <div style={{ display: "flex", gap: 8 }}>
        <Button variant="primary" size="sm" type="button" onClick={onConfirm}>
          {t("confirmApply")}
        </Button>
        <Button variant="outline" size="sm" type="button" onClick={onCancel}>
          {t("confirmCancel")}
        </Button>
      </div>
    </div>
  );
}


/** A number/text value field, wired to the form's edit verb. */
function valueFieldOf({
  t,
  state,
  field,
  value,
  numeric,
  disabled,
  onEdit,
  onReset,
}: {
  t: Translate;
  state: CardState;
  field: ValueFieldName;
  value: FieldState;
  numeric: boolean;
  disabled: boolean;
  onEdit: (field: string, text: string) => void;
  onReset: (field: string) => void;
}) {
  return (
    <ValueField
      t={t}
      state={state}
      field={field}
      value={value}
      numeric={numeric}
      disabled={disabled}
      onEdit={(text) => onEdit(field, text)}
      onReset={() => onReset(field)}
    />
  );
}

/** The Memory view: where memory comes from, and the three channels that deliver it. */
function MemoryView({
  t,
  state,
  allOff,
  disabled,
  onStage,
  onResetStaged,
  onEdit,
  onResetField,
}: {
  t: Translate;
  state: CardState;
  allOff: boolean | undefined;
  disabled: boolean;
  onStage: (field: string, value: unknown) => void;
  onResetStaged: (field: string) => void;
  onEdit: (field: string, text: string) => void;
  onResetField: (field: string) => void;
}) {
  const eff = state.effective;
  const superseded = eff?.supersededRecallKeys ?? [];
  // The channel selectors need a source to act on; `none` is still the explicit "no automatic
  // memory", so the controls explain that instead of pretending a depth would apply.
  const channelsApply = state.enabled && state.autoInject !== "none" && state.recallMode !== "contextual";
  const autoInject = effectiveAutoInject(state);
  const showAllOff = allOff === true && autoInject !== "none" && state.enabledInForce;
  const valueField = (field: ValueFieldName, value: FieldState, numeric = false, alsoDisabled = false) =>
    valueFieldOf({ t, state, field, value, numeric, disabled: disabled || alsoDisabled, onEdit, onReset: onResetField });
  return (
    <>
      {showAllOff ? (
        <p style={allOffStyle} data-all-off="true">
          {t("allChannelsOff")}
        </p>
      ) : null}
      {autoInject === "none" ? (
        <p style={allOffStyle} data-automatic-off="true">
          {t("automaticOff")}
        </p>
      ) : null}
      <Card title={t("automatic")}>
        <SelectRow
          t={t}
          state={state}
          field="autoInject"
          id="hindsight-auto-inject"
          label={t("autoInject")}
          hint={t("autoInjectHint")}
          value={state.autoInject}
          options={AUTO_INJECT_OPTIONS}
          optionLabel={(option) => t(`autoInject.${option}`)}
          disabled={disabled}
          onChange={(next) => onStage("autoInject", next)}
          onReset={() => onResetStaged("autoInject")}
        />
        <SwitchRow
          t={t}
          state={state}
          field="autoInjectEveryTurn"
          label={t("autoInjectEveryTurn")}
          hint={t(state.autoInject === "pages" || state.autoInject === "recall" ? "autoInjectEveryTurnHint" : "cadenceNotApplicable")}
          checked={state.autoInjectEveryTurn}
          disabled={disabled || (state.autoInject !== "pages" && state.autoInject !== "recall")}
          onChange={(next) => onStage("autoInjectEveryTurn", next)}
          onReset={() => onResetStaged("autoInjectEveryTurn")}
        />
        <SelectRow t={t} state={state} field="recallMode" id="hindsight-recall-mode" label={t("recallMode")} hint={t("recallModeHint")} value={state.recallMode ?? "legacy"} options={["legacy", "contextual"]} optionLabel={o => t(`recallMode.${o}`)} disabled={disabled} onChange={next => onStage("recallMode", next)} onReset={() => onResetStaged("recallMode")} />
        {state.recallMode === "contextual" && <>
          {state.contextualWindow && valueField("contextualWindow", state.contextualWindow, true)}
          {state.contextualQueryChars && valueField("contextualQueryChars", state.contextualQueryChars, true)}
          <SelectRow t={t} state={state} field="contextualBudget" id="hindsight-contextual-budget" label={t("contextualBudget")} hint={t("contextualBudgetHint")} value={state.contextualBudget ?? "low"} options={["low", "mid", "high"]} optionLabel={o => t(`recallBudget.${o}`)} disabled={disabled} onChange={next => onStage("contextualBudget", next)} onReset={() => onResetStaged("contextualBudget")} />
          <SelectRow t={t} state={state} field="contextualSources" id="hindsight-contextual-sources" label={t("contextualSources")} hint={t("contextualSourcesHint")} value={state.contextualSources ?? "user_text+assistant_text+tool_title"} options={["user_text", "assistant_text", "tool_title", "user_text+assistant_text", "user_text+tool_title", "assistant_text+tool_title", "user_text+assistant_text+tool_title"]} optionLabel={o => o} disabled={disabled} onChange={next => onStage("contextualSources", next)} onReset={() => onResetStaged("contextualSources")} />
        </>}
        {state.recallMode !== "contextual" && <>
        <p style={{ ...hintStyle, margin: "2px 0 10px" }}>{t("channelsIntro")}</p>
        <SelectRow
          t={t}
          state={state}
          field="syncRecallDepth"
          id="hindsight-sync-recall-depth"
          label={t("syncRecallDepth")}
          hint={t(channelsApply ? "syncRecallDepthHint" : "channelsNotApplicable")}
          value={state.syncRecallDepth}
          options={RECALL_CHANNEL_DEPTHS}
          optionLabel={(option) => t(`channelDepth.${option}`)}
          disabled={disabled || !channelsApply}
          onChange={(next) => onStage("syncRecallDepth", next)}
          onReset={() => onResetStaged("syncRecallDepth")}
        />
        {valueField("syncRecallMaxTokens", state.syncRecallMaxTokens, true, !channelsApply)}
        <SelectRow
          t={t}
          state={state}
          field="backgroundPromptDepth"
          id="hindsight-background-prompt-depth"
          label={t("backgroundPromptDepth")}
          hint={t(channelsApply ? "backgroundPromptDepthHint" : "channelsNotApplicable")}
          value={state.backgroundPromptDepth}
          options={RECALL_CHANNEL_DEPTHS}
          optionLabel={(option) => t(`channelDepth.${option}`)}
          disabled={disabled || !channelsApply}
          onChange={(next) => onStage("backgroundPromptDepth", next)}
          onReset={() => onResetStaged("backgroundPromptDepth")}
        />
        {valueField("backgroundPromptMaxTokens", state.backgroundPromptMaxTokens, true, !channelsApply)}
        <SelectRow
          t={t}
          state={state}
          field="backgroundAssistantDepth"
          id="hindsight-background-assistant-depth"
          label={t("backgroundAssistantDepth")}
          hint={t(channelsApply ? "backgroundAssistantDepthHint" : "channelsNotApplicable")}
          value={state.backgroundAssistantDepth}
          options={RECALL_CHANNEL_DEPTHS}
          optionLabel={(option) => t(`channelDepth.${option}`)}
          disabled={disabled || !channelsApply}
          onChange={(next) => onStage("backgroundAssistantDepth", next)}
          onReset={() => onResetStaged("backgroundAssistantDepth")}
        />
        {valueField("backgroundAssistantMaxTokens", state.backgroundAssistantMaxTokens, true, !channelsApply)}
        {/* The 0.3.1 controls stay editable and keep their values; an explicit channel supersedes
            them, and the hint says so rather than hiding the fact. */}
        <SwitchRow
          t={t}
          state={state}
          field="backgroundRecall"
          label={t("backgroundRecall")}
          hint={t(
            superseded.includes("backgroundRecall")
              ? "backgroundRecallSuperseded"
              : state.autoInject === "recall"
                ? "backgroundRecallHint"
                : "backgroundNotApplicable"
          )}
          checked={state.backgroundRecall}
          disabled={disabled || state.autoInject !== "recall"}
          onChange={(next) => onStage("backgroundRecall", next)}
          onReset={() => onResetStaged("backgroundRecall")}
        />
        <p style={{ ...hintStyle, margin: "0 0 8px" }}>{t("backgroundRecallCaveat")}</p>
        <SelectRow
          t={t}
          state={state}
          field="autoRecallTypes"
          id="hindsight-auto-recall-types"
          label={t("autoRecallTypes")}
          hint={t("autoRecallTypesHint")}
          value={state.autoRecallTypes}
          options={RECALL_TYPE_COMBOS}
          optionLabel={(option) => t(`recallTypes.${option}`)}
          disabled={disabled}
          onChange={(next) => onStage("autoRecallTypes", next)}
        />
        <SelectRow
          t={t}
          state={state}
          field="autoRecallBudget"
          id="hindsight-auto-recall-budget"
          label={t("autoRecallBudget")}
          hint={t(superseded.includes("autoRecallBudget") ? "autoRecallBudgetSuperseded" : "autoRecallBudgetHint")}
          value={state.autoRecallBudget}
          options={RECALL_BUDGETS}
          optionLabel={(option) => t(`recallBudget.${option}`)}
          disabled={disabled}
          onChange={(next) => onStage("autoRecallBudget", next)}
        />
        {valueField("autoRecallMaxTokens", state.autoRecallMaxTokens, true)}
        </>}
        {valueField("injectTimeoutMs", state.injectTimeoutMs, true)}
        <SwitchRow
          t={t}
          state={state}
          field="retainSessions"
          label={t("retainSessions")}
          hint={t("retainSessionsHint")}
          checked={state.retainSessions}
          disabled={disabled}
          onChange={(next) => onStage("retainSessions", next)}
          onReset={() => onResetStaged("retainSessions")}
        />
      </Card>

      <Card title={t("explicitRecall")}>
        <p style={{ ...hintStyle, margin: "2px 0 8px" }}>{t("explicitRecallHint")}</p>
        <SelectRow
          t={t}
          state={state}
          field="recallToolBudget"
          id="hindsight-recall-tool-budget"
          label={t("recallToolBudget")}
          hint={t("recallToolBudgetHint")}
          value={state.recallToolBudget}
          options={RECALL_BUDGETS}
          optionLabel={(option) => t(`recallBudget.${option}`)}
          disabled={disabled}
          onChange={(next) => onStage("recallToolBudget", next)}
        />
        {valueField("recallToolMaxTokens", state.recallToolMaxTokens, true)}
      </Card>

      <details style={advancedStyle}>
        <summary style={advancedSummaryStyle}>{t("moreMemorySettings")}</summary>
        <Card>
          <SwitchRow
            t={t}
            state={state}
            field="compactionAware"
            label={t("compactionAware")}
            hint={t("compactionAwareHint")}
            checked={state.compactionAware}
            disabled={disabled}
            onChange={(next) => onStage("compactionAware", next)}
            onReset={() => onResetStaged("compactionAware")}
          />
          <SelectRow
            t={t}
            state={state}
            field="rehydrateMode"
            id="hindsight-rehydrate-mode"
            label={t("rehydrateMode")}
            hint={t("rehydrateModeHint")}
            value={state.rehydrateMode}
            options={REHYDRATE_OPTIONS}
            optionLabel={(option) => t(`rehydrateMode.${option}`)}
            disabled={disabled}
            onChange={(next) => onStage("rehydrateMode", next)}
            onReset={() => onResetStaged("rehydrateMode")}
          />
          <SwitchRow
            t={t}
            state={state}
            field="autoSeed"
            label={t("autoSeed")}
            hint={t("autoSeedHint")}
            checked={state.autoSeed}
            disabled={disabled}
            onChange={(next) => onStage("autoSeed", next)}
            onReset={() => onResetStaged("autoSeed")}
          />
          <SwitchRow
            t={t}
            state={state}
            field="codeFactEnabled"
            label={t("codeFactEnabled")}
            hint={t("codeFactEnabledHint")}
            checked={state.codeFactEnabled}
            disabled={disabled}
            onChange={(next) => onStage("codeFactEnabled", next)}
            onReset={() => onResetStaged("codeFactEnabled")}
          />
          <SwitchRow
            t={t}
            state={state}
            field="optInOnly"
            label={t("optInOnly")}
            hint={t("optInOnlyHint")}
            checked={state.optInOnly}
            disabled={disabled}
            onChange={(next) => onStage("optInOnly", next)}
            onReset={() => onResetStaged("optInOnly")}
          />
        </Card>
      </details>
    </>
  );
}

/** The Connection view: mode, endpoint, bank, the local model, and the advanced host values. */
function ConnectionView({
  t,
  state,
  daemon,
  disabled,
  onStage,
  onResetStaged,
  onEdit,
  onResetField,
  onRequestStage,
  onRemoveToken,
}: {
  t: Translate;
  state: CardState;
  daemon: boolean;
  disabled: boolean;
  onStage: (field: string, value: unknown) => void;
  onResetStaged: (field: string) => void;
  onEdit: (field: string, text: string) => void;
  onResetField: (field: string) => void;
  onRequestStage: (field: "serverMode" | "bankId" | "apiUrl", value: string) => void;
  onRemoveToken: () => void;
}) {
  const eff = state.effective;
  const tokenLabel = state.apiTokenKnown
    ? state.apiTokenConfigured
      ? t("apiTokenSet")
      : t("apiTokenUnset")
    : t("apiTokenUnknown");
  const valueField = (field: ValueFieldName, value: FieldState, numeric = false) =>
    valueFieldOf({ t, state, field, value, numeric, disabled, onEdit, onReset: onResetField });
  return (
    <>
      <Card title={t("connection")}>
        <p style={{ ...hintStyle, margin: "2px 0 8px" }}>{t("connectionHint")}</p>
        <SelectRow
          t={t}
          state={state}
          field="serverMode"
          id="hindsight-server-mode"
          label={t("serverMode")}
          hint={t("serverModeHint")}
          value={state.serverMode}
          options={SERVER_MODE_OPTIONS}
          optionLabel={(option) => t(`serverMode.${option}`)}
          disabled={disabled}
          onChange={(next) => onRequestStage("serverMode", next)}
        />
        {daemon ? null : valueField("apiUrl", state.apiUrl)}
        {valueField("bankId", state.bankId)}
        <p style={{ ...hintStyle, margin: "2px 0 4px" }}>{t("sharedBankHint")}</p>
        {eff?.bankId && state.bankId.text === "" ? (
          <p style={{ ...hintStyle, margin: "0 0 10px" }} data-shared-bank-note="true">
            {t("clearedKeepsShared", { value: eff.bankId })}
          </p>
        ) : null}
        {eff === undefined ? null : (
          <p style={{ ...hintStyle, margin: "0 0 10px", overflowWrap: "anywhere" }}>
            {t("inForceNow")}{" "}
            <code style={effectiveValueStyle}>
              {eff.serverMode === "daemon" ? `daemon · 127.0.0.1:${eff.apiPort}` : eff.apiUrl || "—"}
            </code>
            {" · "}
            <code style={effectiveValueStyle}>{eff.bankId || t("bankPerRepo")}</code>
          </p>
        )}
      </Card>

      {daemon ? (
        <Card title={t("daemonLlm")}>
          <p style={{ ...hintStyle, margin: "2px 0 8px" }}>{t("daemonLlmHint")}</p>
          {/* A consequence, not provenance: it stays visible when the pick is stale or the list is
              empty, because Save still applies whatever value the select holds. */}
          <p
            style={{ ...hintStyle, color: "var(--dsw-alias-label-secondary)", margin: "0 0 8px" }}
            data-restart-warning="true"
          >
            {t("llmChoiceRestartHint")}
          </p>
          <SelectRow
            t={t}
            state={state}
            field="llmChoice"
            id="hindsight-llm-choice"
            label={t("llmChoice")}
            hint={
              state.llmChoiceStale
                ? t("llmChoiceStaleHint")
                : state.llmChoices.length === 0
                  ? t("llmChoiceNone")
                  : t("llmChoiceHint")
            }
            value={state.llmChoice}
            options={[
              "",
              ...state.llmChoices.map((choice) => llmChoiceKey(choice)),
              ...(state.llmChoice && !state.llmChoices.some((choice) => llmChoiceKey(choice) === state.llmChoice)
                ? [state.llmChoice]
                : []),
            ]}
            optionLabel={(option) =>
              option === ""
                ? t("llmChoiceFollow")
                : `${state.llmChoices.find((choice) => llmChoiceKey(choice) === option)?.route ?? option.split("::")[0] ?? option} · ${option.split("::")[1] ?? ""}`
            }
            disabled={disabled}
            onChange={(next) => onStage("llmChoice", next)}
            onReset={() => onResetStaged("llmChoice")}
          />
        </Card>
      ) : null}

      <details style={advancedStyle}>
        <summary style={advancedSummaryStyle}>{t("advancedSettings")}</summary>
        <p style={{ ...hintStyle, margin: "0 0 12px" }}>{t("advancedSettingsHint")}</p>
        <Card>
          {valueField("bankIdTemplate", state.bankIdTemplate)}
          {daemon ? valueField("uvDir", state.uvDir) : null}
          {daemon ? valueField("apiPort", state.apiPort, true) : null}
          <SelectRow
            t={t}
            state={state}
            field="logLevel"
            id="hindsight-log-level"
            label={t("logLevel")}
            hint={t("logLevelHint")}
            value={state.logLevel}
            options={LOG_LEVEL_OPTIONS}
            optionLabel={(option) => t(`logLevel.${option}`)}
            disabled={disabled}
            onChange={(next) => onStage("logLevel", next)}
            onReset={() => onResetStaged("logLevel")}
          />
          {/* The visible hint is the primitive's own paragraph, so the id rides on a span inside
              it. The carrier is a group, unnamed for the same reason as a value field, and it may
              only ever point at the hint — a text input's text alternative is its value. */}
          <div {...describedCarrier("hindsight-apiToken-hint")}>
            <SettingsSecretField
              id="hindsight-api-token"
              label={t("apiToken")}
              hint={<span id="hindsight-apiToken-hint">{t("apiTokenHint")}</span>}
              disabled={disabled}
              text={state.apiToken.text}
              configured={state.apiTokenConfigured}
              stateLabel={tokenLabel}
              onEdit={(text) => {
                onEdit(SECRET_FIELD, text);
              }}
            />
          </div>
          {state.apiTokenConfigured ? (
            <div style={{ padding: "0 0 10px" }}>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={disabled || state.tokenRemovalPending}
                onClick={onRemoveToken}
              >
                {t("removeToken")}
              </Button>
            </div>
          ) : null}
        </Card>
      </details>
    </>
  );
}

/** One label/value pair in the diagnostics snapshot. */
function SnapshotRow({ t, state, field, value }: { t: Translate; state: CardState; field: string; value: string }) {
  const unknown = state.unknownEffective.includes(field);
  const eff = state.effective;
  const applies = eff === undefined || (
    ["autoInjectEveryTurn"].includes(field) ? eff.enabled && ["pages", "recall"].includes(eff.autoInject) :
    field === "backgroundRecall" ? eff.enabled && eff.autoInject === "recall" :
    ["syncRecallDepth", "syncRecallMaxTokens", "backgroundPromptDepth", "backgroundPromptMaxTokens", "backgroundAssistantDepth", "backgroundAssistantMaxTokens"].includes(field) ? eff.enabled && eff.autoInject !== "none" :
    ["retainSessions", "compactionAware", "autoSeed", "codeFactEnabled"].includes(field) ? eff.enabled : true);
  const marker = (eff?.supersededRecallKeys ?? []).includes(field) ? ` · ${t("superseded")}` : "";
  return (
    <div style={snapshotRowStyle} data-effective-field={field}>
      <dt style={hintStyle}>{t(field)}</dt>
      <dd style={effectiveValueStyle}>{unknown ? t("unknownValue") : value + marker + (applies ? "" : ` · ${t("effectiveNotApplicable")}`)}</dd>
    </div>
  );
}

/** The Diagnostics view: reachability and the technical snapshot. No library list, no second status. */
function DiagnosticsView({
  t,
  state,
  daemon,
  disabled,
  onCheck,
}: {
  t: Translate;
  state: CardState;
  daemon: boolean;
  disabled: boolean;
  onCheck: () => void;
}) {
  const eff = state.effective;
  const toggle = (on: boolean) => t(on ? "switchOn" : "switchOff");
  return (
    <>
      <Card
        title={t("reachability")}
        action={
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={disabled || state.check.status === "checking"}
            onClick={onCheck}
          >
            {state.check.status === "checking" ? t("checking") : state.check.status === "idle" ? t("checkNow") : t("checkAgain")}
          </Button>
        }
      >
        <p style={{ ...hintStyle, margin: "2px 0 6px", overflowWrap: "anywhere" }} aria-live="polite">
          {state.check.status === "idle"
            ? t("checkIdle")
            : state.check.status === "checking"
              ? t("checking")
              : state.check.status === "ok"
                ? t("checkOk")
                : `${t("checkFailed")} — ${state.check.error ?? ""}`}
          {state.check.at === undefined ? "" : ` · ${t("checkedAt", { value: stamp(new Date(state.check.at).toISOString()) })}`}
        </p>
      </Card>
      <details style={advancedStyle}>
        <summary style={advancedSummaryStyle}>{t("technicalDetails")}</summary>
        <Card>
          <p style={{ ...hintStyle, margin: "2px 0 6px" }}>{t("technicalHint")}</p>
          {eff === undefined ? (
            <p style={hintStyle}>{t("unknownValue")}</p>
          ) : (
            <dl style={snapshotListStyle}>
              <SnapshotRow t={t} state={state} field="serverMode" value={t(`serverMode.${eff.serverMode}`)} />
              {!daemon ? <SnapshotRow t={t} state={state} field="apiUrl" value={eff.apiUrl || t("emptyValue")} /> : null}
              {daemon ? <SnapshotRow t={t} state={state} field="apiPort" value={String(eff.apiPort)} /> : null}
              <SnapshotRow t={t} state={state} field="bankId" value={eff.bankId || t("bankPerRepo")} />
              <SnapshotRow t={t} state={state} field="bankIdTemplate" value={eff.bankIdTemplate || t("emptyValue")} />
              <SnapshotRow t={t} state={state} field="enabled" value={toggle(eff.enabled)} />
              <SnapshotRow t={t} state={state} field="autoInject" value={t(`autoInject.${eff.autoInject}`)} />
              <SnapshotRow t={t} state={state} field="autoInjectEveryTurn" value={toggle(eff.autoInjectEveryTurn)} />
              <SnapshotRow
                t={t}
                state={state}
                field="syncRecallDepth"
                value={eff.syncRecallDepth ? t(`channelDepth.${eff.syncRecallDepth}`) : t("unknownValue")}
              />
              <SnapshotRow t={t} state={state} field="syncRecallMaxTokens" value={String(eff.syncRecallMaxTokens)} />
              <SnapshotRow
                t={t}
                state={state}
                field="backgroundPromptDepth"
                value={eff.backgroundPromptDepth ? t(`channelDepth.${eff.backgroundPromptDepth}`) : t("unknownValue")}
              />
              <SnapshotRow t={t} state={state} field="backgroundPromptMaxTokens" value={String(eff.backgroundPromptMaxTokens)} />
              <SnapshotRow
                t={t}
                state={state}
                field="backgroundAssistantDepth"
                value={eff.backgroundAssistantDepth ? t(`channelDepth.${eff.backgroundAssistantDepth}`) : t("unknownValue")}
              />
              <SnapshotRow t={t} state={state} field="backgroundAssistantMaxTokens" value={String(eff.backgroundAssistantMaxTokens)} />
              <SnapshotRow t={t} state={state} field="backgroundRecall" value={toggle(eff.backgroundRecall)} />
              <SnapshotRow t={t} state={state} field="autoRecallTypes" value={t(`recallTypes.${eff.autoRecallTypes}`)} />
              <SnapshotRow t={t} state={state} field="autoRecallBudget" value={t(`recallBudget.${eff.autoRecallBudget}`)} />
              <SnapshotRow t={t} state={state} field="autoRecallMaxTokens" value={String(eff.autoRecallMaxTokens)} />
              <SnapshotRow t={t} state={state} field="injectTimeoutMs" value={`${eff.injectTimeoutMs} ms`} />
              <SnapshotRow t={t} state={state} field="recallToolBudget" value={t(`recallBudget.${eff.recallToolBudget}`)} />
              <SnapshotRow t={t} state={state} field="recallToolMaxTokens" value={String(eff.recallToolMaxTokens)} />
              <SnapshotRow t={t} state={state} field="retainSessions" value={toggle(eff.retainSessions)} />
              <SnapshotRow t={t} state={state} field="compactionAware" value={toggle(eff.compactionAware)} />
              <SnapshotRow t={t} state={state} field="rehydrateMode" value={t(`rehydrateMode.${eff.rehydrateMode}`)} />
              <SnapshotRow t={t} state={state} field="autoSeed" value={toggle(eff.autoSeed)} />
              <SnapshotRow t={t} state={state} field="codeFactEnabled" value={toggle(eff.codeFactEnabled)} />
              <SnapshotRow t={t} state={state} field="optInOnly" value={toggle(eff.optInOnly)} />
              <SnapshotRow t={t} state={state} field="logLevel" value={t(`logLevel.${eff.logLevel}`)} />
            </dl>
          )}
        </Card>
      </details>
    </>
  );
}

/** The save/blocked/adoption lines, next to the form's own footer. */
function SaveFeedback({ t, state }: { t: Translate; state: CardState }) {
  const blocked =
    state.saveBlocked === "pending"
      ? t("saveBlockedPending")
      : state.saveBlocked === "invalid"
        ? t("saveBlockedInvalid")
        : state.saveBlocked === "readonly"
          ? t("readOnly")
          : state.saveBlocked === "endpoint"
            ? t("saveBlockedEndpoint")
            : undefined;
  return (
    <div data-save-feedback="true" aria-live="polite">
      {blocked === undefined ? null : (
        <p style={{ ...hintStyle, color: "var(--dsw-alias-state-warn-primary)", margin: "8px 0 0" }} data-save-blocked={state.saveBlocked}>
          {blocked}
        </p>
      )}
      {state.saveNote === "no-change" ? (
        <p style={hintStyle} data-save-note="no-change">
          {t("noChanges")}
        </p>
      ) : null}
      {state.saveNote === "saved" ? (
        <p style={{ ...hintStyle, color: "var(--dsw-alias-state-success-primary)" }} data-save-note="saved">
          {t("savedNote")}
        </p>
      ) : null}
      {state.adoptedNow ? (
        <p style={{ ...hintStyle, margin: "4px 0 0" }} data-adopted-note="true">
          {t("adoptedNote")}
        </p>
      ) : null}
    </div>
  );
}

export function HindsightSection(props: SectionProps) {
  const { t } = props;
  const state = props.useHindsightCard((snapshot) => snapshot);
  const [view, setView] = useState<View>("overview");
  // The unsaved-draft guard deliberately lives in the plugin entrypoint (`index.tsx`), not here:
  // the host's Settings dialog unmounts this section on every close path, so an effect here would
  // drop the guard exactly while the controller still holds the draft. See `watchDirty`.
  const disabled = !state.writable || state.saving;
  const daemon = state.serverModeInForce === "daemon";
  const allOff = recallAllOffOf(state);
  return (
    <SettingsForm
      labels={{
        unavailable: t("unavailable"),
        readOnly: t("readOnly"),
        saveFailed: t("saveFailed"),
        save: t("save"),
        saving: t("saving"),
      }}
      state={state}
      onSave={props.save}
      onDiscard={props.discard}
    >
      {/* One column, 720px. The slot's own width is ~564px, and DESIGN promises the same page at
          375px; these rules size by CONTAINER (with a width fallback), not by window. */}
      <style>
        {"[data-hindsight-page]{max-width:720px;width:100%;min-width:0}" +
          "[data-hindsight-nav]{display:flex;flex-wrap:wrap;gap:4px;margin:0 0 12px;padding:0 0 6px}" +
          "@media (max-width:640px){[data-hindsight-page] [data-switch-row],[data-hindsight-page] [data-select-row]{flex-direction:column;align-items:stretch;gap:8px}[data-hindsight-page] [data-switch-row] button,[data-hindsight-page] [data-status-action] button{min-height:44px}}"}
      </style>
      <div style={pageStyle} data-hindsight-page="true">
        <h2 style={titleStyle}>{t("title")}</h2>
        <p style={introStyle}>{t("description")}</p>

        {state.draftRestored ? (
          <p style={noticeStyle} data-draft-banner="restored">
            {t("draftRestored")}
          </p>
        ) : null}

        <ViewNav t={t} view={view} onSelect={setView} />

        {state.pending === undefined ? null : (
          <ConfirmTarget t={t} pending={state.pending} onConfirm={props.confirmPending} onCancel={props.cancelPending} />
        )}

        {view === "overview" ? (
          <>
            <MemoryOverview
              t={t}
              state={state}
              allOff={allOff}
              daemon={daemon}
              disabled={disabled}
              onRunSetup={() => props.runSetup()}
              onCheck={props.checkEndpoint}
              onRetry={props.retryEffective}
              onToggleEnabled={(next) => props.stage("enabled", next)}
            />
            <LibrariesCard
              t={t}
              state={state.libraries}
              onRefresh={props.refreshLibraries}
              onAskRemove={props.askRemove}
              onCancelRemove={props.cancelRemove}
              onConfirmRemove={props.confirmRemove}
            />
            <OverviewSummary t={t} state={state} daemon={daemon} />
          </>
        ) : view === "memory" ? (
          <MemoryView
            t={t}
            state={state}
            allOff={allOff}
            disabled={disabled}
            onStage={props.stage}
            onResetStaged={props.resetStagedField}
            onEdit={props.edit}
            onResetField={props.resetField}
          />
        ) : view === "connection" ? (
          <ConnectionView
            t={t}
            state={state}
            daemon={state.serverMode === "daemon"}
            disabled={disabled}
            onStage={props.stage}
            onResetStaged={props.resetStagedField}
            onEdit={props.edit}
            onResetField={props.resetField}
            onRequestStage={props.requestStage}
            onRemoveToken={props.removeToken}
          />
        ) : (
          <DiagnosticsView t={t} state={state} daemon={daemon} disabled={disabled} onCheck={props.checkEndpoint} />
        )}

        <SaveFeedback t={t} state={state} />
      </div>
    </SettingsForm>
  );
}

/** Enum members, spelled here rather than imported from the host half: a client bundle must not
 *  pull the host's Schemastery schema, and the values are a wire contract either way. */
const SERVER_MODE_OPTIONS = ["daemon", "self-hosted", "cloud"] as const;
const AUTO_INJECT_OPTIONS = ["reflect", "pages", "recall", "none"] as const;
const REHYDRATE_OPTIONS = ["off", "handle", "auto"] as const;
const LOG_LEVEL_OPTIONS = ["debug", "info", "warn", "error"] as const;
