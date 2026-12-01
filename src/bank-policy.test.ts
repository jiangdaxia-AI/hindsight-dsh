/**
 * The bank policy is the thing that makes "this plugin cannot reach another tenant's memory" true,
 * so it is tested on its own as well as through each surface that calls it: the set it builds, the
 * `manageBanks` opt-in, and the fact that deletion is narrower than reading.
 */
import { describe, expect, it } from "vitest";
import {
  assertBankReadable,
  assertBankRemovable,
  BANK_ACCESS_DENIED,
  BankAccessError,
  bankPolicyOf,
  isBankAllowed,
} from "./bank-policy";

describe("building the policy", () => {
  it("is exactly the resolved bank when nothing else is configured", () => {
    const policy = bankPolicyOf({ manageBanks: [], disabled: false }, "coding-agent::repo");
    expect(policy).toEqual({ current: "coding-agent::repo", allowed: ["coding-agent::repo"] });
  });

  it("adds the configured ids, in order, without duplicates or blanks", () => {
    const policy = bankPolicyOf(
      { manageBanks: ["coding-agent::shared", " coding-agent::repo ", "", "coding-agent::shared"], disabled: false },
      "coding-agent::repo",
    );
    expect(policy.allowed).toEqual(["coding-agent::repo", "coding-agent::shared"]);
    expect(policy.current).toBe("coding-agent::repo");
  });

  it("reaches nothing when this directory resolved no bank", () => {
    // The optInOnly / disabled case: no bank here, and an empty manageBanks must not turn into
    // "everything", which is what a prefix filter used to do.
    const policy = bankPolicyOf({ manageBanks: [], disabled: false }, "");
    expect(policy).toEqual({ current: "", allowed: [] });
    expect(isBankAllowed(policy, "")).toBe(false);
  });

  it("keeps the manageBanks opt-in reachable even with no bank of its own", () => {
    const policy = bankPolicyOf({ manageBanks: ["coding-agent::shared"], disabled: false }, "");
    expect(policy.allowed).toEqual(["coding-agent::shared"]);
    expect(policy.current).toBe("");
  });

  it("treats a disabled context as having no bank, whatever id it was resolved with", () => {
    // `applyBankConfig` keeps the derived id beside `disabled: true` — that id is a destination a
    // session would use IF the switch were on, not authority this context has now.
    const policy = bankPolicyOf({ manageBanks: [], disabled: true }, "coding-agent::repo");
    expect(policy).toEqual({ current: "", allowed: [] });
    expect(() => assertBankRemovable(policy, "coding-agent::repo")).toThrow(/no bank here/);
  });

  it("still reads an explicit manageBanks grant in a disabled context, and cannot delete it", () => {
    const policy = bankPolicyOf({ manageBanks: ["team-knowledge"], disabled: true }, "coding-agent::repo");
    expect(policy).toEqual({ current: "", allowed: ["team-knowledge"] });
    expect(() => assertBankRemovable(policy, "team-knowledge")).toThrow(/no bank here/);
  });
});

describe("reading", () => {
  const policy = bankPolicyOf({ manageBanks: ["coding-agent::shared"], disabled: false }, "coding-agent::repo");

  it("allows the configured bank and the shared one", () => {
    expect(() => assertBankReadable(policy, "coding-agent::repo")).not.toThrow();
    expect(() => assertBankReadable(policy, "coding-agent::shared")).not.toThrow();
  });

  it("refuses anything else with a code a caller can branch on", () => {
    let caught: unknown;
    try {
      assertBankReadable(policy, "team-knowledge");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BankAccessError);
    expect((caught as BankAccessError).code).toBe(BANK_ACCESS_DENIED);
    // The message names the managed set, so the refusal is actionable instead of mysterious.
    expect((caught as Error).message).toBe(
      'bank "team-knowledge" is not managed by this profile (managed: "coding-agent::repo", "coding-agent::shared")',
    );
  });

  it("says so plainly when the profile manages nothing here", () => {
    expect(() => assertBankReadable(bankPolicyOf({ manageBanks: [], disabled: false }, ""), "x")).toThrow(
      "bank \"x\" is not managed by this profile (this profile manages no bank here)",
    );
  });
});

describe("removing", () => {
  const policy = bankPolicyOf({ manageBanks: ["coding-agent::shared"], disabled: false }, "coding-agent::repo");

  it("allows the current bank", () => {
    expect(() => assertBankRemovable(policy, "coding-agent::repo")).not.toThrow();
  });

  it("refuses a bank that is readable only through manageBanks", () => {
    expect(() => assertBankRemovable(policy, "coding-agent::shared")).toThrow(
      'only this profile\'s own bank can be removed here ("coding-agent::repo"), not "coding-agent::shared"',
    );
  });

  it("refuses everything when no bank resolved", () => {
    expect(() =>
      assertBankRemovable(bankPolicyOf({ manageBanks: ["coding-agent::shared"], disabled: false }, ""), "coding-agent::shared"),
    ).toThrow("this profile has no bank here, so nothing can be removed");
  });
});