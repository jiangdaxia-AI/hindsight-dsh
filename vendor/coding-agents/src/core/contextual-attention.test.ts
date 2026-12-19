import { describe, it, expect, vi } from "vitest";
import { ContextualRecall, type ContextualConfig } from "./contextual-recall";
import { ContextualJournal } from "./contextual-journal";
import { SessionAttention } from "./session-attention";
const config: ContextualConfig = {
  enabled:true, triggers:{newUser:"low",newAssistant:"off",toolTitle:"off",firstNonempty:"low",windowRenewal:"low",newEntries:"off",stepEnd:"off",turnEnd:"off"},
  renewalPercent:100,newEntries:3,allowed:["user_text"],bounds:{maxCodePoints:1000},namespace:{backendContextIdentity:"test",bankId:"test"},budget:"low",maxResultBytes:100,maxStagedEntries:64,
  attention:{endpoint:"http://localhost:8891/v1",model:"test",timeoutMs:1000,maxEntries:64,focusEntries:1,selectedEntries:3},
};
const entry=(id:string)=>({entryId:id,kind:"user_text" as const,text:id});
async function setup(){
 const j=await ContextualJournal.open({async load(){return [];},async append(){},async close(){}},1000000);
 const transport=vi.fn(async()=>[]);
 return {j,transport,engine:new ContextualRecall(j,config,transport)};
}
describe("attention scheduler integration",()=>{
  it("rejects construction without mandatory Attention instead of selecting a legacy window",async()=>{
    const {j,transport}=await setup();
    expect(()=>new ContextualRecall(j,{...config,attention:undefined} as never,transport)).toThrow("Session Attention is required");
    expect(transport).not.toHaveBeenCalled();
  });
 it("selects from persisted history beyond last-N and records only final query identities",async()=>{
  const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(async entries=>[entries[0]!,entries.at(-1)!].filter((e,i,a)=>a.findIndex(x=>x.entryId===e.entryId)===i));
  try {const {engine,j,transport}=await setup();
   for(const id of ["gpu","unrelated","tensor","four"]){await engine.add(entry(id));await engine.settle();}
   expect(select.mock.calls.at(-1)![0].map(e=>e.entryId)).toEqual(["gpu","unrelated","tensor","four"]);
   expect(transport).toHaveBeenCalledTimes(4);
   expect([...j.state.searches.values()].at(-1)!.query.I).toEqual(["gpu","four"]);
   expect(engine.window().map(e=>e.entryId)).toEqual(["gpu","unrelated","tensor","four"]);
  } finally {select.mockRestore();}
 });
 it("falls back to bounded user-preserving query on embedding failure",async()=>{
  const select=vi.spyOn(SessionAttention.prototype,"select").mockRejectedValue(Error("private credential"));
  try {const {engine,j}=await setup();await engine.add(entry("a"));await engine.settle();expect(j.state.P).toEqual(["a"]);expect(engine.failure).toBeUndefined();}finally{select.mockRestore();}
 });
 it("serializes preparation, coalesces events and drains physical recall",async()=>{
  let release!:(v:ReturnType<typeof entry>[])=>void;
  const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementationOnce(()=>new Promise(r=>{release=r;})).mockImplementation(async entries=>[...entries]);
  try {const {engine,transport}=await setup();await engine.add(entry("a"));await engine.add(entry("b"));expect(select).toHaveBeenCalledTimes(1);expect(transport).not.toHaveBeenCalled();
   release([entry("a")]);await engine.settle();expect(select).toHaveBeenCalledTimes(2);expect(transport).toHaveBeenCalledTimes(2);expect(engine.inFlight).toBe(false);
  } finally {select.mockRestore();}
 });
 it("does not dispatch prepared work after suspension or configuration change",async()=>{
  let release!:(v:ReturnType<typeof entry>[])=>void;
  const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(()=>new Promise(r=>{release=r;}));
  try{const {engine,transport}=await setup();await engine.add(entry("a"));engine.suspend(true);release([entry("a")]);await engine.settle();expect(transport).not.toHaveBeenCalled();
   engine.suspend(false);await engine.add(entry("b"));engine.configure({...config,attention:{...config.attention,model:"changed"}});release([entry("b")]);await engine.settle();expect(transport).not.toHaveBeenCalled();
  }finally{select.mockRestore();}
 });
 it("does not embed when every trigger is disabled",async()=>{
 const select=vi.spyOn(SessionAttention.prototype,"select").mockResolvedValue([]);
 try{const {engine}=await setup();engine.configure({...config,triggers:Object.fromEntries(Object.keys(config.triggers).map(k=>[k,"off"])) as ContextualConfig["triggers"]});await engine.add(entry("a"));await engine.settle();expect(select).not.toHaveBeenCalled();}finally{select.mockRestore();}
 });
 it("rechecks queued natural events even when prepared identities were already searched",async()=>{
 let release!:(v:ReturnType<typeof entry>[])=>void;
 const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(async entries=>[...entries]);
 try{const {engine,transport}=await setup();engine.configure({...config,triggers:{...config.triggers,turnEnd:"low"}});await engine.add(entry("a"));await engine.settle();select.mockImplementationOnce(()=>new Promise(r=>{release=r;}));await engine.boundary("turnEnd");await engine.add(entry("b"));release([entry("a")]);await engine.settle();expect(transport).toHaveBeenCalledTimes(2);expect(select).toHaveBeenCalledTimes(3);}finally{select.mockRestore();}
 });
 it("invalidates a prepared snapshot across suspend then resume",async()=>{
 let release!:(v:ReturnType<typeof entry>[])=>void;
 const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(()=>new Promise(r=>{release=r;}));
 try{const {engine,transport}=await setup();await engine.add(entry("a"));engine.suspend(true);engine.suspend(false);release([entry("a")]);await engine.settle();expect(transport).not.toHaveBeenCalled();}finally{select.mockRestore();}
 });

 it("keeps preparation alive across equivalent host policy refreshes",async()=>{
 let release!:(v:ReturnType<typeof entry>[])=>void;
 const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(()=>new Promise(r=>{release=r;}));
 try{const {engine,transport}=await setup();await engine.add(entry("a"));engine.configure({...config,attention:{...config.attention!}});release([entry("a")]);await engine.settle();expect(transport).toHaveBeenCalledTimes(1);}finally{select.mockRestore();}
 });

 it("reports empty successful result distinctly from failed search",async()=>{
 const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(async entries=>[...entries]);
 try{const {engine}=await setup();await engine.add(entry("a"));await engine.settle();expect(engine.inspectRecall()).toMatchObject({phase:"idle",attention:"semantic",latestOutcome:"empty",storedFacts:0,pendingFacts:0,deliveredFacts:0});}finally{select.mockRestore();}
 });
 it("reports pending and durable delivered facts rather than counting search success as delivery",async()=>{
 const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(async entries=>[...entries]);
 try{const {engine,j,transport}=await setup();transport.mockResolvedValueOnce([{id:"fact",text:"body"}] as never);await engine.add(entry("a"));await engine.settle();expect(engine.inspectRecall()).toMatchObject({latestOutcome:"results",pendingFacts:1,deliveredFacts:0});const id=[...j.state.searches.keys()][0]!;await j.append({type:"prepared",searchId:id,deliveryId:"delivery",messageId:"message",ids:["fact"]});await j.append({type:"admitted",deliveryId:"delivery"});expect(engine.inspectRecall()).toMatchObject({latestOutcome:"delivered",pendingFacts:0,deliveredFacts:1,storedFacts:1});
 }finally{select.mockRestore();}
 });
 it("abstains when latest user intent cannot fit intact without marking identities searched",async()=>{
 const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(async entries=>[...entries]);
 try{const {engine,j,transport}=await setup();engine.configure({...config,bounds:{maxCodePoints:25}});await engine.add({...entry("a"),text:"do not change the production bank or permissions"});await engine.settle();expect(transport).not.toHaveBeenCalled();expect(j.state.successes.size).toBe(0);expect(engine.inspectRecall()).toMatchObject({failureCode:"query_too_large"});}finally{select.mockRestore();}
 });

 it("keeps failure across equivalent attention refresh but not another bank",async()=>{
  const select=vi.spyOn(SessionAttention.prototype,"select").mockImplementation(async entries=>[...entries]);
  try {const {engine,transport}=await setup();transport.mockRejectedValueOnce(new DOMException("timeout","TimeoutError"));await engine.add(entry("a"));await engine.settle();expect(engine.inspectRecall().failureCode).toBe("timeout");engine.configure({...config});expect(engine.inspectRecall().failureCode).toBe("timeout");engine.configure({...config,namespace:{...config.namespace,bankId:"other"}});expect(engine.inspectRecall()).toMatchObject({phase:"idle",attention:"off"});expect(engine.inspectRecall().failureCode).toBeUndefined();}finally{select.mockRestore();}
  });

  it("keeps user outside assistant tail after embedding overflow and respects final provenance",async()=>{
 const select=vi.spyOn(SessionAttention.prototype,"select").mockRejectedValue(Error("oversized history"));
 try{const {engine,j,transport}=await setup();await engine.add({...entry("u"),text:"Do not change production. Inspect GPU only."},false);for(let i=0;i<5;i++)await engine.add({entryId:"a"+i,kind:"assistant_text",text:"progress ".repeat(100)},false);await engine.boundary("turnEnd");engine.configure({...config,triggers:{...config.triggers,turnEnd:"low"}});await engine.boundary("turnEnd");await engine.settle();const q=[...j.state.searches.values()].at(-1)!.query;expect(q.wireQuery).toContain("Do not change production. Inspect GPU only.");expect(q.I).toContain("u");expect(q.I.length).toBeLessThanOrEqual(2);expect(transport).toHaveBeenCalledTimes(1);expect(engine.inspectRecall().attention).toBe("fallback");}finally{select.mockRestore();}
 });
 it("on embedding failure searches only the latest nonempty allowed user, never secondary entries",async()=>{
  const select=vi.spyOn(SessionAttention.prototype,"select").mockRejectedValue(Error("endpoint unavailable"));
  try {const {engine,j,transport}=await setup();engine.configure({...config,allowed:["user_text","assistant_text","tool_title"],triggers:{...config.triggers,turnEnd:"low"}});await engine.add(entry("old"),false);await engine.add({...entry("latest"),text:"Do NOT change production."},false);await engine.add({entryId:"a",kind:"assistant_text",text:"Production changed previously."},false);await engine.add({entryId:"t",kind:"tool_title",text:"Read production"},false);await engine.add({...entry("blank"),text:"  "},false);await engine.boundary("turnEnd");await engine.settle();expect(transport).toHaveBeenCalledTimes(1);const q=[...j.state.searches.values()][0].query;expect(q.I).toEqual(["latest"]);expect(q.wireQuery).toBe("[user_text] Do NOT change production.");}finally{select.mockRestore();}
  });
  it("on embedding failure with no permitted user abstains without creating a search",async()=>{
  const select=vi.spyOn(SessionAttention.prototype,"select").mockRejectedValue(Error("endpoint unavailable"));
  try {const {engine,j,transport}=await setup();engine.configure({...config,allowed:["assistant_text","tool_title"],triggers:{...config.triggers,turnEnd:"low"}});await engine.add(entry("excluded"),false);await engine.add({entryId:"a",kind:"assistant_text",text:"Do something else."},false);await engine.boundary("turnEnd");await engine.settle();expect(transport).not.toHaveBeenCalled();expect(j.state.searches.size).toBe(0);expect(j.state.P).toEqual([]);}finally{select.mockRestore();}
  });
  it("does not search or mark oversized human intent on embedding failure",async()=>{
 const select=vi.spyOn(SessionAttention.prototype,"select").mockRejectedValue(Error("endpoint unavailable"));
 try{const {engine,j,transport}=await setup();engine.configure({...config,bounds:{maxCodePoints:25}});await engine.add({...entry("u"),text:"Do not alter the production bank or permissions."});await engine.settle();expect(transport).not.toHaveBeenCalled();expect(j.state.successes.size).toBe(0);expect(engine.inspectRecall()).toMatchObject({attention:"fallback",failureCode:"query_too_large"});}finally{select.mockRestore();}
 });

});
