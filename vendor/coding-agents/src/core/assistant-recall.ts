import { MAX_BACKGROUND_FLIGHTS } from "./background-recall";

type Run = (query: string, signal: AbortSignal) => Promise<string[]>;
interface Candidate { step: number; query: string; run: Run; live(): boolean }
interface Entry {
  flight?: AbortController;
  pending?: Candidate;
  ready: { step: number; texts: string[] }[];
}

// Leave room for one more speculative result without replacing the oldest unread one.
const MAX_READY = 2;

/** Read a committed normal tool-bearing continuation, never a delta or a final prose reply. */
export function intermediateText(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return;
  const data = value as { interrupted?: unknown; message?: { role?: unknown; content?: unknown }; stream?: unknown };
  if ((data.interrupted !== undefined && data.interrupted !== false) || data.message?.role !== "assistant" ||
      !Array.isArray(data.message.content) || !Array.isArray(data.stream)) return;
  let finish: unknown;
  for (const record of data.stream) {
    if (record?.type === "chunk" && record.chunk?.type === "finish") finish = record.chunk.reason?.kind;
  }
  if (finish !== "tool-calls" ||
      !data.message.content.some((block) => block?.type === "tool-call")) return;
  return data.message.content.filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string).join("\n").trim() || undefined;
}

/** One physical flight per session object, even if an old turn's transport is slow to abort. */
export class AssistantRecall {
  private entries = new Map<object, Entry>();
  private active = new Set<object>();

  get inFlight(): number { return this.active.size; }

  constructor(private readonly promptFlights: () => number) {}

  offer(session: object, step: number, query: string, run: Run, live: () => boolean): void {
    let entry = this.entries.get(session);
    if (!entry) this.entries.set(session, entry = { ready: [] });
    entry.pending = { step, query, run, live };
    this.start(session, entry);
  }

  take(session: object, step: number): string[] | undefined {
    const entry = this.entries.get(session);
    if (!entry) return;
    const ready = entry.ready[0];
    if (!ready || ready.step >= step) return;
    entry.ready.shift();
    this.start(session, entry);
    return ready.texts;
  }

  stop(session: object): void {
    const entry = this.entries.get(session);
    this.entries.delete(session);
    entry?.flight?.abort();
  }

  clear(): void {
    for (const session of this.entries.keys()) this.stop(session);
  }

  private start(session: object, entry: Entry): void {
    if (this.active.has(session) || entry.ready.length >= MAX_READY || !entry.pending) return;
    const candidate = entry.pending;
    entry.pending = undefined;
    // Like prompt-based recall, skip on saturation rather than building a process-wide queue.
    if (this.active.size + this.promptFlights() >= MAX_BACKGROUND_FLIGHTS || !candidate.live()) return;
    const controller = new AbortController();
    entry.flight = controller;
    this.active.add(session);
    void (async () => {
      try {
        const texts = await candidate.run(candidate.query, controller.signal);
        if (!controller.signal.aborted && candidate.live() && texts.length) {
          entry.ready.push({ texts, step: candidate.step });
        }
      } catch {
        // A failed speculative recall must not affect the model's natural steps.
      } finally {
        this.active.delete(session);
        entry.flight = undefined;
        const current = this.entries.get(session);
        if (current) this.start(session, current);
      }
    })();
  }
}
