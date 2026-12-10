import { describe, expect, it, vi } from "vitest";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { loadSessionContext, parseSessionContext } from "../vendor/coding-agents/src/core/session-context";
describe("P18 stored-only standing context and abort",()=>{
 it("page and mental_model requests forward abort, do not reflect, fail open",async()=>{
  const controller=new AbortController();const signals:AbortSignal[]=[];
  const fetch=vi.spyOn(globalThis,"fetch").mockImplementation(async(_url,init)=>{
   const signal=init?.signal as AbortSignal;signals.push(signal);return new Promise((_resolve,reject)=>signal.addEventListener("abort",()=>reject(new DOMException("aborted","AbortError")),{once:true}));
  });
  try {const client=new HindsightClient({apiUrl:"https://synthetic.invalid",bank:"b"});const task=loadSessionContext(client,parseSessionContext(["page:stored","mental_model:stored"]),"dsh",controller.signal);await Promise.resolve();expect(signals).toHaveLength(2);controller.abort();expect(await task).toBe("");expect(signals.every(s=>s.aborted)).toBe(true);expect(fetch.mock.calls.every(([url])=>!String(url).includes("reflect"))).toBe(true);} finally {fetch.mockRestore();}
 });
});
