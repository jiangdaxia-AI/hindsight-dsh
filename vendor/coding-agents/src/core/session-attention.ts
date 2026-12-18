import type { ContextualEntry } from "./contextual-types.js";

export interface SessionAttentionConfig {
  endpoint: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
  maxEntries: number;
  focusEntries: number;
  selectedEntries: number;
}

// Hard ceilings bound wire payloads, cache memory and arithmetic independently of configuration.
const MAX_ENTRIES = 512;
const MAX_DIMENSIONS = 4096;
const BATCH_SIZE = 32;
const MAX_TEXT = 16_384;
const MAX_TOTAL_TEXT = 262_144;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const SEEDS = 16;
const NEIGHBORS = 8;
// Reuse the graph's cosine floor as a conservative admission heuristic, not a
// calibrated relevance probability. Recency must never manufacture evidence.
const MIN_RELEVANCE = 0.2;

function integer(value: number, min: number, max: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid session attention ${name}`);
}
function dot(a: readonly number[], b: readonly number[]): number {
  let result = 0;
  for (let i = 0; i < a.length; i++) result += a[i]! * b[i]!;
  return Math.max(0, Math.min(1, result));
}

/** Extractive, session-local selection. Errors intentionally escape to the caller's explicit fallback.
 * No entry is rewritten, and order refers to journal position, never wall-clock timestamps.
 * Only a bounded seed set builds top-k semantic edges: O(n * (focus + SEEDS) * dimensions),
 * rather than an all-pairs history graph. Graph propagation uses original semantic evidence,
 * exactly one hop; neither propagated values nor recency become graph seed strength.
 */
export class SessionAttention {
  private readonly config: Readonly<SessionAttentionConfig>;
  private readonly url: string;
  private readonly cache = new Map<string, readonly number[]>();

  constructor(config: SessionAttentionConfig) {
    let url: URL;
    if (typeof config.endpoint !== "string" || config.endpoint.length > 4096) throw new Error("Invalid session attention endpoint");
    try { url = new URL(config.endpoint); } catch { throw new Error("Invalid session attention endpoint"); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !/\/v1\/?$/.test(url.pathname))
      throw new Error("Session attention endpoint must be an HTTP(S) /v1 base without credentials, query or fragment");
    if (typeof config.model !== "string" || !config.model.trim() || config.model.length > 256) throw new Error("Invalid session attention model");
    if (config.apiKey !== undefined && (typeof config.apiKey !== "string" || config.apiKey.length > 8192 || /[\r\n]/.test(config.apiKey))) throw new Error("Invalid session attention API key");
    integer(config.timeoutMs, 1, 60_000, "timeoutMs");
    integer(config.maxEntries, 1, MAX_ENTRIES, "maxEntries");
    integer(config.focusEntries, 1, Math.min(16, config.maxEntries), "focusEntries");
    integer(config.selectedEntries, config.focusEntries, config.maxEntries, "selectedEntries");
    this.config = Object.freeze({ ...config });
    this.url = url.href.replace(/\/$/, "") + "/embeddings";
  }

  async select(entries: readonly ContextualEntry[]): Promise<ContextualEntry[]> {
    const candidates = entries.slice(-this.config.maxEntries);
    if (!candidates.length) return [];
    // Bound embedding work without letting a long assistant-only tail evict the request.
    let latestUser = -1;
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i]!.kind === "user_text") { latestUser = i; break; }
    if (latestUser >= 0 && latestUser < entries.length - candidates.length) {
      candidates.shift(); candidates.unshift(entries[latestUser]!);
    }
    const ids = new Set<string>();
    let totalText = 0;
    const keys = candidates.map(entry => {
      if (!entry || typeof entry.entryId !== "string" || !entry.entryId || entry.entryId.length > 1024 || ids.has(entry.entryId) ||
          !["user_text", "assistant_text", "tool_title"].includes(entry.kind) || typeof entry.text !== "string" || !entry.text.trim())
        throw new Error("Invalid session attention entry");
      ids.add(entry.entryId);
      totalText += entry.text.length;
      if (entry.text.length > MAX_TEXT || totalText > MAX_TOTAL_TEXT) throw new Error("Session attention input exceeds text limit");
      // Identity is opaque. Reused identity with changed content/source must never reuse a vector.
      return JSON.stringify([this.url, this.config.model, entry.entryId, entry.kind, entry.text]);
    });
    const vectors: Array<readonly number[] | undefined> = keys.map(key => this.cache.get(key));
    const missing = vectors.flatMap((vector, i) => vector ? [] : [i]);
    const deadline = Date.now() + this.config.timeoutMs;
    for (let start = 0; start < missing.length; start += BATCH_SIZE) {
      const indices = missing.slice(start, start + BATCH_SIZE);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Session attention embedding timeout");
      const embedded = await this.embed(indices.map(i => candidates[i]!.text), remaining);
      for (let j = 0; j < indices.length; j++) vectors[indices[j]!] = embedded[j]!;
    }
    const complete = vectors as readonly (readonly number[])[];
    if (complete.some(vector => vector.length !== complete[0]!.length)) throw new Error("Inconsistent session attention embedding dimensions");
    // Commit only a fully validated selection; bounded FIFO with refresh on use.
    for (let i = 0; i < keys.length; i++) {
      this.cache.delete(keys[i]!);
      this.cache.set(keys[i]!, complete[i]!);
    }
    while (this.cache.size > this.config.maxEntries * 2) this.cache.delete(this.cache.keys().next().value!);

    const n = candidates.length;
    let user = -1;
    for (let i = n - 1; i >= 0; i--) if (candidates[i]!.kind === "user_text") { user = i; break; }
    // The latest permitted user is the sole invariant, even after an assistant-only
    // tail. With no permitted user, use the newest entry as the sole fallback anchor.
    const anchor = user >= 0 ? user : n - 1;
    const direct = complete.map(vector => dot(vector, complete[anchor]!));
    const focus = Array.from({ length: Math.min(n, this.config.focusEntries) }, (_, i) => Math.max(0, n - this.config.focusEntries) + i);
    if (!focus.includes(anchor)) { focus.shift(); focus.unshift(anchor); }
    // A recent assistant/tool cannot make its own unrelated topic relevant by self-
    // similarity. Each secondary focus needs anchor affinity, and its contribution
    // is attenuated by that normalized cosine (and the source's secondary weight).
    const relatedFocus = focus.filter(j => j !== anchor && direct[j]! >= MIN_RELEVANCE);
    const evidence = complete.map((vector, i) => {
      let cross = direct[i]!;
      for (const j of relatedFocus) {
        const weight = user < 0 ? 1 : candidates[j]!.kind === "user_text" ? 0.7 : 0.35;
        cross = Math.max(cross, dot(vector, complete[j]!) * direct[j]! * weight);
      }
      return cross;
    });
    // Only semantically rooted seeds can propagate. No text-length, predecessor or
    // recency floors: a weak/generic reference needs a genuinely related bridge.
    // This is bounded semantic association, not perfect coreference or detection of
    // switches, corrections, negations or superseded instructions.
    const seeds = Array.from({ length: n }, (_, i) => i)
      .filter(i => evidence[i]! >= MIN_RELEVANCE)
      .sort((a, b) => evidence[b]! - evidence[a]! || b - a).slice(0, SEEDS);
    const propagated = new Array<number>(n).fill(0);
    for (const seed of seeds) {
      const neighbors = complete.map((vector, i) => ({ i, similarity: i === seed ? 0 : dot(vector, complete[seed]!) }))
        .filter(edge => edge.similarity >= MIN_RELEVANCE)
        .sort((a, b) => b.similarity - a.similarity || b.i - a.i).slice(0, NEIGHBORS);
      for (const edge of neighbors) propagated[edge.i] = Math.max(propagated[edge.i]!, evidence[seed]! * edge.similarity);
    }
    const scores = evidence.map((cross, i) => 0.9 * cross + 0.1 * (i + 1) / n + 0.45 * propagated[i]!);
    const selected = new Set([anchor]);
    // selectedEntries is an upper bound, not a quota. Admission uses only semantic
    // evidence, never the recency-augmented ranking score or focus membership.
    const ranking = Array.from({ length: n }, (_, i) => i)
      .filter(i => i !== anchor && Math.max(evidence[i]!, propagated[i]!) >= MIN_RELEVANCE)
      .sort((a, b) => scores[b]! - scores[a]! || b - a);
    for (const i of ranking) {
      if (selected.size >= this.config.selectedEntries) break;
      selected.add(i);
    }
    return candidates.filter((_, i) => selected.has(i));
  }

  private async embed(input: string[], timeoutMs: number): Promise<number[][]> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error("Session attention embedding timeout")); }, timeoutMs);
    });
    try {
      return await Promise.race([this.request(input, controller.signal), timeout]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }

  private async request(input: string[], signal: AbortSignal): Promise<number[][]> {
    const response = await fetch(this.url, {
      method: "POST", signal, redirect: "error",
      headers: { "Content-Type": "application/json", ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}) },
      body: JSON.stringify({ model: this.config.model, input, encoding_format: "float" }),
    });
    if (!response.ok) throw new Error(`Session attention embedding HTTP ${response.status}`);
    if (!response.body) throw new Error("Missing session attention embedding response body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "", bytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) throw new Error("Session attention embedding response exceeds limit");
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    const result: unknown = JSON.parse(text);
    if (!result || typeof result !== "object" || !Array.isArray((result as { data?: unknown }).data)) throw new Error("Invalid embedding response");
    const data = (result as { data: unknown[] }).data;
    if (data.length !== input.length) throw new Error("Invalid embedding response count");
    let dimensions = 0;
    return data.map((item, index) => {
      if (!item || typeof item !== "object") throw new Error("Invalid embedding item");
      const row = item as { index?: unknown; embedding?: unknown };
      if (row.index !== index || !Array.isArray(row.embedding) || row.embedding.length < 1 || row.embedding.length > MAX_DIMENSIONS)
        throw new Error("Invalid embedding index or dimensions");
      if (dimensions && dimensions !== row.embedding.length) throw new Error("Inconsistent embedding dimensions");
      dimensions = row.embedding.length;
      if (!row.embedding.every(value => typeof value === "number" && Number.isFinite(value))) throw new Error("Nonfinite embedding vector");
      const norm = Math.hypot(...row.embedding);
      if (!Number.isFinite(norm) || norm === 0) throw new Error("Invalid embedding vector norm");
      return row.embedding.map(value => value / norm);
    });
  }
}
