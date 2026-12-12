import { afterEach, describe, expect, it } from "vitest";
import { ownEnv } from "./owned-env";
const key = "HINDSIGHT_TEST_OWNERSHIP";
afterEach(() => { delete process.env[key]; });
describe("A07 reversible overlapping environment scopes", () => {
  it("reverse disposal never resurrects already disposed owner", () => {
    process.env[key] = "user"; const a = ownEnv(key); a.set("a"); const b = ownEnv(key); b.set("b");
    a.dispose(); expect(process.env[key]).toBe("b"); b.dispose(); expect(process.env[key]).toBe("user");
  });
  it("stack disposal restores surviving latest scope and ignores stale writes", () => {
    const a = ownEnv(key); a.set("a"); const b = ownEnv(key); b.set("b"); b.dispose();
    expect(process.env[key]).toBe("a"); b.set("stale"); expect(process.env[key]).toBe("a"); a.dispose(); expect(process.env[key]).toBeUndefined();
  });
  it("does not destroy a later user mutation", () => {
    process.env[key] = "user"; const a = ownEnv(key); a.set("a"); process.env[key] = "new-user"; a.dispose(); expect(process.env[key]).toBe("new-user");
  });
});
