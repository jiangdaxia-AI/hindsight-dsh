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
