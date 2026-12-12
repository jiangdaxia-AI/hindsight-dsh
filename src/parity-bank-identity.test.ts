import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveBankId } from "../vendor/coding-agents/src/core/bank";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() { const root = mkdtempSync(join(tmpdir(), "hindsight-identity-")); roots.push(root); return root; }
function repo(root: string) { mkdirSync(join(root, ".git"), { recursive: true }); return root; }

describe("A01 isolated default bank identity", () => {
  it("separates independent repositories with the same basename", () => {
    const root = fixture();
    const a = repo(join(root, "a", "project"));
    const b = repo(join(root, "b", "project"));
    expect(deriveBankId({}, a)).not.toBe(deriveBankId({}, b));
    expect(deriveBankId({}, a)).toMatch(/^coding-agent::project-[a-f0-9]{16}$/);
  });
  it("shares the canonical identity with linked worktrees and symlinks", () => {
    const root = fixture(); const main = repo(join(root, "project"));
    const wt = join(root, "feature"); mkdirSync(wt);
    const admin = join(main, ".git", "worktrees", "feature"); mkdirSync(admin, { recursive: true });
    writeFileSync(join(admin, "commondir"), "../..");
    writeFileSync(join(wt, ".git"), `gitdir: ${admin}`);
    const alias = join(root, "alias"); symlinkSync(main, alias, "dir");
    expect(deriveBankId({}, wt)).toBe(deriveBankId({}, main));
    expect(deriveBankId({}, alias)).toBe(deriveBankId({}, main));
  });
  it("separates bare and nonrepo roots and uses the stable session root", () => {
    const root = fixture(); const a = join(root, "a", "project.git"); const b = join(root, "b", "project.git");
    for (const p of [a, b]) { mkdirSync(join(p, "objects"), { recursive: true }); mkdirSync(join(p, "refs")); writeFileSync(join(p, "HEAD"), "ref: refs/heads/main"); }
    expect(deriveBankId({}, a)).not.toBe(deriveBankId({}, b));
    const plain = join(root, "plain"); mkdirSync(join(plain, "child"), { recursive: true });
    expect(deriveBankId({}, join(plain, "child"), "dsh", plain)).toBe(deriveBankId({}, plain));
    expect(deriveBankId({}, join(root, "a", "missing"))).not.toBe(deriveBankId({}, join(root, "b", "missing")));
  });
  it("preserves deliberate legacy routing without probing or mutating old banks", () => {
    const root = repo(join(fixture(), "project"));
    expect(deriveBankId({ bankId: "old-bank" }, root)).toBe("old-bank");
    expect(deriveBankId({ bankIdTemplate: "coding-agent::{gitProject}" }, root)).toBe("coding-agent::project");
    expect(deriveBankId({ mapPathToBank: { [root]: "mapped" } }, root)).toBe("mapped");
  });
});
