import { afterEach, describe, expect, it, vi } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { describeError } from "../vendor/coding-agents/src/core/log";
import { publicEndpoint } from "../vendor/coding-agents/src/core/secrets";
afterEach(() => vi.unstubAllGlobals());
const client = () => new HindsightClient({ apiUrl: "https://synthetic.invalid", bank: "test", apiToken: "SECRET_A" });
function response(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }
describe("A02 A04 strict retain and safe errors", () => {
  it("fixed headers reach requests, bearer wins casing, URL/header components are redacted before logs", async () => {
    const apiUrl = "https://URL_USER_MARK:URL_PASS_MARK@synthetic.invalid/URL_PATH_MARK?query=URL_QUERY_MARK#URL_HASH_MARK";
    const fetch = vi.fn().mockResolvedValue(response({ detail: "URL_USER_MARK URL_PASS_MARK /URL_PATH_MARK query=URL_QUERY_MARK URL_HASH_MARK HEADER_MARK TOKEN_MARK ordinary explanation" }, 500)); vi.stubGlobal("fetch", fetch);
    const c = new HindsightClient({ apiUrl, bank: "x", apiToken: "TOKEN_MARK", apiHeaders: { "X-Test": "HEADER_MARK", authorization: "HEADER_AUTH_MARK" } });
    let error = ""; try { await c.req("GET", c.bankUrl()); } catch(e) { error = describeError(e); }
    expect(error).not.toMatch(/URL_(USER|PASS|PATH|QUERY|HASH)_MARK|HEADER_MARK|TOKEN_MARK/); expect(error).toContain("ordinary explanation");
    const headers = new Headers(fetch.mock.calls[0][1].headers); expect(headers.get("authorization")).toBe("Bearer TOKEN_MARK"); expect(headers.get("x-test")).toBe("HEADER_MARK"); expect(publicEndpoint(apiUrl)).toBe("https://synthetic.invalid");
  });
  it("recall+reflect caller tags compose and code strict cannot be widened", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response({results:[]})).mockResolvedValueOnce(response({text:"ok"})); vi.stubGlobal("fetch", fetch);
    const c = new HindsightClient({apiUrl:"https://synthetic.invalid",bank:"b",recallTags:["team:one"],recallTagsMatch:"any"});
    await c.recallRaw("q", {tags:["knowledge:code-fact"],tags_match:"all_strict",types:["world"]}, {timeoutMs:1000});
    await c.reflect("q", {timeoutMs:1000});
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({tags:["knowledge:code-fact","team:one"],tags_match:"all_strict",types:["world"]});
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({tags:["team:one"],tags_match:"any"});
  });
  it.each([404, 401, 500])("rejects retain status %s", async status => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ detail: "failure" }, status)));
    await expect(client().retain("x", "x", "x", [], "document")).rejects.toThrow();
  });
  it.each([{}, null, { error: "failure" }, { operation_id: 3 }, { operation_id: " " }])("rejects malformed acknowledgement %j", async body => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(body)));
    await expect(client().retain("x", "x", "x", [], "document")).rejects.toThrow();
  });
  it("accepts pending operation, not completed extraction", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ operation_id: "operation-1" }, 202)));
    const c = client(); await c.retain("x", "x", "x", [], "document"); expect(c.opIds).toEqual(["operation-1"]);
  });
  it("redacts reflect body before exposing it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ detail: "Bearer SECRET_A" }, 500)));
    try { await client().reflect("why", { timeoutMs: 2000 }); throw new Error("must reject"); }
    catch (e) { expect(String(e)).not.toContain("SECRET_A"); expect(String(e)).toContain("500"); }
  });
  it("remembers old and rotated credentials in echoed errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response({}, 401)).mockResolvedValueOnce(response({ detail: "SECRET_A SECRET_B" }, 500)));
    const c = new HindsightClient({ apiUrl: "https://synthetic.invalid", bank: "x", apiToken: "SECRET_A", tokenProvider: () => "SECRET_B" });
    try { await c.req("GET", c.bankUrl()); throw new Error("must reject"); }
    catch (e) { expect(String(e)).not.toMatch(/SECRET_[AB]/); }
  });
});
