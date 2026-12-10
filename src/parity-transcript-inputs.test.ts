import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { setKeptToolInputs, toolTurn } from "../vendor/coding-agents/src/core/transcript-util";
import { readDshEvents } from "../vendor/coding-agents/src/core/transcript-dsh";
afterEach(()=>setKeptToolInputs({}));
describe("P23 configurable tool text and DSH source safety",()=>{
 it("failed/cancelled/unknown/duplicate call ids conservatively never masquerade as delivered reply",()=>{
  const call=(id:string,text:string,step=1)=>({type:"tool/call",data:{callId:id,name:"reply",arguments:JSON.stringify({text}),turn:1,step}});
  const result=(id:string,failed=false,step=1)=>({type:"tool/result",data:{turn:1,step,...(failed?{error:{name:"Cancelled",code:"CANCELLED"}}:{}),message:{role:"tool",toolCallId:id,source:{kind:"tool",callId:id},isError:failed}}});
  const rules={reply:"text"};
  expect(readDshEvents([call("x","failed-private"),result("x",true)],rules).every(t=>t.role==="action")).toBe(true);
  expect(readDshEvents([call("x","pending-private"),result("foreign")],rules).every(t=>t.role==="action")).toBe(true);
  expect(readDshEvents([call("x","old-private"),call("x","new-private",2),result("x",false,1),result("x",false,2)],rules).map(t=>t.role)).toEqual(["action","action"]);
  expect(readDshEvents([result("inherited"),call("own","pending")],rules).every(t=>t.role==="action")).toBe(true);
  expect(readDshEvents([call("ok","delivered"),result("ok")],{}).at(0)?.role).toBe("action");
 });
 it("workspace explicit kept-input rules never inherit another config's global last load",()=>{
   const event={type:"tool/call",data:{turn:1,step:1,callId:"id",name:"reply",arguments:JSON.stringify({text:"workspace-a-private"})}};const result={type:"tool/result",data:{turn:1,step:1,message:{role:"tool",toolCallId:"id",source:{kind:"tool",callId:"id"}}}};setKeptToolInputs({reply:"text"});
   expect(readDshEvents([event,result],{}).at(0)?.role).toBe("action");expect(readDshEvents([event,result],{reply:"text"}).at(0)).toEqual({role:"assistant",content:"workspace-a-private"});expect(readDshEvents([event,result],{}).at(0)?.content).not.toContain("workspace-a-private");
 });
 it("keeps named regex group only, strips injected memory, bounds content and marks failed call action",()=>{
  const cfg=resolveConfig({keepToolInputs:{reply:{field:"command",match:'^send "(?<text>[\\s\\S]*)"$'},bad:{field:"command",match:"["}}});setKeptToolInputs(cfg.keepToolInputs);
  expect(cfg.keepToolInputs).not.toHaveProperty("bad");expect(toolTurn("reply",{command:'send "hello"'})).toEqual({role:"assistant",content:"hello"});expect(toolTurn("reply",{command:'other "hello"'}).role).toBe("action");expect(toolTurn("reply",{command:'send "hello"'},true).role).toBe("action");
  setKeptToolInputs({reply:"text"});expect(toolTurn("reply",{text:"x".repeat(9000)}).content.length).toBeLessThanOrEqual(8000);expect(toolTurn("reply",{text:"<hindsight_knowledge>secret injection</hindsight_knowledge>human"}).content).not.toContain("secret injection");
 });
 it("only human source enters user prose, V3/V4 plugin and malformed dates never poison retain",()=>{
  const message=(kind:string,plugin?:string)=>({type:"user/message",time:1e18,data:{source:{kind,plugin},content:[{type:"text",text:kind}]}});
  expect(readDshEvents([message("plugin","hindsight"),message("plugin:hindsight"),message("system"),message("user")])).toEqual([{role:"user",content:"user"}]);
 });
});
