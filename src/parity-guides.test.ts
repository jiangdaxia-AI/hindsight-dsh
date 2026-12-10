import { describe, expect, it } from "vitest";
import { buildKnowledgePreamble, buildRosterRefresh } from "../vendor/coding-agents/src/core/knowledge-injection";
import { readPackagedSkill } from "../vendor/coding-agents/src/core/skill-sync";
describe("P01 P02 P29 guides and shipped skill",()=>{
 it("has canonical+legacy names, honest snippets, trigger customization without dropping crediting",()=>{
  const text=buildKnowledgePreamble([],{harness:"dsh",moments:"CUSTOM_TRIGGER"});expect(text).toContain("CUSTOM_TRIGGER");expect(text).toContain("CREDITING IS NOT OPTIONAL");expect(text).toContain("hindsight_search_pages");expect(text).toContain("hindsight_search_knowledge_pages");expect(text).toContain("opening text");expect(text).not.toContain("returns the matching passage");expect(text).toContain("hindsight_read_compacted");
 });
 it("periodic guide is shorter, retains crediting/DSH recovery and respects writes off",()=>{
  const opts={harness:"dsh",writeTools:false};const refresh=buildRosterRefresh([],opts);expect(refresh.length).toBeLessThan(buildKnowledgePreamble([],opts).length);expect(refresh).toContain("Credit any memory");expect(refresh).toContain("hindsight_read_compacted");expect(refresh).not.toMatch(/Capture an approved|hindsight_ingest_document|hindsight_capture_initiative/);expect(buildKnowledgePreamble([],opts)).not.toContain("hindsight_ingest_document");
 });
 it("reads actual package companion skill in source tree",()=>{
  const skill=readPackagedSkill();expect(skill?.description).toContain("project memory");expect(skill?.content).toContain("hindsight_search_pages");expect(skill?.content).toContain("hindsight_search_knowledge_pages");expect(skill?.content).toContain("hindsight_read_compacted");
 });
});
