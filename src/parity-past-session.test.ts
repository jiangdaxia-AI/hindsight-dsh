import { describe, expect, it, vi } from "vitest";
import { readPastSession, readStoredSession } from "../vendor/coding-agents/src/dsh";
describe("P20 public stored session reader", () => {
  it("passes one actual AbortSignal to public open/read and closes on read cancellation",async()=>{
    const controller=new AbortController();const close=vi.fn(async()=>{});let readSignal:AbortSignal|undefined;
    const read=vi.fn(async(_offset?:number,_length?:number,opts?:{signal?:AbortSignal})=>{readSignal=opts?.signal;return new Promise<never>((_,reject)=>readSignal?.addEventListener("abort",()=>reject(new Error("cancelled")),{once:true}));});
    const open=vi.fn(async(_id:string,_access:"read",opts?:{signal?:AbortSignal})=>{expect(opts?.signal).toBe(controller.signal);return {read,close};});
    const task=readPastSession({open},"owned",controller.signal);await Promise.resolve();expect(readSignal).toBe(controller.signal);controller.abort();await expect(task).rejects.toThrow("cancelled");expect(close).toHaveBeenCalledOnce();
  });
  it("missing service honestly returns no turns", async () => { expect(await readStoredSession("unavailable")).toEqual([]); });
  it("opens requested id read-only, strips fork prefix and closes", async () => {
    const close = vi.fn(async () => {});
    const open = vi.fn(async () => ({ inheritedEventCount: 1, close, read: async () => ({ events: [
      { type: "user/message", seq: 1, timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: [{ type: "text", text: "inherited" }], source: { kind: "human" } } },
    ] as never[] }) }));
    expect(await readPastSession({ open }, "requested-id")).toEqual([]);
    expect(open).toHaveBeenCalledWith("requested-id", "read", {signal:undefined}); expect(close).toHaveBeenCalledOnce();
  });
  it("closes even when read rejects", async () => {
    const close = vi.fn(async () => {});
    await expect(readPastSession({ open: async () => ({ read: async () => { throw new Error("synthetic damaged store"); }, close }) }, "bad")).rejects.toThrow("damaged");
    expect(close).toHaveBeenCalledOnce();
  });
});
