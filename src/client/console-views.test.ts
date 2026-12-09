/**
 * The four views of the memory console, rendered.
 *
 * One page state machine (`HindsightCardController`) feeds four views over the same draft:
 * Overview, Memory, Connection, Diagnostics. This file pins what each view must SHOW — the single
 * truthful status projection and its action, the library list on the first screen, canonical
 * provenance for switches/selects, the host modal for a target move, the all-off fact, and the
 * revision-conflict comparison. Geometry and the real primitives belong to the browser pass.
 *
 * The walker is the same minimal one the other render tests use: React elements, no reconciler, a
 * hook double. A `initialView` prop exists only for the test: the slot hands the component no such
 * prop.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { HindsightSection, type SectionProps } from "./HindsightSection";
import type { CardState } from "./controller";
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
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [slots[index], (next: unknown) => {
        slots[index] = typeof next === "function" ? (next as (prev: unknown) => unknown)(slots[index]) : next;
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
    useRef: (initial: unknown) => ({ current: initial ?? null }),
  };
});

interface Seen {
  type: unknown;
  props: Record<string, unknown>;
}

function renderTree(element: ReactNode): { html: string; seen: Seen[] } {
  const seen: Seen[] = [];
  hooks.reset();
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
  ok: true,
  source: "file",
  serverMode: "self-hosted",
  enabled: true,
  apiUrl: "http://127.0.0.1:8888",
  bankId: "hermes-personal",
  bankIdTemplate: "coding-agent::{gitProject}",
  autoInject: "recall",
  autoInjectEveryTurn: true,
  backgroundRecall: false,
  autoRecallTypes: "observation",
  autoRecallBudget: "low",
  autoRecallMaxTokens: 2000,
  recallChannelsConfigured: true,
  recallChannelsAllOff: false,
  syncRecallDepth: "low",
  syncRecallMaxTokens: 2000,
  backgroundPromptDepth: "off",
  backgroundPromptMaxTokens: 2000,
  backgroundAssistantDepth: "off",
  backgroundAssistantMaxTokens: 2000,
  supersededRecallKeys: [],
  recallOptions: {},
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
    available: true,
    writable: true,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    serverMode: "self-hosted",
    autoInject: "recall",
    autoInjectEveryTurn: true,
    backgroundRecall: false,
    autoRecallTypes: "observation",
    autoRecallBudget: "low",
    autoRecallMaxTokens: field(),
    syncRecallDepth: "low",
    syncRecallMaxTokens: field(),
    backgroundPromptDepth: "off",
    backgroundPromptMaxTokens: field(),
    backgroundAssistantDepth: "off",
    backgroundAssistantMaxTokens: field(),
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
    saveConflict: undefined,
    effectiveStale: false,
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
  };
}

function page(state: CardState, view: "overview" | "memory" | "connection" | "diagnostics" = "overview") {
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
    reviewConflict: vi.fn(),
    initialView: view,
  } as unknown as SectionProps;
  return { props, ...renderTree(HindsightSection(props)) };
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

describe("one page, four views", () => {
  it("opens on Overview, with a four-item index and the first item current", () => {
    const { html, seen } = page(cardState({ libraries: { ...cardState().libraries, rows: [ROW] } }));
    const labels = seen
      .filter((element) => element.type === "button" && String(element.props["data-view"] ?? "") !== "")
      .map((element) => String(element.props["data-view"]));
    expect(labels).toEqual(["overview", "memory", "connection", "diagnostics"]);
    expect(html).toContain('data-view="overview"');
    expect(html).toMatch(/data-view="overview"[^>]*aria-current="page"/);
    // The other views are not mounted: the page shows one view over one form, not four hidden forms.
    expect(html).not.toContain("connectionHint");
    expect(html).not.toContain("channelsIntro");
  });

  it("keeps every index button a non-submit button", () => {
    const { seen } = page(cardState());
    const nav = seen.filter((element) => element.props["data-view"] !== undefined);
    expect(nav.length).toBe(4);
    for (const element of nav) expect(element.props.type).toBe("button");
  });

  it("renders the other three views from the same state", () => {
    expect(page(cardState(), "memory").html).toContain("channelsIntro");
    expect(page(cardState(), "connection").html).toContain("connectionHint");
    expect(page(cardState(), "diagnostics").html).toContain("reachability");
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
    const diagnostics = page(state, "diagnostics");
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
    const { seen } = page(state, "memory");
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
    expect(note(page(projected, "memory").seen, "autoInject")?.["data-origin"]).toBe("page");

    const known = cardState({ effective: { ...IN_FORCE, pageFields: [] } });
    expect(note(page(known, "memory").seen, "autoInject")?.["data-origin"]).toBe("inherited");

    const unresolved = cardState({ effective: { ...IN_FORCE } });
    expect(note(page(unresolved, "memory").seen, "autoInject")?.["data-origin"]).toBe("resolved");

    const unknown = cardState({ unknownEffective: ["autoInject"] });
    expect(note(page(unknown, "memory").seen, "autoInject")?.["data-origin"]).toBe("unknown");

    const factoryEffective = { ...IN_FORCE, pageFields: [] } as Record<string, unknown>;
    delete factoryEffective.autoInject;
    const factory = cardState({ effective: factoryEffective as unknown as EffectiveConfigPayload });
    expect(note(page(factory, "memory").seen, "autoInject")?.["data-origin"]).toBe("factory");
  });

  it("writes the canonical field key for the three legacy selects while keeping stable ids", () => {
    const { seen } = page(cardState(), "memory");
    for (const [id, field] of [
      ["hindsight-auto-recall-types", "autoRecallTypes"],
      ["hindsight-auto-recall-budget", "autoRecallBudget"],
      ["hindsight-recall-tool-budget", "recallToolBudget"],
    ] as const) {
      expect(seen.some((element) => element.type === "select" && element.props.id === id)).toBe(true);
      expect(seen.some((element) => element.props["data-select-row"] === field)).toBe(true);
      expect(note(seen, field)).toBeDefined();
    }
  });

  it("previews an unsaved draft separately from the value in force", () => {
    const { html } = page(cardState({ dirty: true, autoInject: "none" }), "memory");
    expect(html).toContain("afterSave");
  });
});

describe("the target confirmation is the host modal (UI-05)", () => {
  it("renders one host dialog, with Cancel first, and no inline alertdialog", () => {
    const pending = { field: "bankId" as const, from: "hermes-personal", to: "other-bank" };
    const { seen, props } = page(cardState({ pending }));
    const dialog = seen.find((element) => element.props.role === "dialog");
    expect(dialog).toBeDefined();
    expect(dialog?.props["aria-modal"]).toBe("true");
    expect(seen.some((element) => element.props.role === "alertdialog")).toBe(false);
    expect(textOf(dialog?.props["aria-label"])).toBe("confirmBank");
    expect(textOf(dialog?.props.description)).toContain("hermes-personal");
    expect(textOf(dialog?.props.description)).toContain("other-bank");
    const cancel = buttonIndex(seen, "confirmCancel");
    const apply = buttonIndex(seen, "confirmApply");
    expect(cancel).toBeGreaterThan(-1);
    expect(cancel).toBeLessThan(apply);
    (dialog?.props.onClose as () => void)();
    expect(props.cancelPending).toHaveBeenCalledTimes(1);
    (seen[apply]?.props.onClick as () => void)();
    expect(props.confirmPending).toHaveBeenCalledTimes(1);
  });

  it("shows the other dimensions changing in the same write", () => {
    const pending = {
      field: "serverMode" as const,
      from: "self-hosted",
      to: "daemon",
      also: [{ field: "apiUrl" as const, from: "http://127.0.0.1:8888", to: "" }],
    };
    const { seen } = page(cardState({ pending }));
    const dialog = seen.find((element) => element.props.role === "dialog");
    expect(textOf(dialog?.props.children)).toContain("apiUrl");
  });
});

describe("the all-off fact is authoritative (UI-07)", () => {
  const allOffEffective = { ...IN_FORCE, recallChannelsAllOff: true } as EffectiveConfigPayload;

  it("says all three channels are off in Overview and Memory", () => {
    const state = cardState({ effective: allOffEffective });
    expect(page(state).html).toContain("allChannelsOff");
    expect(page(state, "memory").html).toContain("allChannelsOff");
  });

  it("does not say it when the host says false", () => {
    expect(page(cardState({ effective: { ...IN_FORCE, recallChannelsAllOff: false } })).html).not.toContain("allChannelsOff");
  });

  it("derives it from complete depths for an older host, and stays silent when a depth is missing", () => {
    const complete = { ...IN_FORCE } as Record<string, unknown>;
    delete complete.recallChannelsAllOff;
    complete.syncRecallDepth = "off";
    complete.backgroundPromptDepth = "off";
    complete.backgroundAssistantDepth = "off";
    expect(page(cardState({ effective: complete as unknown as EffectiveConfigPayload })).html).toContain("allChannelsOff");

    complete.syncRecallDepth = "";
    expect(page(cardState({ effective: complete as unknown as EffectiveConfigPayload })).html).not.toContain("allChannelsOff");
  });

  it("keeps the global switch and autoInject:none as separate reasons", () => {
    const off = page(cardState({ enabled: false, enabledInForce: false, effective: { ...allOffEffective } })).html;
    expect(off).toContain("statusOff");
    expect(off).not.toContain("allChannelsOff");
    const none = page(
      cardState({ autoInject: "none", effective: { ...allOffEffective, autoInject: "none" } })
    ).html;
    expect(none).toContain("automaticOff");
    expect(none).not.toContain("allChannelsOff");
  });
});

describe("a revision conflict is its own state", () => {
  it("shows Before / Now / Draft with review and discard, never a silent overwrite", () => {
    const state = cardState({
      failed: true,
      saveBlocked: "conflict",
      dirty: true,
      bankIdTemplate: { text: "custom::{gitProject}", overridden: true, invalid: false },
      saveConflict: {
        baseRevision: 1,
        currentRevision: 2,
        rows: [{ field: "bankIdTemplate", before: "coding-agent::{gitProject}", now: "team::{gitProject}", draft: "custom::{gitProject}" }],
      },
    });
    const { html, seen, props } = page(state);
    expect(html).toContain("conflictTitle");
    expect(html).toContain("conflictBefore");
    expect(html).toContain("conflictNow");
    expect(html).toContain("conflictDraft");
    expect(html).toContain("team::{gitProject}");
    expect(html).toContain("custom::{gitProject}");
    const review = seen.find((element) => element.type === "button" && textOf(element.props.children) === "conflictReview");
    expect(review).toBeDefined();
    (review?.props.onClick as () => void)();
    expect(props.reviewConflict).toHaveBeenCalledTimes(1);
    expect(buttonIndex(seen, "conflictDiscard")).toBeGreaterThan(-1);
  });
});

describe("layout promises the page can test structurally", () => {
  it("ships the container rule, the narrow fallback and the 44px touch target", () => {
    const { html } = page(cardState());
    expect(html).toContain("container-type:inline-size");
    expect(html).toContain("@container (max-width:520px)");
    expect(html).toContain("@media (max-width:640px)");
    expect(html).toContain("min-height:44px");
    expect(html).toContain("[data-hindsight-nav] button:focus-visible");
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
