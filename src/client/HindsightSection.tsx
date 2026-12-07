/**
 * The Settings → Hindsight page.
 *
 * THE PAGE HAS ONE JOB. Local memory either works or it does not, and the user should be able to
 * find that out and fix it without learning what a daemon, a port, a `uvx` or an extraction model
 * is. So the page opens with a state line and one button: press it and the plugin prepares the
 * runtime, picks a model, starts the local service and verifies that it answers — then says so, or
 * says exactly what went wrong and offers a retry. Everything a curious user might want to set by
 * hand still exists, in one collapsed section at the bottom.
 *
 * THE SECOND QUESTION is "what does it actually remember?", and that is the library card: every
 * project the server holds a memory for, with its session and fact counts, when it last moved, and
 * one button to remove it. It is deliberately ABOVE the settings cards, because it is the only part
 * of the page that answers a question rather than asking one.
 *
 * THREE KINDS OF CONTROL MEET HERE, and keeping them ONE family is most of the layout work:
 *
 *  - Text, number and secret fields go straight to the library's own field primitives, which already
 *    render the label, the control, the hint, the override badge and the hairline between two
 *    neighbouring fields. They are never wrapped: a second label beside one of them is a second
 *    label, not a layout.
 *  - Switches and selects have no field descriptor in the shipped library — there is no
 *    `settingsSwitchField` and no `settingsSelectField` — so the rows themselves are built here,
 *    copying the field primitives' metrics exactly (13px/500 label, 12px/1.5 tertiary hint, 12px
 *    vertical padding, `.5px` hairline) and the input styling the Models page uses for its own
 *    selects. The CONTROLS, though, are the library's: `Switch` for a switch and `Button` for an
 *    action, so pressed, hover, focus and disabled states are the host's and not a copy.
 *  - The library card is a list, and the library has no list primitive, so its rows are markup —
 *    but its badges are `Tag`, its action is `Button` inside the library's `Tooltip`, and its
 *    destructive confirmation is the library's own `RiskConfirmation`, which brings the warning
 *    treatment, the acknowledgement checkbox, focus containment and Escape with it.
 *
 * The panel is 800px wide with a 188px navigation column and 24px of side padding, so this page
 * lives in roughly 564px of content: one column, full-width controls, nothing that needs a second
 * column to exist.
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

/** The free-text and numeric settings fields this page renders through the library's field control. */
type ValueFieldName =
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
   *  move memory off the configured server. */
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
const hintStyle: CSSProperties = { color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: 1.5, margin: 0 };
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
  padding: "2px 16px 6px",
  margin: "0 0 12px",
};
const cardTitleStyle: CSSProperties = {
  color: "var(--dsw-alias-label-primary)",
  fontSize: 13,
  fontWeight: 600,
  lineHeight: "20px",
  margin: 0,
  padding: "12px 0 2px",
};
/** The card's first line: its title on the left, one trailing action on the right. */
const cardHeadStyle: CSSProperties = { alignItems: "center", display: "flex", gap: 8, justifyContent: "space-between" };
const rowStyle: CSSProperties = { display: "flex", alignItems: "flex-start", gap: 16, padding: "12px 0" };
const confirmStyle: CSSProperties = {
  background: "var(--dsw-alias-interactive-bg-hover)",
  border: "0.5px solid var(--dsw-alias-state-warn-primary)",
  borderRadius: "var(--dsw-radius-sm)",
  margin: "0 0 8px",
  padding: "10px 12px",
};
const effectiveGridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
  gap: "6px 16px",
  paddingBottom: 10,
};
const effectiveRowStyle: CSSProperties = { display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 };
const effectiveValueStyle: CSSProperties = {
  color: "var(--dsw-alias-label-primary)",
  fontFamily: "var(--ds-font-family-code)",
  fontSize: 12,
  overflowWrap: "anywhere",
};
const controlRowStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, padding: "12px 0" };
const textRowStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, minWidth: 0, flex: 1 };
/** The chip plus the one helper line under a field. */
const noteRowStyle: CSSProperties = { alignItems: "center", display: "flex", flexWrap: "wrap", gap: 6, margin: "2px 0 6px" };
const pageStyle: CSSProperties = { maxWidth: 720, width: "100%" };
const subsectionStyle: CSSProperties = {
  borderTop: "0.5px solid var(--dsw-alias-border-l2)",
  marginTop: 8,
  paddingTop: 12,
};
const subsectionTitleStyle: CSSProperties = { ...cardTitleStyle, padding: 0 };
const noticeStyle: CSSProperties = {
  background: "var(--dsw-alias-interactive-bg-hover)",
  borderLeft: "2px solid var(--dsw-alias-state-warn-primary)",
  borderRadius: "0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0",
  color: "var(--dsw-alias-label-secondary)",
  fontSize: 12,
  lineHeight: 1.6,
  margin: "4px 0 12px",
  padding: "10px 12px",
};
const commandStyle: CSSProperties = {
  color: "var(--dsw-alias-label-primary)",
  display: "block",
  fontFamily: "var(--ds-font-family-code)",
  fontSize: 12,
  marginTop: 6,
  overflowWrap: "anywhere",
  // One click selects the whole command, which is the only thing anyone does with it.
  userSelect: "all",
  WebkitUserSelect: "all",
};
const statusHeadStyle: CSSProperties = { alignItems: "center", display: "flex", gap: 8, paddingTop: 12 };
const statusTitleStyle: CSSProperties = { color: "var(--dsw-alias-label-primary)", fontSize: 14, fontWeight: 500, lineHeight: "20px" };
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

/** The library list's own chrome: rows, their two lines, and the skeletons that stand in for them. */
const libraryListStyle: CSSProperties = { listStyle: "none", margin: "10px 0 0", padding: 0 };
const libraryRowStyle: CSSProperties = {
  borderTop: "0.5px solid var(--dsw-alias-border-l2)",
  display: "flex",
  flexDirection: "column",
  gap: 4,
  padding: "12px 0",
};
const libraryHeadStyle: CSSProperties = { alignItems: "center", display: "flex", gap: 8, minWidth: 0 };
const libraryNameStyle: CSSProperties = {
  ...labelStyle,
  flex: 1,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
const libraryBadgesStyle: CSSProperties = { alignItems: "center", display: "inline-flex", flex: "none", gap: 6 };
const libraryMetaStyle: CSSProperties = { alignItems: "baseline", display: "flex", gap: 8, minWidth: 0 };
const libraryIdStyle: CSSProperties = {
  color: "var(--dsw-alias-label-tertiary)",
  flex: 1,
  fontFamily: "var(--ds-font-family-code)",
  fontSize: 11,
  lineHeight: "17px",
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
const libraryStampStyle: CSSProperties = {
  color: "var(--dsw-alias-label-tertiary)",
  flex: "none",
  fontSize: 11,
  fontVariantNumeric: "tabular-nums",
  lineHeight: "17px",
};
/**
 * The one-line failure shown ABOVE a list that is still on screen.
 *
 * Distinct from the block below because the two mean different things: no list at all needs the
 * reason and a retry, while a list that survived a failed action only needs the reason — replacing
 * it would read as "the delete worked".
 */
const libraryErrorLineStyle: CSSProperties = { alignItems: "center", display: "flex", gap: 8, padding: "10px 0 0" };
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

/** Which of the five states a field is in (see DESIGN.md, "Field states"). */
type FieldOrigin = "factory" | "inherited" | "page" | "page-default" | "unknown";

/** One value as a control or a helper line spells it. */
function formatFieldValue(t: Translate, name: string, value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "boolean") return value ? t("switchOn") : t("switchOff");
  if (name === "injectTimeoutMs") return `${String(value)} ms`;
  return String(value);
}

/**
 * Which state one field is in.
 *
 * `inherited` is claimed only when the host actually resolved the key: a partial or unreadable read
 * is `unknown`, never "the file says 0" (G-21, G-25). A field the page reset is `page-default` even
 * while its text still equals the inherited value — the chip is about WHERE the value comes from.
 */
function fieldOriginOf(state: CardState, name: string, text: string): FieldOrigin {
  if (state.unknownEffective.includes(name)) return "unknown";
  if (state.factoryResets.includes(name)) return "page-default";
  if (text !== "" && text !== "false") return "page";
  if (state.effectiveRead !== "ready") return "unknown";
  const value = (state.effective as unknown as Record<string, unknown> | undefined)?.[name];
  return value === undefined || value === "" || value === false ? "factory" : "inherited";
}

/**
 * The chip and the one helper line that make a field's provenance readable.
 *
 * Every control carries one: `Default: 7000 ms` for the schema's value, `In force: 40000 ms —
 * shared config` for the file's, `Set here` for the page's. The old page had none, so "empty" and
 * "off" and "the file says so" were the same grey text (G-03, G-16, G-17, G-21, G-35).
 */
function FieldNote({
  t,
  state,
  name,
  origin,
  inForce,
}: {
  t: Translate;
  state: CardState;
  name: string;
  origin: FieldOrigin;
  inForce?: string;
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
        : origin === "inherited"
          ? `${t("inForceNow")} ${inForceText} — ${t("sharedConfig")}`
          : `${t("inForceNow")} ${inForce || inForceText} — ${t("thisPage")}`;
  return (
    <div style={noteRowStyle} id={`hindsight-${name}-note`} data-field-note={name} data-origin={origin}>
      <Tag tone={origin === "unknown" ? "quiet" : origin === "factory" || origin === "inherited" ? "neutral" : "info"}>
        {t(`chip.${origin}`)}
      </Tag>
      <p style={hintStyle}>{helper}</p>
    </div>
  );
}

/**
 * The carrier for a description the field's own control cannot hold.
 *
 * `SettingsValueField` computes `aria-describedby` itself — `<id>-message` and `<id>-help`, nothing
 * else — so the provenance note the page renders beside it never reaches the input. A group is the
 * native place for that description, and it is deliberately UNNAMED: the input beside it already
 * carries the field's name through its own label, and naming the group with that same label made a
 * reader say the field twice in browse mode. `role` plus `aria-describedby` alone expose the note
 * as the group's description, with no new node, no name, and no change to the control (G-28).
 */
function describedCarrier(describedBy: string): { role: "group"; "aria-describedby": string } {
  return { role: "group", "aria-describedby": describedBy };
}

/** A switch row: what it does on the left, the control on the right, top-aligned. */
function SwitchRow({
  t,
  state,
  name,
  label,
  hint,
  checked,
  disabled,
  onChange,
  onReset,
}: {
  t: Translate;
  state: CardState;
  name: string;
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  onReset?: () => void;
}) {
  const origin = fieldOriginOf(state, name, checked ? t("switchOn") : t("switchOff"));
  return (
    <div style={rowStyle} data-switch-row={name}>
      <div style={textRowStyle}>
        <div style={labelStyle}>{label}</div>
        <p style={hintStyle} id={`hindsight-${name}-hint`}>
          {hint}
        </p>
        <FieldNote t={t} state={state} name={name} origin={origin} inForce={checked ? t("switchOn") : t("switchOff")} />
      </div>
      <div style={{ alignItems: "center", display: "flex", gap: 8 }}>
        {onReset === undefined ? null : (
          <Button variant="ghost" size="sm" aria-label={`${t("resetToFactory")}: ${label}`} onClick={onReset} disabled={disabled}>
            {t("resetShort")}
          </Button>
        )}
        {/* `describedBy` is the name the shipped switch reads; `aria-describedby` stays because it is
            the declared contract (and what the host-side tests read), and the control drops it. */}
        <Switch
          checked={checked}
          label={label}
          disabled={disabled}
          describedBy={`hindsight-${name}-hint hindsight-${name}-note`}
          onChange={onChange}
          aria-describedby={`hindsight-${name}-hint hindsight-${name}-note`}
        />
      </div>
    </div>
  );
}

/** A select row, built to the metrics of a value field so the two interleave as one list. */
function SelectRow({
  t,
  state,
  id,
  name,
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
  id: string;
  name: string;
  label: string;
  hint: string;
  value: string;
  options: readonly string[];
  optionLabel: (option: string) => string;
  disabled: boolean;
  onChange: (next: string) => void;
  onReset?: () => void;
}) {
  const origin = fieldOriginOf(state, name, value);
  return (
    <div style={controlRowStyle} data-select-row={name}>
      <label style={labelStyle} htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        style={selectStyleOf(disabled)}
        value={value}
        disabled={disabled}
        aria-describedby={`hindsight-${name}-hint hindsight-${name}-note`}
        aria-invalid={state.invalidFields.includes(name) ? true : undefined}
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
      <p style={hintStyle} id={`hindsight-${name}-hint`}>
        {hint}
      </p>
      <FieldNote t={t} state={state} name={name} origin={origin} inForce={optionLabel(value)} />
      {onReset === undefined ? null : (
        <div>
          <Button variant="ghost" size="sm" aria-label={`${t("resetToFactory")}: ${label}`} onClick={onReset} disabled={disabled}>
            {t("resetShort")}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * `2026-10-15T10:01:40.146826+00:00` → `2026-10-15 18:01`, in the reader's own timezone.
 *
 * The same rendering the `/hindsight` report uses, minus the column padding: an server-side
 * timestamp the user cannot place is worse than no timestamp at all.
 */
function stamp(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/**
 * How the status card reads right now.
 *
 * `state` is the library's own `StateDot` vocabulary rather than a colour: the dot for "working"
 * is a spinner there, and a copied hex value would not animate, would not follow the theme, and
 * would not respect reduced motion.
 */
interface SetupView {
  state: "done" | "ongoing" | "warning" | "error" | "idle";
  title: string;
  /** The one line under the title: where it is, why it failed, or what it is using. */
  detail?: string;
  /** A second line for the actionable part of a failure. */
  remedy?: string;
  button: string;
  running: boolean;
}

/** Turn the host's status into the four things the card shows. */
function setupView(t: Translate, state: CardState, daemon: boolean): SetupView {
  const setup = state.setup;
  if (state.setupUnavailable) {
    // The request itself was refused: an older host half, still running the schema from before this
    // feature existed. Nothing is pending and nothing will answer, so the message names the one fix.
    return {
      state: "warning",
      title: t("setupOutdated"),
      detail: t("setupOutdatedHint"),
      button: t("setupRetry"),
      running: false,
    };
  }
  if (state.setupUnanswered) {
    return {
      state: "error",
      title: t("setupUnanswered"),
      detail: t("setupUnansweredHint"),
      button: t("setupRetry"),
      running: false,
    };
  }
  if (state.setupPending) {
    return { state: "ongoing", title: t("setupRunning"), detail: t("setupRunningHint"), button: t("setupRunningButton"), running: true };
  }
  if (setup?.phase === "running") {
    return {
      state: "ongoing",
      title: t("setupRunning"),
      detail: setup.step ? t(`setupStep.${setup.step}`) : t("setupRunningHint"),
      button: t("setupRunningButton"),
      running: true,
    };
  }
  if (setup?.phase === "ok") {
    const service = setup.service;
    // `||`, not `??`: an empty-string model must fall back to the provider, or the "which model is
    // the daemon on" fact silently disappears from the card.
    const model = [service?.model || service?.provider, service?.source].filter(Boolean).join(" · ");
    // The status describes the service that is RUNNING, so a model picked since it started is not in
    // it. Saying so is the point: without this the card presents the old model as the current choice
    // and the user has no way to tell that their change has not taken effect. The button it offers
    // is the one that applies it — the host restarts the daemon when the model differs.
    const applied = appliedChoice(service?.source);
    const picked = state.llmChoice.trim();
    const pending = picked !== "" && applied !== undefined && applied !== picked;
    return {
      state: "done",
      title: t("setupReady"),
      detail: [service?.url, model].filter(Boolean).join(" · "),
      ...(pending ? { remedy: t("setupModelNotApplied") } : {}),
      button: t("setupRestart"),
      running: false,
    };
  }
  if (setup?.phase === "failed") {
    const code = setup.code ?? "error";
    return {
      state: "error",
      title: t("setupFailed"),
      detail: [t(`setupReason.${code}`), setup.detail].filter(Boolean).join("："),
      remedy: code === "model-missing" ? t("setupModelRemedy") : code === "uv-missing" ? t("setupUvRemedy") : undefined,
      button: t("setupRetry"),
      running: false,
    };
  }
  if (!daemon) {
    return {
      state: "idle",
      title: t("setupExternal"),
      detail: t("setupExternalHint"),
      button: t("setupSwitchToLocal"),
      running: false,
    };
  }
  return {
    state: "idle",
    title: state.enabled ? t("setupNotReady") : t("setupDisabled"),
    detail: state.enabled ? t("setupIntro") : t("setupDisabledHint"),
    button: t("setupStart"),
    running: false,
  };
}

/**
 * The status card: what memory is doing, the one button that fixes it, and the master switch.
 *
 * The elapsed counter ticks in the browser rather than being written by the host: a status write
 * edits the profile file, and a progress bar is not worth a file write per second.
 */
function SetupCard({
  t,
  state,
  daemon,
  disabled,
  onRun,
}: {
  t: Translate;
  state: CardState;
  daemon: boolean;
  disabled: boolean;
  /** `true` is the external-server card's "switch to the local service" click. */
  onRun: (switchToLocal?: boolean) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const running = state.setupPending || state.setup?.phase === "running";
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
  const view = setupView(t, state, daemon);
  const shown = (state.setup?.steps ?? []).filter((step) => step.ok);
  return (
    <Card>
      <div style={statusHeadStyle}>
        <StateDot state={view.state} />
        {/* `role="status"` is already a polite live region; the dot is decorative and says so. */}
        <span style={statusTitleStyle} role="status">
          {view.title}
        </span>
      </div>
      {view.detail ? <p style={{ ...hintStyle, marginTop: 6 }}>{view.detail}</p> : null}
      {view.running && elapsedSeconds > 0 ? (
        <p style={{ ...hintStyle, marginTop: 6 }}>{`${t("setupElapsed")} ${elapsedSeconds}s`}</p>
      ) : null}
      {view.running
        ? shown.map((step) => (
            <div key={step.id} style={stepRowStyle}>
              <span style={{ ...stepMarkStyle, color: "var(--dsw-alias-state-success-primary)" }}>✓</span>
              <p style={hintStyle}>
                {t(`setupStep.${step.id}`)}
                {step.detail ? ` — ${step.detail}` : ""}
              </p>
            </div>
          ))
        : null}
      {view.remedy ? <p style={{ ...hintStyle, marginTop: 6 }}>{view.remedy}</p> : null}
      <div style={{ ...rowStyle, paddingBottom: 4 }}>
        <Button
          variant="primary"
          disabled={view.running || disabled}
          onClick={() => {
            // Only the external-server card's button is a mode switch; every other button acts on
            // the mode already configured (see HindsightCardController.runSetup).
            onRun(!daemon && view.state === "idle");
          }}
        >
          {view.button}
        </Button>
      </div>
    </Card>
  );
}

/**
 * One line of the "what memory is using" card: a label and the resolved value.
 *
 * The values come from the host's own `loadConfig` (see config-contract.ts), NOT from the settings
 * document — the document is empty until someone saves this page, so rendering it would show the
 * local-daemon defaults and invite the user to "repair" a working shared server.
 */
function EffectiveRow({ label, value, field, origin }: { label: string; value: string; field?: string; origin?: string }) {
  return (
    <div style={effectiveRowStyle} data-effective-field={field}>
      <span style={hintStyle}>{label}</span>
      <code style={effectiveValueStyle}>{value}</code>
      {origin && <span style={hintStyle}>{origin}</span>}
    </div>
  );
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
 * The confirmation is the library's own `RiskConfirmation` rather than a copied dialog: it renders
 * the warning treatment, requires the acknowledgement checkbox before its confirm button can even
 * be pressed, traps focus and closes on Escape. That is the platform's answer to "ask twice", so
 * this page asks twice the same way every other destructive action in the host does.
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
  // The row being deleted is locked by the controller's one-in-flight guarantee; the REST of the
  // list stays usable (its delete clicks are no-ops while one runs, so a lock would only punish
  // browsing), and the confirmation dialog's Cancel stays clickable — a dialog that cannot be
  // dismissed mid-delete is a trap, not a guard.
  const busy = state.deleting !== undefined;
  const confirmingRow = confirming === undefined ? undefined : state.rows.find((row) => row.bankId === confirming);
  const retry = (
    <Button
      variant="outline"
      size="sm"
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
          <code style={{ fontFamily: "var(--ds-font-family-code)" }}>{state.endpoint}</code>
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
          <p style={{ ...hintStyle, color: "var(--dsw-alias-label-error)", flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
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
              // and the controller's one-in-flight guarantee already no-ops a second click.
              disabled={busy && row.bankId === state.deleting}
              onRemove={() => {
                onAskRemove(row.bankId);
              }}
            />
          ))}
        </ul>
      )}

      {loading || state.status === "unavailable" || state.hidden === 0 ? null : (
        // A count, not a control. This card used to offer "show every library on this server" and a
        // way back; both are gone because the route no longer widens (see bank-admin.ts). A button
        // that asked for something the host refuses would be worse than no button, and a listing of
        // other tenants' banks is not this page's business.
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
        // Never disabled: the dialog's `disabled` locks Cancel too, and a mid-delete dialog the
        // user cannot dismiss is a trap — the old `disabled={busy}` here is what turned a slow
        // delete into a stuck page. A second confirm while one runs is already a controller-side
        // no-op (`removeConfirmed` returns on `deleting !== undefined`), so the guard needs no
        // visual lock.
        onAcknowledgedChange={setAcknowledged}
        onCancel={onCancelRemove}
        onConfirm={onConfirmRemove}
      />
    </Card>
  );
}

/**
 * Where memory lives, what it does automatically, and whether it answers — in that order.
 *
 * The page is a settings SECTION inside dsh's own dialog, so it holds no visual language of its
 * own: host cards, host switches, host fields (see DESIGN.md). What it owns is the reading order.
 *
 *  1. STATUS — one line of truth: on or off, which server, which bank, and whether those values
 *     come from the shared config file or from this page. Everything below explains that line.
 *  2. CONNECTION — mode, endpoint, bank. Changing any of them moves where memory is written, so a
 *     change is staged and confirmed (see `HindsightCardController.requestStage`).
 *  3. AUTOMATIC MEMORY — recall on every message, write-back, and the wait budget. The three
 *     behaviours a user comes here to change.
 *  4. ADVANCED — everything else, collapsed.
 *  5. DIAGNOSTICS — reachability, the libraries on the server, and the one destructive action,
 *     separated from the settings and behind its own confirmation.
 *
 * The local-service setup card appears ONLY in daemon mode: a self-hosted or cloud deployment must
 * never be invited to start a second Hindsight next to the one it already uses.
 */

/**
 * The one line of truth, its master switch, and the behaviours in force underneath it.
 *
 * This is the page's ONLY `role="status"`: the library list, the reachability probe and the save
 * note each had their own, so a screen reader announced three competing "statuses" for one page
 * (G-26). The master switch lives here because it is part of "is memory on", not a separate card.
 */
function StatusCard({
  t,
  state,
  disabled,
  onToggleEnabled,
  onRetry,
}: {
  t: Translate;
  state: CardState;
  disabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  onRetry: () => void;
}) {
  const eff = state.effective;
  const read = state.effectiveRead;
  if (read === "loading") {
    // The first frame: a skeleton, not "could not read" — the read has not failed yet (G-25).
    return (
      <Card>
        <div style={statusHeadStyle} aria-busy="true" data-status-state="loading">
          <StateDot state="ongoing" />
          <span style={statusTitleStyle}>{t("statusLoading")}</span>
        </div>
        <div style={skeletonBarStyle} />
      </Card>
    );
  }
  if (read === "older-host") {
    return (
      <Card>
        <div style={statusHeadStyle} data-status-state="older-host">
          <StateDot state="idle" />
          <span style={statusTitleStyle} role="status">
            {t("statusOlderHost")}
          </span>
        </div>
        <p style={{ ...hintStyle, margin: "4px 0 8px" }}>{t("statusOlderHostHint")}</p>
        <SwitchRow
          t={t}
          state={state}
          name="enabled"
          label={t("enabled")}
          hint={t("enabledHint")}
          checked={state.enabled}
          disabled={disabled}
          onChange={onToggleEnabled}
        />
      </Card>
    );
  }
  if (read === "unreadable" || read === "unknown" || eff === undefined) {
    return (
      <Card>
        <div style={statusHeadStyle} data-status-state={read}>
          <StateDot state="warning" />
          <span style={statusTitleStyle} role="status">
            {t("statusReadFailed")}
          </span>
        </div>
        <p style={{ ...hintStyle, margin: "4px 0 8px" }}>{t("statusReadFailedHint")}</p>
        {read === "unreadable" ? (
          <Button variant="outline" size="sm" onClick={onRetry} aria-label={t("statusRetry")}>
            {t("statusRetry")}
          </Button>
        ) : null}
        <SwitchRow
          t={t}
          state={state}
          name="enabled"
          label={t("enabled")}
          hint={t("enabledHint")}
          checked={state.enabled}
          disabled={disabled}
          onChange={onToggleEnabled}
        />
      </Card>
    );
  }
  const row = (field: string, value: string, applies = true) => {
    const unknown = state.unknownEffective.includes(field);
    const origin = unknown || !eff.pageFields ? undefined
      : t(eff.pageFields.includes(field) ? "effectiveSettingPage" : "effectiveSettingInherited");
    return <EffectiveRow field={field} label={t(field)} origin={origin}
      value={unknown ? t("unknownValue") : value + (applies ? "" : ` · ${t("effectiveNotApplicable")}`)} />;
  };
  /** A legacy value that is preserved but no longer decides a channel, said in place. */
  const marker = (field: string, value: string): string =>
    (eff.supersededRecallKeys ?? []).includes(field) ? `${value} · ${t("superseded")}` : value;
  const toggle = (on: boolean) => t(on ? "switchOn" : "switchOff");
  const dot = eff.enabled ? "done" : "warning";
  const endpoint = eff.serverMode === "daemon" ? `127.0.0.1:${eff.apiPort}` : eff.apiUrl;
  const line = `${eff.enabled ? t("statusOn") : t("statusOff")} · ${t(`serverMode.${eff.serverMode}`)}${
    endpoint ? ` · ${endpoint}` : ""
  }${eff.bankId ? ` · ${t("bank")} ${eff.bankId}` : ""}`;
  return (
    <Card>
      <div style={statusHeadStyle} data-status-state="ready">
        <StateDot state={dot} />
        <span style={statusTitleStyle} role="status">
          {line}
        </span>
      </div>
      <p style={{ ...hintStyle, margin: "4px 0 10px" }}>
        {eff.source === "page"
          ? t("effectiveFromPage")
          : state.ownedFields.length > 0
            ? t("effectiveMixed")
            : t("effectiveFromFile")}
      </p>
      <div style={effectiveGridStyle}>
        {row("serverMode", t(`serverMode.${eff.serverMode}`))}
        {eff.serverMode !== "daemon" && row("apiUrl", eff.apiUrl || t("emptyValue"))}
        {row("bankId", eff.bankId || t("bankPerRepo"))}
        {!eff.bankId && row("bankIdTemplate", eff.bankIdTemplate || t("defaultLabel"))}
        {row("enabled", toggle(eff.enabled))}
        {row("autoInject", t(`autoInject.${eff.autoInject}`))}
        {row("autoInjectEveryTurn", toggle(eff.autoInjectEveryTurn), eff.enabled && ["pages", "recall"].includes(eff.autoInject))}
        {row("backgroundRecall", marker("backgroundRecall", toggle(eff.backgroundRecall)), eff.enabled && eff.autoInject === "recall")}
        {row("injectTimeoutMs", `${eff.injectTimeoutMs} ms`)}
        {row("autoRecallTypes", t(`recallTypes.${eff.autoRecallTypes}`))}
        {row("autoRecallBudget", marker("autoRecallBudget", t(`recallBudget.${eff.autoRecallBudget}`)))}
        {row("autoRecallMaxTokens", marker("autoRecallMaxTokens", String(eff.autoRecallMaxTokens)))}
        {row(
          "syncRecallDepth",
          eff.syncRecallDepth ? t(`channelDepth.${eff.syncRecallDepth}`) : t("unknownValue"),
          eff.enabled && eff.autoInject !== "none"
        )}
        {row("syncRecallMaxTokens", String(eff.syncRecallMaxTokens), eff.enabled && eff.autoInject !== "none")}
        {row(
          "backgroundPromptDepth",
          eff.backgroundPromptDepth ? t(`channelDepth.${eff.backgroundPromptDepth}`) : t("unknownValue"),
          eff.enabled && eff.autoInject !== "none"
        )}
        {row("backgroundPromptMaxTokens", String(eff.backgroundPromptMaxTokens), eff.enabled && eff.autoInject !== "none")}
        {row(
          "backgroundAssistantDepth",
          eff.backgroundAssistantDepth ? t(`channelDepth.${eff.backgroundAssistantDepth}`) : t("unknownValue"),
          eff.enabled && eff.autoInject !== "none"
        )}
        {row("backgroundAssistantMaxTokens", String(eff.backgroundAssistantMaxTokens), eff.enabled && eff.autoInject !== "none")}
        {row("recallToolBudget", t(`recallBudget.${eff.recallToolBudget}`))}
        {row("recallToolMaxTokens", String(eff.recallToolMaxTokens))}
        {row("retainSessions", toggle(eff.retainSessions), eff.enabled)}
        {row("compactionAware", toggle(eff.compactionAware), eff.enabled)}
        {row("autoSeed", toggle(eff.autoSeed), eff.enabled)}
        {row("codeFactEnabled", toggle(eff.codeFactEnabled), eff.enabled)}
      </div>
      <SwitchRow
        t={t}
        state={state}
        name="enabled"
        label={t("enabled")}
        hint={t("enabledHint")}
        checked={state.enabled}
        disabled={disabled}
        onChange={onToggleEnabled}
      />
    </Card>
  );
}

/**
 * "You are about to point memory somewhere else" — the confirmation, inline in the section.
 *
 * It is a real dialog contract, not a styled paragraph: `role="alertdialog"` with `aria-modal`, the
 * Apply button takes focus when it opens, Escape cancels, and focus returns to where the user was
 * when it closes (G-28). The copy names the field, so a template rename does not read as a bank move.
 */
function ConfirmMove({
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
    const onKey = (event: { key?: string; preventDefault?: () => void }) => {
      if (event.key !== "Escape") return;
      event.preventDefault?.();
      onCancel();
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
    <div ref={boxRef} style={confirmStyle} role="alertdialog" aria-modal="true" aria-label={subject} data-confirm={pending.field} tabIndex={-1}>
      <p style={{ ...labelStyle, margin: 0 }}>{subject}</p>
      <p style={{ ...hintStyle, margin: "4px 0 8px" }}>
        {t("confirmFrom")} <code style={effectiveValueStyle}>{pending.from || "—"}</code> →{" "}
        <code style={effectiveValueStyle}>{pending.to || "—"}</code>
      </p>
      {pending.also?.map(({ field, from, to }) => (
        <p key={field} style={hintStyle}>{t(field)}: <code>{from || "—"}</code> → <code>{to || "—"}</code></p>
      ))}
      <div style={{ display: "flex", gap: 8 }}>
        <Button variant="primary" size="sm" onClick={onConfirm}>
          {t("confirmApply")}
        </Button>
        <Button variant="outline" size="sm" onClick={onCancel}>
          {t("confirmCancel")}
        </Button>
      </div>
    </div>
  );
}

/** The save/blocked/adoption lines, at the bottom of the page next to the form's own footer. */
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
  // The unsaved-draft guard deliberately lives in the plugin entrypoint (`index.tsx`), not here:
  // the host's Settings dialog unmounts this section on every close path, so an effect here would
  // drop the guard exactly while the controller still holds the draft. See `watchDirty`.
  const disabled = !state.writable || state.saving;
  // The channel selectors need a source to act on; `none` is still the explicit "no automatic
  // memory", so the controls explain that instead of pretending a depth would apply.
  const channelsApply = state.enabled && state.autoInject !== "none";
  const superseded = state.effective?.supersededRecallKeys ?? [];
  const daemon = state.serverMode === "daemon";
  const eff = state.effective;
  const effRecord = eff as unknown as Record<string, unknown> | undefined;
  const tokenLabel = state.apiTokenKnown
    ? state.apiTokenConfigured
      ? t("apiTokenSet")
      : t("apiTokenUnset")
    : t("apiTokenUnknown");
  /** One value field: the host control, then the chip/helper/preview that explain it. */
  const valueField = (id: string, name: ValueFieldName, value: FieldState, numeric = false) => {
    const factoryText =
      formatFieldValue(t, name, (state.factoryDefaults as Record<string, unknown>)[name]) || t("emptyValue");
    const inForceText = formatFieldValue(t, name, effRecord?.[name]) || t("emptyValue");
    const origin = fieldOriginOf(state, name, value.text);
    const reset = state.factoryResets.includes(name);
    const invalid = value.invalid || state.invalidFields.includes(name);
    return (
      <div data-value-field={name} key={name} {...describedCarrier(`hindsight-${name}-note`)}>
        <SettingsValueField
          id={`hindsight-${id}`}
          label={t(name)}
          hint={t(`${name}Hint`)}
          // Never the value in force: a placeholder that carried it made an empty field look filled
          // and a reset field look inherited (G-02).
          placeholder=""
          overriddenLabel={t("overridden")}
          resetLabel={`${t("resetToDefault")} (${factoryText})`}
          invalidLabel={t("invalidNumber")}
          disabled={disabled}
          numeric={numeric}
          // Only the id this page renders: the host owns the hint element's id, and pointing at a
          // missing id silences the description instead of adding one.
          aria-describedby={`hindsight-${name}-note`}
          {...value}
          invalid={invalid}
          aria-invalid={invalid ? true : undefined}
          onEdit={(text: string) => {
            props.edit(name, text);
          }}
          onReset={() => {
            props.resetField(name);
          }}
        />
        <FieldNote
          t={t}
          state={state}
          name={name}
          origin={origin}
          inForce={formatFieldValue(t, name, value.text) || t("emptyValue")}
        />
        {reset && inForceText !== factoryText ? (
          <p style={{ ...hintStyle, margin: "0 0 6px" }} data-reset-preview={name}>
            {`${t("willChange")}: ${inForceText} → ${factoryText}`}
          </p>
        ) : null}
        {invalid ? (
          <p style={{ ...hintStyle, color: "var(--dsw-alias-label-error)", margin: "0 0 6px" }} role="alert">
            {t(`invalid.${name}`)}
          </p>
        ) : null}
      </div>
    );
  };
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
      {/* One column, 720px: the host panel's own width is ~564px of content, and DESIGN promises the
          same page at 375px. The rules below are the only media queries this plugin ships. */}
      <style>
        {"[data-hindsight-page]{max-width:720px;width:100%}" +
          "@media (max-width:640px){[data-hindsight-page] [data-switch-row],[data-hindsight-page] [data-select-row]{flex-direction:column;align-items:stretch;gap:8px}[data-hindsight-page] [data-switch-row] button{min-height:44px}}"}
      </style>
      <div style={pageStyle} data-hindsight-page="true">
        <h2 style={titleStyle}>{t("title")}</h2>
        <p style={introStyle}>{t("description")}</p>

        {state.draftRestored ? (
          <p style={noticeStyle} data-draft-banner="restored">
            {t("draftRestored")}
          </p>
        ) : null}

        <StatusCard
          t={t}
          state={state}
          disabled={disabled}
          onToggleEnabled={(next) => {
            props.stage("enabled", next);
          }}
          onRetry={props.retryEffective}
        />

        <Card title={t("connection")}>
          <p style={{ ...hintStyle, margin: "2px 0 8px" }}>{t("connectionHint")}</p>
          <SelectRow
            t={t}
            state={state}
            id="hindsight-server-mode"
            name="serverMode"
            label={t("serverMode")}
            hint={t("serverModeHint")}
            value={state.serverMode}
            options={SERVER_MODE_OPTIONS}
            optionLabel={(option) => t(`serverMode.${option}`)}
            disabled={disabled}
            onChange={(next) => {
              props.requestStage("serverMode", next);
            }}
          />
          {state.pending?.field === "serverMode" ? (
            <ConfirmMove t={t} pending={state.pending} onConfirm={props.confirmPending} onCancel={props.cancelPending} />
          ) : null}
          {daemon ? null : valueField("api-url", "apiUrl", state.apiUrl)}
          {state.pending?.field === "apiUrl" ? (
            <ConfirmMove t={t} pending={state.pending} onConfirm={props.confirmPending} onCancel={props.cancelPending} />
          ) : null}
          {valueField("bank-id", "bankId", state.bankId)}
          {state.pending?.field === "bankId" ? (
            <ConfirmMove t={t} pending={state.pending} onConfirm={props.confirmPending} onCancel={props.cancelPending} />
          ) : null}
          <p style={{ ...hintStyle, margin: "2px 0 4px" }}>{t("sharedBankHint")}</p>
          {eff?.bankId && state.bankId.text === "" ? (
            // The page value is blank and the file supplies the bank: say what clearing the page
            // does, instead of the old "switches to one bank per repository" promise (G-17).
            <p style={{ ...hintStyle, margin: "0 0 10px" }} data-shared-bank-note="true">
              {t("clearedKeepsShared", { value: eff.bankId })}
            </p>
          ) : null}
          {eff === undefined ? null : (
            <p style={{ ...hintStyle, margin: "0 0 10px" }}>
              {t("inForceNow")}{" "}
              <code style={effectiveValueStyle}>
                {eff.serverMode === "daemon" ? `daemon · 127.0.0.1:${eff.apiPort}` : eff.apiUrl || "—"}
              </code>
              {" · "}
              <code style={effectiveValueStyle}>{eff.bankId || t("bankPerRepo")}</code>
            </p>
          )}
        </Card>

        <Card title={t("automatic")}>
          <SelectRow
            t={t}
            state={state}
            id="hindsight-auto-inject"
            name="autoInject"
            label={t("autoInject")}
            hint={t("autoInjectHint")}
            value={state.autoInject}
            options={AUTO_INJECT_OPTIONS}
            optionLabel={(option) => t(`autoInject.${option}`)}
            disabled={disabled}
            onChange={(next) => {
              props.stage("autoInject", next);
            }}
            onReset={() => {
              props.resetStagedField("autoInject");
            }}
          />
          <SwitchRow
            t={t}
            state={state}
            name="autoInjectEveryTurn"
            label={t("autoInjectEveryTurn")}
            hint={t(state.autoInject === "pages" || state.autoInject === "recall" ? "autoInjectEveryTurnHint" : "cadenceNotApplicable")}
            checked={state.autoInjectEveryTurn}
            disabled={disabled || (state.autoInject !== "pages" && state.autoInject !== "recall")}
            onChange={(next) => {
              props.stage("autoInjectEveryTurn", next);
            }}
            onReset={() => {
              props.resetStagedField("autoInjectEveryTurn");
            }}
          />
          <p style={{ ...hintStyle, margin: "2px 0 10px" }}>{t("channelsIntro")}</p>
          <SelectRow
            t={t}
            state={state}
            name="sync-recall-depth"
            id="hindsight-sync-recall-depth"
            label={t("syncRecallDepth")}
            hint={t(channelsApply ? "syncRecallDepthHint" : "channelsNotApplicable")}
            value={state.syncRecallDepth}
            options={RECALL_CHANNEL_DEPTHS}
            optionLabel={(option) => t(`channelDepth.${option}`)}
            disabled={disabled || !channelsApply}
            onChange={(next) => {
              props.stage("syncRecallDepth", next);
            }}
            onReset={() => {
              props.resetStagedField("syncRecallDepth");
            }}
          />
          {valueField("sync-recall-cap", "syncRecallMaxTokens", state.syncRecallMaxTokens, true)}
          <SelectRow
            t={t}
            state={state}
            name="background-prompt-depth"
            id="hindsight-background-prompt-depth"
            label={t("backgroundPromptDepth")}
            hint={t(channelsApply ? "backgroundPromptDepthHint" : "channelsNotApplicable")}
            value={state.backgroundPromptDepth}
            options={RECALL_CHANNEL_DEPTHS}
            optionLabel={(option) => t(`channelDepth.${option}`)}
            disabled={disabled || !channelsApply}
            onChange={(next) => {
              props.stage("backgroundPromptDepth", next);
            }}
            onReset={() => {
              props.resetStagedField("backgroundPromptDepth");
            }}
          />
          {valueField("background-prompt-cap", "backgroundPromptMaxTokens", state.backgroundPromptMaxTokens, true)}
          <SelectRow
            t={t}
            state={state}
            name="background-assistant-depth"
            id="hindsight-background-assistant-depth"
            label={t("backgroundAssistantDepth")}
            hint={t(channelsApply ? "backgroundAssistantDepthHint" : "channelsNotApplicable")}
            value={state.backgroundAssistantDepth}
            options={RECALL_CHANNEL_DEPTHS}
            optionLabel={(option) => t(`channelDepth.${option}`)}
            disabled={disabled || !channelsApply}
            onChange={(next) => {
              props.stage("backgroundAssistantDepth", next);
            }}
            onReset={() => {
              props.resetStagedField("backgroundAssistantDepth");
            }}
          />
          {valueField("background-assistant-cap", "backgroundAssistantMaxTokens", state.backgroundAssistantMaxTokens, true)}
          {/* The 0.3.1 controls stay editable and keep their values; an explicit channel supersedes
              them, and the hint says so rather than hiding the fact. */}
          <SwitchRow
            t={t}
            state={state}
            name="backgroundRecall"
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
            onChange={(next) => {
              props.stage("backgroundRecall", next);
            }}
            onReset={() => {
              props.resetStagedField("backgroundRecall");
            }}
          />
          <p style={{ ...hintStyle, margin: "0 0 8px", fontSize: "12px" }}>{t("backgroundRecallCaveat")}</p>
          <SelectRow
                        t={t}
            state={state}
            name="auto-recall-types"
            id="hindsight-auto-recall-types"
            label={t("autoRecallTypes")}
            hint={t("autoRecallTypesHint")}
            value={state.autoRecallTypes}
            options={RECALL_TYPE_COMBOS}
            optionLabel={(option) => t(`recallTypes.${option}`)}
            disabled={disabled}
            onChange={(next) => {
              props.stage("autoRecallTypes", next);
            }}
          />
          <SelectRow
                        t={t}
            state={state}
            name="auto-recall-budget"
            id="hindsight-auto-recall-budget"
            label={t("autoRecallBudget")}
            hint={t(
              superseded.includes("autoRecallBudget") ? "autoRecallBudgetSuperseded" : "autoRecallBudgetHint"
            )}
            value={state.autoRecallBudget}
            options={RECALL_BUDGETS}
            optionLabel={(option) => t(`recallBudget.${option}`)}
            disabled={disabled}
            onChange={(next) => {
              props.stage("autoRecallBudget", next);
            }}
          />
          {valueField("auto-recall-cap", "autoRecallMaxTokens", state.autoRecallMaxTokens, true)}
          {valueField("inject-timeout", "injectTimeoutMs", state.injectTimeoutMs, true)}
          <SwitchRow
            t={t}
            state={state}
            name="retainSessions"
            label={t("retainSessions")}
            hint={t("retainSessionsHint")}
            checked={state.retainSessions}
            disabled={disabled}
            onChange={(next) => {
              props.stage("retainSessions", next);
            }}
            onReset={() => {
              props.resetStagedField("retainSessions");
            }}
          />
        </Card>

        <Card title={t("explicitRecall")}>
          <p style={{ ...hintStyle, margin: "2px 0 8px" }}>{t("explicitRecallHint")}</p>
          <SelectRow
                        t={t}
            state={state}
            name="recall-tool-budget"
            id="hindsight-recall-tool-budget"
            label={t("recallToolBudget")}
            hint={t("recallToolBudgetHint")}
            value={state.recallToolBudget}
            options={RECALL_BUDGETS}
            optionLabel={(option) => t(`recallBudget.${option}`)}
            disabled={disabled}
            onChange={(next) => {
              props.stage("recallToolBudget", next);
            }}
          />
          {valueField("recall-tool-cap", "recallToolMaxTokens", state.recallToolMaxTokens, true)}
        </Card>

        {daemon ? (
          <Card title={t("daemonLlm")}>
            <p style={{ ...hintStyle, margin: "2px 0 8px" }}>{t("daemonLlmHint")}</p>
            <SelectRow
              t={t}
              state={state}
              id="hindsight-llm-choice"
              name="llmChoice"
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
              onChange={(next) => {
                props.stage("llmChoice", next);
              }}
              onReset={() => {
                props.resetStagedField("llmChoice");
              }}
            />
          </Card>
        ) : null}

        <details style={advancedStyle}>
          <summary style={advancedSummaryStyle}>{t("advancedSettings")}</summary>
          <p style={{ ...hintStyle, margin: "0 0 12px" }}>{t("advancedSettingsHint")}</p>
          <Card>
            {daemon
              ? valueField("uv-dir", "uvDir", state.uvDir)
              : null}
            {daemon ? (
              <p style={{ ...hintStyle, margin: "-2px 0 8px" }} data-uv-resolved="false">
                {t("uvDirNotResolved")}
              </p>
            ) : null}
            {daemon ? valueField("api-port", "apiPort", state.apiPort, true) : null}
            {valueField("bank-template", "bankIdTemplate", state.bankIdTemplate)}
            {state.pending?.field === "bankIdTemplate" ? (
              <ConfirmMove t={t} pending={state.pending} onConfirm={props.confirmPending} onCancel={props.cancelPending} />
            ) : null}
            <SwitchRow
              t={t}
              state={state}
              name="compactionAware"
              label={t("compactionAware")}
              hint={t("compactionAwareHint")}
              checked={state.compactionAware}
              disabled={disabled}
              onChange={(next) => {
                props.stage("compactionAware", next);
              }}
              onReset={() => {
                props.resetStagedField("compactionAware");
              }}
            />
            <SelectRow
              t={t}
              state={state}
              id="hindsight-rehydrate-mode"
              name="rehydrateMode"
              label={t("rehydrateMode")}
              hint={t("rehydrateModeHint")}
              value={state.rehydrateMode}
              options={REHYDRATE_OPTIONS}
              optionLabel={(option) => t(`rehydrateMode.${option}`)}
              disabled={disabled}
              onChange={(next) => {
                props.stage("rehydrateMode", next);
              }}
              onReset={() => {
                props.resetStagedField("rehydrateMode");
              }}
            />
            <SwitchRow
              t={t}
              state={state}
              name="autoSeed"
              label={t("autoSeed")}
              hint={t("autoSeedHint")}
              checked={state.autoSeed}
              disabled={disabled}
              onChange={(next) => {
                props.stage("autoSeed", next);
              }}
              onReset={() => {
                props.resetStagedField("autoSeed");
              }}
            />
            <SwitchRow
              t={t}
              state={state}
              name="codeFactEnabled"
              label={t("codeFactEnabled")}
              hint={t("codeFactEnabledHint")}
              checked={state.codeFactEnabled}
              disabled={disabled}
              onChange={(next) => {
                props.stage("codeFactEnabled", next);
              }}
              onReset={() => {
                props.resetStagedField("codeFactEnabled");
              }}
            />
            <SwitchRow
              t={t}
              state={state}
              name="optInOnly"
              label={t("optInOnly")}
              hint={t("optInOnlyHint")}
              checked={state.optInOnly}
              disabled={disabled}
              onChange={(next) => {
                props.stage("optInOnly", next);
              }}
              onReset={() => {
                props.resetStagedField("optInOnly");
              }}
            />
            {state.pending?.field === "optInOnly" ? (
              <ConfirmMove t={t} pending={state.pending} onConfirm={props.confirmPending} onCancel={props.cancelPending} />
            ) : null}
            <SelectRow
              t={t}
              state={state}
              id="hindsight-log-level"
              name="logLevel"
              label={t("logLevel")}
              hint={t("logLevelHint")}
              value={state.logLevel}
              options={LOG_LEVEL_OPTIONS}
              optionLabel={(option) => t(`logLevel.${option}`)}
              disabled={disabled}
              onChange={(next) => {
                props.stage("logLevel", next);
              }}
              onReset={() => {
                props.resetStagedField("logLevel");
              }}
            />
            {/* The visible hint is the primitive's own paragraph, so the id rides on a span inside
                it: pointing a description at a paragraph this page does not render was the bug
                (`hindsight-apiToken-hint` named nothing). The carrier is a group, unnamed for the
                same reason as a value field, and it may only ever point at the hint — a text input's
                text alternative is its value. */}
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
                  props.edit(SECRET_FIELD, text);
                }}
              />
            </div>
            {state.apiTokenConfigured ? (
              <div style={{ padding: "0 0 10px" }}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled || state.tokenRemovalPending}
                  onClick={() => {
                    props.removeToken();
                  }}
                >
                  {t("removeToken")}
                </Button>
              </div>
            ) : null}
          </Card>
        </details>

        <details style={advancedStyle}>
          <summary style={advancedSummaryStyle}>{t("diagnostics")}</summary>
          <p style={{ ...hintStyle, margin: "0 0 12px" }}>{t("diagnosticsHint")}</p>
          <Card
            title={t("reachability")}
            action={
              <Button
                variant="outline"
                size="sm"
                disabled={disabled || state.check.status === "checking"}
                onClick={props.checkEndpoint}
              >
                {state.check.status === "checking" ? t("checking") : t("checkNow")}
              </Button>
            }
          >
            <p style={{ ...hintStyle, margin: "2px 0 6px" }} aria-live="polite">
              {state.check.status === "idle"
                ? t("checkIdle")
                : state.check.status === "checking"
                  ? t("checking")
                  : state.check.status === "ok"
                    ? t("checkOk")
                    : `${t("checkFailed")} — ${state.check.error ?? ""}`}
              {state.check.at === undefined ? "" : ` · ${stamp(new Date(state.check.at).toISOString())}`}
            </p>
          </Card>
          <LibrariesCard
            t={t}
            state={state.libraries}
            onRefresh={props.refreshLibraries}
            onAskRemove={props.askRemove}
            onCancelRemove={props.cancelRemove}
            onConfirmRemove={props.confirmRemove}
          />
        </details>

        {daemon ? (
          <SetupCard
            t={t}
            state={state}
            daemon={daemon}
            disabled={disabled}
            onRun={props.runSetup}
          />
        ) : null}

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
