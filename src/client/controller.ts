/**
 * The settings page's state machine, with no React in it.
 *
 * Two kinds of control meet here. Text, number and secret fields go through the host's
 * `SettingsFormModel`, which owns staging, the override badge, revision fences and the write order.
 * Switches and selects have no descriptor of that kind in the shipped UI library — there is no
 * `settingsSwitchField`, and inventing one would depend on an API that does not exist — so they are
 * staged HERE, in one map keyed by field name, and committed by the same Save button as one atomic
 * mutation. The projection below flattens both into the single snapshot the component renders, which
 * is also what makes `dirty` account for either kind.
 */
import {
  type FieldState,
  type FormShell,
  SettingsFormModel,
  settingsNumberField,
  settingsTextField,
  type SettingsOp,
  type SettingsScope,
  type SnapshotStore,
} from "@deepseek-ai/dsh-client-ui-primitives";
import {
  DEFAULT_AUTO_RECALL,
  DEFAULT_SETTINGS,
  FIELD_LIMITS,
  MAX_RECALL_TOOL_TOKENS,
  NUMBER_FIELDS,
  NAMESPACE,
  parseOwnedFields,
  SECRET_FIELD,
  isRuntimeKey,
  llmChoiceKey,
  parseLlmChoice,
  recallOptionsBaseOf,
  recallTypesExpressible,
  RECALL_CHANNEL_FIELDS,
  serializeOwnedFields,
} from "../fields";
import {
  CONFIG_CLIENT_ROUTE,
  parseEffectiveConfig,
  type EffectiveConfigPayload,
} from "../config-contract";
import {
  LIBRARY_CLIENT_ROUTE,
  parseLibrariesResponse,
  type LibrariesResponse,
  type LibraryRow,
} from "../library-contract";
import { parseSetupStatus, type SetupStatus } from "../setup-types";
import { clearDraft, DRAFT_TTL_MS, loadDraft, storeDraft, type DraftScalar } from "./draft-store";

/** How long the page waits before asking for the effective config again. */
export const EFFECTIVE_RETRY_MS = 1_500;
/** Additional reads after a transient failure — bounded, so a dead host is not polled forever. */
export const EFFECTIVE_RETRY_LIMIT = 1;

/** One row of the shared settings-describe mirror, as the browser receives it. */
interface DescribeRow {
  ns?: string;
  /** Presence markers for `role('secret')` fields: the literal never crosses the wire. */
  secrets?: Array<{ path?: unknown; set?: unknown }>;
}

/**
 * What the library list is showing right now.
 *
 * `unavailable` is deliberately its own state rather than another error line: it is what a page from
 * this build sees against a host half from the previous one (whose connection service has no such
 * route), and the two call for different words — one says "restart", the other says "retry".
 */
export interface LibrariesState {
  status: "idle" | "loading" | "ready" | "unavailable" | "error";
  rows: LibraryRow[];
  /** Why the last attempt failed, when it did. */
  error: string | undefined;
  /** The server the last successful listing came from. */
  endpoint: string | undefined;
  /** How many banks on the server are outside this profile's managed set. */
  hidden: number;
  /** The bank a delete is being confirmed for; the confirmation is open while this is set. */
  confirming: string | undefined;
  /** The bank a delete is in flight for, so its own button can show that and not others. */
  deleting: string | undefined;
  /**
   * The name of the bank just removed, so the card can say the action landed.
   *
   * The LABEL rather than the id: by the time this is shown the row is gone from the listing, so
   * there is nothing left to look the name up in.
   */
  removedLabel: string | undefined;
}

/** The mirror face `ctx.configForms.describe()` returns. */
interface DescribeMirror {
  getSnapshot(): { view?: { namespaces?: DescribeRow[] } };
  subscribe(listener: () => void): () => void;
}

/** The slice of the browser plugin context this page needs. */
export interface CardContext {
  configForms: {
    get(namespace: string): SettingsScope;
    describe?(): DescribeMirror;
  };
}

/** Everything the section component renders, in one snapshot. */
export interface CardState extends FormShell {
  serverMode: string;
  autoInject: string;
  autoInjectEveryTurn: boolean;
  /** Raw recall asked without holding the first step; delivered on a later step of the same turn. */
  backgroundRecall: boolean;
  /** How long one step may wait for retrieval; the field is empty until the page writes one. */
  injectTimeoutMs: FieldState;
  /** Automatic recall: fact classes, depth and fact-text cap (the `recallOptions` the page renders). */
  autoRecallTypes: string;
  autoRecallBudget: string;
  autoRecallMaxTokens: FieldState;
  /** Explicit `hindsight_recall_facts` policy — independent of the automatic knobs above. */
  recallToolBudget: string;
  recallToolMaxTokens: FieldState;
  /** The three independent automatic channels: their depths and their own caps. */
  syncRecallDepth: string;
  syncRecallMaxTokens: FieldState;
  backgroundPromptDepth: string;
  backgroundPromptMaxTokens: FieldState;
  backgroundAssistantDepth: string;
  backgroundAssistantMaxTokens: FieldState;
  /**
   * The configuration memory is ACTUALLY using, read from the host's resolved config.
   *
   * Undefined until the read lands (or when a host half from before this feature has no route):
   * the page then falls back to the settings document, which is what it showed before.
   */
  effective: EffectiveConfigPayload | undefined;
  /**
   * The plugin's own schema defaults, as a value the page can name separately from {@link effective}.
   *
   * The same object `settings.ts` takes every `.default()` from. It is NOT the user's bank, URL or
   * recall budget: those are the effective values above, and conflating the two is what made a
   * Reset link copy the current configuration back into the field.
   */
  factoryDefaults: Readonly<Record<string, unknown>>;
  /** Form fields this page has explicitly reset to their factory default and not saved/discarded. */
  factoryResets: string[];
  rehydrateMode: string;
  logLevel: string;
  enabled: boolean;
  /** The master switch as the configuration in force has it, ignoring the draft. */
  enabledInForce: boolean;
  /** True when the user staged the switch off and has not saved it yet. */
  enabledStagedOff: boolean;
  retainSessions: boolean;
  compactionAware: boolean;
  codeFactEnabled: boolean;
  autoSeed: boolean;
  optInOnly: boolean;
  apiUrl: FieldState;
  apiPort: FieldState;
  uvDir: FieldState;
  bankId: FieldState;
  bankIdTemplate: FieldState;
  apiToken: FieldState;
  /** Which of dsh's models the daemon uses: "" follows dsh, otherwise "route::model". */
  llmChoice: string;
  /** The choices the host half published, empty when it could not read dsh's configuration. */
  llmChoices: Array<{ route: string; model: string }>;
  /** True when the stored choice names a model the host no longer offers. */
  llmChoiceStale: boolean;
  /** The host half's last one-click setup result, or undefined while it has never run. */
  setup: SetupStatus | undefined;
  /** True between this page asking for a setup and the host half saying anything about it. */
  setupPending: boolean;
  /** True when that request got no answer at all — the host half is not there to do the work. */
  setupUnanswered: boolean;
  /**
   * True when the request could not even be written.
   *
   * The upgrade path, and the reason this is a state instead of a swallowed error: a page from a
   * newer build talks to a host half still running the older Config schema, which has no
   * `setupRequest` field and refuses the write. Nothing is pending, nothing will answer, and the
   * only fix is a restart — so the page has to say so.
   */
  setupUnavailable: boolean;
  /** When the request was made, on this page's clock, so the card can count the wait. */
  setupStartedAt: number | undefined;
  apiTokenConfigured: boolean;
  /** False while the Host has not said: the controls then avoid claiming either state. */
  apiTokenKnown: boolean;
  /** The project libraries on the server, and the state of the one action that removes one. */
  libraries: LibrariesState;
  /** Result of the manual reachability probe (Diagnostics). */
  check: EndpointCheck;
  /**
   * A staged change that moves memory somewhere else and needs an explicit confirmation:
   * switching the connection mode, or renaming the bank a session writes to.
   */
  pending: PendingSwitch | undefined;
  /** When the last save landed, so the page can say "Saved" instead of staying silent. */
  savedAt: number | undefined;
  /**
   * What the last Save actually did.
   *
   * `no-change` is its own value because a Save that planned no write must never borrow the word
   * "Saved": the old page set `savedAt` unconditionally, so pressing Save on an untouched form
   * reported a save that never happened (G-04).
   */
  saveNote: "saved" | "no-change" | undefined;
  /** Why Save is refusing right now: an unanswered move, or a field outside its bounds. */
  saveBlocked: "pending" | "invalid" | "readonly" | "endpoint" | "stale" | "conflict" | undefined;
  /** A confirmed revision conflict, with the comparison the user must review. */
  saveConflict: SaveConflict | undefined;
  /** True between an accepted save and the fresh effective read that confirms it. */
  effectiveStale: boolean;
  /** Fields whose text is outside its schema bounds; named so the control can mark itself. */
  invalidFields: string[];
  /**
   * How far the read of the configuration in force has got.
   *
   * `loading` is the first frame, `older-host` is the 404 of a build without the route,
   * `unreadable` is a host that failed the read, and `unknown` is an answer that was not this
   * route's payload. The page words each one differently instead of opening on "could not read".
   */
  effectiveRead: "loading" | "ready" | "older-host" | "unreadable" | "unknown";
  /** Keys the effective payload did not carry, so the page says "unknown" rather than "0"/"off". */
  unknownEffective: string[];
  /**
   * The settings this page supplies, as the explicit manifest.
   *
   * Empty for a page that has saved nothing, and for a document an OLDER build adopted as a whole
   * (there the effective `source` is `page`). The status card uses it to say where the values come
   * from instead of claiming "nothing was saved" after a one-field save.
   */
  ownedFields: string[];
  /** True when this controller restored unsaved edits from an earlier page load. */
  draftRestored: boolean;
  /**
   * True when the last save made this page supply fields it did not supply before.
   *
   * The note it drives names exactly that consequence. It is NOT the consent for a save: a save
   * writes only the fields the user changed, and this says so after the fact (G-11).
   */
  adoptedNow: boolean;
  /** True while the user asked to remove the stored token and the unset has not landed. */
  tokenRemovalPending: boolean;
}

/** The reachability probe's state. Never a live poll: a settings page asks when asked. */
export interface EndpointCheck {
  status: "idle" | "checking" | "ok" | "error";
  at: number | undefined;
  error: string | undefined;
}

/** A change that is staged but not applied until the user confirms it. */
export interface PendingSwitch {
  field: "serverMode" | "bankId" | "apiUrl" | "bankIdTemplate" | "optInOnly";
  from: string;
  to: string;
  /** Other target dimensions changing in the same write (display-safe). */
  also?: { field: Exclude<PendingSwitch["field"], "optInOnly">; from: string; to: string }[];
}

/** One affected field in a revision-conflict comparison: staged, typed or reset. */
export interface SaveConflictRow {
  field: string;
  /** The value the page showed when the first edit was made. */
  before: unknown;
  /** The value the saved document holds now (the effective read is refreshed in parallel). */
  now: unknown;
  /** The user's unsaved value. */
  draft: unknown;
}

/**
 * A CONFIRMED revision mismatch — never a plain refusal.
 *
 * `scope.mutate` returns a boolean, so the page can only name a conflict when it also sees the
 * document's revision move away from the one its first edit was based on. The draft is kept; the
 * two actions are reads (re-read / discard), never a silent rebase.
 */
export interface SaveConflict {
  baseRevision?: number;
  currentRevision?: number;
  rows: SaveConflictRow[];
}

/** Booleans and enums, whose values are plain scalars this page stages itself. */
const STAGED_FIELDS = [
  "serverMode",
  "autoInject",
  "autoRecallTypes",
  "autoRecallBudget",
  "recallToolBudget",
  "syncRecallDepth",
  "backgroundPromptDepth",
  "backgroundAssistantDepth",
  "rehydrateMode",
  "logLevel",
  "llmChoice",
  "enabled",
  "autoInjectEveryTurn",
  "backgroundRecall",
  "retainSessions",
  "compactionAware",
  "codeFactEnabled",
  "autoSeed",
  "optInOnly",
] as const;

/**
 * The three automatic-recall keys, claimed as one unit.
 *
 * `recallOptions` is a single object on the wire, so a save that supplied only one of them would
 * REPLACE the other two with nothing. They are therefore written together, each at the value
 * already in force, so the claim changes nothing until the user edits one.
 */
const RECALL_AUTO_FIELDS = ["autoRecallTypes", "autoRecallBudget", "autoRecallMaxTokens"] as const;

/** Fields the host form model owns, in the order the page shows them. */
const FORM_FIELDS = [
  "apiUrl",
  "apiPort",
  "uvDir",
  "bankId",
  "bankIdTemplate",
  "injectTimeoutMs",
  "autoRecallMaxTokens",
  "recallToolMaxTokens",
  "syncRecallMaxTokens",
  "backgroundPromptMaxTokens",
  "backgroundAssistantMaxTokens",
] as const;

/**
 * What a tab may restore after a reload.
 *
 * `serverMode` is deliberately absent from the staged set: picking a mode is a MOVE, and the mode
 * control has no save-time value check of its own — it relies on the confirmation raised when the
 * pick happens. That confirmation is not a draft (restoring it would restore consent nobody gave in
 * this page), so restoring the pick alone would let Save move memory without asking. Bank and
 * endpoint edits ARE restored, because Save re-checks their value against the confirmation.
 */
const DRAFT_POLICY = {
  formFields: new Set<string>(FORM_FIELDS),
  stagedFields: new Set<string>(STAGED_FIELDS.filter((field) => field !== "serverMode")),
} as const;

const TARGET_FIELDS = ["bankId", "bankIdTemplate", "apiUrl", "serverMode"] as const;

/** Display only the public endpoint; a malformed URL is not safe to echo. */
function endpointLabel(value: string): string {
  if (!value) return "";
  try { return new URL(value).origin; } catch { return "—"; }
}

function isNumericField(field: string): field is (typeof NUMBER_FIELDS)[number] {
  return (NUMBER_FIELDS as readonly string[]).includes(field);
}

export class HindsightCardController {
  private readonly form: SettingsFormModel;
  private readonly store: SnapshotStore<CardState>;
  /** Staged values for the fields the form model has no descriptor for. */
  private readonly staged = new Map<string, unknown>();
  private saving = false;
  private failed = false;
  /** When this page last asked for a setup, to tell "not answered yet" from "never asked". */
  private setupRequestedAt: number | undefined;
  /**
   * The timer that ends an unanswered setup claim.
   *
   * `setupUnanswered` is computed from `Date.now()` inside `projection()`, but a projection only
   * runs when something PUBLISHES — and a host that never answers is a host that never publishes
   * again. Without this timer the "not responding" state the page promises could never appear: the
   * snapshot would sit on `setupPending: true` forever, which is exactly the stuck lie the state
   * exists to stop. One timer per request, cancelled when the request resolves.
   */
  private setupAnswerTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set when the host refused the request write itself: an older host half, before a restart. */
  private setupWriteFailed = false;
  /** field -> whether the Host reports a stored value at that secret path. */
  private readonly secretConfigured = new Map<string, boolean>();
  /** Whether the Host sent presence markers at all: absence is not "not configured". */
  private secretKnown = false;
  /** The library list, owned here because it outlives any single render of the card. */
  private readonly libraries: LibrariesState = {
    status: "idle",
    rows: [],
    error: undefined,
    endpoint: undefined,
    hidden: 0,
    confirming: undefined,
    deleting: undefined,
    removedLabel: undefined,
  };
  /** Which library request owns the card; an older answer landing late is dropped. */
  private libraryGeneration = 0;
  /** The configuration in force, as the host resolved it for a session. Read-only. */
  private effectiveConfig: EffectiveConfigPayload | undefined;
  /** One read per page: a trip away and back does not re-ask the host. */
  private effectiveRequested = false;
  /** Reads spent on retrying a transient failure — bounded by EFFECTIVE_RETRY_LIMIT. */
  private effectiveFailures = 0;
  /** The pending retry, so `dispose` can cancel it with the page. */
  private effectiveTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Set by `dispose`. The read is fire-and-forget, so it can still be in flight when the page goes
   * away; a completion that lands afterwards must not arm a timer nobody will clear.
   */
  private disposed = false;
  /** The reachability probe's last answer (Diagnostics). */
  private check: EndpointCheck = { status: "idle", at: undefined, error: undefined };
  /** A connection/bank change waiting for its confirmation. */
  private pending: PendingSwitch | undefined;
  /** When the last save landed. Cleared by the next edit, so "Saved" cannot outlive its save. */
  private savedAt: number | undefined;
  /** What that save did — see `CardState.saveNote`. */
  private saveNote: "saved" | "no-change" | undefined;
  /** Why Save refuses right now — see `CardState.saveBlocked`. */
  private saveBlocked: "pending" | "invalid" | "readonly" | "endpoint" | "stale" | "conflict" | undefined;
  /** Fields outside their bounds, as of the last validation. */
  private invalidFields: string[] = [];
  /** How far the effective read has got; starts loading so the first frame is not an error. */
  private effectiveRead: "loading" | "ready" | "older-host" | "unreadable" | "unknown" = "loading";
  /** True while the last accepted save has not yet been confirmed by a fresh effective read. */
  private effectiveStale = false;
  /**
   * The revision the FIRST unsaved edit was based on.
   *
   * Captured once per draft and passed to `scope.mutate(ops, expectedRevision)`. It is what turns
   * a refused write into a nameable conflict when (and only when) the live revision has moved on.
   */
  private baseRevision: number | undefined;
  /** The value each edited field was in force at the time of its first edit, for the compare. */
  private readonly editBase = new Map<string, unknown>();
  /** A confirmed revision mismatch; cleared by review, discard, or a successful save. */
  private saveConflict: SaveConflict | undefined;
  /** Whether unsaved edits were restored from an earlier page load. */
  private draftRestored = false;
  /** Whether the last save made this page the authoritative layer. */
  private adoptedNow = false;
  /** A token removal is in flight. */
  private tokenRemovalPending = false;
  // Raw signatures are private and never persisted or projected in the confirmation.
  private confirmedTarget: string | undefined;
  private pendingTarget: string | undefined;
  /** One-shot confirmations for choices that are not strings (the opt-in switch). */
  private readonly confirmedFlags = new Set<string>();
  /** Form-field edits as typed, so a reload can restore exactly what the user wrote. */
  private readonly draftEdits = new Map<string, string>();
  /** Form fields explicitly reset to their factory default; suppresses the effective placeholder. */
  private readonly factoryResets = new Set<string>();
  private readonly disposers: Array<() => void> = [];

  constructor(
    private readonly scope: SettingsScope,
    private readonly ctx: CardContext
  ) {
    // Read the presence marker BEFORE the first projection: the store is built from one snapshot,
    // and a read that lands after it would leave the token control claiming "not configured" until
    // something else happened to republish.
    const mirror = this.ctx.configForms.describe?.();
    if (mirror) this.readSecretPresence(mirror);
    this.form = new SettingsFormModel(
      scope,
      [
        settingsTextField("apiUrl"),
        settingsNumberField("apiPort"),
        settingsTextField("uvDir"),
        settingsTextField("bankId"),
        settingsTextField("bankIdTemplate"),
        settingsNumberField("injectTimeoutMs"),
        settingsNumberField("autoRecallMaxTokens"),
        settingsNumberField("recallToolMaxTokens"),
        settingsNumberField("syncRecallMaxTokens"),
        settingsNumberField("backgroundPromptMaxTokens"),
        settingsNumberField("backgroundAssistantMaxTokens"),
      ],
      // The token is never read back to a browser, so it is written through its own callback rather
      // than riding the section write. A blank draft plans no write at all (see the form model's
      // plan), which is exactly "leave the stored token alone".
      [{ field: SECRET_FIELD, write: (text) => this.scope.set(SECRET_FIELD, text) }]
    );
    this.store = this.form.bind(() => this.projection());
    // A reload keeps the tab's unsaved edits. Restoring AFTER the store exists means each restored
    // edit publishes through the same projection as a human edit — and a restored bank/endpoint move
    // still has no confirmation attached (see DraftPolicy).
    this.restoreDraft();
    // The values memory is actually using, read once. Fire-and-forget: the page renders the
    // settings document until this lands, and a host without the route (an older build) simply
    // keeps that rendering. NOT a write — see loadEffective.
    void this.loadEffective();
    if (mirror) {
      this.disposers.push(
        mirror.subscribe(() => {
          this.readSecretPresence(mirror);
          this.publish();
        })
      );
    }
  }

  /** Release the form's subscription, the mirror subscription, and the unanswered-setup timer. */
  dispose(): void {
    this.disposed = true;
    if (this.effectiveTimer !== undefined) {
      clearTimeout(this.effectiveTimer);
      this.effectiveTimer = undefined;
    }
    if (this.setupAnswerTimer !== undefined) {
      clearTimeout(this.setupAnswerTimer);
      this.setupAnswerTimer = undefined;
    }
    for (const disposer of this.disposers.splice(0)) disposer();
    this.form.dispose();
  }

  /**
   * Read the configuration in force from the host half.
   *
   * A GET on the exact route the host registers (`config-contract.ts`). Read-only by design and by
   * construction: opening the settings page must not write a profile, spawn a service, or adopt the
   * schema's defaults over a hand-configured shared server.
   *
   * A 404 means a host half from before this feature — the page keeps rendering the settings
   * document, which is what it did before, and a missing route is not retried. A FAILURE THAT COULD
   * CLEAR (the host half is still starting, or the request raced a reload) is retried a bounded
   * number of times: otherwise the page silently keeps showing the settings document for the whole
   * session even after the route comes up.
   */
  async loadEffective(): Promise<void> {
    if (this.effectiveRequested) return;
    this.effectiveRequested = true;
    if (typeof fetch !== "function") {
      this.effectiveRead = "unknown";
      return;
    }
    // Only the FIRST frame is a loading frame: a refresh after a save keeps the values on screen
    // rather than blanking the page the user just wrote.
    if (this.effectiveConfig === undefined) {
      this.effectiveRead = "loading";
      this.publish();
    }
    await this.attemptEffective();
  }

  /**
   * Ask again after a transient failure, once.
   *
   * The read races the host half's start and a page reload: without this, one failure left the page
   * rendering the settings document for the rest of the session even though the host came up a
   * moment later. Bounded, one timer at a time, cancelled by `dispose`, and not armed at all once
   * the page is gone.
   */
  private scheduleEffectiveRetry(): void {
    if (this.disposed) return;
    if (this.effectiveFailures >= EFFECTIVE_RETRY_LIMIT) {
      // Budget spent: say the configuration could not be read rather than rendering the settings
      // document as if it were the value in force. The page's Retry can still ask again (G-14).
      this.effectiveRead = "unreadable";
      this.publish();
      return;
    }
    this.effectiveFailures += 1;
    this.effectiveTimer = setTimeout(() => {
      this.effectiveTimer = undefined;
      void this.attemptEffective();
    }, EFFECTIVE_RETRY_MS);
  }

  /** One read of the configuration in force. `effectiveRequested` gates it; `disposed` stops it. */
  private async attemptEffective(): Promise<void> {
    if (this.disposed || typeof fetch !== "function") return;
    let body: unknown;
    try {
      const response = await fetch(CONFIG_CLIENT_ROUTE, { method: "GET" });
      // A 404 means a host half from before this feature: it will not grow the route while the
      // page is open, so this is the one failure that is not retried.
      if (response.status === 404) {
        this.effectiveRead = "older-host";
        this.publish();
        return;
      }
      if (!response.ok) {
        this.scheduleEffectiveRetry();
        return;
      }
      body = await response.json();
    } catch {
      this.scheduleEffectiveRetry();
      return;
    }
    const parsed = parseEffectiveConfig(body);
    if (parsed === undefined) {
      this.effectiveRead = "unknown";
      this.publish();
      return;
    }
    this.effectiveFailures = 0;
    this.effectiveConfig = parsed;
    this.effectiveRead = "ready";
    this.effectiveStale = false;
    this.publish();
  }

  /**
   * Ask again after the read failed. The page offers this instead of the old "restart dsh": a
   * transient failure is retryable, and a state the user cannot act on is a dead end.
   */
  retryEffective(): void {
    if (this.effectiveTimer !== undefined) {
      clearTimeout(this.effectiveTimer);
      this.effectiveTimer = undefined;
    }
    this.effectiveFailures = 0;
    this.effectiveRequested = false;
    this.effectiveRead = "loading";
    this.publish();
    void this.loadEffective();
  }
  /**
   * Put ONE form field on its FACTORY default.
   *
   * The host form's own `resetField` is deliberately not used: it stages the form's BASE value,
   * which is the resolved inherited configuration — the shared file's bank/URL, `recall`, 40000 ms.
   * That is how a user asking for defaults got their own effective configuration back instead.
   * Here the value comes from `DEFAULT_SETTINGS`, the same object the Config schema takes every
   * `.default()` from, so it cannot drift from the schema.
   *
   * A blank default is staged as an explicit clear. Save checks its effect on the memory target.
   */
  resetField(field: string): void {
    if (!(FORM_FIELDS as readonly string[]).includes(field)) return;
    this.noteEdit(field);
    const factory = (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[field];
    const text = typeof factory === "number" ? String(factory) : typeof factory === "string" ? factory : "";
    this.factoryResets.add(field);
    this.draftEdits.delete(field);
    this.savedAt = undefined;
    this.saveNote = undefined;
    this.saveBlocked = undefined;
    this.failed = false;
    // `edit`, never `resetField`: the staged text is the factory value. For a blank default this
    // parses as a clear, which is the correct write ("no value from this page"), but the field NOW
    // reads blank instead of re-showing the effective value through the placeholder.
    this.form.actions().edit(field, text);
    this.draftEdits.set(field, text);
    this.persistDraft();
    this.publish();
  }

  /**
   * Stage one switch or select value.
   *
   * @param field - the settings field the control writes.
   * @param value - the value the user picked.
   */
  stage(field: string, value: unknown): void {
    if (!(STAGED_FIELDS as readonly string[]).includes(field)) return;
    this.noteEdit(field);
    this.staged.set(field, value);
    this.factoryResets.delete(field);
    this.failed = false;
    this.savedAt = undefined;
    this.saveNote = undefined;
    this.saveBlocked = undefined;
    this.persistDraft();
    this.publish();
  }

  /**
   * Put one switch or select back on its FACTORY default.
   *
   * The same rule as `resetField`, for the controls the host has no field descriptor for: the
   * value staged is the plugin's schema default, never the value in force.
   */
  resetStagedField(field: string): void {
    if (!(STAGED_FIELDS as readonly string[]).includes(field)) return;
    this.noteEdit(field);
    const factory = (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[field];
    this.staged.set(field, factory);
    this.factoryResets.add(field);
    this.failed = false;
    this.savedAt = undefined;
    this.saveNote = undefined;
    this.persistDraft();
    this.publish();
  }

  /** True while unsaved edits exist (staged, typed or reset). */
  private draftAlive(): boolean {
    return this.staged.size > 0 || this.draftEdits.size > 0 || this.factoryResets.size > 0;
  }

  /**
   * Remember the base revision (once per draft) and the value in force (once per field).
    *
    * Called by every edit path before it mutates staging. The revision is what Save passes to
    * `scope.mutate(ops, expectedRevision)`; the per-field value is the "Before" column if the host
    * refuses because someone else wrote the same document meanwhile.
    */
   private noteEdit(field: string): void {
     if (this.baseRevision === undefined) this.baseRevision = this.scope.getSnapshot().revision;
     if (!this.editBase.has(field)) this.editBase.set(field, this.inForce(field));
   }

   /**
    * Review a confirmed conflict WITHOUT writing.
    *
    * The draft stays exactly as typed; the base revision moves to what is live now, so the next
    * Save is an ordinary deliberate save against the document the user just re-read. Consent for a
    * target move is cleared: if the target still changes, Save asks again.
    */
   reviewConflict(): void {
     this.saveConflict = undefined;
     this.baseRevision = this.scope.getSnapshot().revision;
     this.confirmedTarget = undefined;
     this.pendingTarget = undefined;
     this.confirmedFlags.clear();
     this.pending = undefined;
     this.saveBlocked = undefined;
     this.failed = false;
     this.effectiveRequested = false;
     this.effectiveFailures = 0;
     if (this.effectiveTimer !== undefined) {
       clearTimeout(this.effectiveTimer);
       this.effectiveTimer = undefined;
     }
     void this.loadEffective();
     this.publish();
   }

   /** Build the Before / Now / Draft comparison for the fields this draft touches. */
   private buildConflict(baseRevision: number, currentRevision: number): SaveConflict {
     const fields = new Set<string>([
       ...this.staged.keys(),
       ...this.draftEdits.keys(),
       ...this.factoryResets,
     ]);
     const rows: SaveConflictRow[] = [];
     for (const field of fields) {
       if (!isRuntimeKey(field)) continue;
       rows.push({
         field,
         before: this.editBase.has(field) ? this.editBase.get(field) : this.inForce(field),
         now: this.currentSavedValue(field),
         draft: this.draftValueOf(field),
       });
     }
     return { baseRevision, currentRevision, rows };
   }

   /** The saved layer's value for one key, falling back to the last effective read. */
   private currentSavedValue(field: string): unknown {
     const value = this.scope.getSnapshot().value;
     const eff = this.effectiveConfig as unknown as Record<string, unknown> | undefined;
     if (this.pageOwns(field) && value?.[field] !== undefined) return value[field];
     if (eff?.[field] !== undefined) return eff[field];
     return value?.[field];
   }

   /** The value the draft would write for one key. */
   private draftValueOf(field: string): unknown {
     if ((FORM_FIELDS as readonly string[]).includes(field)) return this.form.field(field).text;
     if (this.staged.has(field)) return this.staged.get(field);
     if (this.factoryResets.has(field)) return (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[field];
     return undefined;
   }

   /** Remove the stored token.
   *
   * An explicit action rather than an inference from a blank field: a blank secret field has always
   * meant "leave the stored one alone", and reading it as "delete" would let a stray Save wipe a
   * credential. This unsets the key in one mutation, and the presence marker is re-read from the
   * host instead of being assumed.
   */
  async removeToken(): Promise<void> {
    this.tokenRemovalPending = true;
    this.publish();
    try {
      // The value and its manifest entry go together: a page that no longer supplies a token must
      // not keep claiming it does, and the projection then lets the file's token (if any) back in.
      const ops: SettingsOp[] = [{ op: "unset", path: [SECRET_FIELD] }];
      const ownership = this.ownershipOp(ops);
      if (ownership.op !== undefined) ops.push(ownership.op);
      const landed = await this.scope.mutate(ops, this.scope.getSnapshot().revision);
      if (landed) {
        this.secretConfigured.set(SECRET_FIELD, false);
        this.savedAt = Date.now();
        this.saveNote = "saved";
        // A token removal is this page's write; a surviving draft now belongs to the new revision.
        this.baseRevision = this.draftAlive() ? this.scope.getSnapshot().revision : undefined;
      } else {
        this.failed = true;
      }
    } catch {
      this.failed = true;
    } finally {
      this.tokenRemovalPending = false;
      this.publish();
    }
  }

  /**
   * Stage one change that MOVES memory, and ask before it is saved.
   *
   * Switching the connection (or the bank a session writes to) is not a preference: it decides
   * whether this profile keeps talking to the shared server Hermes writes to, and a mis-click used
   * to apply it silently. The value is staged so the control shows what the user picked, and Save
   * refuses until the confirmation is answered.
   */
  requestStage(field: "serverMode" | "bankId" | "apiUrl", value: string): void {
    this.noteEdit(field);
    // The mode is one of this page's own controls, so the pick is staged and the select shows it.
    // The bank is a form field the user is already typing into; nothing is staged there.
    if (field === "serverMode") this.staged.set("serverMode", value);
    const move = this.moveNeedingConfirmation(this.planOps().ops);
    if (move === undefined) { this.publish(); return; }
    this.pending = move;
    this.savedAt = undefined;
    this.saveNote = undefined;
    this.saveBlocked = "pending";
    this.persistDraft();
    this.publish();
  }

  /** Apply the staged change the confirmation is about. */
  confirmPending(): void {
    const pending = this.pending;
    this.pending = undefined;
    // Consent is bound to the exact TO value. Storing the pair (not a boolean) is what makes a
    // later edit to a DIFFERENT value ask again.
    if (pending !== undefined) {
      if (pending.field === "optInOnly") this.confirmedFlags.add("optInOnly");
      else this.confirmedTarget = this.pendingTarget;
    }
    this.pendingTarget = undefined;
    this.saveBlocked = undefined;
    this.publish();
  }

  /** Abandon it and put the control back on the value in force. */
  cancelPending(): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending && pending.field !== "optInOnly") {
      this.staged.delete("serverMode");
      // The reverted fields are no longer part of the draft, so their stale "Before" values must
      // not leak into a conflict for a LATER edit of the same field.
      this.editBase.delete("serverMode");
      for (const field of ["bankId", "bankIdTemplate", "apiUrl"]) {
        this.restoreFormField(field);
        this.editBase.delete(field);
      }
      this.confirmedTarget = undefined;
    }
    this.pendingTarget = undefined;
    if (pending?.field === "optInOnly") {
      this.staged.delete("optInOnly");
      this.editBase.delete("optInOnly");
      this.confirmedFlags.delete("optInOnly");
    }
    // A cancelled confirmation must not pin the revision fence when it was the WHOLE draft: a
    // later edit would then be fenced to a revision that is no longer live and its Save would be
    // misreported as a conflict. A surviving draft still owns the revision of its first edit.
    if (!this.draftAlive()) {
      this.baseRevision = undefined;
      this.editBase.clear();
    }
    this.saveBlocked = undefined;
    this.persistDraft();
    this.publish();
  }

  /** Ask the server named in the configuration in force whether it answers. */
  async checkEndpoint(): Promise<void> {
    this.check = { status: "checking", at: this.check.at, error: undefined };
    this.publish();
    const answer = await this.callLibraries("GET");
    this.check =
      answer === undefined
        ? { status: "error", at: Date.now(), error: "no route" }
        : answer.ok
          ? { status: "ok", at: Date.now(), error: undefined }
          : { status: "error", at: Date.now(), error: answer.error };
    // Deliberately NOT `applyLibraries`: reachability is about the card's own probe, and letting it
    // write the library list made "Check now" silently re-render (and re-order) the rows (G-30).
    this.publish();
  }

  /**
   * Ask the host half to prepare the local service.
   *
   * Written through the settings document rather than staged, because a one-click action that then
   * needed a Save click would be two clicks: the request is the click. The same write states the
   * intent, so a request cannot prepare a service the configuration would not use.
   *
   * The nonce is what makes this a request: the host acts on a CHANGED value, and clears it when it
   * accepts, so nothing is left behind in the profile and a retry is a new value.
   *
   * WHAT IT DOES NOT WRITE: `enabled: true` past a switch the user JUST staged off. A click on
   * "prepare the service" is a vote for memory against a SAVED off state, not against a staging
   * that is newer than the click: a user who toggled `enabled` off and then picked a model had
   * that staging silently reverted by the old unconditional write, turning the plugin back on
   * behind their back. The same rule rules out a whole-page adoption here: the click says "prepare
   * the local service", so it records the mode and the switch it writes in the page's manifest and
   * leaves every other field the shared config file's.
   */
  async runSetup(switchToLocal = false): Promise<void> {
    // A click that did not ask for a local service must not move to one. Switching the mode is the
    // single change that can take memory off a shared server, so it needs the intent that only the
    // card's "switch to local" button carries — an idle page or a stray click gets no write at all.
    if (this.effective("serverMode") !== "daemon" && !switchToLocal) return;
    const expectedRevision = this.scope.getSnapshot().revision;
    const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    this.setupRequestedAt = Date.now();
    this.setupWriteFailed = false;
    this.armSetupAnswerTimer();
    // WHAT IT WRITES: the mode (when the click moves it), the master switch (unless the user just
    // staged it off) and the request nonce — and it records those two settings in the page's
    // manifest, so they take effect. It does NOT write a whole-page adoption: the fields this click
    // never named stay the shared config file's (G-08, G-11).
    const ops: SettingsOp[] = [];
    // The mode is written only when it actually changes: an unchanged write would still count as a
    // new revision and re-drop every cached workspace.
    if (this.effective("serverMode") !== "daemon") {
      ops.push({ op: "set", path: ["serverMode"], value: "daemon" });
    }
    // Clicking the setup button is itself the user saying "I want memory", so a SAVED `enabled:
    // false` does not stop the run from turning the switch on — the alternative is a prepared
    // service the configuration then refuses to use. But a SWITCH THE USER JUST STAGED OFF is
    // the newer statement: reverting it silently was exactly the wrong read of this click.
    const mayEnable = this.staged.get("enabled") !== false;
    if (mayEnable && this.effective("enabled") !== true) {
      ops.push({ op: "set", path: ["enabled"], value: true });
    }
    ops.push({ op: "set", path: ["setupRequest"], value: nonce });
    const ownership = this.ownershipOp(ops);
    if (ownership.op !== undefined) ops.push(ownership.op);
    // The staged switches would win over the values written here, so drop the ones this writes.
    this.staged.delete("serverMode");
    if (mayEnable) this.staged.delete("enabled");
    this.publish();
    try {
      const landed = await this.scope.mutate(ops, expectedRevision);
      // A host half from before this feature has no such field and refuses the write. That is not a
      // failure of the setup but of the upgrade, and it has one remedy: restart the harness.
      if (!landed) {
        this.setupWriteFailed = true;
        this.setupRequestedAt = undefined;
      } else if (ownership.added.length > 0) {
        // The click made this page supply a field the file used to: say so, once.
        this.adoptedNow = true;
      }
      // This run is the PAGE's own write, not another writer: a draft that survives it is based on
      // the revision the run produced, so the next Save does not accuse the user of a conflict.
      if (landed) this.baseRevision = this.draftAlive() ? this.scope.getSnapshot().revision : undefined;
    } catch {
      this.setupWriteFailed = true;
      this.setupRequestedAt = undefined;
    }
    this.publish();
  }

  /**
   * Start (or restart) the timer that publishes the unanswered-setup state.
   *
   * The `stalled` projection is computed from the clock, but a projection only runs on publish —
   * and the whole point of `setupUnanswered` is that the host may never publish again. The timer is
   * what makes the state reachable. It stays armed past the request's own resolution: an ANSWER
   * clears `setupRequestedAt`'s claim through a scope write (a publish), and a REFUSED write does
   * too, so the timer firing after either is a no-op projection, not a wrong one.
   */
  private armSetupAnswerTimer(): void {
    if (this.setupAnswerTimer !== undefined) clearTimeout(this.setupAnswerTimer);
    this.setupAnswerTimer = setTimeout(() => {
      this.setupAnswerTimer = undefined;
      if (this.setupRequestedAt !== undefined) this.publish();
    }, SETUP_ANSWER_TIMEOUT_MS + 50);
  }

  /** The face the slot registration injects into the component. */
  inject() {
    const actions = this.form.actions();
    return {
      hooks: { hindsightCard: this.store },
      edit: (field: string, text: string) => {
        // Typing replaces a factory reset: the field is the user's value again, not the default.
        this.noteEdit(field);
        this.factoryResets.delete(field);
        // Only the page's own form fields are a restorable draft; the token never enters it.
        if ((FORM_FIELDS as readonly string[]).includes(field)) this.draftEdits.set(field, text);
        actions.edit(field, text);
        this.persistDraft();
      },
      resetField: (field: string) => {
        this.resetField(field);
      },
      resetStagedField: (field: string) => {
        this.resetStagedField(field);
      },
      removeToken: (): Promise<void> => this.removeToken(),
      retryEffective: () => {
        this.retryEffective();
      },
      // The returned promise is what a test awaits; the slot's `onSave` ignores a value.
      save: (): Promise<void> => this.save(),
      discard: () => {
        this.discard();
      },
      stage: (field: string, value: unknown) => {
        this.stage(field, value);
      },
      runSetup: (switchToLocal?: boolean): Promise<void> => this.runSetup(switchToLocal === true),
      requestStage: (field: "serverMode" | "bankId" | "apiUrl", value: string) => {
        this.requestStage(field, value);
      },
      confirmPending: () => {
        this.confirmPending();
      },
      cancelPending: () => {
        this.cancelPending();
      },
      reviewConflict: () => {
        this.reviewConflict();
      },
      checkEndpoint: (): Promise<void> => this.checkEndpoint(),
      refreshLibraries: (): Promise<void> => this.loadLibraries(),
      askRemove: (bankId: string) => {
        this.askRemove(bankId);
      },
      cancelRemove: () => {
        this.libraries.confirming = undefined;
        this.publish();
      },
      confirmRemove: (): Promise<void> => this.removeConfirmed(),
    };
  }

  /**
   * Load the server's project libraries.
   *
   * A generation counter guards the answer: a refresh clicked while the first request is still in
   * flight must not be overwritten by the older one landing second, which is exactly what a slow
   * first listing plus an impatient second click produces.
   *
   * Refused outright while a delete is in flight: the delete's own answer repaints the list, and a
   * refresh racing it would bump the generation and strand the delete's `deleting`/`confirming`
   * state forever — the old code let the user click "refresh" mid-delete and lock the whole card.
   *
   * There is no "which banks" argument: the host answers with the profile's managed set, and the
   * page has no way to ask for another tenant's (see bank-admin.ts). A refresh is a refresh.
   */
  async loadLibraries(): Promise<void> {
    if (this.libraries.deleting !== undefined) return;
    const generation = ++this.libraryGeneration;
    this.libraries.status = "loading";
    this.libraries.error = undefined;
    this.libraries.removedLabel = undefined;
    this.publish();
    const answer = await this.callLibraries("GET");
    if (generation !== this.libraryGeneration) return;
    this.applyLibraries(answer);
  }

  /** Open the delete confirmation for one bank. Nothing is sent until it is confirmed. */
  private askRemove(bankId: string): void {
    // A delete against a listing from before the last save may remove a bank the new target no
    // longer names; wait for the fresh snapshot instead.
    if (this.effectiveStale) return;
    // The row's own `canDelete` is the host's answer to "would this be refused?"; the card already
    // renders no control for a read-only bank, and this makes a programmatic ask a no-op too.
    if (this.libraries.rows.find((row) => row.bankId === bankId)?.canDelete !== true) return;
    this.libraries.removedLabel = undefined;
    this.libraries.confirming = bankId;
    this.publish();
  }

  /**
   * Delete the bank the confirmation is open for, then repaint from the answer.
   *
   * The host answers a delete with the listing as it stands AFTER the delete, so one round trip both
   * performs the action and shows its result; a second refresh here would be a second failure point
   * between the user and the truth.
   *
   * The busy state is cleared BEFORE the generation check: whatever else this click raced, the
   * lock itself must always come off, or one lost race strands `deleting`/`confirming` forever and
   * the card can never delete anything again.
   */
  private async removeConfirmed(): Promise<void> {
    const bankId = this.libraries.confirming;
    if (bankId === undefined || this.libraries.deleting !== undefined) return;
    // Captured BEFORE the call: the answer replaces the listing, so afterwards there is no row left
    // to read the name off, and a success notice naming a bare id is worse than none.
    const removedLabel = this.libraries.rows.find((row) => row.bankId === bankId)?.label ?? bankId;
    const generation = ++this.libraryGeneration;
    this.libraries.deleting = bankId;
    this.libraries.error = undefined;
    this.publish();
    // `confirmBankId` is the host's explicit deletion guard (see bank-admin.ts): the id is repeated
    // because the user confirmed THIS row in the dialog, and the host refuses a body that names it
    // only once. Sending it here is what turns the dialog's acknowledgement into an authorisation.
    const answer = await this.callLibraries("POST", {
      action: "delete",
      bankId,
      confirmBankId: bankId,
    });
    // Unconditional cleanup first: the lock and the dialog must not survive a lost generation.
    this.libraries.deleting = undefined;
    if (generation !== this.libraryGeneration) {
      // A concurrent load won the repaint (a loadLibraries call that slipped in before the guard
      // above, or a generation bump from an earlier in-flight refresh). Its answer is fresher than
      // the delete's would have been, so drop ours — but still close the confirmation dialog: the
      // delete happened (or failed; the repaint says which), and a dialog that cannot be dismissed
      // is a card the user can no longer operate.
      this.libraries.confirming = undefined;
      this.publish();
      return;
    }
    this.libraries.confirming = undefined;
    if (answer?.ok === true) this.libraries.removedLabel = removedLabel;
    this.applyLibraries(answer);
  }

  /**
   * One call against the library route.
   *
   * The BODY decides, not the status: this route answers a refusal it wants the page to read (a
   * delete guard rejection, a malformed request) with its own JSON envelope and a status that says
   * which kind of refusal it was, and the page has to render that reason rather than a number. Only
   * a reply that is NOT this route's envelope is read off the status — and `undefined` there is the
   * 404 of a path that was never registered, which means this page is talking to a host half from
   * before this feature existed (or to a composition with no web transport). That is a restart, not
   * a retry, and the card words it differently — so the distinction is made here, not at the view.
   *
   * @param method - GET to list, POST to act.
   * @param body - the JSON body of a POST.
   */
  private async callLibraries(
    method: "GET" | "POST",
    body?: unknown,
  ): Promise<LibrariesResponse | undefined> {
    if (typeof fetch !== "function") return undefined;
    const url = LIBRARY_CLIENT_ROUTE;
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
    } catch (error) {
      return { ok: false, code: "unreachable", error: error instanceof Error ? error.message : String(error) };
    }
    let answer: unknown;
    try {
      answer = await response.json();
    } catch {
      // Not JSON at all: whatever answered, it was not this route's handler.
      return response.status === 404
        ? undefined
        : { ok: false, code: "unreachable", error: `HTTP ${String(response.status)}` };
    }
    const parsed = parseLibrariesResponse(answer);
    // An envelope that parsed but carried no verdict is still this route answering badly; saying so
    // is more useful than "HTTP 200".
    return parsed;
  }

  /** Fold one answer into the card's state. */
  private applyLibraries(answer: LibrariesResponse | undefined): void {
    if (answer === undefined) {
      this.libraries.status = "unavailable";
      this.libraries.error = undefined;
      this.publish();
      return;
    }
    if (!answer.ok) {
      this.libraries.status = "error";
      // A refused delete leaves an intact list on screen: the row is still there, and blanking it
      // would read as "it worked". Only the reason changes.
      this.libraries.error = answer.error;
      this.publish();
      return;
    }
    this.libraries.status = answer.refreshError === undefined ? "ready" : "error";
    this.libraries.rows = answer.libraries;
    this.libraries.endpoint = answer.endpoint;
    this.libraries.hidden = answer.hidden;
    // A delete whose read-back failed still succeeded: the success notice is set by the caller, and
    // this line only explains why the list is empty behind it.
    this.libraries.error = answer.refreshError;
    this.publish();
  }

  /**
   * Commit everything the page holds in ONE mutation.
   *
   * One mutation, not two: the old save wrote the staged switches and the adoption baseline, then
   * asked the host form to save its own fields with a revision captured before the first write. The
   * second call conflicted, applied half the page, and repeated the same conflict on every retry
   * (G-06). This controller builds the complete op list itself — the form's staged text is readable
   * through `field()` — writes it with a single `mutate`, and only then clears the form's staging.
   *
   * The list is what the user changed plus the manifest naming those keys (see `ownershipOp`). It is
   * never a whole-page adoption: the fields this Save did not write keep coming from the shared
   * config file, including after a later edit of that file (G-07, G-11).
   */
  private async save(): Promise<void> {
    const snapshot = this.scope.getSnapshot();
    if (this.saving || snapshot.status !== "ready") return;
    if (!snapshot.writable) {
      this.saveBlocked = "readonly";
      return;
    }
    // An unanswered "move memory elsewhere?" blocks the write: the confirmation is the consent.
    // Saying so is part of the state — a Save that silently did nothing was its own bug (G-10).
    if (this.pending !== undefined) {
      this.saveBlocked = "pending";
      this.publish();
      return;
    }
    this.saveBlocked = undefined;

    // Bounds are checked BEFORE the mutation: a port outside 1..65535 or a sub-500 ms budget is
    // refused and named, instead of being written and breaking the next profile load (G-09).
    this.invalidFields = this.outOfBoundsFields();
    if (this.invalidFields.length) {
      this.failed = true;
      this.saveBlocked = "invalid";
      this.publish();
      return;
    }

    // Self-hosted with no URL would silently fall through to Cloud, which is a different server and
    // a different account. Refuse instead of saving a configuration nobody meant (G-19).
    //
    // The RESOLVED endpoint is not evidence of a choice: with nothing naming one it IS the mode's
    // built-in default (the Cloud URL, or the daemon's derived one), so the old `endpoint === ""`
    // test never fired. What counts is a URL the user typed now, one this page already saved, or a
    // host that says some layer names one (`apiUrlExplicit`).
    const mode = String(this.effective("serverMode") ?? "");
    const typedUrl = this.form.field("apiUrl").text.trim();
    const pageUrl = String(this.scope.getSnapshot().value?.apiUrl ?? "").trim();
    const clearsPageUrl = typedUrl === "" && this.pageOwns("apiUrl");
    const namesAnEndpoint =
      typedUrl !== "" ||
      (!clearsPageUrl && (pageUrl !== "" || this.effectiveConfig?.apiUrlExplicit === true));
    // A host that ANSWERED the question blocks the save on the answer. An older host half does not
    // carry `apiUrlExplicit`, and there the only evidence left is an empty resolved URL — the
    // previous, weaker test. A page must not refuse a save on a guess either way.
    const canJudgeEndpoint = typeof this.effectiveConfig?.apiUrlExplicit === "boolean";
    const noEndpointAtAll = String(this.effectiveConfig?.apiUrl ?? "").trim() === "";
    if (mode === "self-hosted" && !namesAnEndpoint && (canJudgeEndpoint || noEndpointAtAll)) {
      this.saveBlocked = "endpoint";
      this.publish();
      return;
    }

    const plan = this.planOps();
    // A target-sensitive Save waits for the fresh snapshot: the last accepted write may have moved
    // the bank/endpoint, and saving a second target against the old one would move it twice.
    if (this.effectiveStale && plan.ops.some((op) => TARGET_FIELDS.some((key) => op.path[0] === key))) {
      this.saveBlocked = "stale";
      this.publish();
      return;
    }
    const move = this.moveNeedingConfirmation(plan.ops);
    if (move !== undefined) {
      this.pending = move;
      this.saveBlocked = "pending";
      this.publish();
      return;
    }

    if (plan.ops.length === 0) {
      // Nothing planned is not a save. The old code set `savedAt` here, so an untouched form (or a
      // reset of a blank default that writes nothing) claimed "Saved" (G-04, G-05).
      this.saveNote = "no-change";
      this.savedAt = undefined;
      this.publish();
      return;
    }

    this.saving = true;
    this.failed = false;
    this.saveNote = undefined;
    this.publish();
    // The pick is the one control that does not take effect on save: the daemon reads its model
    // from the environment at startup, so only a setup run (which stops and starts it) can apply
    // one.
    const modelPicked =
      this.staged.has("llmChoice") &&
      this.effective("serverMode") === "daemon" &&
      String(this.staged.get("llmChoice") ?? "").trim() !== "";
    const adopting = plan.added.length > 0;
    // The revision the first edit was based on. Captured once per draft and never silently
    // refreshed: a refused write with a moved revision is a conflict, not a retry with a new fence.
    const expectedRevision = this.baseRevision;
    try {
      const landed = await this.scope.mutate(plan.ops, expectedRevision);
      if (!landed) {
        this.failed = true;
        const liveRevision = this.scope.getSnapshot().revision;
        if (expectedRevision !== undefined && liveRevision !== undefined && liveRevision !== expectedRevision) {
          // The document really moved. Keep the draft, name the conflict, and refresh the snapshot
          // so the "Now" column can settle; nothing is written.
          this.saveConflict = this.buildConflict(expectedRevision, liveRevision);
          this.saveBlocked = "conflict";
          this.effectiveRequested = false;
          this.effectiveFailures = 0;
          if (this.effectiveTimer !== undefined) {
            clearTimeout(this.effectiveTimer);
            this.effectiveTimer = undefined;
          }
          void this.loadEffective();
        }
        return;
      }
      // The value is in the document, so the form's staging is now just a copy of it. Clearing it
      // through the form's own discard is what makes Save inert again WITHOUT a second write.
      this.form.actions().discard();
      this.staged.clear();
      this.savedAt = Date.now();
      this.saveNote = "saved";
      this.adoptedNow = adopting;
      this.confirmedTarget = undefined;
      this.pendingTarget = undefined;
      this.confirmedFlags.clear();
      this.draftEdits.clear();
      this.factoryResets.clear();
      this.editBase.clear();
      this.baseRevision = undefined;
      this.saveConflict = undefined;
      clearDraft();
      // The saved layer is now the one in force, so the "where these values come from" line is
      // stale until it is read again; a save is also a fresh reason to ask. Until that read lands,
      // a target change and a delete are refused rather than applied against the old snapshot.
      this.effectiveStale = true;
      this.effectiveRequested = false;
      this.effectiveFailures = 0;
      // A pending retry would otherwise fire a second GET next to this fresh read.
      if (this.effectiveTimer !== undefined) {
        clearTimeout(this.effectiveTimer);
        this.effectiveTimer = undefined;
      }
      void this.loadEffective();
    } catch {
      this.failed = true;
    } finally {
      this.saving = false;
      if (modelPicked && !this.failed) {
        // After the save: the pick is in the document, so the run resolves it. Fire-and-forget for
        // the same reason the button is — this must not be able to fail the save it rides on.
        void this.runSetup();
      } else {
        this.publish();
      }
    }
  }

  /**
   * The recall keys one write has to carry, when this save touches automatic recall.
   *
   * WHY A GROUP. `recallOptions` is ONE object on the wire, so projecting it sends every key: a
   * save that named only `autoRecallBudget` would drop the file's `types` and `max_tokens` rather
   * than leave them alone. The mitigation is to claim the three rendered keys TOGETHER, each with
   * the value already in force (`effective()`), so claiming them changes nothing by itself — only
   * the key the user actually edited differs. `recallOptionsBase` carries the keys this page does
   * not render (`include`, a parameter a newer server added) so the object survives a save intact.
   *
   * A document written before these fields existed carries their SCHEMA DEFAULTS, which is why
   * this never runs on a save that does not touch recall: that older page's first unrelated save
   * still leaves a hand-configured `recallOptions` entirely alone (G-10).
   *
   * @param ops - the value ops already planned for this save.
   * @returns the additional ops; empty when this save does not touch automatic recall.
   */
  private recallClaimOps(ops: readonly SettingsOp[]): SettingsOp[] {
    const touched = (field: string): boolean => ops.some((op) => op.path[0] === field);
    if (!RECALL_AUTO_FIELDS.some(touched)) return [];
    // An older build already owns these through its own marker; naming them again would be
    // redundant, and would change what a legacy document means.
    if (this.scope.getSnapshot().value?.recallPolicyOwned === true) return [];
    // A `types` this page's closed combo list cannot spell is NOT claimed. Claiming it wrote the
    // list's approximation over the file — `["observation","world","procedure"]` was saved back as
    // two classes, and `["procedure"]` as `["observation"]`, a class the file never asked for. The
    // original array therefore rides `recallOptionsBase`, and only a user who picks a combo in this
    // save makes the control authoritative again (that save names the field itself).
    const rawTypes = this.effectiveConfig?.recallOptions?.types;
    const typesOpaque = rawTypes !== undefined && !recallTypesExpressible(rawTypes);
    const extra: SettingsOp[] = [];
    for (const field of RECALL_AUTO_FIELDS) {
      if (touched(field) || (field === "autoRecallMaxTokens" && this.draftEdits.get(field)?.trim() === "")) continue;
      if (field === "autoRecallTypes" && typesOpaque) continue;
      const inForce = this.effective(field);
      if (inForce === undefined) continue;
      extra.push({ op: "set", path: [field], value: inForce });
    }
    // Keys this page does not render, carried verbatim so the object survives the write.
    extra.push({
      op: "set",
      path: ["recallOptionsBase"],
      value: recallOptionsBaseOf(this.effectiveConfig?.recallOptions, {
        claimTypes: touched("autoRecallTypes"),
      }),
    });
    return extra;
  }

  /** The complete op list for one Save, in the order the page reads it. */
  private planOps(): { ops: SettingsOp[]; added: string[] } {
    const user: SettingsOp[] = [];
    for (const [field, value] of this.staged) {
      // The confirmation itself is controller state (`confirmed`), never a settings key; these
      // names are filtered defensively in case an older draft carried one.
      if (field === "bankIdConfirmed" || field === "apiUrlConfirmed") continue;
      // A control put back on the value in force plans no write (G-15).
      if (value === this.inForce(field)) continue;
      user.push({ op: "set", path: [field], value });
    }
    user.push(...this.formFieldOps());
    user.push(...this.recallClaimOps(user));
    // The token rides the same mutation as everything else, so one Save is one write. A blank secret
    // field plans nothing: blank has always meant "leave the stored token alone", and deletion is
    // its own explicit action (`removeToken`).
    const token = this.form.field(SECRET_FIELD).text.trim();
    if (token !== "") user.push({ op: "set", path: [SECRET_FIELD], value: token });
    // Nothing the user changed means NO ops at all — including the manifest. Pressing Save on an
    // untouched page must not claim anything for this page; that was a silent first-save adoption,
    // and it also made "Saved" a lie (G-04, G-11).
    if (user.length === 0) return { ops: [], added: [] };
    // What this save supplies is exactly what it wrote (and what it cleared stops being supplied),
    // named in one manifest op inside the SAME mutation. The fields it did not name are untouched:
    // no value of theirs is written, and the shared config file keeps supplying them (G-07, G-11).
    const ownership = this.ownershipOp(user);
    return { ops: ownership.op === undefined ? user : [...user, ownership.op], added: ownership.added };
  }

  /**
   * The manifest op for one write: `ownedFields` names exactly the settings this page supplies.
   *
   * The Loader resolves every schema default into the document the host half reads, so the page's
   * layer cannot be inferred from which keys the document carries. This manifest is the explicit,
   * per-field record: a key is added when the page writes a value for it, and dropped when the page
   * clears it (so the file's value is in force again, and a schema default is not mistaken for the
   * page's choice).
   *
   * A document an OLDER build adopted as a whole has no manifest need: `adopted: true` already
   * means "every field this document carries", and rewriting it here would change its meaning, so
   * the legacy document is left alone.
   *
   * EXCEPT the six channel keys. They postdate that marker, and the validated document always
   * carries their schema defaults, so `adopted` must not claim them (see the projection). Writing
   * one on such a document is therefore real consent and has to be recorded in the manifest, or the
   * value would be saved and never used.
   *
   * @param ops - the value ops of this one write.
   * @returns the manifest op (absent when the manifest does not change) and the keys it adds.
   */
  private ownershipOp(ops: readonly SettingsOp[]): { op?: SettingsOp; added: string[] } {
    const value = this.scope.getSnapshot().value;
    const adopted = value?.adopted === true;
    const current: Set<string> = parseOwnedFields(value?.ownedFields);
    const next = new Set<string>(current);
    for (const op of ops) {
      const key = op.path[0];
      if (typeof key !== "string" || !isRuntimeKey(key)) continue;
      // A legacy whole-page document keeps deciding every key it predates; only a channel key
      // needs the explicit manifest. (An `unset` of a key the manifest never named is a no-op.)
      if (adopted && !(RECALL_CHANNEL_FIELDS as readonly string[]).includes(key)) continue;
      if (op.op === "set") next.add(key);
      else next.delete(key);
    }
    const added = [...next].filter((key) => !current.has(key));
    if (added.length === 0 && next.size === current.size) return { added };
    return { op: { op: "set", path: ["ownedFields"], value: serializeOwnedFields(next) }, added };
  }

  /**
   * The form fields as ops, computed here instead of by `form.save()`.
   *
   * The host form model stages text and would write it in a SECOND mutation; this page needs the
   * same decision inside its one write. A field whose text is unchanged plans nothing, so the
   * "dirty" flag and the plan can never disagree. Numbers are parsed the same way the form's own
   * `settingsNumberField` parses them.
   */
  private formFieldOps(): SettingsOp[] {
    const ops: SettingsOp[] = [];
    const value = this.scope.getSnapshot().value ?? {};
    for (const field of FORM_FIELDS) {
      const text = this.form.field(field).text.trim();
      const current = value[field];
      if (isNumericField(field)) {
        if (text === "") {
          if (current !== undefined) ops.push({ op: "unset", path: [field] });
          continue;
        }
        const parsed = Number(text);
        if (!Number.isFinite(parsed)) continue; // out of bounds; `save` refused before this ran
        if (parsed !== current) ops.push({ op: "set", path: [field], value: parsed });
        continue;
      }
      if (text === "") {
        if (typeof current === "string" && current !== "") ops.push({ op: "unset", path: [field] });
        continue;
      }
      if (text !== String(current ?? "")) ops.push({ op: "set", path: [field], value: text });
    }
    return ops;
  }

  /** Form fields whose text is outside the schema's bounds, named in render order. */
  private outOfBoundsFields(): string[] {
    const bad: string[] = [];
    for (const field of FORM_FIELDS) {
      const text = this.form.field(field).text.trim();
      if (text === "") continue;
      if (!isNumericField(field)) continue;
      const limit = field === "injectTimeoutMs" ? FIELD_LIMITS.injectTimeoutMs
        : field === "apiPort" ? FIELD_LIMITS.apiPort
          : { min: 0, max: MAX_RECALL_TOOL_TOKENS, integer: true };
      const value = Number(text);
      if (!Number.isFinite(value) || (limit.integer && !Number.isInteger(value)) ||
          value < limit.min || (field !== "injectTimeoutMs" && value > limit.max)) bad.push(field);
    }
    return bad;
  }

  /**
   * The one staged change that still needs its confirmation.
   *
   * A move is a move only when it changes the value MEMORY USES. Clearing a page value the page
   * never supplied writes nothing and moves nothing, so it raises no dialog — the old code asked,
   * spent the click, and then wrote an empty plan (G-05, G-17).
   */
  private moveNeedingConfirmation(ops: readonly SettingsOp[]): PendingSwitch | undefined {
    const targetOps = new Map(ops.filter((op) => TARGET_FIELDS.some((key) => op.path[0] === key))
      .map((op) => [op.path[0], op]));
    const fallback = this.effectiveConfig?.targetFallback;
    const current = (field: (typeof TARGET_FIELDS)[number]): string => String(this.inForce(field) ?? "").trim();
    const planned = (field: (typeof TARGET_FIELDS)[number]): string => {
      const op = targetOps.get(field);
      if (op?.op === "set") return String(op.value ?? "").trim();
      if (op?.op === "unset" && field !== "serverMode" && this.pageOwns(field)) return fallback?.[field] ?? "";
      return current(field);
    };
    const fromFixed = fallback?.dynamicBankId === true ? "" : current("bankId");
    const toFixed = fallback?.dynamicBankId === true ? "" : planned("bankId");
    const fromBank = fromFixed || current("bankIdTemplate");
    // Older hosts cannot name the inherited fixed bank after an unset. For an explicit
    // fixed-to-template edit show the requested template, otherwise keep the inherited marker.
    const toBank = toFixed || (!fallback && fromFixed && !targetOps.has("bankIdTemplate") ? "" : planned("bankIdTemplate"));
    const fromMode = current("serverMode");
    const toMode = planned("serverMode");
    const fromUrl = current("apiUrl");
    const toUrl = toMode === "daemon" ? (fromMode === "daemon" ? fromUrl : "") : planned("apiUrl");
    const bankChanged = (fromFixed !== "") !== (toFixed !== "") || fromBank !== toBank;
    const urlChanged = toMode !== "daemon" && targetOps.has("apiUrl") && fromUrl !== toUrl;
    const signature = JSON.stringify([fromMode, fromUrl, Boolean(fromFixed), fromBank,
      toMode, toUrl, Boolean(toFixed), toBank]);
    if (targetOps.size && signature !== this.confirmedTarget && (bankChanged || urlChanged || fromMode !== toMode)) {
      this.pendingTarget = signature;
      const rows: NonNullable<PendingSwitch["also"]> = [];
      if (fromMode !== toMode) rows.push({ field: "serverMode", from: fromMode, to: toMode });
      if (bankChanged) rows.push({ field: fromFixed || toFixed ? "bankId" : "bankIdTemplate", from: fromBank, to: toBank });
      if (urlChanged) rows.push({ field: "apiUrl", from: endpointLabel(fromUrl), to: endpointLabel(toUrl) });
      const [primary, ...rest] = rows;
      return { ...primary!, ...(rest.length ? { also: rest } : {}) };
    }
    // Turning opt-in OFF widens what memory keeps, which is the one direction that needs a yes.
    if (this.staged.get("optInOnly") === false && this.inForce("optInOnly") === true && !this.confirmedFlags.has("optInOnly")) {
      return { field: "optInOnly", from: "on", to: "off" };
    }
    return undefined;
  }

  private discard(): void {
    this.staged.clear();
    this.confirmedTarget = undefined;
    this.pendingTarget = undefined;
    this.confirmedFlags.clear();
    this.pending = undefined;
    this.draftEdits.clear();
    this.factoryResets.clear();
    this.editBase.clear();
    this.baseRevision = undefined;
    this.saveConflict = undefined;
    this.failed = false;
    this.form.actions().discard();
    clearDraft();
    this.publish();
  }

  /**
   * Put one form field back on the value the DOCUMENT already holds, staging no write.
   *
   * The host form's `resetField` stages the base value and, when the user's own layer has the key,
   * plans an `unset` — so cancelling a confirmation and pressing Save would delete the saved bank
   * even though the user only dismissed the prompt. Editing to the current stored text makes the
   * form's own unchanged-value check skip the field entirely.
   */
  private restoreFormField(field: string): void {
    this.factoryResets.delete(field);
    this.draftEdits.delete(field);
    this.form.actions().edit(field, this.formText(field, this.scope.getSnapshot().value?.[field]));
  }

  /** One form field's value as the text control shows it. */
  private formText(field: string, value: unknown): string {
    if (isNumericField(field)) {
      return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    }
    return typeof value === "string" ? value : "";
  }

  /**
   * Mirror the current unsaved edits into this tab's `sessionStorage`.
   *
   * Called after every mutation that can change the draft (edit/stage/reset/cancel). Cheap: a
   * handful of strings, and a storage-less environment is a no-op. The token and any confirmation
   * stay out by construction (see DRAFT_POLICY and `confirmed`).
   */
  private persistDraft(): void {
    const staged: Array<[string, DraftScalar]> = [];
    for (const [field, value] of this.staged) {
      if (!DRAFT_POLICY.stagedFields.has(field)) continue;
      if (typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
        staged.push([field, value]);
      }
    }
    storeDraft(
      {
        edits: [...this.draftEdits],
        // The resets are what keep a factory value's chip and preview alive across a reload; losing
        // them turned "reset to the default" back into "inherited from the file" (G-01).
        resets: [...this.factoryResets],
        staged,
        savedAt: Date.now(),
        fingerprint: this.configFingerprint(),
      },
      DRAFT_POLICY
    );
  }

  /**
   * What a draft is only valid for: the settings revision, whether the page is a legacy whole-page
   * layer, and the manifest of fields it supplies.
   *
   * A draft from another revision belongs to a document someone else has since written, and the
   * switches it restores are exactly the ones the old page used to apply to a stranger's profile
   * (G-13). The revision is what `SettingsScopeSnapshot` already gives the page.
   */
  private configFingerprint(): string {
    const snapshot = this.scope.getSnapshot();
    const stage = snapshot.value?.adopted === true ? "page" : "file";
    // The manifest is part of the identity too: a draft written before this page supplied a field
    // is not a draft of the same page state (the revision already moves on a save, so this is the
    // second lock on the same door).
    return `${snapshot.revision ?? 0}|${stage}|${String(snapshot.value?.ownedFields ?? "")}`;
  }

  /**
   * Re-apply a draft left by an earlier controller in THIS tab (a page reload, or the plugin being
   * re-applied). Bank/endpoint edits come back as edits, not as consent: Save raises the same
   * confirmation a human edit would, because `confirmed` starts empty.
   */
  private restoreDraft(): void {
    const draft = loadDraft(DRAFT_POLICY);
    if (!draft) return;
    // A draft is a convenience, never a source of truth: one from a document that has moved on (a
    // newer revision) or one older than the TTL is dropped rather than replayed onto it (G-13).
    if (Date.now() - draft.savedAt > DRAFT_TTL_MS) {
      clearDraft();
      return;
    }
    if (draft.fingerprint !== this.configFingerprint()) {
      clearDraft();
      return;
    }
    for (const [field, value] of draft.staged) this.staged.set(field, value);
    const actions = this.form.actions();
    for (const [field, text] of draft.edits) {
      actions.edit(field, text);
      this.draftEdits.set(field, text);
    }
    for (const field of draft.resets) this.factoryResets.add(field);
    if (draft.staged.length || draft.edits.length) {
      // The restored draft is based on THIS document's revision: the fingerprint already proved it
      // belongs here, and the first Save must name the revision it was actually restored against.
      this.baseRevision = this.scope.getSnapshot().revision;
      for (const field of [...draft.staged.map(([field]) => field), ...draft.edits.map(([field]) => field)]) {
        if (!this.editBase.has(field)) this.editBase.set(field, this.inForce(field));
      }
      this.draftRestored = true;
      this.publish();
    }
  }

  /**
   * Subscribe to this page's dirty flag.
   *
   * The settings dialog is the host's and can close without a hook, so the leave guard cannot be a
   * React effect inside the section: it dies with the unmounted section while the draft lives on.
   * The plugin's `ctx.effect` owns the subscription for the page's whole lifetime instead, and this
   * is the one method that lets it see the controller's state without React.
   */
  watchDirty(listener: (dirty: boolean) => void): () => void {
    let last = this.store.getSnapshot().dirty;
    listener(last);
    return this.store.subscribe(() => {
      const dirty = this.store.getSnapshot().dirty;
      if (dirty === last) return;
      last = dirty;
      listener(dirty);
    });
  }

  /**
   * Read the secret presence markers out of the shared mirror, when the Host sends them.
   *
   * The literal never crosses the wire; the Host reports only whether each `role('secret')` path
   * currently holds a value. A Host that sends no markers at all leaves `secretKnown` false, and the
   * controls then avoid claiming "not configured" about a key that may well be stored.
   */
  private readSecretPresence(mirror: DescribeMirror): void {
    try {
      const row = mirror.getSnapshot().view?.namespaces?.find((candidate) => candidate?.ns === NAMESPACE);
      if (!row || !Array.isArray(row.secrets)) {
        this.secretKnown = false;
        return;
      }
      this.secretKnown = true;
      for (const field of [SECRET_FIELD]) {
        this.secretConfigured.set(
          field,
          row.secrets.some(
            (secret) =>
              Array.isArray(secret?.path) && secret.path.length === 1 && secret.path[0] === field && secret.set === true
          )
        );
      }
    } catch {
      this.secretKnown = false;
    }
  }

  private effective(field: string): unknown {
    return this.staged.has(field) ? this.staged.get(field) : this.inForce(field);
  }

  /**
   * Whether THIS PAGE supplies one setting.
   *
   * Two ways, mirroring the projection: the manifest names it, or the document was saved by an
   * older build that adopted the whole page (`adopted: true`).
   *
   * The six recall-channel keys are the exception — deliberately NOT covered by `adopted`. That
   * marker predates them, and the validated document always carries their schema defaults, so an
   * older whole-page document would otherwise "own" values nobody chose and the page would render
   * (and later save) defaults over a hand-configured file.
   */
  private pageOwns(field: string): boolean {
    const value = this.scope.getSnapshot().value;
    if ((RECALL_CHANNEL_FIELDS as readonly string[]).includes(field)) {
      return parseOwnedFields(value?.ownedFields).has(field as (typeof RECALL_CHANNEL_FIELDS)[number]);
    }
    return value?.adopted === true || (isRuntimeKey(field) && parseOwnedFields(value?.ownedFields).has(field));
  }

  /**
   * The value memory would use for one key RIGHT NOW, ignoring anything staged on this page.
   *
   * Separate from {@link effective} because the page has to compare a staged value with the value in
   * force: a select returned to the value in force is not a change, and staging it as one made Save
   * light up for nothing (G-15).
   */
  private inForce(field: string): unknown {
    const snapshot = this.scope.getSnapshot().value;
    const value = snapshot?.[field];
    const inForce = this.effectiveConfig as unknown as Record<string, unknown> | undefined;
    // The document only supplies this field once the user has SAVED it (or an older build adopted
    // the whole page). Before that its value is the host's schema default (a local daemon on 9077,
    // no bank), and rendering that over a working self-hosted server is the mistake this page used
    // to make — so the value in force wins for every field the page does not supply.
    if (this.pageOwns(field) && value !== undefined) return value;
    if (inForce?.[field] !== undefined) return inForce[field];
    if (value !== undefined) return value;
    return (DEFAULT_SETTINGS as unknown as Record<string, unknown>)[field];
  }

  private publish(): void {
    this.store.set(this.projection());
  }

  private projection(): CardState {
    const shell = this.form.shell();
    const setup = parseSetupStatus(this.scope.getSnapshot().value?.setupStatus);
    // The host stamps its own clock, on this same machine: an answer newer than the request is an
    // answer, and anything older is the previous run still on screen.
    const answered = setup !== undefined && this.setupRequestedAt !== undefined && setup.at >= this.setupRequestedAt;
    const asking = this.setupRequestedAt !== undefined && !answered;
    // A host half that is not running writes nothing at all; after this long, saying "starting" is a
    // lie the user cannot act on, so the page stops claiming it.
    const stalled = asking && Date.now() - (this.setupRequestedAt ?? 0) > SETUP_ANSWER_TIMEOUT_MS;
    const boolean = (field: string): boolean => this.effective(field) === true;
    // Compared with the value IN FORCE, not with the document: a select moved back to what memory
    // already uses is not a pending change (G-15).
    const stagedDirty = [...this.staged].some(([field, value]) => value !== this.inForce(field));
    return {
      available: shell.available,
      writable: shell.writable,
      invalid: shell.invalid,
      dirty: shell.dirty || stagedDirty,
      saving: this.saving,
      failed: this.failed || shell.failed,
      serverMode: String(this.effective("serverMode") ?? DEFAULT_SETTINGS.serverMode),
      autoInject: String(this.effective("autoInject") ?? DEFAULT_SETTINGS.autoInject),
      autoInjectEveryTurn: this.effective("autoInjectEveryTurn") === true,
      backgroundRecall: this.effective("backgroundRecall") === true,
      injectTimeoutMs: this.form.field("injectTimeoutMs"),
      autoRecallTypes: String(this.effective("autoRecallTypes") ?? DEFAULT_AUTO_RECALL.types),
      autoRecallBudget: String(this.effective("autoRecallBudget") ?? DEFAULT_AUTO_RECALL.budget),
      autoRecallMaxTokens: this.form.field("autoRecallMaxTokens"),
      recallToolBudget: String(this.effective("recallToolBudget") ?? DEFAULT_SETTINGS.recallToolBudget),
      recallToolMaxTokens: this.form.field("recallToolMaxTokens"),
      syncRecallDepth: String(this.effective("syncRecallDepth") ?? DEFAULT_SETTINGS.syncRecallDepth),
      syncRecallMaxTokens: this.form.field("syncRecallMaxTokens"),
      backgroundPromptDepth: String(this.effective("backgroundPromptDepth") ?? DEFAULT_SETTINGS.backgroundPromptDepth),
      backgroundPromptMaxTokens: this.form.field("backgroundPromptMaxTokens"),
      backgroundAssistantDepth: String(
        this.effective("backgroundAssistantDepth") ?? DEFAULT_SETTINGS.backgroundAssistantDepth
      ),
      backgroundAssistantMaxTokens: this.form.field("backgroundAssistantMaxTokens"),
      effective: this.effectiveConfig,
      factoryDefaults: DEFAULT_SETTINGS as unknown as Readonly<Record<string, unknown>>,
      factoryResets: [...this.factoryResets],
      rehydrateMode: String(this.effective("rehydrateMode") ?? DEFAULT_SETTINGS.rehydrateMode),
      logLevel: String(this.effective("logLevel") ?? DEFAULT_SETTINGS.logLevel),
      enabled: boolean("enabled"),
      enabledInForce: this.inForce("enabled") === true,
      enabledStagedOff: this.staged.get("enabled") === false,
      retainSessions: boolean("retainSessions"),
      compactionAware: boolean("compactionAware"),
      codeFactEnabled: boolean("codeFactEnabled"),
      autoSeed: boolean("autoSeed"),
      optInOnly: boolean("optInOnly"),
      apiUrl: this.form.field("apiUrl"),
      apiPort: this.form.field("apiPort"),
      uvDir: this.form.field("uvDir"),
      bankId: this.form.field("bankId"),
      bankIdTemplate: this.form.field("bankIdTemplate"),
      llmChoice: String(this.effective("llmChoice") ?? ""),
      llmChoices: parseModelChoices(this.scope.getSnapshot().value?.modelChoices),
      llmChoiceStale: (() => {
        const picked = parseLlmChoice(String(this.effective("llmChoice") ?? ""));
        const choices = parseModelChoices(this.scope.getSnapshot().value?.modelChoices);
        return picked !== undefined && choices.length > 0 && !choices.some((choice) => llmChoiceKey(choice) === llmChoiceKey({ route: picked.route, model: picked.model ?? "" }));
      })(),
      setup,
      setupPending: asking && !stalled,
      setupUnanswered: stalled,
      setupUnavailable: this.setupWriteFailed,
      setupStartedAt: this.setupRequestedAt,
      apiToken: this.form.field(SECRET_FIELD),
      apiTokenConfigured: this.secretConfigured.get(SECRET_FIELD) === true,
      apiTokenKnown: this.secretKnown,
      // A fresh object per projection, not the controller's own: a selector reading
      // `snapshot.libraries` has to see a new reference when the list changed, or React would keep
      // the previous render.
      libraries: { ...this.libraries },
      check: { ...this.check },
      pending: this.pending,
      savedAt: this.savedAt,
      saveNote: this.saveNote,
      saveBlocked: this.saveBlocked,
      saveConflict: this.saveConflict,
      effectiveStale: this.effectiveStale,
      invalidFields: [...this.invalidFields],
      effectiveRead: this.effectiveRead,
      unknownEffective: this.effectiveConfig?.missing ?? [],
      ownedFields: [...parseOwnedFields(this.scope.getSnapshot().value?.ownedFields)],
      draftRestored: this.draftRestored,
      adoptedNow: this.adoptedNow,
      tokenRemovalPending: this.tokenRemovalPending,
    };
  }
}

/** Read the host half's published choice list; anything unparsable is "nothing offered". */
function parseModelChoices(raw: unknown): Array<{ route: string; model: string }> {
  try {
    const parsed = typeof raw === "string" && raw.trim() ? (JSON.parse(raw) as unknown) : undefined;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) =>
        typeof entry === "object" && entry !== null && typeof (entry as { route?: unknown }).route === "string" && typeof (entry as { model?: unknown }).model === "string"
          ? { route: (entry as { route: string }).route, model: (entry as { model: string }).model }
          : undefined
      )
      .filter((entry): entry is { route: string; model: string } => entry !== undefined);
  } catch {
    return [];
  }
}

/** How long a setup request may go unanswered before the page stops claiming it is starting.
 *  Exported for the timer test that advances the clock past it. */
export const SETUP_ANSWER_TIMEOUT_MS = 20_000;

/** The form fields this page renders, exported so a test can assert the two halves agree. */
export const CONTROLLED_FIELDS = FORM_FIELDS;
