import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { buildRetainStamp } from "../vendor/coding-agents/src/core/retain-stamp";
import { resolveRetainScopes } from "../vendor/coding-agents/src/core/hindsight";
import { resolveHostConfig } from "../vendor/coding-agents/src/core/host-client";
let root="";
afterEach(()=>{ vi.unstubAllEnvs(); if(root){if(!root.startsWith(join(tmpdir(),"parity-stamp-")))throw new Error("unexpected temp path");rmSync(root,{recursive:true,force:true});root="";} });
describe("P15 cloud policy and P17 provenance",()=>{
 it("tokenless known cloud disables before network, self-hosted stays permitted",()=>{
  const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
  for(const apiUrl of ["https://api.hindsight.ai","https://api.hindsight.vectorize.io"]){
   expect(resolveHostConfig("dsh","/synthetic",{apiUrl,bankId:"b",dynamicBankId:false}).cfg.disabled).toBe(true);
   expect(resolveHostConfig("dsh","/synthetic",{apiUrl,apiToken:"synthetic-token",bankId:"b",dynamicBankId:false}).cfg.disabled).toBe(false);
  }
  expect(resolveHostConfig("dsh","/synthetic",{apiUrl:"https://self.synthetic.invalid",bankId:"b",dynamicBankId:false}).cfg.disabled).toBe(false);expect(fetch).not.toHaveBeenCalled();vi.unstubAllGlobals();
 });
 it("live branch is authoritative metadata; historical import does not claim current branch",()=>{
  root=mkdtempSync(join(tmpdir(),"parity-stamp-"));execFileSync("git",["init","-q","-b","topic"],{cwd:root,env:{...process.env,GIT_CONFIG_NOSYSTEM:"1"}});
  const ctx={directory:root,harness:"dsh",bankId:"b"};
  expect(buildRetainStamp({},ctx).metadata).toEqual({branch:"topic"});
  expect(buildRetainStamp({retainTags:["branch:{branch}","source:wrong","harness:wrong"],retainMetadata:{branch:"wrong"}},ctx)).toMatchObject({tags:["branch:topic"],metadata:{branch:"topic"}});
  expect(buildRetainStamp({},{...ctx,stampBranch:false}).metadata).toEqual({});
 });
 it("per_source adds each unique actual source plus global, never arbitrary caller tag scopes",()=>{
  expect(resolveRetainScopes(["team:x","source:chat","source:upload","source:chat"],"per_source")).toEqual([[],["source:chat"],["source:upload"]]);
 });
});
