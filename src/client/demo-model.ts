/** Standalone model for the fictional preview. Never receives session data or performs recall. */
export const DEMO_SOURCES = ["user_text", "assistant_text", "tool_title"] as const;
export type DemoSource = typeof DEMO_SOURCES[number];
export type DemoSources = Readonly<Record<DemoSource, boolean>>;
export interface DemoRecord { id: number; source: DemoSource; text: string }
interface DemoState { history: readonly DemoRecord[]; cursor: number; serial: number }
export const EMPTY_DEMO: DemoState = { history: [], cursor: 0, serial: 0 };
export const DEMO_VISIBLE = 5;
export const DEMO_TICK_MS = 1600;

export interface DemoPolicy {
  enabled: boolean;
  allowed: DemoSources;
  n: number | undefined;
  cap: number | undefined;
}

export function demoLimit(text: string, fallback: unknown, min: number, max: number): number | undefined {
  const value = text.trim() === "" ? fallback : Number(text);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

export function demoCanCapture({ enabled, allowed, n, cap }: DemoPolicy): boolean {
  return enabled && n !== undefined && cap !== undefined && DEMO_SOURCES.some(source => allowed[source]);
}

/** Each tick selects the next enabled source from the scripted twelve-entry cycle. */
export function advanceDemo(state: DemoState, policy: DemoPolicy, sample: (index: number) => string): DemoState {
  if (!demoCanCapture(policy)) return state;
  let cursor = state.cursor;
  while (!policy.allowed[DEMO_SOURCES[cursor % 3]!]) cursor = (cursor + 1) % 12;
  const source = DEMO_SOURCES[cursor % 3]!;
  const text = sample(cursor);
  const next = (cursor + 1) % 12;
  if (!text.trim()) return { ...state, cursor: next };
  const history = [...state.history];
  const same = history.filter(record => record.source === source);
  if (same.length === 1000) history.splice(history.indexOf(same[0]!), 1);
  const serial = state.serial + 1;
  history.push({ id: serial, source, text });
  return { history, serial, cursor: next };
}

/** W is the full window, not the five-row display projection. History is already chronological. */
export function demoWindow(history: readonly DemoRecord[], allowed: DemoSources, n: number): DemoRecord[] {
  return history.filter(record => allowed[record.source] && record.text.trim()).slice(-n);
}

/** I is the suffix of W that fits. The newest block alone can be partial. */
export function buildDemoQuery(window: readonly DemoRecord[], cap: number) {
  if (!window.length) return { chars: 0, first: 0, lastWire: "", partial: false };
  const wires = window.map(record => `[${record.source}] ${record.text}`);
  const sizes = wires.map(wire => Array.from(wire).length);
  let chars = sizes.reduce((sum, size) => sum + size, wires.length - 1);
  let first = 0;
  while (chars > cap && first < wires.length - 1) chars -= sizes[first++]! + 1;
  const last = wires.at(-1)!;
  return chars > cap
    ? { chars: cap, first, lastWire: Array.from(last).slice(0, cap).join(""), partial: true }
    : { chars, first, lastWire: last, partial: false };
}
