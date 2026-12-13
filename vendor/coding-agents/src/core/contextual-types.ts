/** Session-owned contextual recall contracts. IDs are opaque, not content hashes. */
export type ContextualSource = "user_text" | "assistant_text" | "tool_title";
export interface ContextualEntry {
  readonly entryId: string;
  readonly kind: ContextualSource;
  readonly text: string;
}
export interface ContextualFact { readonly id: string; readonly text: string }
/** Tenant context is a nonsecret stable identity, never a credential or its hash. */
export interface ContextualNamespace {
  readonly backendContextIdentity: string;
  readonly bankId: string;
}
export interface ContextualSpan {
  readonly entryId: string;
  /** Content-only, half-open Unicode code point offsets in final wireQuery. */
  readonly start: number;
  readonly end: number;
}
export interface ContextualQuery {
  readonly wireQuery: string;
  readonly I: readonly string[];
  readonly provenanceSpans: readonly ContextualSpan[];
}
