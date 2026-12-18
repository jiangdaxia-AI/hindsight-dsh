import { AUTORECALL_DEPTHS, AUTORECALL_TRIGGERS, AUTORECALL_SWITCHES, AUTORECALL_NUMBERS } from "../autorecall-fields";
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
 * FIVE VIEWS, ONE FORM. Overview, Recall, Retain, Tools and Connection are a local `useState` over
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
 * Every view uses native host tokens; only Recall widens the settings dialog. Each keeps
 * the host form, draft, scroll and modal behavior.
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
  SECRET_FIELD,
  ATTENTION_SECRET_FIELD,
  appliedChoice,
  llmChoiceKey,
} from "../fields";
import type { LibraryRow } from "../library-contract";
import { HINDSIGHT_TOOL_CATALOGUE, normalizeDisabledTools } from "../tool-settings";
import type { CardState, LibrariesState } from "./controller";
import { TOOL_DEFAULT_FIELDS } from "../../vendor/coding-agents/src/core/tool-defaults";
import { LiveContextBuffer } from "./LiveContextBuffer";
import { ManualToolRunner, savedRunDefaults } from "./newManualToolRunner";
import { parameterReference } from "./tool-localization";
const POLICY_HEADING_ID = "hindsight-policy-heading";
import { demoLimit } from "./demo-model";
import { AUTORECALL_CSS, HINDSIGHT_CHROME_CSS } from "./autorecall-styles";

/** The five in-slot views. Not a router, not a nested scroll area. */
export type View = "overview" | "recall" | "retain" | "tools" | "connection";
const VIEWS: readonly View[] = ["overview", "recall", "retain", "tools", "connection"];

/** The free-text and numeric settings fields this page renders through the library's field control. */
type ValueFieldName =
  | "contextualAttentionEndpoint" | "contextualAttentionModel" | "contextualAttentionMaxEntries"
  | "contextualAttentionFocusEntries" | "contextualAttentionSelectedEntries" | "contextualAttentionTimeoutMs"
  | (typeof AUTORECALL_NUMBERS)[number]
  | "apiUrl"
  | "apiPort"
  | "uvDir"
  | "bankId"
  | "bankIdTemplate"
  | "injectTimeoutMs"
  | "recallToolMaxTokens";

/** The page's copy reader, which substitutes `{name}` placeholders. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The props the slot renderer hands this section: injected actions, the store hook, and `t`. */
export interface SectionProps {
  t: Translate;
  useCurrentHindsightSessionId?: () => string | null | undefined;
  useHindsightCard: <S>(selector: (state: CardState) => S) => S;
  edit: (field: string, text: string) => void;
  resetField: (field: string) => void;
  /** Put a switch/select back on its factory default (there is no hosted reset for those). */
  resetStagedField: (field: string) => void;
  /** Delete the stored token; a blank secret field never does that on its own. */
  removeToken: () => void;
  removeAttentionKey?: () => void;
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
  borderRadius: "calc(var(--hd-radius) * 2)",
  maxWidth: "100%",
  minWidth: 0,
  padding: "2px 16px 6px",
  margin: "0 0 12px",
};
const cardTitleStyle: CSSProperties = {
  color: "var(--hd-strong)",
  fontSize: 16,
  fontWeight: 500,
  lineHeight: "24px",
  margin: 0,
  padding: "12px 0 2px",
};
/** The card's first line: its title on the left, one trailing action on the right. */
const cardHeadStyle: CSSProperties = { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "6px 12px", justifyContent: "space-between", minWidth: 0 };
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
    <section style={cardStyle} data-hindsight-card="true">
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
  if (name === "disabledTools" && Array.isArray(value)) return value.length === 0 ? t("toolsAllEnabled") : value.join(", ");
  if (typeof value === "boolean") return value ? t("switchOn") : t("switchOff");
  if (Object.hasOwn(AUTORECALL_TRIGGERS, name) && AUTORECALL_DEPTHS.some(level => level === value)) return t(`policy.level.${value}`);
  if (["serverMode", "autoInject", "rehydrateMode", "logLevel"].includes(name)) return t(`${name}.${value}`);
  if (name === "recallToolBudget") return t(`recallBudget.${value}`);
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
    <details style={{ ...noteRowStyle, display: "block" }} open={origin === "unknown" || origin === "page-default" || (draft !== undefined && draft !== "" && draft !== inForceText)} id={`hindsight-${name}-note`} data-field-note={name} data-origin={origin}>
      <summary style={{ cursor: "pointer" }} aria-label={t("fieldDetails", { name: t(name) })}>
      <Tag tone={origin === "unknown" ? "quiet" : origin === "page" || origin === "page-default" ? "info" : "neutral"}>
        {t(`chip.${origin}`)}
      </Tag>
      </summary>
      <p style={hintStyle} data-field-note-line={name}>
        {helper}
      </p>
      {draft === undefined || draft === "" || draft === inForceText ? null : (
        <p style={hintStyle} data-draft-note={name}>
          {`${t("afterSave")} ${draft} — ${t("thisPage")}`}
        </p>
      )}
    </details>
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
 * the second question the page exists to answer. Connection keeps the reachability probe.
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

/** Derive all-off only from all eight known effective trigger depths; otherwise unknown. */
function recallAllOffOf(state: CardState): boolean | undefined {
  const eff = state.effective;
  if (eff === undefined) return undefined;
  const keys = Object.keys(AUTORECALL_TRIGGERS) as (keyof typeof AUTORECALL_TRIGGERS)[];
  if (keys.some(key => state.unknownEffective.includes(key) || !AUTORECALL_DEPTHS.includes(eff[key]))) return undefined;
  return keys.every(key => eff[key] === "off");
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
  const showAllOff = allOff === true && state.enabledInForce && state.effective?.contextualEnabled === true && !state.unknownEffective.includes("contextualEnabled");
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
function OverviewSummary({ t, state, daemon, sessionId }: { t: Translate; state: CardState; daemon: boolean; sessionId?: string | null }) {
  const eff = state.effective;
  if (eff === undefined) return null;
  const rows: Array<{ field: string; label: string; value: string }> = [
    { field: "serverMode", label: t("serverMode"), value: t(`serverMode.${eff.serverMode}`) },
    ...(!daemon ? [{ field: "apiUrl", label: t("apiUrl"), value: eff.apiUrl || t("emptyValue") }] : []),
    { field: "bankId", label: t("bank"), value: eff.bankId || t("bankPerRepo") },
    { field: "contextualEnabled", label: t("contextualEnabled"), value: state.unknownEffective.includes("contextualEnabled") || typeof eff.contextualEnabled !== "boolean" ? t("unknownValue") : t(eff.contextualEnabled ? "switchOn" : "switchOff") },
    { field: "autoInject", label: t("summaryCompatibility"), value: state.unknownEffective.includes("autoInject") ? t("unknownValue") : t(`autoInject.${eff.autoInject}`) },
    { field: "currentSession", label: t("live.session"), value: sessionId || t("live.noSession") },
    { field: "retainSessions", label: t("retainSessions"), value: state.unknownEffective.includes("retainSessions") || typeof eff.retainSessions !== "boolean" ? t("unknownValue") : t(eff.retainSessions ? "switchOn" : "switchOff") },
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
  const contextual = field.startsWith("contextual");
  const attention = field.startsWith("contextualAttention");
  const attentionError = state.attentionErrors?.[field as keyof NonNullable<CardState["attentionErrors"]>];
  const invalid = value.invalid || (attention ? !!attentionError : state.invalidFields.includes(field) && (!contextual || contextualOutOfRange(field, value.text)));
  const draftText = formatFieldValue(t, field, value.text);
  const invalidKey = field === "apiPort" ? "invalid.apiPort" : field === "injectTimeoutMs" ? "invalid.injectTimeoutMs"
    : field.startsWith("contextual") ? `${field}Hint` : "invalid.tokens";
  const errorLabel = attention ? t(attentionError === "focusExceedsSelected" || attentionError === "selectedExceedsHistory"
    ? `attention.error.${attentionError}` : `attention.invalid.${field}`) : t(contextual ? invalidKey : "invalidNumber");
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
        invalidLabel={errorLabel}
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
      {contextual && !value.overridden && <Button className="hd-reset-budget" type="button" size="sm" variant="ghost" onClick={onReset} disabled={disabled}
        aria-label={`${t(field)}: ${t("resetToDefault")} (${factoryText})`}>{t("resetShort")}</Button>}
      {invalid && (!contextual || attention) ? (
        <p style={{ ...hintStyle, color: "var(--dsw-alias-state-error-primary)", margin: "0 0 6px" }} role="alert">
          {attention ? errorLabel : t(invalidKey)}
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

const AUTORECALL_GROUPS = [
  { key: "policy.conditions", fields: ["contextualTriggerFirstNonempty", "contextualTriggerWindowRenewal", "contextualTriggerNewEntries"] },
  { key: "policy.content", fields: ["contextualTriggerNewUser", "contextualTriggerNewAssistant", "contextualTriggerToolTitle"] },
  { key: "policy.boundaries", fields: ["contextualTriggerStepEnd", "contextualTriggerTurnEnd"] },
] as const satisfies readonly { key: string; fields: readonly (keyof typeof AUTORECALL_TRIGGERS)[] }[];
const SOURCE_FIELDS = ["contextualUserText", "contextualAssistantText", "contextualToolTitle"] as const;
const CORE_NUMBERS: readonly string[] = ["contextualWindow", "contextualQueryChars", "contextualRenewalPercent", "contextualNewEntries"];
const CORE_SWITCHES: readonly string[] = ["contextualEnabled", ...SOURCE_FIELDS];

// The controller remains the save gate. Recheck a previously reported field against its current
// text so neither its error nor the preview stays stuck after a correction.
function contextualOutOfRange(field: string, text: string) {
  if (!text.trim()) return false;
  if (field === "contextualQueryChars") return demoLimit(text, undefined, 18, 100000) === undefined;
  if (field === "contextualWindow" || field === "contextualNewEntries") return demoLimit(text, undefined, 1, 1000) === undefined;
  const value = Number(text);
  return !Number.isFinite(value) || (field === "contextualRenewalPercent" ? value < 1 || value > 100 : value < 0 || value > 1);
}

/** Independent source admission and natural-event trigger controls share the existing host draft. */
function AutorecallView({ t, state, sessionId, active, disabled, onStage, onResetStaged, onEdit, onResetField, onRemoveAttentionKey }: {
  t: Translate; state: CardState; sessionId?: string | null; active?: boolean; disabled: boolean;
  onStage: (field: string, value: unknown) => void; onResetStaged: (field: string) => void;
  onEdit: (field: string, text: string) => void; onResetField: (field: string) => void; onRemoveAttentionKey?: () => void;
}) {
  const allowed = { user_text: state.contextualUserText, assistant_text: state.contextualAssistantText, tool_title: state.contextualToolTitle };
  const sourceCount = Object.values(allowed).filter(Boolean).length;
  const limit = (field: "contextualWindow" | "contextualQueryChars", min: number, max: number) => {
    const value = state[field];
    const effective = (state.effective as unknown as Record<string, unknown> | undefined)?.[field];
    return value?.invalid ? undefined
      : demoLimit(value?.text ?? "", effective ?? state.factoryDefaults[field], min, max);
  };
  const n = limit("contextualWindow", 1, 1000);
  const cap = limit("contextualQueryChars", 18, 100000);
  const switchRow = (field: (typeof AUTORECALL_SWITCHES)[number], hint: string) =>
    <SwitchRow key={field} t={t} state={state} field={field} label={t(field)} hint={t(hint)} checked={state[field]} disabled={disabled}
      onChange={value => onStage(field, value)} onReset={() => onResetStaged(field)} />;
  const numberRow = (field: (typeof AUTORECALL_NUMBERS)[number], alsoDisabled = false) => {
    const value = state[field];
    return value && valueFieldOf({ t, state, field, value, numeric: true, disabled: disabled || alsoDisabled, onEdit, onReset: onResetField });
  };
  const extraSwitches = AUTORECALL_SWITCHES.filter(field => !CORE_SWITCHES.includes(field));
  const extraNumbers = AUTORECALL_NUMBERS.filter(field => !CORE_NUMBERS.includes(field));
  const enabledCount = Object.keys(AUTORECALL_TRIGGERS).filter(key => state[key as keyof typeof AUTORECALL_TRIGGERS] !== "off").length;
  return <div className="hd-layout">
    <section className="hd-policy" aria-labelledby={POLICY_HEADING_ID}>
      <div className="hd-pane-bar"><span>{t("policy.heading")}</span>

      </div>
      <h3 id={POLICY_HEADING_ID} tabIndex={-1}>{t("policy.heading")}</h3>
      <p className="hd-note hd-intro">{t("policy.intro")}</p>
      <div className="hd-master" data-master-on={state.contextualEnabled}>
        {switchRow("contextualEnabled", "contextualEnabledHint")}
      </div>
      <section className="hd-group" aria-labelledby="hindsight-sources-heading">
        <h4 id="hindsight-sources-heading">{t("policy.sources")}</h4>
        <div className="hd-source-settings">{SOURCE_FIELDS.map(field => switchRow(field, "policy.sourceHint"))}</div>
        {!sourceCount && <p className="hd-warning" role="status">{t("policy.noSources")}</p>}
      </section>
      <section className="hd-group" aria-labelledby="hindsight-limits-heading">
        <h4 id="hindsight-limits-heading">{t("policy.limits")}</h4>
        {numberRow("contextualWindow")}
        {numberRow("contextualQueryChars")}
      </section>
      <section className="hd-group" aria-labelledby="hindsight-attention-heading">
        <h4 id="hindsight-attention-heading">{t("attention.heading")}</h4>
        <SwitchRow t={t} state={state} field="contextualAttentionEnabled" label={t("contextualAttentionEnabled")}
          hint={t("contextualAttentionEnabledHint")} checked={state.contextualAttentionEnabled === true} disabled={disabled || !state.contextualEnabled}
          onChange={value => onStage("contextualAttentionEnabled", value)} onReset={() => onResetStaged("contextualAttentionEnabled")} />
        <p className="hd-note" role="status" data-attention-status={!state.contextualEnabled ? "autorecall-off" : state.contextualAttentionEnabled ? "semantic" : "last-n"}>
          {t(!state.contextualEnabled ? "attention.autorecallOff" : state.contextualAttentionEnabled ? "attention.semanticStatus" : "attention.fallbackStatus")}
        </p>
        {([
          { key: "attention.selection", fields: ["contextualAttentionFocusEntries", "contextualAttentionSelectedEntries", "contextualAttentionMaxEntries"] },
          { key: "attention.connection", fields: ["contextualAttentionEndpoint", "contextualAttentionModel", "contextualAttentionTimeoutMs"] },
        ] as const).map(({ key, fields }) => <section key={key} className="hd-trigger-group" aria-label={t(key)}>
          <h5>{t(key)}</h5>
          {fields.map(field => {
            const value = state[field];
            return value && valueFieldOf({ t, state, field, value, numeric: field !== "contextualAttentionEndpoint" && field !== "contextualAttentionModel",
              disabled: disabled || !state.contextualEnabled || !state.contextualAttentionEnabled, onEdit, onReset: onResetField });
          })}
          {key === "attention.connection" && state.contextualAttentionApiKey && <div data-attention-secret="true">
            <SettingsSecretField id="hindsight-attention-api-key" label={t("contextualAttentionApiKey")} hint={t("contextualAttentionApiKeyHint")}
              disabled={disabled || !state.contextualEnabled || !state.contextualAttentionEnabled}
              text={state.contextualAttentionApiKey.text} configured={state.contextualAttentionApiKeyConfigured === true}
              stateLabel={t(!state.contextualAttentionApiKeyKnown ? "apiTokenUnknown" : state.contextualAttentionApiKeyConfigured ? "apiTokenSet" : "apiTokenUnset")}
              onEdit={text => onEdit(ATTENTION_SECRET_FIELD, text)} />
            {state.attentionErrors?.contextualAttentionApiKey && <p className="hd-warning" role="alert">{t("attention.invalid.contextualAttentionApiKey")}</p>}
            {state.contextualAttentionApiKeyRemovable && <Button variant="outline" size="sm" type="button"
              disabled={disabled || state.attentionSecretRemovalPending} onClick={onRemoveAttentionKey}>{t("attention.removeKey")}</Button>}
          </div>}
        </section>)}
      </section>
      <section className="hd-group" aria-labelledby="hindsight-triggers-heading">
        <h4 id="hindsight-triggers-heading">{t("policy.triggers")}</h4>
        <p className="hd-note" id="hindsight-budget-legend">{t("policy.budgets")}</p>
        {AUTORECALL_GROUPS.map(({ key, fields }) => <section key={key} className="hd-trigger-group">
          <h5>{t(key)}</h5>
          {fields.map(field => {
            const label = t(field);
            const id = `hindsight-${field}`;
            const value = state[field];
            const effective = (state.effective as unknown as Record<string, unknown> | undefined)?.[field];
            const threshold = field === "contextualTriggerWindowRenewal" ? "contextualRenewalPercent" : field === "contextualTriggerNewEntries" ? "contextualNewEntries" : undefined;
            return <div className="hd-trigger" key={field}>
              <div>
                <div className="hd-trigger-label" id={`${id}-label`}>{label}</div>
                <p className="hd-note" id={`${id}-hint`}>{t(`${field}Hint`)}</p>
              </div>
              <div className="hd-segments" role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint ${id}-note hindsight-budget-legend`}>
                {AUTORECALL_DEPTHS.map(level => <label className="hd-segment" key={level}>
                  <input type="radio" name={`${id}-label`} value={level} checked={value === level} disabled={disabled} onChange={() => onStage(field, level)} />
                  <span>{t(`policy.level.${level}`)}</span>
                </label>)}
              </div>
              <div className="hd-trigger-meta">
                <FieldNote t={t} state={state} name={field} origin={fieldOriginOf(state, field)} draft={value !== effective && typeof effective === "string" ? formatFieldValue(t, field, value) : undefined} />
                <Button className="hd-reset-budget" variant="ghost" size="sm" type="button" disabled={disabled}
                  aria-label={`${t("resetToFactory")}: ${label}`} onClick={() => onResetStaged(field)}>{t("resetShort")}</Button>
              </div>
              {threshold && <div className="hd-threshold" data-inactive={value === "off"}>{numberRow(threshold)}</div>}
            </div>;
          })}
        </section>)}
      </section>
      {(extraSwitches.length > 0 || extraNumbers.length > 0) && <section className="hd-group" aria-label={t("policy.extra")}>
        <h4>{t("policy.extra")}</h4>
        {extraSwitches.map(field => switchRow(field, `${field}Hint`))}
        {extraNumbers.map(field => <div key={field}>{numberRow(field, extraSwitches.some(flag => flag === `${field}Enabled` && !state[flag]))}</div>)}
      </section>}
      <p className="hd-policy-summary">{t("policy.summary", { master: t(state.contextualEnabled ? "switchOn" : "switchOff"), sources: sourceCount, triggers: enabledCount, n: n ?? "—", cap: cap ?? "—" })}</p>
    </section>
    <LiveContextBuffer t={t} sessionId={sessionId} active={active} />
  </div>;
}

type BehaviorProps = {
  t: Translate; state: CardState; sessionId?: string | null; active?: boolean; disabled: boolean;
  onStage: (field: string, value: unknown) => void;
  onResetStaged: (field: string) => void;
  onEdit: (field: string, text: string) => void;
  onResetField: (field: string) => void;
  onRemoveAttentionKey?: () => void;
};
function RecallView(props: BehaviorProps & { allOff: boolean | undefined }) {
  const { t, state, disabled, onStage, onResetStaged, onEdit, onResetField, allOff } = props;
  const autoInject = effectiveAutoInject(state);
  const valueField = (field: ValueFieldName, value: FieldState, numeric = false) =>
    valueFieldOf({ t, state, field, value, numeric, disabled, onEdit, onReset: onResetField });
  return <>
    {allOff === true && state.enabledInForce && state.effective?.contextualEnabled === true && !state.unknownEffective.includes("contextualEnabled") ? <p style={allOffStyle} data-all-off="true">{t("allChannelsOff")}</p> : null}
    <AutorecallView {...props} />
    <details style={advancedStyle} data-compatibility="true">
      <summary style={advancedSummaryStyle}>{t("compatibilitySettings")}</summary>
      {autoInject === "none" ? <p style={allOffStyle} data-compatibility-off="true">{t("automaticOff")}</p> : null}
      <Card>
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
        {valueField("injectTimeoutMs", state.injectTimeoutMs, true)}
      </Card>
    </details>
    <Card title={t("historySettings")}>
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
    </Card>
  </>;
}
function RetainView({ t, state, disabled, onStage, onResetStaged }: BehaviorProps) {
  return <Card title={t("view.retain")}>
    <p style={hintStyle}>{t("retainIntro")}</p>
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
  </Card>;
}
/** Descriptor-driven preferences, never required content, identifiers or executable tool calls. */
export function ToolDefaultsEditor({ t, state, tool, disabled, onStage }: {
  t: Translate; state: CardState; tool: string; disabled: boolean;
  onStage: (field: string, value: unknown) => void;
}) {
  const fields = TOOL_DEFAULT_FIELDS[tool] ?? {};
  const defaults = state.toolDefaults ?? {};
  const selected = defaults[tool] ?? {};
  const current = state.effective?.toolDefaults?.[tool] ?? {};
  const currentKnown = state.effectiveRead === "ready" && state.effective?.toolDefaults !== undefined &&
    !state.effective?.missing?.includes("toolDefaults");
  const set = (name: string, value: unknown) => {
    const next = { ...selected };
    if (value === undefined) delete next[name]; else next[name] = value;
    // These are alternative explicit argument groups, never simultaneous defaults.
    if (name === "kind" && value !== undefined) delete next.types;
    if (name === "types" && value !== undefined) delete next.kind;
    const all = { ...defaults };
    if (Object.keys(next).length) all[tool] = next; else delete all[tool];
    onStage("toolDefaults", all);
  };
  const optionText = (value: string) => t(`toolDefaultValue.${value}`);
  const display = (value: unknown) => value === undefined ? t("toolDefaultsUpstream")
    : Array.isArray(value) ? (value.length ? value.map(item => optionText(String(item))).join(", ") : t("toolDefaultsNone"))
    : typeof value === "boolean" ? t(value ? "switchOn" : "switchOff")
    : typeof value === "string" && Object.values(fields).some(field => field.values?.includes(value)) ? optionText(value) : String(value);
  const hasFilter = Object.hasOwn(fields, "kind") && Object.hasOwn(fields, "types");
  const mode = Object.hasOwn(selected, "types") ? "types" : Object.hasOwn(selected, "kind") ? "kind" : "inherit";
  return <div data-tool-defaults={tool}>
    <p style={hintStyle}>{t("toolDefaultsHint")}</p>
    {hasFilter ? <div style={controlRowStyle}>
      <label style={labelStyle} htmlFor={`${tool}-filter`}>{t("toolDefaultsFilter")}</label>
      <select id={`${tool}-filter`} style={selectStyleOf(disabled)} disabled={disabled} value={mode}
        aria-describedby={`${tool}-filter-hint ${tool}-filter-note`}
        onChange={event => {
          const next = { ...selected }; delete next.kind; delete next.types;
          if (event.target.value === "kind") next.kind = "all";
          if (event.target.value === "types") next.types = ["world"];
          const all = { ...defaults };
          if (Object.keys(next).length) all[tool] = next; else delete all[tool];
          onStage("toolDefaults", all);
        }}>
        <option value="inherit">{t("toolDefaultsInherit")}</option>
        <option value="kind">{t("toolDefaultsKind")}</option>
        <option value="types">{t("toolDefaultsTypes")}</option>
      </select>
      <p id={`${tool}-filter-hint`} style={hintStyle}>{t("toolDefaultsFilterHint")}</p>
      <p id={`${tool}-filter-note`} style={hintStyle}>{t("toolDefaultsCurrent")}: {currentKnown ? display(current.types ?? current.kind) : t("unknownValue")}</p>
    </div> : null}
    {Object.entries(fields).filter(([name]) => !(tool === "hindsight_recall_facts" && (name === "budget" || name === "max_tokens")))
      .filter(([name]) => !hasFilter || (name !== "kind" && name !== "types") || name === mode)
      .map(([name, field]) => {
        const id = `${tool}-default-${name}`;
        const value = selected[name];
        const label = t(`toolDefault.${name}`);
        const number = typeof value === "number" ? value : Number(value);
        const invalid = value !== undefined && (field.type === "integer"
          ? typeof value !== "number" || !Number.isSafeInteger(number) || (field.min !== undefined && number < field.min) || (field.max !== undefined && number > field.max)
          : field.type === "enum-array" && (!Array.isArray(value) || value.length < (field.min ?? 0) || value.length > (field.max ?? Infinity)));
        const factory = field.default;
        const hasHint = field.type === "integer" || field.type === "enum-array";
        const describedBy = `${hasHint ? `${id}-hint ` : ""}${id}-note`;
        const changed = JSON.stringify(value) !== JSON.stringify(current[name]);
        return <div key={name} data-tool-default-field={name} style={controlRowStyle}>
          <label style={labelStyle} htmlFor={id}>{label} <code style={hintStyle}>{name}</code></label>
          {field.type === "integer" ? <>
            <input id={id} type="number" step={1} min={field.min} max={field.max} value={value === undefined ? "" : String(value)}
              disabled={disabled} style={{ ...selectStyleOf(disabled), backgroundImage: "none", cursor: "text" }}
              aria-invalid={invalid || undefined} aria-describedby={`${id}-hint ${id}-note${invalid ? ` ${id}-error` : ""}`}
              placeholder={t("toolDefaultsInherit")}
              onChange={event => {
                const text = event.target.value;
                // Invalid text remains in the shared draft and blocks Save, not a stale last-valid value.
                set(name, event.target.validity?.badInput ? "invalid" : text === "" ? undefined : /^-?\d+$/.test(text) ? Number(text) : text);
              }} />
            <p id={`${id}-hint`} style={hintStyle}>{t("toolDefaultsRange", { min: field.min ?? "—", max: field.max ?? "—" })}{name.includes("token") ? ` · ${t("toolDefaultsTokens")}` : ""}{name === "timeout_ms" ? ` · ${t("toolDefaultsMilliseconds")}` : ""}</p>
            {invalid ? <p id={`${id}-error`} role="alert" style={{ ...hintStyle, color: "var(--dsw-alias-state-error-primary)" }}>{t("toolDefaultsInvalid")}</p> : null}
          </> : field.type === "enum-array" ? <fieldset id={id} disabled={disabled} style={{ border: 0, margin: 0, padding: 0 }} aria-describedby={describedBy}>
            <legend style={srOnlyStyle}>{label}</legend>
            {(field.values ?? []).map(option => <label key={option} style={{ ...labelStyle, display: "flex", alignItems: "center", gap: 6, minHeight: 24, fontWeight: 400 }}>
              <input type="checkbox" aria-describedby={describedBy} checked={Array.isArray(value) && value.includes(option)} onChange={event => {
                const previous = Array.isArray(value) ? value : [];
                set(name, event.target.checked ? [...previous, option] : previous.filter(item => item !== option));
              }} /> {optionText(option)}
            </label>)}
          </fieldset> : <select id={id} style={selectStyleOf(disabled)} disabled={disabled}
            value={value === undefined ? "" : String(value)} aria-describedby={describedBy}
            onChange={event => set(name, event.target.value === "" ? undefined : field.type === "boolean" ? event.target.value === "true" : event.target.value)}>
            <option value="">{t("toolDefaultsInherit")}</option>
            {(field.type === "boolean" ? ["true", "false"] : field.values ?? []).map(option =>
              <option key={option} value={option}>{field.type === "boolean" ? t(option === "true" ? "switchOn" : "switchOff") : optionText(option)}</option>)}
          </select>}
          {field.type === "enum-array" ? <p id={`${id}-hint`} style={hintStyle}>{t("toolDefaultsFilterHint")}</p> : null}
          {invalid && field.type === "enum-array" ? <p role="alert" style={{ ...hintStyle, color: "var(--dsw-alias-state-error-primary)" }}>{t("toolDefaultsSelectOne")}</p> : null}
          <p id={`${id}-note`} style={hintStyle} data-tool-default-origin={!currentKnown ? "unknown" : Object.hasOwn(current, name) ? "configured" : factory === undefined ? "upstream" : "factory"}>
            {t("toolDefaultsCurrent")}: {currentKnown ? display(Object.hasOwn(current, name) ? current[name] : factory) : t("unknownValue")} — {t(!currentKnown ? "chip.unknown" : Object.hasOwn(current, name) ? "toolDefaultsConfigured" : factory === undefined ? "toolDefaultsUpstream" : "toolDefaultsFactory")}
            {changed ? ` · ${t("afterSave")} ${value === undefined ? t("toolDefaultsInherit") : display(value)}` : ""}
          </p>
          <div><Button type="button" size="sm" variant="ghost" disabled={disabled || value === undefined}
            aria-label={`${t("toolDefaultsReset")}: ${label}`} onClick={() => set(name, undefined)}>{t("toolDefaultsReset")}</Button></div>
        </div>;
      })}
  </div>;
}

/** Group membership is presentation-only; aliases remain independent tools in catalogue order. */
const TOOL_GROUPS = [
  { id: "search", includes: (id: string) => !["hindsight_capture_initiative", "hindsight_ingest_document", "hindsight_sync_status", "hindsight_diagnose"].includes(id) },
  { id: "write", includes: (id: string) => ["hindsight_capture_initiative", "hindsight_ingest_document"].includes(id) },
  { id: "diagnostics", includes: (id: string) => ["hindsight_sync_status", "hindsight_diagnose"].includes(id) },
] as const;

function ToolsView({ t, state, disabled, onStage, onResetStaged, onEdit, onResetField, sessionId }: BehaviorProps & { sessionId?: string | null }) {
  const valueField = (field: ValueFieldName, value: FieldState, numeric = false) =>
    valueFieldOf({ t, state, field, value, numeric, disabled, onEdit, onReset: onResetField });
  const disabledTools = normalizeDisabledTools(state.disabledTools);
  return <Card title={t("toolsCatalogue")}>
    <p style={hintStyle}>{t("toolsAvailabilityHint")}</p>
    <FieldNote t={t} state={state} name="disabledTools" origin={fieldOriginOf(state, "disabledTools")} draft={state.effective?.disabledTools !== undefined && JSON.stringify(disabledTools) !== JSON.stringify(normalizeDisabledTools(state.effective.disabledTools)) ? formatFieldValue(t, "disabledTools", state.disabledTools) : undefined} />
    <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onResetStaged("disabledTools")}>{t("toolsReset")}</Button>
    <div data-tools-catalogue="true">
      {TOOL_GROUPS.map(group => <div key={group.id} data-tools-group={group.id} role="group" aria-labelledby={`hindsight-tools-group-${group.id}`}>
        <h3 id={`hindsight-tools-group-${group.id}`} style={cardTitleStyle}>{t(`toolsGroup.${group.id}`)}</h3>
        {HINDSIGHT_TOOL_CATALOGUE.filter(tool => group.includes(tool.id)).map(tool => {
          const enabled = !disabledTools.includes(tool.id);
          return <section key={tool.id} data-tool-id={tool.id} aria-labelledby={`${tool.id}-title`} style={{ borderTop: "0.5px solid var(--dsw-alias-border-l2)", padding: "12px 0", minWidth: 0 }}>
            <div style={{ ...cardHeadStyle, flexWrap: "nowrap", minHeight: 44 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h4 id={`${tool.id}-title`} style={{ ...labelStyle, margin: 0, overflowWrap: "anywhere" }}>{t(`toolName.${tool.id}`)}</h4>
                <code style={{ ...effectiveValueStyle, display: "block", color: "var(--dsw-alias-label-tertiary)" }}>{tool.id}</code>
              </div>
              <Switch label={`${t("toolsEnabled")}: ${t(`toolName.${tool.id}`)} (${tool.id})`} checked={enabled} disabled={disabled}
                describedBy={`${tool.id}-hint hindsight-disabledTools-note`} aria-describedby={`${tool.id}-hint hindsight-disabledTools-note`}
                onChange={next => onStage("disabledTools", normalizeDisabledTools(next ? disabledTools.filter(id => id !== tool.id) : [...disabledTools, tool.id]))} />
            </div>
            <p id={`${tool.id}-hint`} style={hintStyle}>{t(`tool.${tool.id}`)}</p>
            <ManualToolRunner t={t} tool={tool.id} sessionId={sessionId}
              available={!disabled && state.effectiveRead === "ready" && !normalizeDisabledTools(state.effective?.disabledTools).includes(tool.id)}
              defaults={savedRunDefaults(state.effective, tool.id)} />
            <details style={advancedStyle} data-tool-configure={tool.id}>
              <summary style={{ ...advancedSummaryStyle, minHeight: 44, boxSizing: "border-box" }}>{t("toolsConfigure")}</summary>
              <ToolDefaultsEditor t={t} state={state} tool={tool.id} disabled={disabled} onStage={onStage} />
              {tool.id === "hindsight_recall_facts" ? <>
                <p style={hintStyle}>{t("explicitRecallHint")}</p>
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
                  onReset={() => onResetStaged("recallToolBudget")}
                />
                {valueField("recallToolMaxTokens", state.recallToolMaxTokens, true)}
              </> : null}
              <details style={advancedStyle} data-tool-reference={tool.id}>
                <summary style={{ ...advancedSummaryStyle, minHeight: 24 }}>{t("toolsReference")}</summary>
                {Object.keys(tool.parameters).length === 0 && Object.keys(TOOL_DEFAULT_FIELDS[tool.id] ?? {}).length === 0 ? <p style={hintStyle}>{t("toolsNoParameters")}</p> : <dl style={snapshotListStyle}>
                  {Object.entries({ ...tool.parameters, ...Object.fromEntries(Object.keys(TOOL_DEFAULT_FIELDS[tool.id] ?? {}).map(name => [name, undefined])) }).map(([name]) => <div key={name} style={snapshotRowStyle}>
                    <dt style={effectiveValueStyle}>{name}</dt><dd style={{ ...hintStyle, margin: 0 }}>{parameterReference(t, tool.id, name, (tool.parameters as Record<string, string>)[name], TOOL_DEFAULT_FIELDS[tool.id]?.[name])}</dd>
                  </div>)}
                </dl>}
                <p style={hintStyle}>{t("toolsParameterHint")}</p>
              </details>
            </details>
          </section>;
        })}
      </div>)}
    </div>
  </Card>;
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
              {eff.serverMode === "daemon" ? `${t("serverMode.daemon")} · 127.0.0.1:${eff.apiPort}` : eff.apiUrl || "—"}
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
    ["autoInjectEveryTurn"].includes(field) ? eff.enabled && eff.autoInject === "pages" :
    ["retainSessions", "compactionAware", "autoSeed", "codeFactEnabled"].includes(field) ? eff.enabled : true);
  const marker = "";
  return (
    <div style={snapshotRowStyle} data-effective-field={field}>
      <dt style={hintStyle}>{t(field)}</dt>
      <dd style={effectiveValueStyle}>{unknown ? t("unknownValue") : value + marker + (applies ? "" : ` · ${t("effectiveNotApplicable")}`)}</dd>
    </div>
  );
}

/** Connection diagnostics: reachability and the technical snapshot. No library list, no second status. */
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

const noCurrentSession = () => undefined;

export function HindsightSection(props: SectionProps) {
  const { t } = props;
  const state = props.useHindsightCard((snapshot) => snapshot);
  const [view, setView] = useState<View>("overview");
  const [recallVisited, setRecallVisited] = useState(false);
  const selectView = (next: View) => {
    if (next === "recall") setRecallVisited(true);
    setView(next);
  };
  const sessionId = (props.useCurrentHindsightSessionId ?? noCurrentSession)();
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
      {/* Stable stylesheet nodes avoid reparsing Recall's rules on every tab switch. */}
      <style>{HINDSIGHT_CHROME_CSS}</style>
      <style>{AUTORECALL_CSS}</style>
      <style>
        {"[data-hindsight-page]{max-width:720px;width:100%;min-width:0}" +
          "[data-hindsight-nav]{display:flex;flex-wrap:wrap;gap:4px;margin:0 0 12px;padding:0 0 6px}" +
          "@media (max-width:640px){[data-hindsight-page] [data-switch-row],[data-hindsight-page] [data-select-row]{flex-direction:column;align-items:stretch;gap:8px}[data-hindsight-page] [data-switch-row] button,[data-hindsight-page] [data-status-action] button{min-height:44px}}"}
      </style>
      <div data-hindsight-page="true" data-hindsight-autorecall={view === "recall" ? "true" : undefined}>
        <h2 style={titleStyle}>{t("title")}</h2>
        <p style={introStyle}>{t("description")}</p>

        {state.draftRestored ? (
          <p style={noticeStyle} data-draft-banner="restored">
            {t("draftRestored")}
          </p>
        ) : null}

        <ViewNav t={t} view={view} onSelect={selectView} />

        {/* Keep the costly native-control subtree at a stable React position after first use.
            Hidden panels cannot paint/focus; their read-only observer is explicitly inactive. */}
        <div key="recall-panel" data-recall-panel="true" hidden={view !== "recall"}>
          {(recallVisited || view === "recall") && <RecallView
            onRemoveAttentionKey={props.removeAttentionKey}
            t={t} state={state} allOff={allOff} sessionId={sessionId} active={view === "recall"}
            disabled={disabled} onStage={props.stage} onResetStaged={props.resetStagedField}
            onEdit={props.edit} onResetField={props.resetField}
          />}
        </div>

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
            <OverviewSummary t={t} state={state} daemon={daemon} sessionId={sessionId} />
            <Card title={t("scopeSettings")}>
          <SwitchRow
            t={t}
            state={state}
            field="optInOnly"
            label={t("optInOnly")}
            hint={t("optInOnlyHint")}
            checked={state.optInOnly}
            disabled={disabled}
            onChange={(next) => props.stage("optInOnly", next)}
            onReset={() => props.resetStagedField("optInOnly")}
          />
            </Card>
          </>
        ) : view === "retain" || view === "tools" ? (
          view === "retain" ? <RetainView t={t} state={state} disabled={disabled} onStage={props.stage} onResetStaged={props.resetStagedField} onEdit={props.edit} onResetField={props.resetField} />
            : <ToolsView t={t} state={state} sessionId={sessionId} disabled={disabled} onStage={props.stage} onResetStaged={props.resetStagedField} onEdit={props.edit} onResetField={props.resetField} />
        ) : view === "connection" ? (
          <>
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
          <DiagnosticsView t={t} state={state} daemon={daemon} disabled={disabled} onCheck={props.checkEndpoint} />
          </>
        ) : null}

        {view === "recall" && <div className="hd-actions"><Button className="hd-demo-button" type="button" variant="outline" disabled={!state.dirty || disabled} onClick={props.discard}>{t("policy.discard")}</Button></div>}
        <SaveFeedback t={t} state={state} />
      </div>
    </SettingsForm>
  );
}

/** Enum members, spelled here rather than imported from the host half: a client bundle must not
 *  pull the host's Schemastery schema, and the values are a wire contract either way. */
const SERVER_MODE_OPTIONS = ["daemon", "self-hosted", "cloud"] as const;
const AUTO_INJECT_OPTIONS = ["reflect", "pages", "none"] as const;
const REHYDRATE_OPTIONS = ["off", "handle", "auto"] as const;
const LOG_LEVEL_OPTIONS = ["debug", "info", "warn", "error"] as const;
