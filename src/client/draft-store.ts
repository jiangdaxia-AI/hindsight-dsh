/**
 * The unsaved settings draft, mirrored into `sessionStorage` for one tab.
 *
 * Why this exists: the host owns the Settings dialog and closes it unconditionally (header button,
 * mask click, Escape), and it renders only the active section — so the section component is
 * unmounted on every close. The controller, by contrast, is created once per page load and keeps
 * the draft, but a PAGE RELOAD at that moment would discard it with no prompt. This module is the
 * durable half of the plugin-only guard: the controller writes its exact edits here after every
 * change, and a fresh controller restores them.
 *
 * Deliberately NOT stored:
 *   - the bearer token (`apiToken` is never in `formFields`, and is checked again below);
 *   - a bank/endpoint confirmation (`bankIdConfirmed`/`apiUrlConfirmed`) — a restored confirmation
 *     is consent the user never gave in this page, so a restored move asks again;
 *   - `pending`: an open question is transient UI state, not a draft.
 *
 * The store is optional: `sessionStorage` is missing in SSR/tests or may throw (private mode,
 * quota). Every access is best-effort; a draft that cannot be persisted must never break the page.
 */
import { NAMESPACE } from "../fields";

/** One value the page stages itself (a switch or a select), never an object. */
export type DraftScalar = string | number | boolean;

/** The exact user edits this page can restore. */
export interface DraftRecord {
  /** Form fields the user typed into: `[field, text]`, in edit order. */
  edits: Array<[string, string]>;
  /** Form fields explicitly reset to their factory default. */
  resets: string[];
  /** Switches/selects staged by the controller: `[field, value]`. */
  staged: Array<[string, DraftScalar]>;
  /** When the draft was written, so a stale one is not replayed days later. */
  savedAt: number;
  /**
   * The settings revision (and layer) it belongs to.
   *
   * A draft written against another revision describes switches for a document that has since
   * changed — restoring it would apply one profile's choices to another's configuration.
   */
  fingerprint: string;
}

/** How long a draft stays valid: one working day, not forever. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1_000;

/** Which fields may be restored: supplied by the controller so the whitelist lives in one place. */
export interface DraftPolicy {
  formFields: ReadonlySet<string>;
  stagedFields: ReadonlySet<string>;
}

/** Namespaced so two plugin versions (or two settings namespaces) cannot read each other's draft. */
export const DRAFT_STORAGE_KEY = `${NAMESPACE}:settings-draft:v2`;

/** A draft is a handful of fields; this bound keeps a corrupted/tampered payload small. */
const MAX_ENTRIES = 32;

function sessionStore(): Storage | undefined {
  try {
    return typeof globalThis.sessionStorage === "undefined" ? undefined : globalThis.sessionStorage;
  } catch {
    // Access itself can throw when storage is disabled for the origin.
    return undefined;
  }
}

function isScalar(value: unknown): value is DraftScalar {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean";
}

function sanitizeEdits(raw: unknown, policy: DraftPolicy): Array<[string, string]> {
  if (!Array.isArray(raw)) return [];
  const out: Array<[string, string]> = [];
  for (const entry of raw.slice(0, MAX_ENTRIES)) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [field, text] = entry;
    if (typeof field !== "string" || typeof text !== "string") continue;
    if (!policy.formFields.has(field)) continue;
    out.push([field, text]);
  }
  return out;
}

function sanitizeStaged(raw: unknown, policy: DraftPolicy): Array<[string, DraftScalar]> {
  if (!Array.isArray(raw)) return [];
  const out: Array<[string, DraftScalar]> = [];
  for (const entry of raw.slice(0, MAX_ENTRIES)) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [field, value] = entry;
    if (typeof field !== "string" || !policy.stagedFields.has(field)) continue;
    if (!isScalar(value)) continue;
    out.push([field, value]);
  }
  return out;
}

function sanitizeResets(raw: unknown, policy: DraftPolicy): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const field of raw.slice(0, MAX_ENTRIES)) {
    if (typeof field !== "string" || !policy.formFields.has(field) || out.includes(field)) continue;
    out.push(field);
  }
  return out;
}

/**
 * Read the tab's draft. A missing, unreadable, malformed or foreign-version record is `undefined`:
 * a stale draft is a convenience, never a reason the settings page cannot open.
 */
export function loadDraft(policy: DraftPolicy): DraftRecord | undefined {
  const storage = sessionStore();
  if (!storage) return undefined;
  let parsed: unknown;
  try {
    const raw = storage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return undefined;
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const record = parsed as {
    version?: unknown;
    edits?: unknown;
    resets?: unknown;
    staged?: unknown;
    savedAt?: unknown;
    fingerprint?: unknown;
  };
  // A record from the previous shape has no timestamp or fingerprint to judge, so it is not restored:
  // an unvalidated draft is exactly the cross-revision switch flip this version exists to stop.
  if (record.version !== 2) return undefined;
  if (typeof record.savedAt !== "number" || !Number.isFinite(record.savedAt)) return undefined;
  if (typeof record.fingerprint !== "string" || record.fingerprint === "") return undefined;
  const edits = sanitizeEdits(record.edits, policy);
  const resets = sanitizeResets(record.resets, policy).filter((field) =>
    edits.some(([edited]) => edited === field)
  );
  const staged = sanitizeStaged(record.staged, policy);
  return edits.length || staged.length
    ? { edits, resets, staged, savedAt: record.savedAt, fingerprint: record.fingerprint }
    : undefined;
}

/**
 * Replace the tab's draft. An empty draft removes the key, so a completed or discarded edit leaves
 * nothing behind for the next page load to resurrect.
 */
export function storeDraft(record: DraftRecord, policy: DraftPolicy): void {
  const storage = sessionStore();
  if (!storage) return;
  const edits = sanitizeEdits(record.edits, policy);
  const resets = sanitizeResets(record.resets, policy).filter((field) =>
    edits.some(([edited]) => edited === field)
  );
  const staged = sanitizeStaged(record.staged, policy);
  try {
    if (!edits.length && !staged.length) {
      storage.removeItem(DRAFT_STORAGE_KEY);
      return;
    }
    storage.setItem(
      DRAFT_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        edits,
        resets,
        staged,
        savedAt: record.savedAt,
        fingerprint: record.fingerprint,
      })
    );
  } catch {
    // Quota exceeded / storage disabled: the in-memory draft is still correct.
  }
}

/** Drop the tab's draft after a successful save or an explicit discard. */
export function clearDraft(): void {
  try {
    sessionStore()?.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Best-effort, like every other access here.
  }
}
