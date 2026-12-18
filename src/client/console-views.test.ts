import { AUTORECALL_DEFAULTS } from "../autorecall-fields";
/**
 * The five views of the memory console, rendered.
 *
 * One page state machine (`HindsightCardController`) feeds five views over the same draft:
 * Overview, Recall, Retain, Tools, Connection. This file pins what each view must SHOW — the single
 * truthful status projection and its action, the library list on the first screen, canonical
 * provenance for switches/selects, the host modal for a target move, the all-off fact, and the
 * revision-conflict comparison. Geometry and the real primitives belong to the browser pass.
 *
 * The walker is the same minimal one the other render tests use: React elements, no reconciler, a
 * hook double. Other views are reached through the actual navigation click handler.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { HindsightSection, type SectionProps } from "./HindsightSection";
import { AUTORECALL_CSS, HINDSIGHT_CHROME_CSS } from "./autorecall-styles";
import { HindsightCardController, SETUP_ANSWER_TIMEOUT_MS, type CardState } from "./controller";
import type { SettingsOp } from "@deepseek-ai/dsh-client-ui-primitives";
import { DEFAULT_SETTINGS } from "../fields";
import type { EffectiveConfigPayload } from "../config-contract";

const hooks = vi.hoisted(() => {
  const byType = new Map<unknown, unknown[]>();
  const stack: Array<[unknown[], number]> = [];
  let slots: unknown[] = [];
  let cursor = 0;
  return {
    enter(type: unknown) {
      stack.push([slots, cursor]);
      slots = byType.get(type) ?? [];
      byType.set(type, slots);
      cursor = 0;
    },
    exit() {
      const previous = stack.pop();
      if (previous !== undefined) [slots, cursor] = previous;
    },
    reset() {
      byType.clear();
      stack.length = 0;
      slots = [];
      cursor = 0;
    },
    useRef: (initial: unknown): { current: unknown } => ({ current: initial }),
    useState(initial: unknown) {
      const currentSlots = slots;
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [slots[index], (next: unknown) => {
        currentSlots[index] = typeof next === "function" ? (next as (prev: unknown) => unknown)(currentSlots[index]) : next;
      }];
    },
    useEffect(effect: () => void | (() => void)) {
      cursor++;
      effect();
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: hooks.useState,
    useEffect: hooks.useEffect,
    useLayoutEffect: hooks.useEffect,
    useRef: (initial: unknown) => hooks.useRef(initial),
  };
});

interface Seen {
  type: unknown;
  props: Record<string, unknown>;
}

function renderTree(element: ReactNode): { html: string; seen: Seen[] } {
  const seen: Seen[] = [];
  // Hooks persist for navigation; page() resets them between scenarios.
  const walk = (node: ReactNode): string => {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (Array.isArray(node)) return node.map(walk).join("");
    if (typeof node !== "object") return String(node);
    const { type, props } = node as ReactElement<Record<string, unknown>>;
    if (typeof type === "function") {
      hooks.enter(type);
      let produced: ReactNode;
      try {
        produced = (type as (p: Record<string, unknown>) => ReactNode)(props ?? {});
      } finally {
        hooks.exit();
      }
      return walk(produced);
    }
    const { children, ...rest } = props ?? {};
    seen.push({ type, props: props ?? {} });
    const attributes = Object.entries(rest)
      .filter(
        ([key]) =>
          key.startsWith("data-") ||
          key === "aria-label" ||
          key === "aria-current" ||
          key === "aria-modal" ||
          key === "aria-busy" ||
          key === "aria-describedby" ||
          key === "aria-hidden" ||
          key === "aria-invalid" ||
          key === "role" ||
          key === "type" ||
          key === "disabled"
      )
      .map(([key, value]) => ` ${key}="${key === "style" ? JSON.stringify(value).replace(/"/g, "'") : String(value)}"`)
      .join("");
    return `<${String(type)}${attributes}>${walk(children as ReactNode)}</${String(type)}>`;
  };
  return { html: walk(element), seen };
}

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}(${JSON.stringify(params)})` : key);

const IN_FORCE: EffectiveConfigPayload = {
  ...AUTORECALL_DEFAULTS,
  ok: true,
  source: "file",
  serverMode: "self-hosted",
  enabled: true,
  apiUrl: "http://127.0.0.1:8888",
  bankId: "hermes-personal",
  bankIdTemplate: "coding-agent::{gitProject}",
  autoInject: "pages",
  autoInjectEveryTurn: true,
  recallToolBudget: "mid",
  recallToolMaxTokens: 0,
  injectTimeoutMs: 40000,
  retainSessions: true,
  compactionAware: true,
  autoSeed: false,
  optInOnly: false,
  codeFactEnabled: false,
  rehydrateMode: "handle",
  logLevel: "info",
  apiPort: 9077,
};

const ROW = {
  bankId: "coding-agent::hindsight-dsh",
  label: "hindsight-dsh",
  factCount: 65,
  sessions: 2,
  canDelete: true,
  lastWriteAt: "2026-10-15T10:01:40.000Z",
};

function cardState(overrides: Partial<CardState> = {}): CardState {
  const field = () => ({ text: "", overridden: false, invalid: false });
  return {
    ...AUTORECALL_DEFAULTS, contextualMinRerankerScore: field(), contextualMinFinalScore: field(), contextualWindow: field(), contextualQueryChars: field(), contextualRenewalPercent: field(), contextualNewEntries: field(),
    disabledTools: [],
    toolDefaults: {},
    available: true,
    writable: true,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    serverMode: "self-hosted",
    autoInject: "pages",
    autoInjectEveryTurn: true,
    recallToolBudget: "mid",
    recallToolMaxTokens: field(),
    injectTimeoutMs: field(),
    effective: IN_FORCE,
    factoryDefaults: { ...DEFAULT_SETTINGS },
    factoryResets: [],
    rehydrateMode: "handle",
    logLevel: "info",
    enabled: true,
    enabledInForce: true,
    enabledStagedOff: false,
    retainSessions: true,
    compactionAware: true,
    codeFactEnabled: false,
    autoSeed: true,
    optInOnly: false,
    apiUrl: field(),
    apiPort: field(),
    uvDir: field(),
    bankId: field(),
    bankIdTemplate: field(),
    apiToken: field(),
    llmChoice: "",
    llmChoices: [],
    llmChoiceStale: false,
    check: { status: "idle", at: undefined, error: undefined },
    pending: undefined,
    savedAt: undefined,
    saveNote: undefined,
    saveBlocked: undefined,
    invalidFields: [],
    effectiveRead: "ready",
    unknownEffective: [],
    ownedFields: [],
    draftRestored: false,
    adoptedNow: false,
    tokenRemovalPending: false,
    setup: { at: Date.now(), phase: "ok", code: "ok", steps: [] },
    setupPending: false,
    setupUnanswered: false,
    setupUnavailable: false,
    setupStartedAt: undefined,
    apiTokenConfigured: false,
    apiTokenKnown: true,
    libraries: {
      status: "ready",
      rows: [],
      error: undefined,
      endpoint: undefined,
      hidden: 0,
      confirming: undefined,
      deleting: undefined,
      removedLabel: undefined,
    },
    ...overrides,
    serverModeInForce: overrides.serverModeInForce ?? overrides.serverMode ?? "self-hosted",
  };
}

function page(state: CardState, view: "overview" | "recall" | "retain" | "tools" | "connection" = "overview") {
  const props = {
    t,
    useHindsightCard: <S,>(selector: (snapshot: CardState) => S) => selector(state),
    edit: vi.fn(),
    resetField: vi.fn(),
    resetStagedField: vi.fn(),
    removeToken: vi.fn(),
    retryEffective: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
    stage: vi.fn(),
    runSetup: vi.fn(),
    requestStage: vi.fn(),
    confirmPending: vi.fn(),
    cancelPending: vi.fn(),
    checkEndpoint: vi.fn(),
    refreshLibraries: vi.fn(),
    askRemove: vi.fn(),
    cancelRemove: vi.fn(),
    confirmRemove: vi.fn(),
  } as unknown as SectionProps;
  hooks.reset();
  const draw = () => renderTree({ type: HindsightSection, props } as unknown as ReactElement);
  let rendered = draw();
  if (view !== "overview") {
    const nav = rendered.seen.find((item) => item.props["data-view"] === view);
    (nav?.props.onClick as () => void)();
    rendered = draw();
  }
  return { props, ...rendered };
}

function note(seen: Seen[], field: string): Record<string, unknown> | undefined {
  return seen.find((element) => element.props["data-field-note"] === field)?.props;
}

function textOf(children: unknown): string {
  if (children === null || children === undefined || typeof children === "boolean") return "";
  if (Array.isArray(children)) return children.map(textOf).join("");
  if (typeof children === "object") {
    const element = children as ReactElement<Record<string, unknown>>;
    return typeof element.type === "function" ? "" : textOf(element.props?.children);
  }
  return String(children);
}

function buttonIndex(seen: Seen[], label: string): number {
  return seen.findIndex((element) => element.type === "button" && textOf(element.props.children) === label);
}

describe("shared buffer-preview chrome", () => {
  it.each(["overview", "recall", "retain", "tools", "connection"] as const)("shares the native chrome in %s with stable plugin dialog geometry", (view) => {
    const { seen } = page(cardState(), view);
    const styles = seen.filter(item => item.type === "style").map(item => item.props.children);
    expect(styles).toContain(HINDSIGHT_CHROME_CSS);
    // Keep rules mounted across tabs; only the active Recall marker applies them.
    expect(styles).toContain(AUTORECALL_CSS);
    const root = seen.find(item => item.props["data-hindsight-page"] === "true");
    expect(root?.props["data-hindsight-autorecall"]).toBe(view === "recall" ? "true" : undefined);
  });

  it("keeps theme, focus and readout rules plugin-scoped and the width exception separate", () => {
    expect(HINDSIGHT_CHROME_CSS).toContain("--hd-bg:var(--dsw-alias-bg-base)");
    expect(HINDSIGHT_CHROME_CSS).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(HINDSIGHT_CHROME_CSS).not.toMatch(/--dsw-[\w-]+\s*:/);
    expect(HINDSIGHT_CHROME_CSS).toContain("button,input,select,summary,[tabindex]");
    expect(HINDSIGHT_CHROME_CSS).toContain("[data-hindsight-page] [data-effective-field] dd");
    expect(HINDSIGHT_CHROME_CSS).toContain(':has([data-hindsight-page])');
    expect(HINDSIGHT_CHROME_CSS).not.toContain(".hd-layout");
    expect(AUTORECALL_CSS).not.toContain('data-shortcut-modal');
  });

  it("gives native cards the inspector heading rhythm and wrapping actions", () => {
    const { seen } = page(cardState(), "connection");
    const heading = seen.find(item => item.type === "h3" && item.props.children === "reachability");
    expect(heading?.props.style).toMatchObject({ fontSize: 16, fontWeight: 500 });
    const header = seen.find(item => item.type === "div" && (item.props.style as Record<string, unknown> | undefined)?.justifyContent === "space-between");
    expect(header?.props.style).toMatchObject({ flexWrap: "wrap", minWidth: 0 });
  });
});

describe("one page, five views", () => {
  it("opens on Overview, with a five-item index and the first item current", () => {
    const { html, seen } = page(cardState({ libraries: { ...cardState().libraries, rows: [ROW] } }));
    const labels = seen
      .filter((element) => element.type === "button" && String(element.props["data-view"] ?? "") !== "")
      .map((element) => String(element.props["data-view"]));
    expect(labels).toEqual(["overview", "recall", "retain", "tools", "connection"]);
    expect(html).toContain('data-view="overview"');
    expect(html).toMatch(/data-view="overview"[^>]*aria-current="page"/);
    // The other views are not mounted: the page shows one view over one form, not four hidden forms.
    expect(html).not.toContain("connectionHint");
    expect(html).not.toContain("channelsIntro");
  });

  it("keeps every index button a non-submit button", () => {
    const { seen } = page(cardState());
    const nav = seen.filter((element) => element.props["data-view"] !== undefined);
    expect(nav.length).toBe(5);
    for (const element of nav) expect(element.props.type).toBe("button");
  });

  it("renders the other three views from the same state", () => {
    expect(page(cardState(), "tools").html).toContain("toolsCatalogue");
    expect(page(cardState(), "connection").html).toContain("connectionHint");
    expect(page(cardState(), "connection").html).toContain("reachability");
  });
});

describe("the status projection (UI-02, UI-04)", () => {
  it("has exactly one live status in the external ready state", () => {
    const { html } = page(cardState());
    expect((html.match(/role="status"/g) ?? []).length).toBe(1);
    expect(html).toContain("statusOn");
    expect(html).toContain("connectionNotChecked");
    expect(html).toContain("checkNow");
    expect(html).not.toContain("setupStart");
  });

  it("has exactly one live status in the daemon failed state, and the fix is at the top", () => {
    const state = cardState({
      serverMode: "daemon",
      setup: { at: 1, phase: "failed", code: "uv-missing", steps: [] },
    });
    const { html, seen } = page(state);
    expect((html.match(/role="status"/g) ?? []).length).toBe(1);
    expect(html).toContain("setupFailed");
    expect(html).toContain("setupReason.uv-missing");
    expect(html).toContain("setupUvRemedy");
    // The setup action is inside the status card, before the library rows and before any later card.
    const action = buttonIndex(seen, "setupRetry");
    expect(action).toBeGreaterThan(-1);
    const refresh = seen.findIndex((element) => element.props["aria-label"] === "librariesRefresh");
    expect(refresh).toBeGreaterThan(-1);
    expect(action).toBeLessThan(refresh);
  });

  it("offers setup for a daemon that is not set up, and does not offer it twice", () => {
    const { html } = page(cardState({ serverMode: "daemon", setup: undefined }));
    expect(html).toContain("setupNotReady");
    expect(html).toContain("setupStart");
    expect((html.match(/setupStart/g) ?? []).length).toBe(1);
  });

  it("shows steps and a disabled action while a run is in flight", () => {
    const { html, seen } = page(
      cardState({
        serverMode: "daemon",
        setupPending: true,
        setupStartedAt: Date.now() - 1_000,
        setup: { at: 1, phase: "running", code: "ok", steps: [{ id: "uv", ok: true }] },
      })
    );
    expect(html).toContain("setupRunning");
    expect(html).toContain("setupStep.uv");
    const action = seen.find((element) => element.type === "button" && textOf(element.props.children) === "setupRunningButton");
    expect(action?.props.disabled).toBe(true);
    expect(html).toContain('aria-hidden="true"');
  });

  it("offers enable-and-set-up only when the switch is off in force, not when the draft turned it off", () => {
    const offInForce = page(
      cardState({ serverMode: "daemon", enabled: false, enabledInForce: false, enabledStagedOff: false, setup: undefined })
    );
    expect(offInForce.html).toContain("enableAndSetUp");

    const stagedOff = page(
      cardState({ serverMode: "daemon", enabled: false, enabledInForce: true, enabledStagedOff: true, setup: undefined })
    );
    expect(stagedOff.html).toContain("stagedOffHint");
    expect(stagedOff.html).not.toContain("enableAndSetUp");
  });

  it("asks an external profile to check the server, never to switch to the local one behind its back", () => {
    const { html } = page(cardState({ serverMode: "self-hosted", check: { status: "error", at: 10, error: "ECONNREFUSED" } }));
    expect(html).toContain("checkAgain");
    expect(html).toContain("ECONNREFUSED");
    expect(html).not.toContain("setupSwitchToLocal");
    expect(html).not.toContain("setupStart");
  });

  it("words older-host and unreadable reads differently, with retry only for the retryable one", () => {
    const older = page(cardState({ effective: undefined, effectiveRead: "older-host" })).html;
    const failed = page(cardState({ effective: undefined, effectiveRead: "unreadable" })).html;
    expect(older).toContain("statusOlderHost");
    expect(older).not.toContain("statusRetry");
    expect(failed).toContain("statusReadFailed");
    expect(failed).toContain("statusRetry");
  });
});

describe("independent effective contextual recall summary", () => {
  it("shows the contextual master and session independently of legacy injection", () => {
    const state = cardState({ effective: { ...IN_FORCE, contextualEnabled: true, autoInject: "none", contextualTriggerNewUser: "high" } });
    const overview = page(state);
    expect(overview.html).toContain('data-effective-field="contextualEnabled"');
    expect(overview.html).toContain("summaryCompatibility");
    expect(overview.html).toContain("live.noSession");
    expect(overview.html).not.toContain('data-automatic-off="true"');
    expect(overview.html).not.toContain("automaticOff");
    const recall = page(state, "recall");
    expect(recall.html).toContain('data-compatibility-off="true"');
    expect(recall.html).not.toContain('data-automatic-off="true"');
    expect(recall.html).not.toContain('data-all-off="true"');
  });
  it("warns on eight applied off triggers regardless of legacy injection", () => {
    const state = cardState({ effective: { ...IN_FORCE, contextualEnabled: true, autoInject: "none" } });
    expect(page(state).html).toContain('data-all-off="true"');
    expect(page(state, "recall").html).toContain('data-all-off="true"');
    expect(page(cardState({ effective: { ...IN_FORCE, contextualEnabled: false } })).html).not.toContain('data-all-off="true"');
    expect(page({ ...state, unknownEffective: ["contextualTriggerNewUser"] }).html).not.toContain('data-all-off="true"');
    const missing = { ...IN_FORCE, contextualEnabled: true } as Record<string, unknown>;
    delete missing.contextualTriggerNewUser;
    expect(page(cardState({ effective: missing as unknown as EffectiveConfigPayload })).html).not.toContain('data-all-off="true"');
  });
  it("does not turn a missing contextual master into off", () => {
    const unknown = page(cardState({ unknownEffective: ["contextualEnabled"], effective: { ...IN_FORCE, contextualEnabled: false } }));
    expect(unknown.html).toMatch(/data-effective-field="contextualEnabled"[^>]*>.*?unknownValue/);
  });
});

describe("the library list is on the first screen (UI-03)", () => {
  it("shows the rows, their counts and the delete control in Overview", () => {
    const { html } = page(cardState({ libraries: { ...cardState().libraries, rows: [ROW], endpoint: "http://127.0.0.1:9077" } }));
    expect(html).toContain("hindsight-dsh");
    expect(html).toContain("coding-agent::hindsight-dsh");
    expect(html).toContain('libraryFacts({"n":65})');
    expect(html).toContain('aria-label="libraryRemove: hindsight-dsh"');
    expect(html).toContain("http://127.0.0.1:9077");
  });

  it("keeps Diagnostics to reachability — no second library list", () => {
    const state = cardState({ libraries: { ...cardState().libraries, rows: [ROW] } });
    const diagnostics = page(state, "connection");
    expect(diagnostics.html).toContain("reachability");
    expect(diagnostics.html).not.toContain("coding-agent::hindsight-dsh");
    expect(diagnostics.html).not.toContain("libraryRemove: hindsight-dsh");
  });
});

describe("canonical provenance on every control (UI-01)", () => {
  it("reads ownership from the manifest, not from the rendered value", () => {
    const state = cardState({
      serverMode: "daemon",
      ownedFields: ["retainSessions"],
      retainSessions: false,
      enabled: false,
      enabledInForce: false,
      effective: { ...IN_FORCE, enabled: false },
    });
    const { seen } = page(state, "retain");
    // A switch whose value is `off` is not proof that this page owns it; the manifest is.
    expect(note(seen, "retainSessions")?.["data-origin"]).toBe("page");
    // The master switch lives in the status card (Overview); the same data rule applies there.
    const overview = page({ ...state, effective: { ...IN_FORCE, enabled: false, pageFields: [] } });
    expect(note(overview.seen, "enabled")?.["data-origin"]).toBe("inherited");
  });

  it("distinguishes page projection, known lower layer, unresolved provenance, unknown and factory", () => {
    const projected = cardState({
      effective: { ...IN_FORCE, pageFields: ["autoInject"] },
      ownedFields: [],
    });
    expect(note(page(projected, "recall").seen, "autoInject")?.["data-origin"]).toBe("page");

    const known = cardState({ effective: { ...IN_FORCE, pageFields: [] } });
    expect(note(page(known, "recall").seen, "autoInject")?.["data-origin"]).toBe("inherited");

    const unresolved = cardState({ effective: { ...IN_FORCE } });
    expect(note(page(unresolved, "recall").seen, "autoInject")?.["data-origin"]).toBe("resolved");

    const unknown = cardState({ unknownEffective: ["autoInject"] });
    expect(note(page(unknown, "recall").seen, "autoInject")?.["data-origin"]).toBe("unknown");

    const factoryEffective = { ...IN_FORCE, pageFields: [] } as Record<string, unknown>;
    delete factoryEffective.autoInject;
    const factory = cardState({ effective: factoryEffective as unknown as EffectiveConfigPayload });
    expect(note(page(factory, "recall").seen, "autoInject")?.["data-origin"]).toBe("factory");
  });


});

describe("the target confirmation is the host modal (UI-05)", () => {
  it("renders an alertdialog with Apply first and handles an Escape key event", () => {
    const target = new EventTarget();
    const applyFocus = vi.fn();
    const cancelFocus = vi.fn();
    const apply = { focus: applyFocus };
    const cancel = { focus: cancelFocus };
    const documentDouble = Object.assign(target, { activeElement: cancel });
    vi.stubGlobal("document", documentDouble);
    const useRef = vi.spyOn(hooks, "useRef").mockReturnValue({ current: {
      querySelector: () => apply,
      querySelectorAll: () => [apply, cancel],
      contains: (node: unknown) => node === apply || node === cancel,
    } });
    const { seen, props } = page(cardState({ pending: { field: "bankId", from: "hermes-personal", to: "other-bank" } }));
    expect(seen.find((element) => element.props.role === "alertdialog")?.props["aria-modal"]).toBe("true");
    expect(buttonIndex(seen, "confirmApply")).toBeLessThan(buttonIndex(seen, "confirmCancel"));
    expect(applyFocus).toHaveBeenCalledOnce();
    const tab = Object.assign(new Event("keydown", { cancelable: true }), { key: "Tab", shiftKey: false });
    target.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(applyFocus).toHaveBeenCalledTimes(2);
    documentDouble.activeElement = apply;
    const backTab = Object.assign(new Event("keydown", { cancelable: true }), { key: "Tab", shiftKey: true });
    target.dispatchEvent(backTab);
    expect(backTab.defaultPrevented).toBe(true);
    expect(cancelFocus).toHaveBeenCalledOnce();
    const escape = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
    target.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(props.cancelPending).toHaveBeenCalledOnce();
    useRef.mockRestore();
    vi.unstubAllGlobals();
  });

  it("shows the other dimensions changing in the same write", () => {
    const pending = {
      field: "serverMode" as const,
      from: "self-hosted",
      to: "daemon",
      also: [{ field: "apiUrl" as const, from: "http://127.0.0.1:8888", to: "" }],
    };
    const { seen } = page(cardState({ pending }));
    const dialog = seen.find((element) => element.props.role === "alertdialog");
    expect(textOf(dialog?.props.children)).toContain("apiUrl");
  });
});

describe("layout promises the page can test structurally", () => {
  it("ships the container rule, the narrow fallback and the 44px touch target", () => {
    const { html } = page(cardState());
    expect(html).not.toContain("container-type:inline-size");
    expect(html).toContain("@container hindsight-v2");
    // Rules are stable across navigation; Overview does not opt into their container.
    expect(page(cardState()).seen.find(item => item.props["data-hindsight-page"] === "true")?.props["data-hindsight-autorecall"]).toBeUndefined();
    expect(html).toContain("@media (max-width:640px)");
    expect(html).toContain("min-height:44px");
    // All plugin views now use the approved preview's visible keyboard focus treatment.
    expect(html).toContain(":focus-visible { outline:2px solid var(--hd-ring)");
  });
});

describe("long ids and URLs wrap instead of widening the card (F-1)", () => {
  const LONG_URL = `http://127.0.0.1:8888/${"segment-".repeat(12)}column`;

  it("breaks anywhere in every field-note helper and draft line", () => {
    const { seen } = page(cardState({ apiUrl: { text: LONG_URL, overridden: true, invalid: false } }), "connection");
    const lines = seen.filter(
      (element) =>
        element.type === "p" &&
        (element.props["data-field-note-line"] !== undefined || element.props["data-draft-note"] !== undefined),
    );
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      const style = line.props.style as Record<string, unknown>;
      // `anywhere` also lowers min-content, so the flex row shrinks instead of pushing the page.
      expect(style.overflowWrap).toBe("anywhere");
      expect(style.minWidth).toBe(0);
    }
  });

  it("carries a long draft URL on a wrapping line rather than a bare paragraph", () => {
    const { seen } = page(cardState({ apiUrl: { text: LONG_URL, overridden: true, invalid: false } }), "connection");
    const draft = seen.find((element) => element.props["data-draft-note"] === "apiUrl");
    expect(draft).toBeDefined();
    expect(textOf(draft?.props.children)).toContain(LONG_URL);
    expect((draft?.props.style as Record<string, unknown>).overflowWrap).toBe("anywhere");
  });

  it("gives the primary status action the 44px touch target on narrow slots", () => {
    const { html } = page(cardState());
    expect(html).toContain("[data-hindsight-page] [data-status-action] button{min-height:44px}");
  });
});

/** Drive the real controller through edits, saves and setup outcomes before rendering. */
function livePage(mode: string) {
  const value: Record<string, unknown> = { ...DEFAULT_SETTINGS, adopted: true, serverMode: mode, apiUrl: IN_FORCE.apiUrl, bankId: IN_FORCE.bankId };
  const listeners = new Set<() => void>();
  const writes: SettingsOp[][] = [];
  let revision = 1;
  let refuse = false;
  const scope = {
    getSnapshot: () => ({ status: "ready", writable: true, value, user: {}, base: DEFAULT_SETTINGS, revision, mode: "host" }),
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    mutate: async (ops: SettingsOp[]) => {
      if (refuse) return false;
      writes.push(ops);
      for (const op of ops) if (op.op === "set") value[op.path[0]!] = op.value;
      revision++;
      for (const fn of listeners) fn();
      return true;
    },
  };
  const card = new HindsightCardController(scope as never, { configForms: { get: () => scope } } as never);
  return { card, face: card.inject(), writes, value, refuse: () => { refuse = true; }, allow: () => { refuse = false; } };
}
async function flushRead() { for (let i = 0; i < 10; i++) await Promise.resolve(); }

describe("controller-to-view mode transitions", () => {
  it("keeps external status and diagnostics while Connection drafts a daemon", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(IN_FORCE))));
    const { card, face, writes } = livePage("self-hosted");
    try {
      await flushRead();
      face.stage("serverMode", "daemon");
      const state = () => face.hooks.hindsightCard.getSnapshot();
      expect(state().serverMode).toBe("daemon");
      expect(state().serverModeInForce).toBe("self-hosted");
      expect(page(state()).html).toContain("checkNow");
      expect(page(state()).html).not.toContain("setupStart");
      expect(page(state(), "connection").html).toContain("daemonLlm");
      expect(page(state(), "connection").html).toContain('data-effective-field="apiUrl"');
      await face.runSetup();
      expect(writes).toHaveLength(0);
      expect(state().serverMode).toBe("daemon");
    } finally { card.dispose(); vi.unstubAllGlobals(); }
  });

  it("setup against the running daemon does not discard an external draft", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...IN_FORCE, serverMode: "daemon" }))));
    const { card, face } = livePage("daemon");
    try {
      await flushRead();
      face.stage("serverMode", "cloud");
      await face.runSetup();
      expect(face.hooks.hindsightCard.getSnapshot().serverMode).toBe("cloud");
      expect(face.hooks.hindsightCard.getSnapshot().serverModeInForce).toBe("daemon");
    } finally { card.dispose(); vi.unstubAllGlobals(); }
  });

  it.each(["unavailable", "unanswered", "pending", "running"])("ignores old local %s readiness after saving external mode", async (outcome) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(IN_FORCE))));
    const live = livePage("daemon");
    try {
      await flushRead();
      if (outcome === "unavailable") live.refuse();
      await live.face.runSetup();
      live.allow();
      if (outcome === "unanswered") await vi.advanceTimersByTimeAsync(SETUP_ANSWER_TIMEOUT_MS + 100);
      if (outcome === "running") {
        // A host progress answer can also remain in the document after a mode switch.
        live.value.setupStatus = JSON.stringify({ at: Date.now() + 1, phase: "running", step: "start", steps: [] });
      }
      live.face.stage("serverMode", "self-hosted");
      await live.face.save();
      live.face.confirmPending();
      await live.face.save();
      await flushRead();
      const state = live.face.hooks.hindsightCard.getSnapshot();
      expect(state.serverModeInForce).toBe("self-hosted");
      const html = page(state).html;
      expect(html).toContain("checkNow");
      expect(html).not.toMatch(/setupOutdated|setupUnanswered|setupRunning|setupRetry/);
    } finally { live.card.dispose(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it.each([404, 503])("does not introduce a permanent post-save target lock on GET %i", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status })));
    const { card, face, writes } = livePage("self-hosted");
    try {
      await flushRead();
      face.stage("logLevel", "debug");
      await face.save();
      for (const bank of ["second-bank", "third-bank"]) {
        face.edit("bankId", bank);
        await face.save();
        expect(face.hooks.hindsightCard.getSnapshot().pending?.field).toBe("bankId");
        face.confirmPending();
        await face.save();
      }
      expect(writes).toHaveLength(3);
    } finally { card.dispose(); vi.unstubAllGlobals(); }
  });
});
