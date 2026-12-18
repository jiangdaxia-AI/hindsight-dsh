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

/** Reject malformed supplied values even while disabled; never silently expand a resource bound. */
export function attentionSettingsOf(raw: Partial<Record<keyof AttentionSettings, unknown>>): AttentionSettings {
  const result = { ...ATTENTION_DEFAULTS };
  const fail = (key: string): never => { throw new Error(`Invalid Session Attention setting: ${key}`); };
  if (raw.contextualAttentionEnabled !== undefined) {
    if (typeof raw.contextualAttentionEnabled !== "boolean") fail("contextualAttentionEnabled");
    result.contextualAttentionEnabled = raw.contextualAttentionEnabled as boolean;
  }
  for (const key of Object.keys(ATTENTION_LIMITS) as (keyof typeof ATTENTION_LIMITS)[]) {
    const value = raw[key];
    if (value === undefined) continue;
    const { min, max } = ATTENTION_LIMITS[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) fail(key);
    result[key] = value as number;
  }
  for (const key of ["contextualAttentionEndpoint", "contextualAttentionModel", "contextualAttentionApiKey"] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > (key === "contextualAttentionModel" ? 256 : key === "contextualAttentionApiKey" ? 8192 : 2048)) fail(key);
    if (/[\r\n]/.test(value as string)) fail(key);
    result[key] = (value as string).trim();
  }
  try {
    const url = new URL(result.contextualAttentionEndpoint);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !/^\/v1\/?$/.test(url.pathname)) fail("contextualAttentionEndpoint");
  } catch { fail("contextualAttentionEndpoint"); }
  if (!result.contextualAttentionModel || /[\r\n]/.test(result.contextualAttentionModel)) fail("contextualAttentionModel");
  if (/[\r\n]/.test(result.contextualAttentionApiKey)) fail("contextualAttentionApiKey");
  result.contextualAttentionFocusEntries = Math.min(result.contextualAttentionFocusEntries, result.contextualAttentionMaxEntries);
  result.contextualAttentionSelectedEntries = Math.max(result.contextualAttentionFocusEntries, Math.min(result.contextualAttentionSelectedEntries, result.contextualAttentionMaxEntries));
  return result;
}
