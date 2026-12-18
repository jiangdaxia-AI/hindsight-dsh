import type { ContextualEntry, ContextualQuery, ContextualSource, ContextualSpan } from "./contextual-types.js";

const labels: Record<ContextualSource, string> = {
  user_text: "[user_text] ", assistant_text: "[assistant_text] ", tool_title: "[tool_title] ",
};
export interface ContextualQueryBounds {
  readonly maxCodePoints: number;
  /** Optional verified server cost profile. Must be deterministic and monotonic on prefixes.
   * Called only in this final builder, never as a downstream string transformer. */
  readonly compatibility?: { readonly maxCost: number; readonly cost: (query: string) => number };
}

/** Build all W then deterministically discard oldest blocks and shorten the newest remaining
 * block if necessary. I and spans are computed only after BOTH bounds. No token defaults. */
export function buildContextualQuery(entries: readonly ContextualEntry[], bounds: ContextualQueryBounds): ContextualQuery {
  if (!Number.isSafeInteger(bounds.maxCodePoints) || bounds.maxCodePoints < Math.max(...Object.values(labels).map(x => [...x].length)) + 1)
    throw new Error("Contextual query limit must fit a source label and content");
  if (bounds.compatibility && (!Number.isFinite(bounds.compatibility.maxCost) || bounds.compatibility.maxCost <= 0))
    throw new Error("Invalid contextual compatibility limit");
  const ids = new Set<string>();
  const blocks = entries.filter(entry => {
    if (!entry.entryId || ids.has(entry.entryId) || !Object.hasOwn(labels, entry.kind)) throw new Error("Invalid contextual entry identity/source");
    ids.add(entry.entryId);
    return entry.text.trim().length > 0;
  }).map(entry => ({ entryId: entry.entryId, label: labels[entry.kind], content: [...entry.text] }));
  const wire = () => blocks.map(b => b.label + b.content.join("")).join("\n");
  const fits = (q: string) => {
    if ([...q].length > bounds.maxCodePoints) return false;
    if (!bounds.compatibility) return true;
    const cost = bounds.compatibility.cost(q);
    if (!Number.isFinite(cost) || cost < 0) throw new Error("Invalid contextual compatibility cost");
    return cost <= bounds.compatibility.maxCost;
  };
  while (blocks.length > 1 && !fits(wire())) blocks.shift();
  if (blocks.length === 1 && !fits(wire())) {
    const b = blocks[0]!;
    // Binary search the longest fitting nonempty prefix under the verified monotonic profile.
    let lo = 0, hi = b.content.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(b.label + b.content.slice(0, mid).join(""))) lo = mid;
      else hi = mid - 1;
    }
    if (lo === 0) throw new Error("Contextual compatibility limit cannot fit source label and content");
    b.content = b.content.slice(0, lo);
  }
  const provenanceSpans: ContextualSpan[] = [];
  let offset = 0;
  for (const b of blocks) {
    const start = offset + [...b.label].length;
    provenanceSpans.push(Object.freeze({ entryId: b.entryId, start, end: start + b.content.length }));
    offset = start + b.content.length + 1;
  }
  return Object.freeze({ wireQuery: wire(), I: Object.freeze(blocks.map(b => b.entryId)), provenanceSpans: Object.freeze(provenanceSpans) });
}

/** Safe semantic-failure fallback over a full chronological, already source-filtered journal.
 * Keep last N entries, replacing the oldest tail entry with the latest nonempty human
 * when that anchor lies outside the tail (including N=1). Source filtering belongs to
 * the caller. No-user tails use the same complete-unit attention assembler, not legacy
 * prefix truncation. Only the final assembler determines wire identities and spans. */
export function buildFallbackQuery(entries: readonly ContextualEntry[], bounds: ContextualQueryBounds, windowSize: number): ContextualQuery {
  if (!Number.isSafeInteger(windowSize) || windowSize <= 0) throw new Error("Contextual fallback window must be a positive safe integer");
  const ids = new Set<string>();
  let userIndex = -1;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (!entry.entryId || ids.has(entry.entryId) || !Object.hasOwn(labels, entry.kind)) throw new Error("Invalid contextual entry identity/source");
    ids.add(entry.entryId);
    if (entry.kind === "user_text" && entry.text.trim()) userIndex = i;
  }
  const start = Math.max(0, entries.length - windowSize);
  const tail = entries.slice(start);
  if (userIndex >= 0 && userIndex < start) {
    tail.shift();
    tail.unshift(entries[userIndex]!);
  }
  return buildAttentionQuery(tail, bounds);
}

/** Preserve the latest user's whole intent; add only complete source entries or sentence/line
 * units that fit. Never manufacture head/tail joins whose identity hides a missing middle.
 * The common final builder still owns wire identities and offsets. Oversized user intent
 * abstains rather than sending a query with its negation or subject silently removed. */
export function buildAttentionQuery(entries: readonly ContextualEntry[], bounds: ContextualQueryBounds): ContextualQuery {
  // Validate bounds independently: an oversized secondary label must not reject a
  // fitting user anchor before admission. Identity/source checks remain deterministic.
  buildContextualQuery([], bounds);
  const ids = new Set<string>();
  for (const entry of entries) {
    if (!entry.entryId || ids.has(entry.entryId) || !Object.hasOwn(labels, entry.kind)) throw new Error("Invalid contextual entry identity/source");
    ids.add(entry.entryId);
  }
  if (!entries.length) return buildContextualQuery(entries, bounds);
  const user = [...entries].reverse().find(entry => entry.kind === "user_text" && !!entry.text.trim());
  const chosen = new Map<string, ContextualEntry>();
  const ordered = () => entries.filter(entry => chosen.has(entry.entryId)).map(entry => chosen.get(entry.entryId)!);
  let total = 0, secondaryTotal = 0;
  const costOf = (entry: ContextualEntry) => [...labels[entry.kind]].length + [...entry.text].length + 1;
  const exact = (candidate: ContextualEntry) => {
    const previous = chosen.get(candidate.entryId);
    const oldCost = previous ? costOf(previous) : 0, newCost = costOf(candidate);
    const nextTotal = total - oldCost + newCost;
    const nextSecondary = secondaryTotal - (previous && previous.kind !== "user_text" ? oldCost : 0) + (candidate.kind !== "user_text" ? newCost : 0);
    if (nextTotal - 1 > bounds.maxCodePoints || (user && nextSecondary > Math.floor(bounds.maxCodePoints / 2))) return false;
    chosen.set(candidate.entryId, candidate);
    let fits = true;
    if (bounds.compatibility) {
      try {
        const values = ordered(), q = buildContextualQuery(values, bounds);
        fits = q.I.length === values.length && q.provenanceSpans.every((span, i) => span.end - span.start === [...values[i]!.text].length);
      } catch { fits = false; }
    }
    if (!fits) { if (previous) chosen.set(candidate.entryId, previous); else chosen.delete(candidate.entryId); }
    else { total = nextTotal; secondaryTotal = nextSecondary; }
    return fits;
  };
  if (user && !exact(user)) return buildContextualQuery([], bounds);
  const terms = new Set((user?.text.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) ?? []));
  // Human context precedes assistant context in admission priority, while final wire order
  // remains chronological and role-labelled. This prevents a long assistant tail taking
  // the entire budget before the request it is supposed to clarify.
  const candidates = [...entries].reverse().filter(entry => entry !== user && !!entry.text.trim())
    .sort((a, b) => {
      const human = Number(b.kind === "user_text") - Number(a.kind === "user_text");
      const overlap = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) ?? []).filter(term => terms.has(term)).length / Math.max(1, [...text].length);
      return human || overlap(b.text) - overlap(a.text);
    });
  for (const entry of candidates) {
    if (exact(entry)) continue;
    if (entry.kind === "user_text") continue; // never partially rewrite another human instruction
    const units = entry.text.split(/(?<=[.!?。！？])\s+|\n+/u).map(text => text.trim()).filter(Boolean);
    const ranked = units.map((text, index) => ({ text, index, overlap: (text.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) ?? []).filter(term => terms.has(term)).length }))
      .sort((a, b) => b.overlap - a.overlap || a.index - b.index);
    const accepted: typeof ranked = [];
    // Bound synchronous packing independently of transcript size or punctuation density.
    // Selection may inspect a long entry, but at most 32 complete units are considered.
    for (const unit of ranked.slice(0, 32)) {
      const trial = [...accepted, unit].sort((a, b) => a.index - b.index);
      if (exact({ ...entry, text: trial.map(item => item.text).join("\n") })) accepted.push(unit);

    }
  }
  return buildContextualQuery(ordered(), bounds);
}
