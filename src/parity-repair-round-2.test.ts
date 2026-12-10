import { describe, expect, it } from "vitest";
import { registerEndpoint, redactSecrets } from "../vendor/coding-agents/src/core/secrets";
import { readDshEvents } from "../vendor/coding-agents/src/core/transcript-dsh";
const call=(patch:Record<string,unknown>={})=>({type:"tool/call",data:{callId:"one",name:"reply",arguments:JSON.stringify({text:"DELIVERED_PRIVATE"}),turn:1,step:1,...patch}});
const result=(patch:Record<string,unknown>={},message:Record<string,unknown>={})=>({type:"tool/result",data:{turn:1,step:1,...patch,message:{role:"tool",toolCallId:"one",source:{kind:"tool",callId:"one"},...message}}});
const roles=(events:unknown[])=>readDshEvents(events as never[],{reply:"text"}).map(t=>t.role);
describe("repair V01–04 safe baseline controls",()=>{
 it("redacts keyless decoded/encoded repeated query values retaining ordinary explanation",()=>{
  registerEndpoint("https://synthetic.invalid/v1?access_token=QVALUE_SECRET_791&key=QSECOND%2FSECRET%2B791&key=QTHIRD+SECRET791");
  const explanation="upstream access token rejected; retry after checking configuration";
  const output=redactSecrets(`${explanation}: QVALUE_SECRET_791 QSECOND/SECRET+791 QSECOND%2FSECRET%2B791 QTHIRD SECRET791 QTHIRD+SECRET791`);
  expect(output).toContain(explanation);for(const value of ["QVALUE_SECRET_791","QSECOND/SECRET+791","QSECOND%2FSECRET%2B791","QTHIRD SECRET791","QTHIRD+SECRET791"])expect(output).not.toContain(value);
 });
 it("unique public valid success retains only configured input",()=>{expect(roles([call(),result()])).toEqual(["assistant"]);expect(readDshEvents([call(),result()],{}).at(0)?.role).toBe("action");});
 it.each([{kind:"plugin:foreign",callId:"one"},{callId:"one"},{kind:"tool",callId:"other"}])("non-tool or mismatching source remains action %j",source=>{expect(roles([call(),result({}, {source})])).toEqual(["action"]);});
 it.each([undefined,"assistant","user"])("missing or wrong result role remains action %s",role=>{expect(roles([call(),result({}, {role})])).toEqual(["action"]);});
 it.each([undefined,NaN,Infinity,-1,1.5,"1"])("invalid call/result coordinate remains action %s",value=>{
  for(const key of ["turn","step"]){expect(roles([call({[key]:value}),result()])).toEqual(["action"]);expect(roles([call(),result({[key]:value})])).toEqual(["action"]);expect(roles([call({[key]:value}),result({[key]:value})])).toEqual(["action"]);}
 });
 it("matching missing coordinates and mismatches never promote",()=>{expect(roles([call({turn:undefined,step:undefined}),result({turn:undefined,step:undefined})])).toEqual(["action"]);expect(roles([call(),result({step:2})])).toEqual(["action"]);});
 it.each([result(),result({}, {isError:true}),result({error:{code:"CANCELLED"}}),result({step:2}),result({}, {source:{kind:"plugin:foreign",callId:"one"}})])("duplicate/conflicting result demotes previous promotion %#",duplicate=>{expect(roles([call(),result(),duplicate])).toEqual(["action"]);});
 it("result before call poisons reused identity, duplicate calls and conflicting source ids never promote",()=>{expect(roles([result(),call(),result()])).toEqual(["action"]);expect(roles([call(),result(),call(),result()])).toEqual(["action","action"]);});
});
