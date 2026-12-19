/** Parse a bounded integer without clamping invalid drafts or inventing a missing value. */
export function boundedInteger(text: string, fallback: unknown, min: number, max: number): number | undefined {
  const value = text.trim() === "" ? fallback : Number(text);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}
