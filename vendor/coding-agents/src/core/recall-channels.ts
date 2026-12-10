/**
 * The three independent recall channels, as values.
 *
 * WHY THIS EXISTS. Recall used to be one flat `recallOptions` object (`types`/`budget`/
 * `max_tokens`) plus two booleans (`backgroundRecall`/`backgroundRecallFromAssistant`). That
 * expressed ONE automatic depth, so a user could not ask for a deep synchronous lookup and a cheap
 * background one; the background transports could only mirror the automatic body or each other.
 *
 * This module names the three delivery paths and gives each its own depth and cap:
 *
 *   sync                — the awaited retrieval before a step's first model call (channel A);
 *   backgroundPrompt    — the SAME user prompt, asked without holding that step (channel B);
 *   backgroundAssistant — committed intermediate assistant tool-call text of the SAME turn (C).
 *
 * The independence is the feature and the test: no channel derives its depth from another's, and
 * setting one never moves another.
 *
 * LEGACY, PRECISELY. Every key is optional and `undefined` means "not configured", never "off".
 * With none of the six present the resolved policy is the pre-channel behaviour: the depth and cap
 * come from `recallOptions`, the background channels from the two booleans. A key that IS present
 * overrides only its own channel, so adopting one new setting cannot silently disable the rest.
 *
 * `off` is a presence, not a truthiness accident: it is how a user says "never run this channel",
 * and all three off is the explicit "no automatic memory" choice.
 */

/** The depth scale every channel carries. Ordered from least to most work. */
export const RECALL_CHANNEL_DEPTHS = ["off", "low", "mid", "high"] as const;
export type RecallChannelDepth = (typeof RECALL_CHANNEL_DEPTHS)[number];

/** The three delivery paths, in the order a turn reaches them. */
export const RECALL_CHANNEL_NAMES = ["sync", "backgroundPrompt", "backgroundAssistant"] as const;
export type RecallChannelName = (typeof RECALL_CHANNEL_NAMES)[number];

/** Engineering ceiling on one channel's cap — a typo guard, not a server guarantee. */
export const MAX_RECALL_CHANNEL_TOKENS = 1_000_000;

/** The raw keys each channel reads. Kept here so the schema, the projection and this resolver agree. */
export const RECALL_CHANNEL_KEYS = {
  sync: { depth: "syncRecallDepth", maxTokens: "syncRecallMaxTokens" },
  backgroundPrompt: { depth: "backgroundPromptDepth", maxTokens: "backgroundPromptMaxTokens" },
  backgroundAssistant: { depth: "backgroundAssistantDepth", maxTokens: "backgroundAssistantMaxTokens" },
} as const satisfies Record<RecallChannelName, { depth: string; maxTokens: string }>;

/** The raw keys, all six, in one list — the "is this config channel-aware at all" question. */
export const RECALL_CHANNEL_CONFIG_KEYS = RECALL_CHANNEL_NAMES.flatMap((name) => [
  RECALL_CHANNEL_KEYS[name].depth,
  RECALL_CHANNEL_KEYS[name].maxTokens,
]);

/** One channel's resolved policy. */
export interface RecallChannelPolicy {
  /** `off` means the channel must not run; the stage or transport is skipped, never queued. */
  depth: RecallChannelDepth;
  /** Fact-text cap; `undefined` means send no `max_tokens` at all (the server default applies). */
  maxTokens?: number;
  /** True when this channel's own keys set a depth or a cap, as opposed to inheriting. */
  explicit: boolean;
  /** True when this channel's own DEPTH key set the depth. */
  depthExplicit: boolean;
  /** True when this channel's own CAP key set the cap (including an explicit `0`). */
  capExplicit: boolean;
}


/** All three channels, plus the two process-level facts the callers gate on. */
export interface RecallChannels {
  /** At least one of the six keys was present in the raw config. */
  configured: boolean;
  /** Every channel resolves to `off`: explicit "no automatic memory". */
  allOff: boolean;
  sync: RecallChannelPolicy;
  backgroundPrompt: RecallChannelPolicy;
  backgroundAssistant: RecallChannelPolicy;
}

/** The pre-channel policy, as the two legacy surfaces describe it. */
export interface LegacyRecallPolicy {
  /** `recallOptions.budget`, defaulting to the runtime's `low`. */
  budget: RecallChannelDepth;
  /** Original legacy budget before channel resolution rewrites the request body. */
  rawBudget?: unknown;
  /** `recallOptions.max_tokens`; `undefined` when the key is absent or not a usable integer. */
  maxTokens?: number;
  /** The depth `backgroundRecall` alone used to buy. */
  backgroundPrompt: RecallChannelDepth;
  /** The depth `backgroundRecallFromAssistant` used to buy. */
  backgroundAssistant: RecallChannelDepth;
}

/** The part of a raw config this module reads. Structural, so a `RawConfig` fits without an import. */
export interface RecallChannelRaw {
  recallOptions?: Record<string, unknown>;
  backgroundRecall?: boolean;
  backgroundRecallFromAssistant?: boolean;
  syncRecallDepth?: unknown;
  syncRecallMaxTokens?: unknown;
  backgroundPromptDepth?: unknown;
  backgroundPromptMaxTokens?: unknown;
  backgroundAssistantDepth?: unknown;
  backgroundAssistantMaxTokens?: unknown;
}

const DEFAULT_CHANNEL_MAX_TOKENS = 2000;
const DEPTHS = new Set<string>(RECALL_CHANNEL_DEPTHS);

/** A cap the wire can carry: a positive integer inside the engineering bound; 0 means "omit". */
function usableCap(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
  if (value < 0 || value > MAX_RECALL_CHANNEL_TOKENS) return undefined;
  return value === 0 ? undefined : value;
}

/**
 * The pre-channel policy.
 *
 * The background channels were opt-in booleans, and the assistant one REPLACED the prompt one — so
 * a config that opted into the assistant path gets C's legacy depth and B off. Reproducing that
 * split is what makes "all six absent" mean the exact 0.3.1 behaviour rather than an approximation.
 */
export function legacyRecallPolicyOf(raw: RecallChannelRaw): LegacyRecallPolicy {
  const options = raw.recallOptions ?? {};
  const budget =
    typeof options.budget === "string" && DEPTHS.has(options.budget) && options.budget !== "off"
      ? (options.budget as RecallChannelDepth)
      : "low";
  const rawCap = options.max_tokens;
  const maxTokens =
    typeof rawCap === "number" && Number.isInteger(rawCap) && rawCap > 0 && rawCap <= MAX_RECALL_CHANNEL_TOKENS
      ? rawCap
      : rawCap === undefined
        ? DEFAULT_CHANNEL_MAX_TOKENS
        : undefined;
  const assistant = raw.backgroundRecall === true && raw.backgroundRecallFromAssistant === true;
  const prompt = raw.backgroundRecall === true && raw.backgroundRecallFromAssistant !== true;
  return {
    budget,
    ...(options.budget === undefined ? {} : { rawBudget: options.budget }),
    maxTokens,
    backgroundPrompt: prompt ? "low" : "off",
    backgroundAssistant: assistant ? "low" : "off",
  };
}

function depthOf(value: unknown, fallback: RecallChannelDepth): { depth: RecallChannelDepth; explicit: boolean } {
  if (value === undefined) return { depth: fallback, explicit: false };
  if (typeof value === "string" && DEPTHS.has(value)) {
    return { depth: value as RecallChannelDepth, explicit: true };
  }
  return { depth: fallback, explicit: false };
}

function policyOf(
  rawDepth: unknown,
  rawCap: unknown,
  legacyDepth: RecallChannelDepth,
  legacyCap: number | undefined
): RecallChannelPolicy {
  const { depth, explicit } = depthOf(rawDepth, legacyDepth);
  // A cap the config cannot carry is IGNORED, in the same direction as the schema: the legacy cap
  // stays in force rather than a number nobody chose. `0` is the one value that is a choice — it
  // omits `max_tokens` and lets the server's own default apply.
  const maxTokens =
    rawCap === undefined
      ? legacyCap
      : rawCap === 0
        ? undefined
        : (usableCap(rawCap) ?? legacyCap);
  const capExplicit = rawCap !== undefined;
  return {
    depth,
    ...(maxTokens === undefined ? {} : { maxTokens }),
    explicit: explicit || capExplicit,
    depthExplicit: explicit,
    capExplicit,
  };
}

/**
 * Resolve all three channels from a raw config.
 *
 * Never throws and never invents a value: an unreadable depth inherits the legacy one, and an
 * unreadable cap becomes "omit", which is the conservative direction for a payload field.
 */
export function resolveRecallChannels(raw: RecallChannelRaw): RecallChannels {
  const legacy = legacyRecallPolicyOf(raw);
  const sync = policyOf(raw.syncRecallDepth, raw.syncRecallMaxTokens, legacy.budget, legacy.maxTokens);
  const backgroundPrompt = policyOf(
    raw.backgroundPromptDepth,
    raw.backgroundPromptMaxTokens,
    legacy.backgroundPrompt,
    legacy.maxTokens
  );
  const backgroundAssistant = policyOf(
    raw.backgroundAssistantDepth,
    raw.backgroundAssistantMaxTokens,
    legacy.backgroundAssistant,
    legacy.maxTokens
  );
  const configured =
    raw.syncRecallDepth !== undefined ||
    raw.syncRecallMaxTokens !== undefined ||
    raw.backgroundPromptDepth !== undefined ||
    raw.backgroundPromptMaxTokens !== undefined ||
    raw.backgroundAssistantDepth !== undefined ||
    raw.backgroundAssistantMaxTokens !== undefined;
  return {
    configured,
    allOff:
      sync.depth === "off" && backgroundPrompt.depth === "off" && backgroundAssistant.depth === "off",
    sync,
    backgroundPrompt,
    backgroundAssistant,
  };
}

/**
 * One channel's recall body, layered over the configured automatic options.
 *
 * Only `budget` and `max_tokens` are touched: `types`, `include` and any parameter a newer server
 * added are the user's own scoping and survive every channel. The base object is never mutated,
 * because it is shared by the other channels.
 */
export function channelRecallOptions(
  base: Record<string, unknown>,
  policy: Pick<RecallChannelPolicy, "depth" | "maxTokens">
): Record<string, unknown> {
  const options: Record<string, unknown> = { ...base };
  options.budget = policy.depth;
  if (policy.maxTokens === undefined) delete options.max_tokens;
  else options.max_tokens = policy.maxTokens;
  return options;
}

/** The identity of a fact for dedup: trimmed, whitespace-collapsed, NFC-composed. */
export function normalizeFactText(text: string): string {
  return text.trim().replace(/\s+/gu, " ").normalize("NFC");
}

/** The whole set of a channel's facts, in canonical form. */
export function factKeysOf(texts: readonly string[]): string[] {
  return texts.map(normalizeFactText).filter((key) => key !== "");
}

/**
 * Drop the fact lines a step has already delivered from ONE rendered recall fragment.
 *
 * A raw-recall fragment is `lead\n- fact\n- fact…` (`formatRecallFallback`), so each fact is one
 * line and the boundary is unambiguous. Filtering at THAT level is what lets a partially duplicate
 * answer keep its new facts without re-rendering the body — re-rendering would have to guess the
 * lead (a config `recall` lead, or the fallback lead) and would rewrite text the user is reading.
 *
 * Anything that is not a fact list (a synthesis body, or a body a caller shaped itself) is returned
 * unchanged: only an answer that never duplicates is affected, and there is no fact-level boundary
 * to work with. A fragment whose fact lines are ALL duplicates returns `undefined`, which is the
 * caller's signal to drop the fragment while keeping whatever context it was joined into.
 */
export function filterRecallFragment(
  fragment: string,
  fresh: readonly string[]
): string | undefined {
  const keys = new Set(factKeysOf(fresh));
  const lines = fragment.split("\n");
  const kept: string[] = [];
  let sawFactLine = false;
  let keptFactLine = false;
  for (const [index, line] of lines.entries()) {
    const isFactLine = index > 0 && line.startsWith("- ");
    if (!isFactLine) {
      kept.push(line);
      continue;
    }
    sawFactLine = true;
    if (!keys.has(normalizeFactText(line.slice(2)))) continue;
    keptFactLine = true;
    kept.push(line);
  }
  if (sawFactLine && !keptFactLine) return undefined;
  const body = kept.join("\n").trimEnd();
  return body === "" ? undefined : body;
}

export interface FactIntake {
  /** The facts this channel may still deliver, in their original spelling and order. */
  fresh: string[];
  /** How many facts were already delivered on this session-turn. */
  duplicates: number;
  /** True when the answer carried facts and every one of them was a duplicate. */
  allDuplicate: boolean;
}

/**
 * What has already been delivered to a session's current turn, across A, B and C.
 *
 * WHY PER TURN. Memory is deduplicated because the same fact recalled by two channels is one fact
 * the model should read once. The turn is the boundary: a fact repeated on a LATER turn is a
 * deliberate re-grounding of a new question, not a duplicate.
 *
 * Bounded by construction — one set per session, reset when the turn advances — so a long-lived
 * process holds one entry per live session and nothing per past turn.
 */
export class DeliveredFactLedger {
  private readonly turns = new Map<string, { turn: number; keys: Set<string> }>();

  /**
   * The facts this session-turn has not seen yet, WITHOUT recording them.
   *
   * This is the read half of {@link take}, and it exists for the channel that must decide what to
   * deliver BEFORE it knows whether it will deliver at all: a step can still drop its block (the
   * trust boundary refuses it, the surface already carries it), and a ledger that recorded the facts
   * first would then have claimed a fact the model never read — which every later channel would
   * silently skip.
   */
  filter(sessionId: string, turn: number, texts: readonly string[]): FactIntake {
    const current = this.turns.get(sessionId);
    const keys =
      current !== undefined && current.turn === turn ? current.keys : new Set<string>();
    const fresh: string[] = [];
    const seen = new Set<string>();
    let duplicates = 0;
    for (const text of texts) {
      const key = normalizeFactText(text);
      if (key === "" || seen.has(key) || keys.has(key)) {
        duplicates += 1;
        continue;
      }
      seen.add(key);
      fresh.push(text);
    }
    return { fresh, duplicates, allDuplicate: fresh.length === 0 && duplicates > 0 };
  }

  /**
   * Take the facts this session-turn has not seen yet.
   *
   * Duplicates INSIDE one answer are collapsed too: two channels formatting the same fact is the
   * case this exists for, and one answer repeating itself is the same problem.
   */
  take(sessionId: string, turn: number, texts: readonly string[]): FactIntake {
    const intake = this.filter(sessionId, turn, texts);
    if (intake.fresh.length > 0) {
      const current = this.turns.get(sessionId);
      const record =
        current !== undefined && current.turn === turn
          ? current
          : (() => {
              const fresh = { turn, keys: new Set<string>() };
              this.turns.set(sessionId, fresh);
              return fresh;
            })();
      for (const text of intake.fresh) record.keys.add(normalizeFactText(text));
    }
    return intake;
  }

  /** Record facts a caller injected without asking (a synthesis body, which has no fact list). */
  note(sessionId: string, turn: number, texts: readonly string[]): void {
    this.take(sessionId, turn, texts);
  }

  /** Drop a session's turn record — the host is done with it. */
  forget(sessionId: string): void {
    this.turns.delete(sessionId);
  }

  /** How many sessions the ledger is holding, for the status and for leak tests. */
  get size(): number {
    return this.turns.size;
  }
}
