/** Flat, independently owned automatic-recall preferences. No legacy aliases. */
export const AUTORECALL_DEPTHS = ["off", "low", "mid", "high"] as const;
export const AUTORECALL_TRIGGERS = {
  contextualTriggerNewUser: "New user text",
  contextualTriggerNewAssistant: "New assistant text",
  contextualTriggerToolTitle: "New tool title",
  contextualTriggerFirstNonempty: "First nonempty context",
  contextualTriggerWindowRenewal: "Window renewal",
  contextualTriggerNewEntries: "New entries threshold",
  contextualTriggerStepEnd: "Step end",
  contextualTriggerTurnEnd: "Turn end",
} as const;
export interface AutorecallSettings {
  contextualEnabled: boolean;
  contextualMinFinalScoreEnabled: boolean; contextualMinFinalScore: number;
  contextualUserText: boolean; contextualAssistantText: boolean; contextualToolTitle: boolean;
  contextualQueryChars: number;
  contextualTriggerNewUser: AutorecallDepth; contextualTriggerNewAssistant: AutorecallDepth;
  contextualTriggerToolTitle: AutorecallDepth; contextualTriggerFirstNonempty: AutorecallDepth;
  contextualTriggerWindowRenewal: AutorecallDepth; contextualTriggerNewEntries: AutorecallDepth;
  contextualTriggerStepEnd: AutorecallDepth; contextualTriggerTurnEnd: AutorecallDepth;
  contextualRenewalPercent: number; contextualNewEntries: number;
}
export type AutorecallDepth = (typeof AUTORECALL_DEPTHS)[number];
export const AUTORECALL_DEFAULTS: AutorecallSettings = {
  contextualMinFinalScoreEnabled: false, contextualMinFinalScore: 0,
  contextualEnabled: false, contextualUserText: true, contextualAssistantText: true, contextualToolTitle: true,
  contextualQueryChars: 2000,
  contextualTriggerNewUser: "off", contextualTriggerNewAssistant: "off", contextualTriggerToolTitle: "off",
  contextualTriggerFirstNonempty: "off", contextualTriggerWindowRenewal: "off", contextualTriggerNewEntries: "off",
  contextualTriggerStepEnd: "off", contextualTriggerTurnEnd: "off", contextualRenewalPercent: 100, contextualNewEntries: 3,
};
export const AUTORECALL_SWITCHES = ["contextualMinFinalScoreEnabled", "contextualEnabled", "contextualUserText", "contextualAssistantText", "contextualToolTitle"] as const;
export const AUTORECALL_NUMBERS = ["contextualMinFinalScore", "contextualQueryChars", "contextualRenewalPercent", "contextualNewEntries"] as const;
export const AUTORECALL_KEYS = [...AUTORECALL_SWITCHES, ...AUTORECALL_NUMBERS, ...Object.keys(AUTORECALL_TRIGGERS) as (keyof typeof AUTORECALL_TRIGGERS)[]] as const;
export function autorecallOf(raw: Partial<Record<keyof AutorecallSettings, unknown>>): AutorecallSettings {
  // Invalid enabled floors must not silently become zero (an effectively unfiltered search).
  // Omitted floors intentionally use the documented zero default.
  for (const [enabled, field, stage] of [
    ["contextualMinFinalScoreEnabled", "contextualMinFinalScore", "final"],
  ] as const) {
    const floor = raw[field];
    if (raw[enabled] === true && floor !== undefined &&
        (typeof floor !== "number" || !Number.isFinite(floor) || floor < 0)) {
      throw new Error(`Enabled contextual minimum ${stage} score must be finite (≥0)`);
    }
  }
  const result = { ...AUTORECALL_DEFAULTS };
  for (const key of AUTORECALL_SWITCHES) if (typeof raw[key] === "boolean") result[key] = raw[key];
  for (const key of Object.keys(AUTORECALL_TRIGGERS) as (keyof typeof AUTORECALL_TRIGGERS)[]) {
    if (AUTORECALL_DEPTHS.includes(raw[key] as AutorecallDepth)) result[key] = raw[key] as AutorecallDepth;
  }
  for (const key of AUTORECALL_NUMBERS) {
    const score = key === "contextualMinFinalScore";
    const v = raw[key]; const min = score ? 0 : key === "contextualQueryChars" ? 18 : 1;
    const max = key === "contextualMinFinalScore" ? Infinity : score ? 1 : key === "contextualQueryChars" ? 100000 : key === "contextualRenewalPercent" ? 100 : 1000;
    if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max && (score || key === "contextualRenewalPercent" || Number.isSafeInteger(v))) result[key] = v;
  }
  return result;
}
