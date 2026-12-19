import { AUTORECALL_KEYS, AUTORECALL_DEFAULTS } from "../autorecall-fields";
/**
 * The settings page as a rendered tree.
 *
 * WHY THIS EXISTS NEXT TO `controller.test.ts`. That file pins the state machine, which is the half
 * a bug is easiest to reason about; it says nothing about whether the page can actually BE DRAWN.
 * The failure this guards is specific and expensive: the settings panel renders one slot entry, and
 * an exception thrown while rendering it takes that entry down with a console line and an empty
 * page — so "the controller said `ready`" is not the same claim as "the user can see the library".
 *
 * It renders with a minimal walker rather than a DOM, because neither `react-dom` nor a test
 * renderer is installed and this package keeps its dependency list short. What a test needs from a
 * render is the tree the page BUILDS — labels, children, the props handed to each library control,
 * and the handlers to invoke — and React's elements carry all of that without a reconciler. Hooks
 * are the one thing they do not, so a small runtime stands in for React's dispatcher below; it is a
 * double, and it does not test React.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { HindsightSection, type SectionProps } from "./HindsightSection";
import type { CardState, LibrariesState } from "./controller";
import { DEFAULT_SETTINGS } from "../fields";
import type { EffectiveConfigPayload } from "../config-contract";

/**
 * The hooks runtime the page's components read instead of React's.
 *
 * Hoisted so the `react` mock below can close over it: module imports are evaluated before this
 * file's body, so anything declared later would still be in its temporal dead zone when the mock
 * factory runs. State is kept per component TYPE, which is all this page needs — each of its
 * components appears once — and `useEffect` runs its callback immediately, which is what makes an
 * effect-triggered load observable here at all.
 */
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
      for (const componentSlots of byType.values()) {
        for (const slot of componentSlots) (slot as { cleanup?: () => void } | undefined)?.cleanup?.();
      }
      byType.clear();
      stack.length = 0;
      slots = [];
      cursor = 0;
    },
    useState(initial: unknown) {
      const currentSlots = slots;
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [
        slots[index],
        (next: unknown) => {
          currentSlots[index] = typeof next === "function" ? (next as (prev: unknown) => unknown)(currentSlots[index]) : next;
        },
      ];
    },
    useRef(initial: unknown) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const index = cursor++;
      const previous = slots[index] as { deps?: readonly unknown[]; cleanup?: () => void } | undefined;
      if (deps && previous?.deps && deps.length === previous.deps.length && deps.every((v, i) => Object.is(v, previous.deps?.[i]))) return;
      previous?.cleanup?.();
      const cleanup = effect();
      slots[index] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: hooks.useState,
    useRef: hooks.useRef,
    useEffect: hooks.useEffect,
    useLayoutEffect: hooks.useEffect,
  };
});

/** One element the walker visited, kept so a test can read its props or press it. */
interface Seen {
  type: unknown;
  props: Record<string, unknown>;
  ancestors: Array<{ type: unknown; props: Record<string, unknown> }>;
}

/**
 * Render one tree.
 *
 * @param element - the root element.
 * @returns the flattened markup, and every host element visited in render order.
 */
function renderTree(element: ReactNode): { html: string; seen: Seen[] } {
  const seen: Seen[] = [];
  const ancestors: Seen["ancestors"] = [];
  // Hooks persist for navigation; page() resets them between scenarios.

  const walk = (node: ReactNode): string => {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (Array.isArray(node)) return node.map(walk).join("");
    if (typeof node !== "object") return String(node);
    const { type, props } = node as ReactElement<Record<string, unknown>>;
    if (typeof type === "function") {
      // Preserve the actual Switch contract: the host-element double omits onChange.
      if ((type as { name?: string }).name === "Switch" || (type as { name?: string }).name === "SettingsValueField" || (type as { name?: string }).name === "SettingsSecretField") seen.push({ type, props, ancestors: [...ancestors] });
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
    // The FULL props, children included: a test finds a control by its text as often as by its
    // accessible name, and the attributes below are only what gets written into the markup.
    seen.push({ type, props: props ?? {}, ancestors: [...ancestors] });
    const attributes = Object.entries(rest)
      .filter(([key]) => key.startsWith("data-") || key === "aria-label" || key === "role" || key === "style")
      .map(([key, value]) =>
        // `style` is an object; stringifying it keeps the token names a test asserts on visible.
        ` ${key}="${key === "style" ? JSON.stringify(value).replace(/"/g, "'") : String(value)}"`,
      )
      .join("");
    const tag = String(type);
    ancestors.push({ type, props: props ?? {} });
    const inner = walk(children as ReactNode);
    ancestors.pop();
    return `<${tag}${attributes}>${inner}</${tag}>`;
  };

  return { html: walk(element), seen };
}

/** The page's copy reader, as the locale service answers it: the KEY, then its parameters. */
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}(${JSON.stringify(params)})` : key);

/** A library row, as the host sends one. */
const ROW = {
  bankId: "coding-agent::hindsight-dsh",
  label: "hindsight-dsh",
  factCount: 65,
  sessions: 2,
  canDelete: true,
  lastWriteAt: "2026-10-15T10:01:40.000Z",
};

/** Everything the page renders, with only the library list varied by a test. */
function cardState(libraries: Partial<LibrariesState> = {}): CardState {
  const field = () => ({ text: "", overridden: false, invalid: false });
  return {
    contextualAttentionEndpoint: field(), contextualAttentionModel: field(), contextualAttentionMaxEntries: field(),
    contextualAttentionFocusEntries: field(), contextualAttentionSelectedEntries: field(), contextualAttentionApiKey: field(),
    ...AUTORECALL_DEFAULTS, contextualMinFinalScore: field(), contextualQueryChars: field(), contextualRenewalPercent: field(), contextualNewEntries: field(),
    disabledTools: [],
    toolDefaults: {},
    available: true,
    writable: true,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    serverMode: "daemon",
    serverModeInForce: "daemon",
    contextualAttentionTimeoutMs: field(),
    recallToolBudget: "mid",
    recallToolMaxTokens: field(),
    effective: undefined,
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
      ...libraries,
    },
  };
}

/** Render the section with one state, returning the markup, the tree and the injected spies. */
function page(state: CardState, overrides: Partial<SectionProps> = {}, view: "overview" | "recall" | "retain" | "tools" | "connection" = "overview") {
  const props = {
    t,
    useHindsightCard: <S,>(selector: (snapshot: CardState) => S) => selector(state),
    edit: vi.fn(),
    resetField: vi.fn(),
    retainStagedField: vi.fn(),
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
    ...overrides,
  } as unknown as SectionProps;
  hooks.reset();
  const draw = () => renderTree({ type: HindsightSection, props } as unknown as ReactElement);
  let rendered = draw();
  if (view !== "overview") {
    const nav = rendered.seen.find((item) => item.props["data-view"] === view);
    (nav?.props.onClick as () => void)();
    rendered = draw();
  }
  return { props, redraw: draw, ...rendered };
}

/** The props handed to the one `RiskConfirmation` the page mounts. */
function confirmation(seen: Seen[]): Record<string, unknown> {
  const found = seen.find((element) => "acknowledgeLabel" in element.props);
  if (found === undefined) throw new Error("the page rendered no risk confirmation");
  return found.props;
}

/** Every element carrying a delete control's accessible name, in render order. */
function deleteControls(seen: Seen[]): Seen[] {
  return seen.filter((element) => String(element.props["aria-label"] ?? "").startsWith("libraryRemove"));
}

/** The text an element's children carry, ignoring any nested artwork they also contain. */
function textOf(children: unknown): string {
  if (children === null || children === undefined || typeof children === "boolean") return "";
  if (Array.isArray(children)) return children.map(textOf).join("");
  if (typeof children === "object") {
    const element = children as ReactElement<Record<string, unknown>>;
    return typeof element.type === "function" ? "" : textOf(element.props?.children);
  }
  return String(children);
}

/** The first button whose visible text is `label`, so a test can press it. */
function button(seen: Seen[], label: string): Record<string, unknown> | undefined {
  for (const element of seen) {
    if (element.type !== "button") continue;
    if (textOf(element.props.children) === label) return element.props;
  }
  return undefined;
}

describe("the settings page, rendered", () => {
  it("retains Recall at a stable keyed hidden panel after visiting without staging settings", () => {
    const first = page(cardState());
    const panel = (seen: Seen[]) => seen.find(item => item.props["data-recall-panel"] === "true")!;
    expect(panel(first.seen).props.hidden).toBe(true);
    expect(first.seen.some(item => item.props["data-switch-row"] === "contextualEnabled")).toBe(false);
    (first.seen.find(item => item.props["data-view"] === "recall")!.props.onClick as () => void)();
    const recall = first.redraw();
    expect(panel(recall.seen).props.hidden).toBe(false);
    const retainedChild = panel(recall.seen).props.children as ReactElement;
    expect(retainedChild.props).toMatchObject({ active: true });
    (recall.seen.find(item => item.props["data-view"] === "retain")!.props.onClick as () => void)();
    const away = first.redraw();
    expect(panel(away.seen).props.hidden).toBe(true);
    const hiddenChild = panel(away.seen).props.children as ReactElement;
    expect(hiddenChild.type).toBe(retainedChild.type);
    expect(hiddenChild.props).toMatchObject({ active: false });
    expect(away.seen.some(item => item.props["data-switch-row"] === "contextualEnabled")).toBe(true);
    expect(first.props.stage).not.toHaveBeenCalled();
    expect(first.props.edit).not.toHaveBeenCalled();
    expect(first.props.save).not.toHaveBeenCalled();
  });
  it("draws the whole page without a React or library failure", () => {
    const { html } = page(cardState({ rows: [ROW], endpoint: "http://127.0.0.1:9077" }));
    expect(html).toContain("title");
    expect(html).toContain("libraries");
    expect(html).toContain("view.overview");
    // It is one form with four views over one controller, not four always-mounted copies. Each
    // view renders on its own without a failure, and only the active one is in the tree.
    expect(html).not.toContain("connectionHint");
    expect(page(cardState(), {}, "recall").html).toContain("policy.heading");
    expect(page(cardState(), {}, "connection").html).toContain("connectionHint");
    expect(page(cardState(), {}, "connection").html).toContain("technicalDetails");
  });

  it("shows the server, the bank's own name, and both counts", () => {
    const { html } = page(cardState({ rows: [ROW], endpoint: "http://127.0.0.1:9077" }));
    expect(html).toContain("http://127.0.0.1:9077");
    expect(html).toContain("hindsight-dsh");
    // The id too, so a row can be matched against `/hindsight banks`.
    expect(html).toContain("coding-agent::hindsight-dsh");
    expect(html).toContain('librarySessions({"n":2})');
    expect(html).toContain('libraryFacts({"n":65})');
    expect(html).toContain("libraryLastWrite");
  });

  it("speaks of one session as one, and of an unreadable count as unknown", () => {
    expect(page(cardState({ rows: [{ ...ROW, sessions: 1 }] })).html).toContain("librarySessionsOne");
    expect(page(cardState({ rows: [{ ...ROW, sessions: null }] })).html).toContain("librarySessionsUnknown");
    // A bank that never moved says so, rather than printing an epoch or an empty stamp.
    expect(page(cardState({ rows: [{ ...ROW, lastWriteAt: undefined }] })).html).toContain("libraryNeverWritten");
  });

  it("renders placeholder rows while the first listing is in flight", () => {
    const { html } = page(cardState({ status: "loading" }));
    expect(html).toContain("librariesLoading");
    // Three rows, two bars each.
    expect((html.match(/dsw-alias-bg-skeleton/g) ?? []).length).toBe(6);
  });

  it("offers a retry, and names the reason, when there is no list at all", () => {
    const { html, seen, props } = page(cardState({ status: "error", error: "ECONNREFUSED" }));
    expect(html).toContain("librariesFailed");
    expect(html).toContain("ECONNREFUSED");
    (button(seen, "librariesRetry")?.onClick as () => void)();
    expect(props.refreshLibraries).toHaveBeenCalledTimes(1);
  });

  it("keeps a list that survived a failed action, with the reason above it", () => {
    // The refused delete — or a refresh that failed after a good listing — must not blank the rows:
    // a row that vanishes reads as "the delete worked".
    const { html } = page(cardState({ status: "error", error: "no such bank on this server: gone", rows: [ROW] }));
    expect(html).toContain("coding-agent::hindsight-dsh");
    expect(html).toContain("no such bank on this server: gone");
    expect(html).toContain("librariesRetry");
  });

  it("says the running process cannot answer, which is a restart rather than a retry", () => {
    const { html } = page(cardState({ status: "unavailable" }));
    expect(html).toContain("librariesUnavailable");
    expect(html).toContain("librariesUnavailableHint");
  });

  it("guides an empty server to its first session", () => {
    const { html } = page(cardState({ rows: [] }));
    expect(html).toContain("librariesEmpty");
    expect(html).toContain("librariesEmptyHint");
  });

  it("states how many banks it leaves out, and offers no control that would fetch them", () => {
    // The route cannot widen any more (`?all=1` is ignored, see bank-admin.ts), so the card must
    // not render a button whose only possible outcome is the same list again.
    const hidden = page(cardState({ rows: [ROW], hidden: 3 }));
    expect(hidden.html).toContain('librariesHidden({"n":3})');
    expect(hidden.html).not.toContain("librariesShowAll");
    expect(hidden.html).not.toContain("librariesShowMine");
    // Nothing hidden: no line, no offer.
    expect(page(cardState({ rows: [ROW], hidden: 0 })).html).not.toContain("librariesHidden");
  });

  it("labels each delete control with the library it removes, and offers none for a read-only bank", () => {
    // A bank that is only readable through `manageBanks` cannot be deleted, so it gets no control:
    // a button whose only answer is 403 is a trap, not a feature.
    const { html, seen } = page(
      cardState({
        rows: [ROW, { ...ROW, bankId: "coding-agent::other", label: "other" }, { ...ROW, bankId: "team", label: "team", canDelete: false }],
      }),
    );
    expect((html.match(/data-icon="trash"/g) ?? []).length).toBe(2);
    expect(html).toContain('aria-label="libraryRemove: hindsight-dsh"');
    expect(html).toContain('aria-label="libraryRemove: other"');
    expect(deleteControls(seen).some((element) => element.props["aria-label"] === "libraryRemove: team")).toBe(false);
  });

  it("asks to remove the row's own bank, and nothing else", () => {
    const { seen, props } = page(cardState({ rows: [ROW, { ...ROW, bankId: "coding-agent::other", label: "other" }] }));
    const target = deleteControls(seen).find((element) => element.props["aria-label"] === "libraryRemove: other");
    (target?.props.onClick as () => void)();
    expect(props.askRemove).toHaveBeenCalledWith("coding-agent::other");
  });

  it("locks only the row being deleted, never the rest of the list or the dialog's Cancel", () => {
    // A delete in flight must not block the rest of the list (the controller no-ops a second
    // click), and it must never disable the confirmation dialog as a whole — `disabled` locks
    // Cancel too, and a dialog the user cannot dismiss mid-delete is a trap.
    const other = { ...ROW, bankId: "coding-agent::other", label: "other" };
    const { seen } = page(cardState({ rows: [ROW, other], deleting: ROW.bankId }));
    const controls = deleteControls(seen);
    const locked = controls.filter((element) => element.props.disabled === true);
    const free = controls.filter((element) => element.props.disabled !== true);
    expect(locked.length).toBe(1); // the row being deleted
    expect(free.length).toBe(1); // the rest of the list stays usable
    const prompt = confirmation(seen);
    expect(prompt.disabled).toBeUndefined(); // Cancel stays clickable
  });

  it("confirms a delete with what is lost, and starts unticked", () => {
    const prompt = confirmation(page(cardState({ rows: [ROW], confirming: ROW.bankId })).seen);
    expect(prompt.open).toBe(true);
    expect(String(prompt.title)).toBe("libraryRemoveTitle");
    // The warning has to name the library AND what goes with it, or "delete" is an unquantified bet.
    expect(String(prompt.description)).toContain("hindsight-dsh");
    expect(String(prompt.description)).toContain("libraryFacts");
    expect(String(prompt.description)).toContain("librarySessions");
    expect(String(prompt.description)).toContain("65");
    expect(String(prompt.acknowledgeLabel)).toBe("libraryRemoveAcknowledge");
    expect(String(prompt.confirmLabel)).toBe("libraryRemoveConfirm");
    expect(prompt.acknowledged).toBe(false);
  });

  it("mounts the confirmation closed until one is asked for", () => {
    expect(confirmation(page(cardState({ rows: [ROW] })).seen).open).toBe(false);
  });

  it("reports a finished delete by name, not by a row quietly vanishing", () => {
    const { html } = page(cardState({ rows: [], removedLabel: "hindsight-dsh" }));
    expect(html).toContain('libraryRemoved({"name":"hindsight-dsh"})');
  });

  it("loads the list once, on first look only", () => {
    // A page that re-asked the server on every render, or on every return to the tab, would hammer
    // the daemon for a list the user is not looking at.
    expect(page(cardState({ status: "idle" })).props.refreshLibraries).toHaveBeenCalledTimes(1);
    expect(page(cardState({ status: "ready", rows: [ROW] })).props.refreshLibraries).not.toHaveBeenCalled();
  });

  it("hides the local service's model pick when the profile is not using one", () => {
    // The pick configures the LOCAL server; showing it against a self-hosted endpoint invites the
    // user to set something nothing reads.
    expect(page(cardState(), {}, "connection").html).toContain("daemonLlm");
    expect(page({ ...cardState(), serverMode: "self-hosted" }, {}, "connection").html).not.toContain("daemonLlm");
  });

  // was: "shows the value in force as a placeholder until a field is reset to its factory default"
  // now: the placeholder is never the value in force; the helper line carries it.
  // why: the placeholder doubled as "inherited", so an empty field looked filled and a reset field
  // looked inherited again (G-02; plan §6.1.1). The contract is now: placeholder empty for every
  // state, and the in-force line states where the value comes from.
  it("a reset field shows no inherited placeholder, and the in-force line carries the inherited value", () => {
    const effective: EffectiveConfigPayload = {
      ...AUTORECALL_DEFAULTS,
  ok: true,
      source: "file",
      serverMode: "self-hosted",
      enabled: true,
      apiUrl: "http://127.0.0.1:8888",
      bankId: "hermes-personal",
      bankIdTemplate: "coding-agent::{gitProject}",
      recallToolBudget: "mid",
      recallToolMaxTokens: 0,
      contextualAttentionTimeoutMs: 40000,
      retainSessions: true,
      compactionAware: true,
      autoSeed: false,
      optInOnly: false,
      codeFactEnabled: false,
      rehydrateMode: "handle",
      logLevel: "info",
      apiPort: 9077,
    };
    const bankField = (htmlState: CardState) => {
      const rendered = page(htmlState, {}, "connection");
      return {
        placeholder: rendered.seen.find((element) => element.props["data-field"] === "bankId")?.props["data-placeholder"],
        note: rendered.seen.find((element) => element.props["data-field-note"] === "bankId")?.props,
        html: rendered.html,
      };
    };
    // Opening: the page document is empty, and the value in force is NOT the placeholder — it is
    // named on the in-force line, with where it comes from.
    const inherited = bankField({ ...cardState(), effective: { ...effective, pageFields: [] } });
    expect(inherited.placeholder).toBe("");
    expect(inherited.note?.["data-origin"]).toBe("inherited");
    expect(inherited.html).toContain("hermes-personal");
    // Reset: the field now carries the FACTORY value and its chip says so; still no placeholder.
    const reset = bankField({ ...cardState(), effective, factoryResets: ["bankId"] });
    expect(reset.placeholder).toBe("");
    expect(reset.note?.["data-origin"]).toBe("page-default");
  });

  it("survives a profile whose settings have not loaded yet", () => {
    // The namespace is served but empty: every field falls back to its default, and the page still
    // has to draw. This is the state a fresh profile is in on the first frame.
    const empty = { ...cardState(), writable: false, available: false };
    expect(() => page(empty)).not.toThrow();
    expect(page(empty).html).toContain("libraries");
  });
});
describe("Autorecall tab and preserved manual policy", () => {
  it("keeps manual recall controls in Tools without obsolete automatic fields", () => {
    const { html } = page(cardState(), {}, "tools"); expect(html).toContain("recallToolBudget"); expect(html).toContain("recallToolMaxTokens"); expect(html).not.toContain("syncRecallDepth"); expect(html).not.toContain("autoRecallTypes");
  });
  it("groups all fourteen independent tools with friendly titles and settings before collapsed references", () => {
    const rendered = page(cardState(), {}, "tools");
    const groups = rendered.seen.filter(e => e.props["data-tools-group"]);
    expect(groups.map(e => e.props["data-tools-group"])).toEqual(["search", "write", "diagnostics"]);
    for (const name of ["search", "write", "diagnostics"]) expect(rendered.html).toContain(`toolsGroup.${name}`);
    const ids = rendered.seen.filter(e => e.props["data-tool-id"]).map(e => String(e.props["data-tool-id"]));
    expect(ids).toHaveLength(14);
    expect(new Set(ids).size).toBe(14);
    expect(ids.slice(-4)).toEqual(["hindsight_capture_initiative", "hindsight_ingest_document", "hindsight_sync_status", "hindsight_diagnose"]);
    for (const id of ids) {
      expect(rendered.seen.filter(e => e.type === "h4" && e.props.children === `toolName.${id}`)).toHaveLength(1);
      const configure = rendered.seen.find(e => e.props["data-tool-configure"] === id)!;
      const reference = rendered.seen.find(e => e.props["data-tool-reference"] === id)!;
      expect(configure.type).toBe("details");
      expect(configure.props.open).not.toBe(true);
      expect(reference.type).toBe("details");
      expect(reference.props.open).not.toBe(true);
      const defaults = rendered.seen.find(e => e.props["data-tool-defaults"] === id)!;
      expect(rendered.seen.indexOf(defaults)).toBeLessThan(rendered.seen.indexOf(reference));
      const control = rendered.seen.find(e => (e.type as { name?: string })?.name === "Switch" && String(e.props.label).includes(`(${id})`))!;
      expect(control.props.label).toContain(`toolName.${id}`);
    }
    expect(rendered.seen.filter(e => e.type === "summary" && e.props.children === "toolsConfigure")).toHaveLength(14);
    expect(rendered.seen.filter(e => e.type === "summary" && e.props.children === "toolsReference")).toHaveLength(14);
    const idsWithControls = rendered.seen.map(e => e.props.id).filter(Boolean);
    expect(new Set(idsWithControls).size).toBe(idsWithControls.length);
    expect(rendered.props.stage).not.toHaveBeenCalled();
    expect(rendered.props.save).not.toHaveBeenCalled();
    expect(rendered.props.checkEndpoint).not.toHaveBeenCalled();
    expect(rendered.props.refreshLibraries).not.toHaveBeenCalled();
  });
  it("keeps canonical recall controls only inside the recall tool's shared parameter details", () => {
    const rendered = page(cardState(), {}, "tools");
    expect(rendered.html).not.toContain(">explicitRecall<");
    expect(rendered.html).not.toContain("explicitRecallCard");
    const sections = [...rendered.html.matchAll(/<section\b[^>]*data-tool-id="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)];
    expect(sections).toHaveLength(14);
    for (const [, id, content] of sections) {
      if (id !== "hindsight_recall_facts") {
        expect(content).not.toContain('data-field-note="recallToolBudget"');
        expect(content).not.toContain('data-field-note="recallToolMaxTokens"');
        continue;
      }
      // Field provenance contains nested details; take the outer parameter disclosure in full.
      expect(content).toMatch(/<details\b/);
      const details = content!.slice(content!.indexOf("<details"), content!.lastIndexOf("</details>"));
      expect(details).toContain('data-field-note="recallToolBudget"');
      expect(details).toContain('data-field-note="recallToolMaxTokens"');
      expect(details).toContain('data-tool-defaults="hindsight_recall_facts"');
      expect(details).not.toContain('data-tool-default-field="budget"');
      expect(details).not.toContain('data-tool-default-field="max_tokens"');
    }
    for (const field of ["recallToolBudget", "recallToolMaxTokens"]) {
      expect(rendered.seen.filter(e => e.props["data-field-note"] === field)).toHaveLength(1);
    }
    const budget = rendered.seen.find(e => e.type === "select" && e.props.id === "hindsight-recall-tool-budget")!;
    (budget.props.onChange as (event: unknown) => void)({ target: { value: "high" } });
    expect(rendered.props.stage).toHaveBeenCalledExactlyOnceWith("recallToolBudget", "high");
    const budgetReset = rendered.seen.find(e => e.type === "button" && e.props["aria-label"] === "resetToFactory: recallToolBudget")!;
    (budgetReset.props.onClick as () => void)();
    expect(rendered.props.resetStagedField).toHaveBeenCalledExactlyOnceWith("recallToolBudget");
    expect(rendered.props.edit).not.toHaveBeenCalled();
    expect(rendered.props.resetField).not.toHaveBeenCalled();
    const tokens = rendered.seen.find(e => (e.type as { name?: string })?.name === "SettingsValueField" && e.props.label === "recallToolMaxTokens")!;
    (tokens.props.onEdit as (value: string) => void)("1200");
    expect(rendered.props.edit).toHaveBeenCalledExactlyOnceWith("recallToolMaxTokens", "1200");
    (tokens.props.onReset as () => void)();
    expect(rendered.props.resetField).toHaveBeenCalledExactlyOnceWith("recallToolMaxTokens");
  });
  it("stages one real tool gate and keeps catalogue reading non-executing", () => {
    const rendered = page(cardState(), {}, "tools");
    const switches = rendered.seen.filter(e => String(e.props.label ?? "").startsWith("toolsEnabled:"));
    expect(switches).toHaveLength(14);
    expect(switches.every(e => e.props.checked === true || e.props["aria-checked"] === true)).toBe(true);
    const first = switches.find(e => String(e.props.label).includes("(hindsight_sync_status)"))!;
    (first.props.onChange as (value: boolean) => void)(false);
    expect(rendered.props.stage).toHaveBeenCalledExactlyOnceWith("disabledTools", ["hindsight_sync_status"]);
    expect(rendered.props.save).not.toHaveBeenCalled();
    expect(rendered.props.checkEndpoint).not.toHaveBeenCalled();
    expect(rendered.html).toContain("toolsParameterHint");
    expect(rendered.html).toContain("toolInputType.optional");
    expect(rendered.html).toContain('data-tool-defaults="hindsight_sync_status"');
    (button(rendered.seen, "toolsReset")?.onClick as () => void)();
    expect(rendered.props.resetStagedField).toHaveBeenCalledExactlyOnceWith("disabledTools");
  });
  it("places every existing setting once in its intended view", () => {
    const expected = {
      overview: ["enabled", "optInOnly"],
      recall: ["contextualAttentionEndpoint", "contextualAttentionModel", "contextualAttentionMaxEntries", "contextualAttentionFocusEntries", "contextualAttentionSelectedEntries", "contextualAttentionTimeoutMs", ...AUTORECALL_KEYS, "compactionAware", "rehydrateMode"],
      retain: ["retainSessions", "autoSeed", "codeFactEnabled"],
      tools: ["recallToolBudget", "recallToolMaxTokens", "disabledTools"],
      connection: ["serverMode", "bankId", "bankIdTemplate", "uvDir", "apiPort", "logLevel", "llmChoice"],
    };
    for (const [view, fields] of Object.entries(expected)) {
      const rendered = page(cardState(), {}, view as "overview" | "recall" | "retain" | "tools" | "connection");
      const notes = rendered.seen.filter(e => e.props["data-field-note"] !== undefined).map(e => e.props["data-field-note"]);
      expect(notes.slice().sort()).toEqual(fields.slice().sort());
      for (const field of fields) expect(notes.filter(name => name === field)).toHaveLength(1);
    }
    const recall = page(cardState(), {}, "recall");
    const advanced = recall.seen.find(e => e.props["data-autorecall-advanced"] === "true")!;
    expect(advanced.type).toBe("details");
    expect(advanced.props.open).not.toBe(true);
    expect(recall.html).toContain("attention.required");
    expect(recall.html).not.toContain("data-compatibility");
    const tools = page({ ...cardState(), writable: false }, {}, "tools");
    expect(tools.seen.filter(e => String(e.props.label ?? "").startsWith("toolsEnabled:")).every(e => e.props.disabled === true)).toBe(true);
  });
  it("keeps mandatory Attention, sources and triggers prominent with technical tuning collapsed", () => {
    const { html, seen } = page(cardState(), {}, "recall");
    const advanced = seen.find(e => e.props["data-autorecall-advanced"] === "true")!;
    expect(advanced.type).toBe("details");
    expect(advanced.props.open).not.toBe(true);
    expect(html.indexOf("attention.required")).toBeLessThan(html.indexOf('data-autorecall-advanced="true"'));
    expect(html.indexOf("hindsight-sources-heading")).toBeLessThan(html.indexOf('data-autorecall-advanced="true"'));
    expect(html.indexOf("hindsight-triggers-heading")).toBeLessThan(html.indexOf('data-autorecall-advanced="true"'));
    const triggerGroups = seen.filter(e => e.props.role === "radiogroup");
    expect(triggerGroups).toHaveLength(8);
    expect(triggerGroups.every(e => !e.ancestors.some(parent => parent.type === "details"))).toBe(true);
    const technicalFields = seen.filter(e => ["contextualQueryChars", "contextualAttentionTimeoutMs", "contextualMinFinalScore"].includes(String(e.props["data-field"])));
    expect(technicalFields).toHaveLength(3);
    expect(technicalFields.every(e => e.ancestors.some(parent => parent.type === "details" && parent.props["data-autorecall-advanced"] === "true"))).toBe(true);
    for (const section of ["policy.limits", "attention.selection", "attention.connection", "policy.extra"]) {
      expect(html.indexOf(section)).toBeGreaterThan(html.indexOf('data-autorecall-advanced="true"'));
    }
    for (const field of ["contextualWindow", "autoInject", "autoInjectEveryTurn", "injectTimeoutMs", "contextualAttentionEnabled",
      "contextualMinRerankerScoreEnabled", "contextualMinRerankerScore"]) {
      expect(seen.some(e => ["data-field", "data-field-note", "data-switch-row", "data-select-row"].some(key => e.props[key] === field))).toBe(false);
    }
    const rendered = page(cardState(), {}, "recall");
    for (const action of ["stage", "edit", "save", "discard", "checkEndpoint"] as const) expect(rendered.props[action]).not.toHaveBeenCalled();
  });
  it("warns on enabled all-off draft triggers without confusing them with the saved effective policy", () => {
    const state = { ...cardState(), contextualEnabled: true, effective: { ...AUTORECALL_DEFAULTS, contextualEnabled: false } } as CardState;
    const allOff = page(state, {}, "recall");
    const warning = allOff.seen.find(e => e.props["data-no-triggers"] === "true")!;
    expect(warning.type).toBe("p");
    expect(warning.props.role).toBe("status");
    expect(warning.ancestors.some(parent => parent.type === "details")).toBe(false);
    expect(allOff.html).toContain("policy.noTriggers");
    expect(allOff.html).not.toContain('data-all-off="true"');
    expect(page({ ...state, contextualTriggerNewUser: "low" }, {}, "recall").html).not.toContain('data-no-triggers="true"');
    expect(page({ ...state, contextualEnabled: false }, {}, "recall").html).not.toContain('data-no-triggers="true"');
    for (const action of ["stage", "edit", "save"] as const) expect(allOff.props[action]).not.toHaveBeenCalled();
  });
  it("keeps canonical staging, edits and reset handlers on every moved control", () => {
    const covered = new Set<string>();
    for (const view of ["overview", "recall", "retain", "tools", "connection"] as const) {
      const rendered = page(cardState(), {}, view);
      for (const e of rendered.seen) {
        const name = (e.type as { name?: string })?.name;
        if (name === "Switch" && !String(e.props.label).startsWith("toolsEnabled:")) {
          const field = String(e.props.label);
          (e.props.onChange as (value: boolean) => void)(!e.props.checked);
          expect(rendered.props.stage).toHaveBeenLastCalledWith(field, !e.props.checked);
          covered.add(field);
        } else if (name === "SettingsValueField") {
          const field = String(e.props.label);
          (e.props.onEdit as (value: string) => void)("37");
          expect(rendered.props.edit).toHaveBeenLastCalledWith(field, "37");
          (e.props.onReset as () => void)();
          expect(rendered.props.resetField).toHaveBeenLastCalledWith(field);
          covered.add(field);
        } else if (e.type === "select" && /^hindsight-(.+)-hint /.test(String(e.props["aria-describedby"]))) {
          const field = String(e.props["aria-describedby"]).match(/^hindsight-(.+)-hint /)![1]!;
          (e.props.onChange as (event: unknown) => void)({ target: { value: e.props.value } });
          expect(field === "serverMode" ? rendered.props.requestStage : rendered.props.stage).toHaveBeenLastCalledWith(field, e.props.value);
          covered.add(field);
        } else if (e.type === "input" && e.props.type === "radio") {
          const field = String(e.props.name).replace(/^hindsight-/, "").replace(/-label$/, "");
          (e.props.onChange as () => void)();
          expect(rendered.props.stage).toHaveBeenLastCalledWith(field, e.props.value);
          covered.add(field);
        }
      }
      expect(rendered.props.save).not.toHaveBeenCalled();
    }
    expect([...covered].sort()).toEqual([
      "contextualAttentionEndpoint", "contextualAttentionModel", "contextualAttentionMaxEntries", "contextualAttentionFocusEntries", "contextualAttentionSelectedEntries", "contextualAttentionTimeoutMs",
      ...AUTORECALL_KEYS, "enabled", "optInOnly",
      "compactionAware", "rehydrateMode", "retainSessions", "autoSeed", "codeFactEnabled", "recallToolBudget",
      "recallToolMaxTokens", "serverMode", "bankId", "bankIdTemplate", "uvDir", "apiPort", "logLevel", "llmChoice",
    ].sort());
    const external = page({ ...cardState(), serverMode: "self-hosted" }, {}, "connection");
    const apiUrl = external.seen.find(e => (e.type as { name?: string })?.name === "SettingsValueField" && e.props.label === "apiUrl")!;
    (apiUrl.props.onEdit as (value: string) => void)("http://localhost:8888");
    expect(external.props.edit).toHaveBeenCalledWith("apiUrl", "http://localhost:8888");
    const secret = external.seen.find(e => (e.type as { name?: string })?.name === "SettingsSecretField")!;
    (secret.props.onEdit as (value: string) => void)("new-secret");
    expect(external.props.edit).toHaveBeenCalledWith("apiToken", "new-secret");
  });
  it("renders eight named radio groups with four levels and per-field provenance", () => {
    const { seen } = page(cardState(), {}, "recall");
    const groups = seen.filter(e => e.props.role === "radiogroup");
    const radios = seen.filter(e => e.type === "input" && e.props.type === "radio");
    expect(groups).toHaveLength(8);
    expect(radios).toHaveLength(32);
    for (const group of groups) {
      expect(seen.some(e => e.props.id === group.props["aria-labelledby"])).toBe(true);
      const options = radios.filter(e => e.props.name === group.props["aria-labelledby"]);
      expect(options.map(e => e.props.value)).toEqual(["off", "low", "mid", "high"]);
      expect(options.filter(e => e.props.checked).map(e => e.props.value)).toEqual(["off"]);
      expect(seen.some(e => e.props["data-field-note"] && String(group.props["aria-describedby"]).includes(String(e.props.id)))).toBe(true);
    }
  });
  it("stages and resets one trigger without coupling sources or saving", () => {
    const { seen, props } = page(cardState(), {}, "recall");
    const high = seen.find(e => e.props.name === "hindsight-contextualTriggerNewUser-label" && e.props.value === "high")!;
    (high.props.onChange as () => void)();
    const reset = seen.find(e => e.props["aria-label"] === "resetToFactory: contextualTriggerNewUser")!;
    (reset.props.onClick as () => void)();
    expect(props.stage).toHaveBeenCalledExactlyOnceWith("contextualTriggerNewUser", "high");
    expect(props.resetStagedField).toHaveBeenCalledExactlyOnceWith("contextualTriggerNewUser");
    expect(props.save).not.toHaveBeenCalled();
  });
  it("replaces simulated playback with the live buffer integration without writing configuration", () => {
    const rendered = page(cardState(), {}, "recall");
    expect(rendered.html).not.toContain("demo.enableOnly");
    expect(rendered.html).not.toContain("demo.play");
    expect(rendered.html).not.toContain("demo.sample");
    for (const fn of [rendered.props.stage, rendered.props.edit, rendered.props.resetField, rendered.props.resetStagedField, rendered.props.save, rendered.props.discard, rendered.props.checkEndpoint]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });
  it("keeps one draft while navigating all five views without saving", () => {
    const state = { ...cardState(), dirty: true, contextualAttentionTimeoutMs: { text: "12345", overridden: true, invalid: false } };
    const rendered = page(state, {}, "recall");
    for (const view of ["retain", "tools", "connection", "overview", "recall"]) {
      const nav = rendered.redraw().seen.find(e => e.props["data-view"] === view)!;
      (nav.props.onClick as () => void)();
    }
    expect(rendered.redraw().seen.find(e => e.props["data-field"] === "contextualAttentionTimeoutMs")?.props).toBeDefined();
    expect(state.contextualAttentionTimeoutMs.text).toBe("12345");
    expect(rendered.props.save).not.toHaveBeenCalled();
    expect(rendered.props.stage).not.toHaveBeenCalled();
    expect(rendered.props.discard).not.toHaveBeenCalled();
  });
  it("warns when all sources are off without disabling independent triggers", () => {
    const state = { ...cardState(), contextualUserText: false, contextualAssistantText: false, contextualToolTitle: false };
    const { html, seen } = page(state, {}, "recall"); expect(html).toContain('role="status"'); expect(seen.filter(e => e.type === "input" && e.props.type === "radio" && !e.props.disabled)).toHaveLength(32);
  });
});


describe("Session Attention in the existing Recall panel", () => {
  const attentionState = (): CardState => {
    const field = (text: string) => ({ text, invalid: false, overridden: false });
    return { ...cardState(), contextualEnabled: true,
      contextualAttentionEndpoint: field("http://127.0.0.1:8891/v1"), contextualAttentionModel: field("local"),
      contextualAttentionFocusEntries: field("3"), contextualAttentionSelectedEntries: field("12"),
      contextualAttentionMaxEntries: field("256"), contextualAttentionTimeoutMs: field("10000"),
      contextualAttentionApiKey: field(""), contextualAttentionApiKeyConfigured: true, contextualAttentionApiKeyRemovable: true,
      contextualAttentionApiKeyKnown: true, attentionErrors: {} };
  };
  it("renders all public controls, connection/selection groups, and existing secret primitive", () => {
    const state = attentionState(); const removeAttentionKey = vi.fn();
    const { html, seen, props } = page(state, { removeAttentionKey }, "recall");
    expect(html).toContain("attention.selection"); expect(html).toContain("attention.connection");
    for (const field of ["Endpoint", "Model", "FocusEntries", "SelectedEntries", "MaxEntries", "TimeoutMs"]) {
      const name = `contextualAttention${field}`;
      expect(seen.some(item => item.props["data-value-field"] === name)).toBe(true);
    }
    const timeout = seen.find(item => item.props.id === "hindsight-contextualAttentionTimeoutMs" && "onEdit" in item.props)!;
    (timeout.props.onEdit as (text: string) => void)("60000");
    expect(props.edit).toHaveBeenCalledWith("contextualAttentionTimeoutMs", "60000");
    const secret = seen.find(item => item.props.id === "hindsight-attention-api-key" && "onEdit" in item.props)!;
    (secret.props.onEdit as (text: string) => void)("new-key");
    expect(props.edit).toHaveBeenCalledWith("contextualAttentionApiKey", "new-key");
    (button(seen, "attention.removeKey")!.onClick as () => void)(); expect(removeAttentionKey).toHaveBeenCalledOnce();
  });
  it.each([false, true])("keeps inactive settings editable without erasing values when autorecall enabled=%s", contextualEnabled => {
    const state = attentionState(); state.contextualEnabled = contextualEnabled;
    const { html, seen } = page(state, {}, "recall");
    expect(html).toContain(contextualEnabled ? "attention.semanticStatus" : "attention.autorecallOff");
    const timeout = seen.find(item => item.props.id === "hindsight-contextualAttentionTimeoutMs" && "onEdit" in item.props)!;
    expect(timeout.props.disabled).toBe(false); expect(timeout.props.text).toBe("10000");
    const secret = seen.find(item => item.props.id === "hindsight-attention-api-key" && "onEdit" in item.props)!;
    expect(secret.props.disabled).toBe(false);
    const master = seen.find(item => item.props["data-switch-row"] === "contextualAttentionEnabled")!;
    expect(master).toBeUndefined();
  });
  it("renders actionable cross-field errors and removes them after correction", () => {
    const state = attentionState(); state.attentionErrors = { contextualAttentionFocusEntries: "focusExceedsSelected" };
    const rendered = page(state, {}, "recall");
    expect(rendered.html).toContain("attention.error.focusExceedsSelected");
    const focus = rendered.seen.find(item => item.props.id === "hindsight-contextualAttentionFocusEntries" && "onEdit" in item.props)!;
    expect(focus.props.invalid).toBe(true);
    state.attentionErrors = {};
    expect(rendered.redraw().html).not.toContain("attention.error.focusExceedsSelected");
  });
});
