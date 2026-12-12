import { describe, expect, it } from "vitest";
import { apply } from "./host";
import { DEFAULT_SETTINGS, type DshSettings } from "./fields";
function volatileConfig(overrides:Partial<DshSettings>={}) {return {...DEFAULT_SETTINGS,...overrides};}
function stubContext(){const listeners=new Map<string,(()=>void)[]>();const ctx={on(event:string,listener:()=>void){listeners.set(event,[...(listeners.get(event)??[]),listener]);},inject(){},effect(fn:()=>unknown){return fn();},get(){},fiber:{},logger:{error(){}}};return {ctx,emit:(event="loader/volatile-update")=>(listeners.get(event)??[]).forEach(fn=>fn())};}
describe("A10 host lifecycle owned layers",()=>{
  it("overlapping host ownership restores surviving overrides and failed bind rolls back", () => {
    const saved=process.env.HINDSIGHT_HOST_OVERRIDES;
    try {
      process.env.HINDSIGHT_HOST_OVERRIDES="previous-user-layer";
      const a=stubContext();apply(a.ctx as never,volatileConfig({adopted:true,serverMode:"self-hosted",apiUrl:"https://a.synthetic.invalid"})); const layerA=process.env.HINDSIGHT_HOST_OVERRIDES;
      const b=stubContext();apply(b.ctx as never,volatileConfig({adopted:true,serverMode:"self-hosted",apiUrl:"https://b.synthetic.invalid"}));const layerB=process.env.HINDSIGHT_HOST_OVERRIDES;expect(layerB).not.toBe(layerA);
      a.emit("dispose");a.emit();expect(process.env.HINDSIGHT_HOST_OVERRIDES).toBe(layerB);
      const broken={on(){throw new Error("bind exploded");},logger:a.ctx.logger};apply(broken as never,volatileConfig());expect(process.env.HINDSIGHT_HOST_OVERRIDES).toBe(layerB);
      b.emit("dispose");expect(process.env.HINDSIGHT_HOST_OVERRIDES).toBe("previous-user-layer");
      const c=stubContext();apply(c.ctx as never,volatileConfig({adopted:true,serverMode:"self-hosted",apiUrl:"https://c.synthetic.invalid"}));const layerC=process.env.HINDSIGHT_HOST_OVERRIDES;
      const d=stubContext();apply(d.ctx as never,volatileConfig({adopted:true,serverMode:"self-hosted",apiUrl:"https://d.synthetic.invalid"}));d.emit("dispose");expect(process.env.HINDSIGHT_HOST_OVERRIDES).toBe(layerC);c.emit("dispose");
    } finally {if(saved===undefined)delete process.env.HINDSIGHT_HOST_OVERRIDES;else process.env.HINDSIGHT_HOST_OVERRIDES=saved;}
  });
});
