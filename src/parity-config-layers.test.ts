import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyBankConfig, loadConfig, readEnvConfig, resolveConfig } from "../vendor/coding-agents/src/core/config";
import { toRuntimeConfig } from "./settings";
let root = "";
afterEach(() => { vi.unstubAllEnvs(); if(root) { if(!root.startsWith(join(tmpdir(), "parity-config-"))) throw new Error("unexpected temp path"); rmSync(root, {recursive:true,force:true}); root=""; } });
describe("P15 configuration layering", () => {
 it.each([
  ["apiHeaders", {"X-Test":"base"}, {}, {}],
  ["writeTools", true, false, false],
  ["sessionContext", ["page:base"], [], []],
  ["recallToolMaxTokens", 500, 0, undefined],
  ["contextualEnabled", true, false, false],
  ["toolGuideMoments", "base", "", ""],
  ["pageScope", "base", "", ""],
  ["keepToolInputs", {reply:"text"}, {}, {}],
  ["recallTags", ["base"], [], []],
  ["recallTagsMatch", "any", "all_strict", "all_strict"],
 ] as const)("advanced field %s honors explicit false/zero/empty in path and bank", (key, baseValue, emptyValue, expected) => {
  for(const layer of ["paths","banks"] as const){
   const section=layer==="paths"?{paths:{"/synthetic":{[key]:emptyValue}}}:{banks:{b:{[key]:emptyValue}}};
   const cfg=resolveConfig({[key]:baseValue,...section});
   expect((applyBankConfig(cfg,"b","/synthetic").cfg as unknown as Record<string,unknown>)[key]).toEqual(expected);
  }
 });
 it("file+harness beat env, explicit page beat file, path then bank beat base for added fields", () => {
  root=mkdtempSync(join(tmpdir(),"parity-config-")); const path=join(root,"config.json");
  vi.stubEnv("HINDSIGHT_WRITE_TOOLS","true"); vi.stubEnv("HINDSIGHT_PAGE_REFRESH_EVERY_TURNS","9");
  writeFileSync(path,JSON.stringify({serverMode:"self-hosted",apiUrl:"https://synthetic.invalid",writeTools:false,pageRefreshEveryTurns:4,harnesses:{dsh:{pageRefreshEveryTurns:3}},paths:{[root]:{pageRefreshEveryTurns:2,sessionContext:["page:path"],pageScope:""}},banks:{b:{pageRefreshEveryTurns:1,writeTools:false,recallTags:["team:b"],recallTagsMatch:"all_strict",apiHeaders:{"X-Test":"bank-header"}}}}));
  const base=loadConfig({path,harness:"dsh",overrides:{writeTools:true}}); expect(base.writeTools).toBe(true); expect(base.pageRefreshEveryTurns).toBe(3);
  const final=applyBankConfig(base,"b",root).cfg;
  expect(final.pageRefreshEveryTurns).toBe(1); expect(final.writeTools).toBe(false); expect(final.sessionContext).toEqual([{kind:"page",ref:"path"}]); expect(final.pageScope).toBe(""); expect(final.recallTags).toEqual(["team:b"]); expect(final.recallTagsMatch).toBe("all_strict"); expect(final.apiHeaders).toEqual({"X-Test":"bank-header"});
 });
 it("advanced file fields are not claimed/reset by an untouched or unrelated adopted page", () => {
  const fields={apiHeaders:{"X-Key":"synthetic"},writeTools:false,sessionContext:["page:p"],pageRefreshEveryTurns:2,recallTags:["team"],pageScope:"",keepToolInputs:{reply:"text"},toolGuideMoments:"custom"};
  const projected=toRuntimeConfig({adopted:true,enabled:true}); for(const key of Object.keys(fields)) expect(projected).not.toHaveProperty(key);
  const cfg=resolveConfig({...fields,...projected}); expect(cfg.writeTools).toBe(false); expect(cfg.apiHeaders).toEqual(fields.apiHeaders); expect(cfg.pageScope).toBe("");
 });
 it("new env fallbacks parse booleans, list refs, header JSON and numeric page-refresh cadence without values in warnings", () => {
  const raw=readEnvConfig({HINDSIGHT_API_HEADERS:'{"X-Test":"synthetic"}',HINDSIGHT_WRITE_TOOLS:"false",HINDSIGHT_SESSION_CONTEXT:"page:p,mental_model:m",HINDSIGHT_RECALL_TAGS:"a,b",HINDSIGHT_PAGE_REFRESH_EVERY_TURNS:"2"});
  expect(raw.writeTools).toBe(false); expect(raw.sessionContext).toEqual(["page:p","mental_model:m"]); expect(raw.recallTags).toEqual(["a","b"]); expect(raw.apiHeaders).toEqual({"X-Test":"synthetic"}); expect(raw.pageRefreshEveryTurns).toBe(2);
 });
});
