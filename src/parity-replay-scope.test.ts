import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeCore } from "../vendor/coding-agents/src/core/runtime";
import { resolveConfig } from "../vendor/coding-agents/src/core/config";
import { HindsightClient } from "../vendor/coding-agents/src/core/hindsight";
import { fileCursorStore } from "../vendor/coding-agents/src/core/session-cache";
let root="";
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();if(root){if(!root.startsWith(join(tmpdir(),"parity-replay-")))throw new Error("unexpected temp path");rmSync(root,{recursive:true,force:true});root="";}});
describe("P20 durable orphan scope and late unload",()=>{
 it("reads only exact origin workspace/server/bank and late unloaded read cannot write",async()=>{
  root=mkdtempSync(join(tmpdir(),"parity-replay-"));vi.stubEnv("TMPDIR",root);
  const harness="synthetic-replay",cfg=resolveConfig({apiUrl:"https://synthetic.invalid",retainSessions:true}),store=fileCursorStore(harness);
  const origin={directory:root,apiUrl:cfg.apiUrl};
  for(const [id,bank,o] of [["own","b",origin],["foreign-workspace","b",{...origin,directory:"/other"}],["foreign-server","b",{...origin,apiUrl:"https://other.invalid"}],["foreign-bank","other",origin],["legacy","b",undefined]] as const){
   store.write(id,{turns:1,fingerprint:"x",bank,dirty:true,...(o?{origin:o}:{})});const date=new Date(Date.now()-120_000);utimesSync(join(root,`hindsight-${harness}`,`${id}.retain.json`),date,date);
  }
  let release!:(v:any[])=>void;const fetch=vi.fn((_id:string)=>new Promise<any[]>(resolve=>release=resolve));
  const core=new RuntimeCore({} as HindsightClient,"b",cfg,harness,root);core.setPastSessionSource(fetch);
  const retain=vi.spyOn(HindsightClient.prototype,"retain");
  const task=(core as unknown as {replayOrphans(id:string):Promise<void>}).replayOrphans("current");
  await Promise.resolve();expect(fetch.mock.calls.map(c=>c[0])).toEqual(["own"]);core.stopReplay();release([{role:"user",content:"own private history"}]);await task;expect(retain).not.toHaveBeenCalled();
 });
});
