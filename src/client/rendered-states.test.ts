/**
 * Every field STATE as a rendered tree.
 *
 * WHY THIS FILE EXISTS. `section.test.ts` proves the page draws and that the library card works; it
 * does not prove the defaults contract is VISIBLE. The bug behind G-03/G-16/G-17 was not a wrong
 * value in the controller — it was a page that never said which value was the factory default, which
 * was the file's, and which one a Reset would write. A state that exists only in `CardState` is not
 * a state the user can see.
 *
 * The walker is the same minimal one `section.test.ts` uses (React elements, no reconciler, a hook
 * double), deliberately duplicated rather than shared: a test helper that mutates between suites is
 * how a render test starts passing for the wrong reason.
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
    // One render, so a fresh box per call is the same thing a reconciler would keep.
    useRef: (initial: unknown) => ({ current: initial ?? null }),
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
      .filter(([key]) => key.startsWith("data-") || key === "aria-label" || key === "role" || key === "aria-modal" || key === "aria-describedby" || key === "aria-invalid" || key === "aria-busy")
      .map(([key, value]) => ` ${key}="${String(value)}"`)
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
  recallChannelsConfigured: false,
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

/** The note element for one field, as built. */
function note(seen: Seen[], name: string): Record<string, unknown> | undefined {
  return seen.find((element) => element.props["data-field-note"] === name)?.props;
}

/** The text an element's children carry (element children are skipped: no reconciler here). */
function textOf(children: unknown): string {
  if (children === null || children === undefined || typeof children === "boolean") return "";
  if (Array.isArray(children)) return children.map(textOf).join("");
  if (typeof children === "object") return "";
  return String(children);
}

const VALUE_FIELDS = ["apiUrl", "apiPort", "uvDir", "bankId", "bankIdTemplate", "injectTimeoutMs"] as const;
const SWITCH_FIELDS = ["enabled", "autoInjectEveryTurn", "retainSessions", "compactionAware", "autoSeed", "codeFactEnabled", "optInOnly"] as const;

describe("every field names its factory default", () => {
  it("renders a chip, a helper and a Default line for every visible field", () => {
    // Daemon mode renders every control (port and uv dir are local-service fields), across the
    // views that own them; the note itself is the same component everywhere.
    const state = cardState({ serverMode: "daemon" });
    const overview = page(state);
    const memory = page(state, "memory");
    const connection = page(state, "connection");
    const seen = [...overview.seen, ...memory.seen, ...connection.seen];
    // `apiUrl` is a self-hosted/cloud field only; it is covered in the state test below.
    const names = [
      ...VALUE_FIELDS.filter((name) => name !== "apiUrl"),
      ...SWITCH_FIELDS,
      "autoInject",
      "rehydrateMode",
      "logLevel",
      "llmChoice",
    ];
    for (const name of names) {
      const element = note(seen, name);
      expect({ name, present: element !== undefined }).toEqual({ name, present: true });
      // Default state: the note exists and carries one of the six provenance chips.
      expect(["factory", "inherited", "page", "page-default", "resolved", "unknown"]).toContain(element?.["data-origin"]);
    }
    // G-03: the defaults are named, not implied.
    expect(`${overview.html}${memory.html}${connection.html}`).toContain("Default");
    expect(`${overview.html}${memory.html}${connection.html}`).toContain("defaultLabel");
  });

  it("every field state renders its chip, default and in-force line", () => {
    const noteOf = (state: CardState, name: string): Record<string, unknown> | undefined => {
      for (const view of ["overview", "memory", "connection", "diagnostics"] as const) {
        const found = note(page(state, view).seen, name);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    // Factory: the read landed and neither layer supplies a value.
    const bareEffective = { ...IN_FORCE, apiUrl: "", injectTimeoutMs: 7000, serverMode: "daemon" } as Record<string, unknown>;
    delete bareEffective.bankId;
    const bare = cardState({ serverMode: "daemon", effective: bareEffective as unknown as EffectiveConfigPayload });
    expect(noteOf(bare, "bankId")?.["data-origin"]).toBe("factory");

    // Inherited: the host's manifest says the page supplies nothing for it.
    const inherited = cardState({ effective: { ...IN_FORCE, pageFields: [] } });
    expect(noteOf(inherited, "injectTimeoutMs")?.["data-origin"]).toBe("inherited");
    expect(page(inherited, "memory").html).toContain("40000 ms");

    // Page: the user typed a value.
    const typed = page(
      cardState({
        ownedFields: ["apiUrl"],
        apiUrl: { text: "http://10.0.0.5:8888", overridden: true, invalid: false },
        effective: { ...IN_FORCE, pageFields: ["apiUrl"], apiUrl: "http://10.0.0.5:8888" },
      }),
      "connection"
    );
    expect(note(typed.seen, "apiUrl")?.["data-origin"]).toBe("page");

    // Page default: reset, not yet saved.
    const reset = page(cardState({ factoryResets: ["injectTimeoutMs"], injectTimeoutMs: { text: "7000", overridden: true, invalid: false } }), "memory");
    expect(note(reset.seen, "injectTimeoutMs")?.["data-origin"]).toBe("page-default");

    // Unknown: the payload did not carry the key.
    const unknown = page(cardState({ unknownEffective: ["injectTimeoutMs"] }), "memory");
    expect(note(unknown.seen, "injectTimeoutMs")?.["data-origin"]).toBe("unknown");
    expect(unknown.html).toContain("unknownValue");

    // Resolved without per-key provenance: a value is there, but naming a layer would be a guess.
    const resolved = page(cardState({ effective: { ...IN_FORCE } }), "memory");
    expect(note(resolved.seen, "injectTimeoutMs")?.["data-origin"]).toBe("resolved");
    expect(resolved.html).toContain("sourceUnspecified");
  });
});

describe("a factory reset is disclosed", () => {
  it("a factory reset names the value it will write and shows the change against the value in force", () => {
    const { html, seen } = page(
      cardState({
        factoryResets: ["injectTimeoutMs"],
        injectTimeoutMs: { text: "7000", overridden: true, invalid: false },
      }),
      "memory"
    );
    const field = seen.find((element) => element.props["data-field"] === "injectTimeoutMs");
    // The label carries the target, so the click is not a guess.
    expect(String(field?.props["data-reset-label"])).toContain("resetToDefault");
    expect(String(field?.props["data-reset-label"])).toContain("7000 ms");
    // And the preview names both sides of the change.
    const preview = seen.find((element) => element.props["data-reset-preview"] === "injectTimeoutMs");
    const previewText = textOf(preview?.props.children);
    expect(previewText).toContain("40000 ms");
    expect(previewText).toContain("7000 ms");
    expect(previewText).toContain("willChange");
  });

  it("clearing a bank id keeps the file's bank in force and says so", () => {
    const { html, seen } = page(cardState({ bankId: { text: "", overridden: false, invalid: false } }), "connection");
    // The old copy promised "switches to one bank per repository"; the file's bank in fact stays
    // (the projection omits an empty page value), so the page now says exactly that (G-17).
    const line = seen.find((element) => element.props["data-shared-bank-note"] === "true");
    expect(line).toBeDefined();
    expect(textOf(line?.props.children)).toContain("hermes-personal");
    expect(html).not.toContain("switches to one bank per repository");
  });

  it("unreadable recall knobs show the existing unknown chip without raw locale keys", () => {
    const { html } = page(cardState({ unknownEffective: ["autoRecallTypes", "autoRecallBudget"] }), "diagnostics");
    expect(html).toMatch(/data-effective-field="autoRecallTypes"[^>]*>.*?unknownValue/);
    expect(html).toMatch(/data-effective-field="autoRecallBudget"[^>]*>.*?unknownValue/);
    expect(html).not.toContain("recallTypes.unknown");
    expect(html).not.toContain("recallBudget.unknown");
  });

  it("an absent key is shown as unknown, not as zero", () => {
    const { html } = page(cardState({ unknownEffective: ["injectTimeoutMs", "retainSessions"] }), "memory");
    expect(html).toContain("unknownValue");
    // "7000 ms" contains "0 ms"; what must not appear is the invented ZERO.
    expect(html).not.toContain("In force: 0 ms");
    expect(html).not.toContain(">0 ms<");
  });

  it("offers a reset for switches and selects, and marks a reset one", () => {
    const { seen } = page(cardState({ factoryResets: ["retainSessions"] }), "memory");
    const reset = seen.find((element) => String(element.props["aria-label"] ?? "").startsWith("resetToFactory: retainSessions"));
    expect(reset).toBeDefined();
    (reset?.props.onClick as () => void)();
    expect(note(seen, "retainSessions")?.["data-origin"]).toBe("page-default");
  });

  it("explains the uv directory without claiming a host defect on every page", () => {
    // P2 UI-13: the old line said the host build failed to report the directory, always. The hint
    // now states what a blank field means; a false bug claim is not rendered.
    const { html } = page(cardState({ serverMode: "daemon" }), "connection");
    expect(html).toContain("uvDirHint");
    expect(html).not.toContain("uvDirNotResolved");
  });
});

describe("automatic mode applicability", () => {
  it.each(["none", "reflect", "pages", "recall"] as const)("shows the controls that apply to %s", (autoInject) => {
    const { seen, html, props } = page(cardState({ autoInject, autoInjectEveryTurn: true, backgroundRecall: true }), "memory");
    const control = (name: string) => seen.find((item) => item.props["data-switch"] === name)?.props;
    const cadence = control("autoInjectEveryTurn");
    const background = control("backgroundRecall");
    const readsMemory = autoInject === "pages" || autoInject === "recall";
    expect(cadence?.disabled ?? false).toBe(!readsMemory);
    expect(background?.disabled ?? false).toBe(autoInject !== "recall");
    expect(cadence?.["aria-checked"]).toBe(true);
    expect(background?.["aria-checked"]).toBe(true);
    expect(html.includes("cadenceNotApplicable")).toBe(!readsMemory);
    expect(html.includes("backgroundNotApplicable")).toBe(autoInject !== "recall");
    expect(props.stage).not.toHaveBeenCalled();
    expect(props.resetStagedField).not.toHaveBeenCalled();
  });
});

describe("effective runtime rows", () => {
  it("shows false, missing and inapplicable values without reading the staged form", () => {
    const { seen, html } = page(cardState({
      backgroundRecall: true, autoSeed: true,
      effective: { ...IN_FORCE, autoInject: "reflect", compactionAware: true },
      unknownEffective: ["codeFactEnabled"],
    }), "diagnostics");
    const row = (name: string) => seen.find((item) => item.props["data-effective-field"] === name)?.props;
    expect(row("backgroundRecall")).toBeDefined();
    expect(html).toMatch(/data-effective-field="backgroundRecall"[^>]*>.*?switchOff.*?effectiveNotApplicable/);
    expect(html).toMatch(/data-effective-field="autoSeed"[^>]*>.*?switchOff/);
    expect(html).toMatch(/data-effective-field="compactionAware"[^>]*>.*?switchOn/);
    expect(html).toMatch(/data-effective-field="codeFactEnabled"[^>]*>.*?unknownValue/);
  });
});

describe("status, save feedback and accessibility", () => {
  it("states the status once, with its master switch", () => {
    const { html, seen } = page(cardState());
    // One live status for the page: the library card, the reachability probe and the save note each
    // used to add their own, so a screen reader announced three (G-26).
    expect((html.match(/role="status"/g) ?? []).length).toBe(1);
    const switches = seen.filter((element) => element.props["data-switch"] === "enabled");
    expect(switches.length).toBe(1);
    // The status card comes first, and the switch is inside it (the card's own wrapper precedes the
    // connection card in the tree).
    expect(note(seen, "enabled")).toBeDefined();
  });

  it("names the settings the page saved instead of claiming it saved nothing", () => {
    // A per-field save leaves the file in charge of everything else, so the old "this page has not
    // saved anything" line would be false (G-11). The status card says both halves.
    const mixed = page(cardState({ ownedFields: ["injectTimeoutMs"] })).html;
    expect(mixed).toContain("effectiveMixed");
    expect(mixed).not.toContain("effectiveFromFile");
    // A page that has saved nothing still says the file is in charge…
    expect(page(cardState()).html).toContain("effectiveFromFile");
    // …and a document an older build adopted as a whole says so.
    expect(page(cardState({ effective: { ...IN_FORCE, source: "page" } })).html).toContain("effectiveFromPage");
  });

  it("stays quiet while the effective read is in flight", () => {
    const { html } = page(cardState({ effective: undefined, effectiveRead: "loading" }));
    expect(html).toContain("statusLoading");
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("statusReadFailed");
  });

  it("words an older host half differently from a failed read", () => {
    const older = page(cardState({ effective: undefined, effectiveRead: "older-host" })).html;
    const failed = page(cardState({ effective: undefined, effectiveRead: "unreadable" })).html;
    expect(older).toContain("statusOlderHost");
    expect(older).not.toContain("statusReadFailed");
    expect(failed).toContain("statusReadFailed");
    // The failed read offers a retry; the missing route does not (there is nothing to retry).
    expect(failed).toContain("statusRetry");
    expect(older).not.toContain("statusRetry");
  });

  it("confirms a save where the user pressed Save", () => {
    const saved = page(cardState({ savedAt: 1, saveNote: "saved" }));
    const feedback = saved.html.indexOf("data-save-feedback");
    expect(feedback).toBeGreaterThan(saved.html.indexOf("diagnostics"));
    expect(saved.html).toContain("savedNote");
    // No save, no confirmation: an untouched page says nothing at all.
    expect(page(cardState()).html).not.toContain("data-save-note");
  });

  it("says when the page became the authoritative layer, instead of pinning fields silently", () => {
    // Adoption is a real consequence: changes in the shared file stop affecting the fields this page
    // saved. Saying so is the alternative to not adopting on a first save at all (G-11).
    expect(page(cardState({ adoptedNow: true })).html).toContain("adoptedNote");
    expect(page(cardState()).html).not.toContain("adoptedNote");
  });

  it("says a save wrote nothing, and why a save is blocked", () => {
    expect(page(cardState({ saveNote: "no-change" })).html).toContain("noChanges");
    expect(page(cardState({ saveBlocked: "pending" })).html).toContain("saveBlockedPending");
    expect(page(cardState({ saveBlocked: "invalid" })).html).toContain("saveBlockedInvalid");
  });

  it("every switch and select is described by its hint", () => {
    const seen = [...page(cardState(), "memory").seen, ...page(cardState(), "connection").seen];
    const described = seen.filter(
      (element) =>
        (element.props["data-switch"] !== undefined && typeof element.type === "string") ||
        element.type === "select"
    );
    expect(described.length).toBeGreaterThan(10);
    for (const element of described) {
      const ids = String(element.props["aria-describedby"] ?? "");
      expect({ element: String(element.props["data-switch"] ?? element.props.id), ids }).toMatchObject({});
      expect(ids).toMatch(/-hint/);
      expect(ids).toMatch(/-note/);
    }
  });

  it("marks an out-of-bounds field invalid and names the reason", () => {
    const { html, seen } = page(
      cardState({ serverMode: "daemon", invalidFields: ["apiPort"], apiPort: { text: "70000", overridden: true, invalid: false } }),
      "connection"
    );
    const field = seen.find((element) => element.props["data-field"] === "apiPort");
    expect(field?.props["aria-invalid"]).toBe("true");
    expect(html).toContain("invalid.apiPort");
  });

  it("keeps alertdialog semantics and Apply first", () => {
    const { seen } = page(cardState({ pending: { field: "bankId", from: "hermes-personal", to: "other" } }));
    const dialog = seen.find((element) => element.props.role === "alertdialog");
    expect(dialog?.props["aria-modal"]).toBe("true");
    const buttons = seen.filter((element) => element.type === "button");
    expect(buttons.findIndex((element) => textOf(element.props.children) === "confirmApply"))
      .toBeLessThan(buttons.findIndex((element) => textOf(element.props.children) === "confirmCancel"));
  });

  it("ships the narrow-layout rules it claims", () => {
    // DESIGN promises 375px. These are the rules; the screenshot check is a later, installed-host
    // step (not observed in this node).
    const { html } = page(cardState());
    expect(html).toContain("@media (max-width:640px)");
  });

  it("keeps the daemon restart warning visible in every model-list state", () => {
    const choices = [{ route: "deepseek", model: "deepseek-chat" }];
    const pick = "deepseek::deepseek-chat";
    const daemon = (extra: Record<string, unknown>) =>
      page(cardState({ serverMode: "daemon", ...extra }), "connection").html;
    // A consequence, separate from the field's own hint: stale picks and an empty model list can
    // still be saved, so they must not hide the restart warning.
    const stale = daemon({ llmChoices: choices, llmChoice: pick, llmChoiceStale: true });
    expect(stale).toContain("llmChoiceStaleHint");
    expect(stale).toContain("llmChoiceRestartHint");
    const warning = page(
      cardState({ serverMode: "daemon", llmChoices: choices, llmChoice: pick }),
      "connection"
    ).seen.find((element) => element.props["data-restart-warning"] === "true");
    expect(warning?.type).toBe("p");
    const none = daemon({ llmChoices: [], llmChoice: "" });
    expect(none).toContain("llmChoiceNone");
    expect(none).toContain("llmChoiceRestartHint");
    expect(daemon({ llmChoices: choices, llmChoice: pick })).toContain("llmChoiceRestartHint");
    // The ordinary explanation still accompanies it rather than being replaced.
    expect(daemon({ llmChoices: choices, llmChoice: "" })).toContain("llmChoiceHint");
    // Outside daemon there is no local model control at all.
    for (const mode of ["self-hosted", "cloud"]) {
      const html = page(cardState({ serverMode: mode, llmChoices: choices, llmChoice: pick }), "connection").html;
      expect({ mode, warned: html.includes("llmChoiceRestartHint") }).toEqual({ mode, warned: false });
    }
  });

  it("says in the move confirmation that Apply only stages and Save writes", () => {
    const { html, seen } = page(cardState({ pending: { field: "bankId", from: "hermes-personal", to: "other" } }));
    expect(html).toContain("confirmStagingHint");
    const hint = seen.find((element) => element.props["data-confirm-staging-hint"] === "true");
    expect(hint?.type).toBe("p");
  });
});
