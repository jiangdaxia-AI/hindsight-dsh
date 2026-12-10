import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HindsightClient, RetainOpts } from "../vendor/coding-agents/src/core/hindsight";
import { gitLogText, repoNameOf, syncGitLog } from "../vendor/coding-agents/src/core/git";
let dir: string;
function initRepo(d: string): void {
 execFileSync("git", ["-C",d,"init","-q"]);
 execFileSync("git", ["-C",d,"config","user.email","synthetic@example.invalid"]);
 execFileSync("git", ["-C",d,"config","user.name","Synthetic"]);
}
function commit(d: string, message: string): void { execFileSync("git",["-C",d,"commit","-q","--allow-empty","-m",message]); }
afterEach(() => { if (dir) { if (!dir.startsWith(join(tmpdir(), "hs-gitlog-append-"))) throw new Error("unexpected temp path"); rmSync(dir,{recursive:true,force:true}); } });
describe("syncGitLog appends", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hs-gitlog-append-"));
    initRepo(dir);
  });

  const head = (d: string) =>
    execFileSync("git", ["-C", d, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

  /** A bank that stores the git-log document the way the server does: a replace overwrites body
   *  and tags; an append joins the new content onto the stored body with "\n" and takes the new
   *  tags. `append: false` models a server that cannot append safely. */
  function server({ append = true } = {}) {
    const docs = new Map<string, { body: string; tags: string[] }>();
    const retain = vi.fn(
      async (
        content: string,
        _context: string,
        id: string,
        tags: string[],
        _strategy: string,
        opts: RetainOpts = {}
      ) => {
        const prior = docs.get(id);
        const body = opts.updateMode === "append" && prior ? `${prior.body}\n${content}` : content;
        docs.set(id, { body, tags });
      }
    );
    const client = {
      bank: "test-bank",
      retain,
      listDocumentIds: async (tag: string) =>
        new Set([...docs].filter(([, d]) => d.tags.includes(tag)).map(([id]) => id)),
      documentTags: async (id: string) => docs.get(id)?.tags,
      supportsAppendRetain: async () => append,
    } as unknown as HindsightClient;
    /** What the `i`th retain asked for beyond its positional arguments. */
    const optsOf = (i: number): RetainOpts => retain.mock.calls[i][5] ?? {};
    return { client, retain, docs, optsOf };
  }

  it("seeds a new document with a full write, oldest commit first", async () => {
    commit(dir, "feat: c1");
    commit(dir, "feat: c2");
    const { client, retain, optsOf } = server();

    await syncGitLog(client, dir, { limit: 10 });

    expect(retain).toHaveBeenCalledTimes(1);
    const [content] = retain.mock.calls[0];
    expect(optsOf(0).updateMode).toBeUndefined();
    expect(content.indexOf("feat: c1")).toBeLessThan(content.indexOf("feat: c2"));
  });

  it("appends only the commits since the recorded one, oldest first, then skips", async () => {
    commit(dir, "feat: c1");
    commit(dir, "feat: c2");
    const { client, retain, docs, optsOf } = server();
    await syncGitLog(client, dir, { limit: 10 });

    commit(dir, "feat: c3");
    commit(dir, "feat: c4");
    await syncGitLog(client, dir, { limit: 10 });

    expect(retain).toHaveBeenCalledTimes(2);
    const [content, , id, tags, strategy] = retain.mock.calls[1];
    expect(optsOf(1).updateMode).toBe("append");
    expect(optsOf(1).operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(strategy).toBe("gitlog");
    expect(content).not.toContain("feat: c1");
    expect(content).not.toContain("feat: c2");
    expect(content.indexOf("feat: c3")).toBeLessThan(content.indexOf("feat: c4"));
    expect(tags).toContain(`gitlog-head:${head(dir)}`);
    // The appended document reads exactly like a full write of the same history.
    expect(docs.get(id)?.body).toBe(gitLogText(dir, 10));

    await syncGitLog(client, dir, { limit: 10 });
    expect(retain).toHaveBeenCalledTimes(2);
  });

  it("gives a re-submitted append the same operation id, so the server applies it once", async () => {
    commit(dir, "feat: c1");
    const { client, retain, docs, optsOf } = server();
    await syncGitLog(client, dir, { limit: 10 });
    const seeded = structuredClone(docs.get(`gitlog:${repoNameOf(dir)}`)!);
    commit(dir, "feat: c2");

    await syncGitLog(client, dir, { limit: 10 });
    docs.set(`gitlog:${repoNameOf(dir)}`, seeded); // the append's outcome was never learned
    await syncGitLog(client, dir, { limit: 10 });

    expect(retain).toHaveBeenCalledTimes(3);
    expect(optsOf(2).operationId).toBe(optsOf(1).operationId);
  });

  it("writes the whole log again when the recorded commit is no longer an ancestor of HEAD", async () => {
    commit(dir, "feat: c1");
    commit(dir, "feat: c2");
    const { client, retain, optsOf } = server();
    await syncGitLog(client, dir, { limit: 10 });

    // Rewrite the recorded commit (an amend, as a rebase or force-push would).
    execFileSync("git", [
      "-C",
      dir,
      "commit",
      "-q",
      "--amend",
      "--allow-empty",
      "-m",
      "feat: c2 v2",
    ]);
    await syncGitLog(client, dir, { limit: 10 });

    expect(retain).toHaveBeenCalledTimes(2);
    const [content] = retain.mock.calls[1];
    expect(optsOf(1).updateMode).toBeUndefined();
    expect(content).toContain("feat: c1");
    expect(content).toContain("feat: c2 v2");
  });

  it("writes the whole log when the server cannot append safely", async () => {
    commit(dir, "feat: c1");
    const { client, retain, optsOf } = server({ append: false });
    await syncGitLog(client, dir, { limit: 10 });
    commit(dir, "feat: c2");

    await syncGitLog(client, dir, { limit: 10 });

    expect(retain).toHaveBeenCalledTimes(2);
    expect(optsOf(1).updateMode).toBeUndefined();
    expect(retain.mock.calls[1][0]).toContain("feat: c1");
  });

  it("writes the bounded log instead of appending more new commits than the limit", async () => {
    commit(dir, "feat: c1");
    const { client, retain, optsOf } = server();
    await syncGitLog(client, dir, { limit: 2 });
    for (const c of ["c2", "c3", "c4"]) commit(dir, `feat: ${c}`);

    await syncGitLog(client, dir, { limit: 2 });

    expect(retain).toHaveBeenCalledTimes(2);
    expect(optsOf(1).updateMode).toBeUndefined();
  });

  it("appends a merged branch's commits after the stored ones instead of rewriting the log", async () => {
    commit(dir, "feat: c1");
    const { client, docs, optsOf } = server();
    await syncGitLog(client, dir, { limit: 10 });
    const stored = docs.get(`gitlog:${repoNameOf(dir)}`)!.body;
    execFileSync("git", ["-C", dir, "checkout", "-q", "-b", "side"]);
    commit(dir, "feat: on the side branch");
    execFileSync("git", ["-C", dir, "checkout", "-q", "-"]);
    commit(dir, "feat: c2");
    execFileSync("git", ["-C", dir, "merge", "-q", "--no-ff", "--no-edit", "side"]);

    await syncGitLog(client, dir, { limit: 10 });

    expect(optsOf(1).updateMode).toBe("append");
    const body = docs.get(`gitlog:${repoNameOf(dir)}`)!.body;
    expect(body.startsWith(stored)).toBe(true);
    expect(body).toContain("feat: on the side branch");
    expect(body).toContain("feat: c2");
  });
});

