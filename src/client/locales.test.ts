/**
 * The dictionaries as one contract.
 *
 * `t` is typed `(key: string) => string`, so a missing key compiles and then renders as the key
 * itself (or an empty line). The audit found exactly that: `backgroundRecallCaveat` was rendered
 * under a switch in every locale, and five token-cap errors asked for `invalid.<field>` keys that
 * never existed. This test compares the three dictionaries with each other, with every static key
 * the page asks for, and with the dynamic key families the controls enumerate.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "./locales";
import {
  AUTO_INJECT_MODES,
  RECALL_BUDGETS,
  RECALL_CHANNEL_DEPTHS,
  RECALL_TYPE_COMBOS,
  REHYDRATE_MODES,
  SERVER_MODES,
  LOG_LEVELS,
} from "../fields";

const LOCALES = ["en", "zh", "ru"] as const;
type Locale = (typeof LOCALES)[number];

/** Every dictionary, keyed by locale, as a plain string map. */
function dictionary(locale: Locale): Record<string, string> {
  return DICTIONARIES[locale] as unknown as Record<string, string>;
}

/** Placeholders such as `{n}` and `{name}`, in the order they appear. */
function placeholders(value: string): string[] {
  return [...value.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]!).sort();
}

/** The source files whose static `t("...")` calls the dictionaries must answer. */
function staticKeys(): string[] {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const source = readFileSync(`${here}HindsightSection.tsx`, "utf8");
  return [...source.matchAll(/\bt\(\s*"([^"]+)"/g)].map((match) => match[1]!);
}

/** The dynamic families the page spells with a template literal. */
function dynamicKeys(): string[] {
  const keys: string[] = [];
  for (const mode of SERVER_MODES) keys.push(`serverMode.${mode}`);
  for (const mode of AUTO_INJECT_MODES) keys.push(`autoInject.${mode}`);
  for (const mode of REHYDRATE_MODES) keys.push(`rehydrateMode.${mode}`);
  for (const level of LOG_LEVELS) keys.push(`logLevel.${level}`);
  for (const combo of RECALL_TYPE_COMBOS) keys.push(`recallTypes.${combo}`);
  for (const budget of RECALL_BUDGETS) keys.push(`recallBudget.${budget}`);
  for (const depth of RECALL_CHANNEL_DEPTHS) keys.push(`channelDepth.${depth}`);
  for (const chip of ["factory", "inherited", "page", "page-default", "resolved", "unknown"]) {
    keys.push(`chip.${chip}`);
  }
  for (const step of ["uv", "model", "service"]) keys.push(`setupStep.${step}`);
  for (const reason of ["ok", "uv-missing", "model-missing", "unhealthy", "not-daemon", "error"]) {
    keys.push(`setupReason.${reason}`);
  }
  for (const view of ["overview", "memory", "connection", "diagnostics"]) keys.push(`view.${view}`);
  return keys;
}

describe("the three dictionaries", () => {
  it("ship the same keys, with no empty text", () => {
    const english = Object.keys(dictionary("en")).sort();
    for (const locale of LOCALES) {
      const entries = dictionary(locale);
      expect({ locale, keys: Object.keys(entries).sort() }).toEqual({ locale, keys: english });
      const empty = english.filter((key) => String(entries[key] ?? "").trim() === "");
      expect({ locale, empty }).toEqual({ locale, empty: [] });
    }
  });

  it("keep every placeholder identical across locales", () => {
    const english = dictionary("en");
    for (const key of Object.keys(english)) {
      const expected = placeholders(english[key]!);
      for (const locale of LOCALES) {
        expect({ locale, key, params: placeholders(dictionary(locale)[key]!) }).toEqual({
          locale,
          key,
          params: expected,
        });
      }
    }
  });

  it("answer every static t(\"...\") call in the page, including the two the audit lost", () => {
    const english = dictionary("en");
    const referenced = [...new Set([...staticKeys(), ...dynamicKeys()])].sort();
    const missing = referenced.filter((key) => english[key] === undefined);
    expect(missing).toEqual([]);
    // Named explicitly: these two absences were user-visible findings (UI-06, UI-08), and a generic
    // "all static keys resolve" check must not be able to pass while they are gone.
    expect(english.backgroundRecallCaveat).toBeTruthy();
    expect(english["invalid.tokens"]).toBeTruthy();
    for (const locale of LOCALES) {
      expect({ locale, value: dictionary(locale).backgroundRecallCaveat }).not.toEqual({ locale, value: undefined });
      expect({ locale, value: dictionary(locale)["invalid.tokens"] }).not.toEqual({ locale, value: undefined });
    }
  });

  it("names the all-off fact and the setup action in every locale", () => {
    for (const locale of LOCALES) {
      const copy = dictionary(locale);
      expect(copy.allChannelsOff).toBeTruthy();
      expect(copy.enableAndSetUp).toBeTruthy();
      expect(copy.checkAgain).toBeTruthy();
      expect(copy["view.overview"]).toBeTruthy();
    }
  });

  it("names a resolved value by what it is, and warns about the restart in every locale", () => {
    // «Разрешено» reads as "permitted", not "resolved from a lower layer". The helper beside the
    // chip already says the source is unspecified, so the chip names the value in force instead.
    expect(dictionary("ru")["chip.resolved"]).toBe("Действующее значение");
    for (const locale of LOCALES) {
      const copy = dictionary(locale);
      expect({ locale, warning: copy.llmChoiceRestartHint }).not.toEqual({ locale, warning: undefined });
      expect({ locale, staging: copy.confirmStagingHint }).not.toEqual({ locale, staging: undefined });
    }
  });
});
