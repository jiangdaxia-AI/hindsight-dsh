/**
 * REGRESSION (DSH-TM-14) — the schema refuses what the page refuses.
 *
 * THE CONTRACT. `fields.ts FIELD_LIMITS`: "Hard bounds next to the schema, so the page can refuse a
 * value before it is written" — apiPort 1..65535, and the controller's `outOfBoundsFields()` refuses
 * anything above it. The Config schema (the only validation a hand-edited profile goes through) had
 * `.min(1)` and no maximum, so `apiPort: 70001` validated and resolved `http://127.0.0.1:70001`,
 * which WHATWG URL/fetch reject outright: memory was off, with no error naming the port.
 */
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { FIELD_LIMITS } from "./fields";
import { Config } from "./settings";

describe("DSH-TM-14 the apiPort schema agrees with the page's hard bounds", () => {
  it("rejects a port above the TCP range", () => {
    expect(() => Config({ apiPort: FIELD_LIMITS.apiPort.max + 1 })).toThrow();
    expect(() => Config({ apiPort: 70_001 })).toThrow();
  });

  it("control: both ends of the legal range validate, and the resolved URL parses", () => {
    for (const port of [FIELD_LIMITS.apiPort.min, FIELD_LIMITS.apiPort.max]) {
      expect(() => Config({ apiPort: port })).not.toThrow();
      const url = resolveConfig({ serverMode: "daemon", apiPort: port }).apiUrl;
      expect(() => new URL(url)).not.toThrow();
    }
    expect(resolveConfig({ serverMode: "daemon", apiPort: 65_535 }).apiUrl).toBe("http://127.0.0.1:65535");
  });
});
