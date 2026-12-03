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
  NAMESPACE,
  SECRET_FIELD,
  llmChoiceKey,
  parseLlmChoice,
  recallOptionsBaseOf,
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
  /** How long one step may wait for retrieval; the field is empty until the page writes one. */
  injectTimeoutMs: FieldState;
  /** Automatic recall: fact classes, depth and fact-text cap (the `recallOptions` the page renders). */
  autoRecallTypes: string;
  autoRecallBudget: string;
  autoRecallMaxTokens: FieldState;
  /** Explicit `hindsight_recall_facts` policy — independent of the automatic knobs above. */
  recallToolBudget: string;
  recallToolMaxTokens: FieldState;
  /**
   * The configuration memory is ACTUALLY using, read from the host's resolved config.
   *
   * Undefined until the read lands (or when a host half from before this feature has no route):
   * the page then falls back to the settings document, which is what it showed before.
   */
  effective: EffectiveConfigPayload | undefined;
  rehydrateMode: string;
  logLevel: string;
  enabled: boolean;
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
}

/** The reachability probe's state. Never a live poll: a settings page asks when asked. */
export interface EndpointCheck {
  status: "idle" | "checking" | "ok" | "error";
  at: number | undefined;
  error: string | undefined;
}

/** A change that is staged but not applied until the user confirms it. */
export interface PendingSwitch {
  field: "serverMode" | "bankId" | "apiUrl";
  from: string;
  to: string;
}

/** Booleans and enums, whose values are plain scalars this page stages itself. */
const STAGED_FIELDS = [
  "serverMode",
  "autoInject",
  "autoRecallTypes",
  "autoRecallBudget",
  "recallToolBudget",
  "rehydrateMode",
  "logLevel",
  "llmChoice",
  "enabled",
  "autoInjectEveryTurn",
  "retainSessions",
  "compactionAware",
  "codeFactEnabled",
  "autoSeed",
  "optInOnly",
] as const;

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
] as const;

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
  /**
   * Form fields the user has actually edited on this page.
   *
   * The confirmation guard needs this: an UNTOUCHED endpoint field is empty because the settings
   * document carries no value for it, not because the user wants to clear the URL the shared config
   * file supplies. Only an edit is a move.
   */
  private readonly edited = new Set<string>();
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
      ],
      // The token is never read back to a browser, so it is written through its own callback rather
      // than riding the section write. A blank draft plans no write at all (see the form model's
      // plan), which is exactly "leave the stored token alone".
      [{ field: SECRET_FIELD, write: (text) => this.scope.set(SECRET_FIELD, text) }]
    );
    this.store = this.form.bind(() => this.projection());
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
   * document, which is what it did before, and nothing is retried on a render.
   */
  async loadEffective(): Promise<void> {
    if (this.effectiveRequested) return;
    this.effectiveRequested = true;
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
    if (this.disposed || this.effectiveFailures >= EFFECTIVE_RETRY_LIMIT) return;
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
      if (response.status === 404) return;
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
    if (parsed === undefined) return;
    this.effectiveConfig = parsed;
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
    this.staged.set(field, value);
    this.failed = false;
    this.savedAt = undefined;
    this.publish();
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
    // The mode is one of this page's own controls, so the pick is staged and the select shows it.
    // The bank is a form field the user is already typing into; nothing is staged there.
    if (field === "serverMode") this.staged.set("serverMode", value);
    const from = String(this.effective(field) ?? "");
    this.pending = { field, from, to: value };
    this.savedAt = undefined;
    this.publish();
  }

  /** Apply the staged change the confirmation is about. */
  confirmPending(): void {
    this.pending = undefined;
    this.publish();
  }

  /** Abandon it and put the control back on the value in force. */
  cancelPending(): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending?.field === "serverMode") this.staged.delete("serverMode");
    if (pending?.field === "bankId") {
      this.edited.delete("bankId");
      this.form.actions().resetField("bankId");
    }
    if (pending?.field === "apiUrl") {
      this.edited.delete("apiUrl");
      this.form.actions().resetField("apiUrl");
    }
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
   * behind their back. `adopted` rides the same mutation: this click is a deliberate act of
   * configuration, which is exactly what that marker means.
   */
  async runSetup(switchToLocal = false): Promise<void> {
    // A click that did not ask for a local service must not move to one. Switching the mode is the
    // single change that can take memory off a shared server, so it needs the intent that only the
    // card's "switch to local" button carries — an idle page or a stray click gets no write at all.
    if (this.effective("serverMode") !== "daemon" && !switchToLocal) return;
    const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    this.setupRequestedAt = Date.now();
    this.setupWriteFailed = false;
    this.armSetupAnswerTimer();
    const ops: SettingsOp[] = [];
    if (this.scope.getSnapshot().value?.adopted !== true) {
      ops.push({ op: "set", path: ["adopted"], value: true });
    }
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
    // The staged switches would win over the values written here, so drop the ones this writes.
    this.staged.delete("serverMode");
    if (mayEnable) this.staged.delete("enabled");
    this.publish();
    try {
      const landed = await this.scope.mutate(ops);
      // A host half from before this feature has no such field and refuses the write. That is not a
      // failure of the setup but of the upgrade, and it has one remedy: restart the harness.
      if (!landed) {
        this.setupWriteFailed = true;
        this.setupRequestedAt = undefined;
      }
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
        this.edited.add(field);
        actions.edit(field, text);
      },
      resetField: (field: string) => {
        this.edited.delete(field);
        actions.resetField(field);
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
        if (this.pending?.field === "bankId") this.staged.set("bankIdConfirmed", true);
        if (this.pending?.field === "apiUrl") this.staged.set("apiUrlConfirmed", true);
        this.confirmPending();
      },
      cancelPending: () => {
        this.cancelPending();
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
   * Commit every staged control, then the host form's own staged edits.
   *
   * The staged switches go FIRST, as one atomic mutation: they include the connection mode, and a
   * save that wrote the token after failing to switch modes would leave a credential aimed at an
   * endpoint the user just moved away from.
   */
  private async save(): Promise<void> {
    const snapshot = this.scope.getSnapshot();
    if (this.saving || snapshot.status !== "ready" || !snapshot.writable) return;
    // An unanswered "move memory elsewhere?" blocks the write: the confirmation is the consent.
    if (this.pending !== undefined) return;
    // A bank that changed in the form field is a move too, and gets the same confirmation before it
    // is written — the field's own dirty state is what the form model would otherwise commit.
    const bankDraft = this.form.field("bankId").text.trim();
    const bankInForce = String(this.effective("bankId") ?? "").trim();
    if (
      this.edited.has("bankId") &&
      bankInForce !== "" &&
      bankDraft !== bankInForce &&
      this.staged.get("bankIdConfirmed") !== true
    ) {
      this.pending = { field: "bankId", from: bankInForce, to: bankDraft };
      this.publish();
      return;
    }
    this.staged.delete("bankIdConfirmed");
    // The endpoint is the other half of "where memory lives": pointing it at another server is the
    // same kind of move, so it takes the same confirmation.
    const urlDraft = this.form.field("apiUrl").text.trim();
    const urlInForce = String(this.effective("apiUrl") ?? "").trim();
    if (
      this.edited.has("apiUrl") &&
      urlInForce !== "" &&
      urlDraft !== urlInForce &&
      this.staged.get("apiUrlConfirmed") !== true
    ) {
      this.pending = { field: "apiUrl", from: urlInForce, to: urlDraft };
      this.publish();
      return;
    }
    this.staged.delete("apiUrlConfirmed");
    this.saving = true;
    this.failed = false;
    this.publish();
    // The pick is the one control that does not take effect on save: the daemon reads its model
    // from the environment at startup, so only a setup run (which stops and starts it) can apply
    // one. A save that leaves it as "written but not applied" is the report behind the card showing
    // a model the service is not using. Everything else saves as an ordinary field.
    const modelPicked =
      this.staged.has("llmChoice") &&
      this.effective("serverMode") === "daemon" &&
      String(this.staged.get("llmChoice") ?? "").trim() !== "";
    try {
      // A Save with nothing changed writes nothing at all — including the adoption marker. Adoption
      // is an edit the user made, not a side effect of pressing Save.
      const changed = this.staged.size > 0 || this.form.shell().dirty;
      const ops: SettingsOp[] = changed
        ? [
            ...this.adoptionBaseline(new Set(this.staged.keys())),
            ...[...this.staged]
              // `bankIdConfirmed` is this controller's own flag that the user answered the bank
              // confirmation; it is never a settings key.
              .filter(([field]) => field !== "bankIdConfirmed" && field !== "apiUrlConfirmed")
              .map(([field, value]) => ({
                op: "set" as const,
                path: [field],
                value,
              })),
          ]
        : [];
      if (ops.length) {
        // No explicit revision: the scope fences with the latest it holds, and this page holds no
        // read it needs to defend — a conflict here is a lost race, not a stale editor.
        const landed = await this.scope.mutate(ops);
        if (!landed) {
          this.failed = true;
          return;
        }
        this.staged.clear();
      }
      await this.form.save();
      this.failed = this.form.shell().failed;
      if (!this.failed) {
        this.savedAt = Date.now();
        // The saved layer is now the one in force, so the "where these values come from" line is
        // stale until it is read again — and it would keep claiming the file for a page that just
        // adopted it.
        this.effectiveRequested = false;
        void this.loadEffective();
      }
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
   * The ops that adopt this page without rewriting what it never showed.
   *
   * The overrides layer outranks the shared config file, so every field this page projects is
   * replaced by whatever the page holds — its defaults included. Writing the RESOLVED values at
   * adoption keeps the effective configuration exactly as it was a second earlier (`autoInject:
   * "recall"`, `autoInjectEveryTurn: true`, `injectTimeoutMs: 40000`, `retainSessions` and the rest
   * all survive the click), while the user's own edit rides on top of them. Fields the user staged
   * are skipped here and written by the caller, so one value never lands twice.
   *
   * Without a resolved read (an older host half, or a failed GET) the baseline is `adopted` alone:
   * `toRuntimeConfig` projects only the keys the document carries, so every untouched field stays
   * the file's.
   */
  private adoptionBaseline(staged: ReadonlySet<string>): SettingsOp[] {
    const ops: SettingsOp[] = [];
    const adopted = this.scope.getSnapshot().value?.adopted === true;
    const eff = this.effectiveConfig;
    if (!adopted) {
      ops.push({ op: "set", path: ["adopted"], value: true });
      if (eff) {
        const keep: Array<[string, unknown]> = [
          ["enabled", eff.enabled],
          ["serverMode", eff.serverMode],
          ["autoInject", eff.autoInject],
          ["autoInjectEveryTurn", eff.autoInjectEveryTurn],
          ["injectTimeoutMs", eff.injectTimeoutMs > 0 ? eff.injectTimeoutMs : undefined],
          ["retainSessions", eff.retainSessions],
          ["compactionAware", eff.compactionAware],
          ["rehydrateMode", eff.rehydrateMode],
          ["codeFactEnabled", eff.codeFactEnabled],
          ["autoSeed", eff.autoSeed],
          ["optInOnly", eff.optInOnly],
          ["logLevel", eff.logLevel],
        ];
        for (const [field, value] of keep) {
          if (staged.has(field) || value === undefined) continue;
          ops.push({ op: "set", path: [field], value });
        }
      }
    }
    // RECALL SELECTION takes its own ownership marker, and for a different reason than `adopted`
    // above: a settings document written by a build that predates these fields carries their SCHEMA
    // DEFAULTS. Projecting those would silently reset a hand-configured `recallOptions` the first
    // time that older page saved anything. So the page claims the fields together with the values
    // in force right now — an upgrade on its own changes nothing, and the next save is a no-op for
    // behavior. `recallOptionsBase` carries the keys the page does not render.
    if (eff && this.scope.getSnapshot().value?.recallPolicyOwned !== true) {
      ops.push({ op: "set", path: ["recallPolicyOwned"], value: true });
      if (!staged.has("autoRecallTypes")) {
        ops.push({ op: "set", path: ["autoRecallTypes"], value: eff.autoRecallTypes });
      }
      if (!staged.has("autoRecallBudget")) {
        ops.push({ op: "set", path: ["autoRecallBudget"], value: eff.autoRecallBudget });
      }
      if (!staged.has("autoRecallMaxTokens")) {
        ops.push({ op: "set", path: ["autoRecallMaxTokens"], value: eff.autoRecallMaxTokens });
      }
      if (!staged.has("recallToolBudget")) {
        ops.push({ op: "set", path: ["recallToolBudget"], value: eff.recallToolBudget });
      }
      if (!staged.has("recallToolMaxTokens")) {
        ops.push({ op: "set", path: ["recallToolMaxTokens"], value: eff.recallToolMaxTokens });
      }
      ops.push({ op: "set", path: ["recallOptionsBase"], value: recallOptionsBaseOf(eff.recallOptions) });
    }
    return ops;
  }


  private discard(): void {
    this.staged.clear();
    this.failed = false;
    this.form.actions().discard();
    this.publish();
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
    if (this.staged.has(field)) return this.staged.get(field);
    const snapshot = this.scope.getSnapshot().value;
    const value = snapshot?.[field];
    const inForce = this.effectiveConfig as unknown as Record<string, unknown> | undefined;
    // The document only owns this field once it has been SAVED. Before that its value is the
    // host's schema default (a local daemon on 9077, no bank), and rendering that over a working
    // self-hosted server is the mistake this page used to make — so the value in force wins until
    // adoption sets the document's own.
    if (snapshot?.adopted === true && value !== undefined) return value;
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
    const stagedDirty = [...this.staged].some(
      ([field, value]) => value !== this.scope.getSnapshot().value?.[field]
    );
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
      injectTimeoutMs: this.form.field("injectTimeoutMs"),
      autoRecallTypes: String(this.effective("autoRecallTypes") ?? DEFAULT_AUTO_RECALL.types),
      autoRecallBudget: String(this.effective("autoRecallBudget") ?? DEFAULT_AUTO_RECALL.budget),
      autoRecallMaxTokens: this.form.field("autoRecallMaxTokens"),
      recallToolBudget: String(this.effective("recallToolBudget") ?? DEFAULT_SETTINGS.recallToolBudget),
      recallToolMaxTokens: this.form.field("recallToolMaxTokens"),
      effective: this.effectiveConfig,
      rehydrateMode: String(this.effective("rehydrateMode") ?? DEFAULT_SETTINGS.rehydrateMode),
      logLevel: String(this.effective("logLevel") ?? DEFAULT_SETTINGS.logLevel),
      enabled: boolean("enabled"),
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
