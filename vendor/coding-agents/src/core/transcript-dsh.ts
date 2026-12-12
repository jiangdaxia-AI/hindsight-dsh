/**
 * DeepSeek Harness (dsh) transcript normalizer.
 *
 * dsh keeps a session as an append-only log of typed `SessionEvent`s rather than a chat array, and
 * a plugin reads that log straight off the live session (`snapshotEvents()`) — so this is a pure
 * function over those events, like the opencode normalizer, not a file reader. The SAME event
 * vocabulary is what dsh persists to disk, so the backfill reader (core/history.ts) feeds this
 * exact function.
 *
 * Only three of the ~30 event types carry conversation:
 *   - `user/message`      surface, a UserMessage — the human prompt OR an injected plugin context
 *   - `assistant/message` surface, the assembled reply for one step
 *   - `tool/call`         log-only, the model's tool invocation (rendered as a compact action turn)
 * `tool/result` is deliberately skipped: its payload is raw tool output, which the shared
 * `actionLine` convention keeps out of the bank (see transcript-util.ts).
 *
 * A `user/message` is only kept when its source is an actual HUMAN (`source.kind === 'user'`).
 * dsh delivers plugin context — its own runtime-context snapshots, the skill catalog, file-change
 * notices, and OUR recalled memories — as user-role messages on the same surface, and retaining
 * those would file machine scaffolding as if the user had said it (and, for our own block, feed
 * recalled memory straight back into the next extraction). The tag-based `stripInjectedMemory`
 * still runs on what remains, for text that arrived inside a genuine prompt.
 */
import type { TransportTurn } from "./chat";
import { toolTurn, stripInjectedMemory, withKeptToolInputs, type KeptToolInput } from "./transcript-util";

/**
 * The Cordis plugin name. Messages this integration injects carry `source.kind: 'plugin:hindsight'`
 * (the V4 producer-owned kind; V3 logs recorded `kind: 'plugin', plugin: 'hindsight'`), so an
 * injected block is identifiable in a session log even though the `kind: 'user'` filter below
 * already keeps it (and every other plugin's context) out of a retain.
 */
export const HINDSIGHT_PLUGIN = "hindsight";

/** Structural subset of a dsh ContentBlock (text is the only kind that carries prose). */
interface DshContentBlock {
  type?: string;
  text?: string;
}

/** Structural subset of a dsh Message ({ id, role, content, source }). */
interface DshMessage {
  role?: string;
  content?: DshContentBlock[];
  source?: { kind?: string; plugin?: string };
}

/** Structural subset of a dsh SessionEvent. `data` is the per-type payload. */
export interface DshSessionEvent {
  type?: string;
  /**
   * This event's position in the session log. dsh assigns it as `SessionSeq(log.length)` at append
   * time, so it is the event's own array index — contiguous, monotonic, and the address every
   * surface reference (`shadowedSeqs`, `surfaceOp.startSeq`) is expressed in.
   */
  seq?: number;
  time?: number;
  data?: unknown;
}

/** Join a message's text blocks; reasoning/image/tool blocks carry no durable prose. */
function textOf(message: DshMessage): string {
  return (message.content || [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text!)
    .join("\n")
    .trim();
}

/** dsh stamps epoch milliseconds on every event; absent only on malformed input. */
function stampOf(event: DshSessionEvent): { timestamp?: string } {
  if (typeof event.time !== "number") return {};
  // A numeric time is not necessarily a representable one: 1e18 (a log in nanoseconds, or a corrupt
  // record) is outside Date's ±8.64e15 ms range, and `toISOString()` THROWS RangeError. This reader
  // promises never to throw on malformed entries and it feeds the write-back and the backfill, so
  // one such event dropped the whole session. Omit the timestamp, keep the turn.
  const date = new Date(event.time);
  return Number.isFinite(date.getTime()) ? { timestamp: date.toISOString() } : {};
}

/**
 * Normalize a dsh session event log into transcript turns: user/assistant prose plus compact
 * `role:"action"` turns for tool calls. Never throws on malformed entries.
 */
export function readDshEvents(events: readonly DshSessionEvent[], rules?: Record<string, KeptToolInput>): TransportTurn[] {
  return rules ? withKeptToolInputs(rules, () => readDshEvents(events)) : renderDshEvents(events);
}
function renderDshEvents(events: readonly DshSessionEvent[]): TransportTurn[] {
  const turns: TransportTurn[] = [];
  const pending = new Map<string, {index:number; name:string; input:unknown; turn?:number; step?:number}>();
  const seen = new Set<string>();
  const results = new Set<string>();
  const ambiguous = new Set<string>();
  const validCoordinate = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const demote = (id: string) => {
    ambiguous.add(id);
    const call = pending.get(id);
    if (call) turns[call.index] = {...turns[call.index], ...toolTurn(call.name, call.input, true)};
  };
  for (const event of events || []) {
    if (!event || typeof event !== "object") continue;
    const stamp = stampOf(event);
    if (event.type === "user/message") {
      const message = event.data as DshMessage | undefined;
      if (!message || message.source?.kind !== "user") continue;
      const text = stripInjectedMemory(textOf(message)).trim();
      if (text) turns.push({ role: "user", content: text, ...stamp });
    } else if (event.type === "assistant/message") {
      const message = (event.data as { message?: DshMessage } | undefined)?.message;
      if (!message) continue;
      const text = stripInjectedMemory(textOf(message)).trim();
      if (text) turns.push({ role: "assistant", content: text, ...stamp });
    } else if (event.type === "tool/call") {
      const call = event.data as { name?: string; arguments?: string; callId?:string; turn?:number; step?:number } | undefined;
      if (!call?.name) continue;
      const input = parseArgs(call.arguments);
      // A call is not proof that its reply was delivered. Upgrade only its exact successful result.
      turns.push({ ...toolTurn(call.name, input, true), ...stamp });
      if(typeof call.callId === "string" && call.callId) {
        if (seen.has(call.callId) || results.has(call.callId)) demote(call.callId);
        else {
          seen.add(call.callId);
          pending.set(call.callId,{index:turns.length-1,name:call.name,input,turn:call.turn,step:call.step});
        }
      }
    } else if (event.type === "tool/result") {
      const result = event.data as {turn?:number;step?:number;error?:unknown;message?:{role?:string;toolCallId?:string;source?:{kind?:string;callId?:string};isError?:boolean}} | undefined;
      const message = result?.message;
      const ids = [...new Set([message?.toolCallId, message?.source?.callId].filter((id): id is string => typeof id === "string" && id.length > 0))];
      // Keep history after a success: any repeated or contradictory identity revokes promotion.
      const duplicate = ids.some(id => results.has(id));
      for (const id of ids) results.add(id);
      if (duplicate || ids.length !== 1 || message?.toolCallId !== message?.source?.callId) {
        for (const id of ids) demote(id);
        continue;
      }
      const id = ids[0];
      if (!id || ambiguous.has(id)) continue;
      const call = pending.get(id);
      // No legacy promotion without an explicit public ToolResultMessage identity. Older/malformed
      // logs still render compact actions; they are never guessed to be delivered human prose.
      if (!call || message?.role !== "tool" || message.source?.kind !== "tool" ||
          !validCoordinate(call.turn) || !validCoordinate(call.step) ||
          !validCoordinate(result?.turn) || !validCoordinate(result?.step) ||
          call.turn !== result.turn || call.step !== result.step) { demote(id); continue; }
      if (result.error !== undefined || (message.isError !== undefined && message.isError !== false)) { demote(id); continue; }
      turns[call.index] = {...turns[call.index], ...toolTurn(call.name, call.input)};
    }
  }
  return turns;
}

/** `tool/call.arguments` is the model's RAW JSON string, unparsed by design. */
function parseArgs(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw; // a malformed argument string still names what the model was reaching for
  }
}
