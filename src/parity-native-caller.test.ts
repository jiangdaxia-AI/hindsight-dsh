import { afterEach, describe, expect, it, vi } from "vitest";
import { apply, ownRuntimeConfigSource } from "../vendor/coding-agents/src/dsh";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
afterEach(()=>vi.restoreAllMocks());
describe("P04 native registration is descriptive, execution caller-bound",()=>{
 it("disabled launch still registers; absent caller never guesses; caller A/B bind distinct banks",async()=>{
  const defs:any[]=[];const cleanups:(()=>void)[]=[];
  const release=ownRuntimeConfigSource(()=>({serverMode:"self-hosted",apiUrl:"https://synthetic.invalid",bankId:"",bankIdTemplate:"{project}",autoSeed:false,codebaseSurvey:false,retainSessions:false,paths:{[process.cwd()]:{disabled:true}}}));
  const fetch=vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("network prohibited"));
  const list=vi.spyOn(HindsightClient.prototype,"listPages").mockImplementation(async function(this:HindsightClient){return [{id:this.bank,name:this.bank}];});
  const ctx={on(){},effect(fn:()=>any){const cleanup=fn();if(cleanup)cleanups.push(cleanup);},inject(deps:string[],fn:(ctx:any)=>void){if(deps.includes("tools"))fn({tools:{register(def:any){defs.push(def);}}});}};
  try{
   apply(ctx as never);expect(fetch).not.toHaveBeenCalled();const tool=defs.find(d=>d.name==="hindsight_list_pages");expect(tool).toBeDefined();
   expect(await tool.execute({},{})).toContain("disabled");expect(list).not.toHaveBeenCalled();
   const agent=(cwd:string,id:string)=>({cwd,session:{header:{id,cwd},events:[]}});
   expect(await tool.execute({},{agent:agent("/synthetic/repo-a","a")})).toContain("repo-a");
   expect(await tool.execute({},{agent:agent("/synthetic/repo-b","b")})).toContain("repo-b");expect(list).toHaveBeenCalledTimes(2);
  }finally{for(const cleanup of cleanups)cleanup();release();}
 });
});
