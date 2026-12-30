import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import "../i18n";
import { PosBanner } from "./pos";
import { CatalogImage } from "./catalog-image";
import { Original } from "./operations/invoices";
import { workspaceFetch } from "../workspace-store";
vi.mock("../workspace-store",async orig=>({...await orig<typeof import("../workspace-store")>(),workspaceFetch:vi.fn()}));

it("tries the branch original once when the inline WebP cannot be displayed",()=>{
  const {container}=render(<PosBanner branchId="branch" name="Test" logo="data:image/webp;base64,AAAA"/>);
  const img=container.querySelector<HTMLImageElement>(".pos-branch img")!;
  fireEvent.error(img);
  expect(img.getAttribute("src")).toBe("/api/v1/display/logo/branch");
  fireEvent.error(img);
  expect(img.hidden).toBe(true);
});
it("uses a scoped item fallback only for a confirmed missing WebP and ends at the brand",async()=>{
  const id=crypto.randomUUID();
  vi.stubGlobal("fetch",vi.fn(async()=>new Response(null,{status:404})));
  try {
    const {container}=render(<CatalogImage item={{localImage:"/_rom_photo/test/404",imageUrl:"https://store.test/items/"+id+"/webp-v1/abc-pos.webp?signature=private"}}/>);
    const img=container.querySelector("img")!;
    await waitFor(()=>expect(img.getAttribute("src")).toBe("/api/v1/display/item/"+id+"/abc-pos.webp"));
    fireEvent.error(img);
    expect(img.getAttribute("src")).toBe("/al-malqa.webp");
  } finally {cleanup();vi.unstubAllGlobals()}
});
it("does not fetch an invoice original on access denial or a transient failure",async()=>{
  const read=vi.mocked(workspaceFetch);
  for (const status of [403,503]) {
    read.mockReset().mockResolvedValue(new Response(null,{status}));
    render(<Original files={[{id:"id",mime:"image/png",name:"invoice",pages:1}]}/>);
    await waitFor(()=>expect(read).toHaveBeenCalledTimes(1));
    expect(read.mock.calls.map(c=>c[0])).toEqual(["/api/v1/invoices/file/id?view=preview"]);
    cleanup();
  }
});
it("requests the invoice preview first, then the authorized original on decode error",async()=>{
  const read=vi.mocked(workspaceFetch);
  read.mockReset().mockImplementation(async()=>new Response("file"));
  let next=0;
  const url=URL;
  class TestURL extends url {
    static createObjectURL(){return "blob:local-"+(++next)}
    static revokeObjectURL(){}
  }
  vi.stubGlobal("URL",TestURL);
  try {
    const {container}=render(<Original files={[{id:"id",mime:"image/png",name:"invoice",pages:1}]}/>);
    await waitFor(()=>expect(container.querySelector("img")?.src).toBe("blob:local-1"));
    fireEvent.error(container.querySelector("img")!);
    await waitFor(()=>expect(container.querySelector("img")?.src).toBe("blob:local-2"));
    expect(read.mock.calls.map(c=>c[0])).toEqual(["/api/v1/invoices/file/id?view=preview","/api/v1/invoices/file/id"]);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  } finally {cleanup();vi.unstubAllGlobals()}
});
