import { describe, expect, it } from "vitest";
import { boundedInteger } from "./input-number";

describe("bounded integer settings readout", () => {
  it("uses the effective fallback only for an empty or whitespace-only draft", () => {
    expect(boundedInteger("", 2000, 18, 100000)).toBe(2000);
    expect(boundedInteger("  \t", 2000, 18, 100000)).toBe(2000);
    expect(boundedInteger("18", 2000, 18, 100000)).toBe(18);
  });

  it("accepts inclusive bounds without clamping the user's draft", () => {
    expect(boundedInteger("18", 2000, 18, 100000)).toBe(18);
    expect(boundedInteger("100000", 2000, 18, 100000)).toBe(100000);
    expect(boundedInteger("17", 2000, 18, 100000)).toBeUndefined();
    expect(boundedInteger("100001", 2000, 18, 100000)).toBeUndefined();
  });

  it.each(["1.5", "NaN", "Infinity", "-Infinity", "invalid", "9007199254740992"])("does not invent a valid value for draft %s", text => {
    expect(boundedInteger(text, 2000, 1, Number.MAX_SAFE_INTEGER)).toBeUndefined();
  });

  it.each([undefined, null, "2000", NaN, Infinity, -Infinity, 1.5, 17, 100001])("does not turn invalid fallback %s into a setting", fallback => {
    expect(boundedInteger("", fallback, 18, 100000)).toBeUndefined();
  });
});
