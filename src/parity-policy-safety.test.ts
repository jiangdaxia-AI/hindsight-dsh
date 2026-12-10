import { afterEach, describe, expect, it, vi } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
afterEach(()=>vi.unstubAllGlobals());
describe("P16 failed policy read never overwrites unknown bank policy",()=>{
 it.each([{},null,{overrides:[]},{error:"broken"}])("rejects malformed configuration %j before writes",async body=>{
  const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify(body),{status:200}));vi.stubGlobal("fetch",fetch);
  const client=new HindsightClient({apiUrl:"https://synthetic.invalid",bank:"b"});
  await expect(client.configureBank()).rejects.toThrow("invalid bank config"); expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][1].method).toBe("GET");
 });
 it.each([403,404,500])("does not seed on ambiguous or inaccessible status %s",async status=>{
  const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({detail:"proxy or unavailable"}),{status}));vi.stubGlobal("fetch",fetch);
  const client=new HindsightClient({apiUrl:"https://synthetic.invalid",bank:"b"});
  await expect(client.configureBank()).rejects.toThrow();expect(fetch).toHaveBeenCalledTimes(1);
 });
});
