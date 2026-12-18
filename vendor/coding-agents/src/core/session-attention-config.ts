/** Flat opt-in settings for bounded, session-local embedding attention. No network activity. */
export interface AttentionSettings {
  contextualAttentionEnabled: boolean;
  contextualAttentionEndpoint: string;
  contextualAttentionModel: string;
  contextualAttentionApiKey: string;
  contextualAttentionTimeoutMs: number;
  contextualAttentionMaxEntries: number;
  contextualAttentionFocusEntries: number;
  contextualAttentionSelectedEntries: number;
}
export const ATTENTION_DEFAULTS: AttentionSettings = {
  contextualAttentionEnabled: false,
  contextualAttentionEndpoint: "http://127.0.0.1:8891/v1",
  contextualAttentionModel: "qwen3-embedding-0.6b-q8",
  contextualAttentionApiKey: "",
  contextualAttentionTimeoutMs: 10000,
  contextualAttentionMaxEntries: 256,
  contextualAttentionFocusEntries: 3,
  contextualAttentionSelectedEntries: 12,
};
export const ATTENTION_LIMITS = {
  contextualAttentionTimeoutMs: { min: 100, max: 60000 },
  contextualAttentionMaxEntries: { min: 1, max: 512 },
  contextualAttentionFocusEntries: { min: 1, max: 16 },
  contextualAttentionSelectedEntries: { min: 1, max: 64 },
} as const;
export const ATTENTION_KEYS = Object.keys(ATTENTION_DEFAULTS) as (keyof AttentionSettings)[];

/** Safe field-level codes shared by form and runtime. Never include submitted values. */
export function attentionValidationErrors(raw: Partial<Record<keyof AttentionSettings, unknown>>, validateRelations = true): Partial<Record<keyof AttentionSettings, string>> {
  const errors: Partial<Record<keyof AttentionSettings, string>> = {};
  const merged = { ...ATTENTION_DEFAULTS, ...Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined)) };
  if (typeof merged.contextualAttentionEnabled !== "boolean") errors.contextualAttentionEnabled = "invalid";
  for (const key of Object.keys(ATTENTION_LIMITS) as (keyof typeof ATTENTION_LIMITS)[]) {
    const value = merged[key], { min, max } = ATTENTION_LIMITS[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) errors[key] = "invalid";
  }
  for (const key of ["contextualAttentionEndpoint", "contextualAttentionModel", "contextualAttentionApiKey"] as const) {
    const value = merged[key], max = key === "contextualAttentionModel" ? 256 : key === "contextualAttentionApiKey" ? 8192 : 2048;
    if (typeof value !== "string" || value.length > max || /[\r\n]/.test(value)) errors[key] = "invalid";
  }
  if (!errors.contextualAttentionEndpoint) {
    try {
      const url = new URL(merged.contextualAttentionEndpoint.trim());
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !/^\/v1\/?$/.test(url.pathname)) errors.contextualAttentionEndpoint = "invalid";
    } catch { errors.contextualAttentionEndpoint = "invalid"; }
  }
  if (!errors.contextualAttentionModel && !merged.contextualAttentionModel.trim()) errors.contextualAttentionModel = "invalid";
  if (validateRelations && !errors.contextualAttentionFocusEntries && !errors.contextualAttentionSelectedEntries && merged.contextualAttentionFocusEntries > merged.contextualAttentionSelectedEntries) errors.contextualAttentionFocusEntries = "focusExceedsSelected";
  if (validateRelations && !errors.contextualAttentionSelectedEntries && !errors.contextualAttentionMaxEntries && merged.contextualAttentionSelectedEntries > merged.contextualAttentionMaxEntries) errors.contextualAttentionSelectedEntries = "selectedExceedsHistory";
  return errors;
}

/** Reject malformed supplied values even while disabled; never silently rewrite entry bounds. */
export function attentionSettingsOf(raw: Partial<Record<keyof AttentionSettings, unknown>>, validateRelations = true): AttentionSettings {
  const errors = attentionValidationErrors(raw, validateRelations);
  const invalid = Object.keys(errors)[0];
  if (invalid) throw new Error(`Invalid Session Attention setting: ${invalid} (${errors[invalid as keyof AttentionSettings]})`);
  const result = { ...ATTENTION_DEFAULTS };
  for (const key of ATTENTION_KEYS) {
    if (raw[key] === undefined) continue;
    (result as unknown as Record<string, unknown>)[key] = typeof raw[key] === "string" ? (raw[key] as string).trim() : raw[key];
  }
  return result;
}
