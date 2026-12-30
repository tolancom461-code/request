import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { resourceFor, wireBody } from "../apps/web/src/sync-contract";
import { posKey, webpPair } from "../apps/api/src/item-images";
import { ItemsService } from "../apps/api/src/items.service";
import { StorageService } from "../apps/api/src/storage.service";

const sharp = createRequire(new URL("../apps/api/package.json", import.meta.url))("sharp");
const source = (width = 1600, height = 800) =>
  sharp({create:{width,height,channels:4,background:"#00553380"}});

describe("centrally generated image pairs", () => {
  it.each([["png","image/png"],["jpeg","image/jpeg"],["webp","image/webp"],
    ["gif","image/gif"],["tiff","image/tiff"],["avif","image/avif"]])("converts %s without cropping", async (format,mime) => {
    const bytes = await source()[format!]().toBuffer();
    const {main,pos} = await webpPair(bytes,mime);
    expect(await sharp(main).metadata()).toMatchObject({width:1200,height:600,format:"webp"});
    expect(await sharp(pos).metadata()).toMatchObject({width:400,height:200,format:"webp"});
    if (format === "png") expect((await sharp(pos).metadata()).hasAlpha).toBe(true);
  });
  it("respects orientation and avoids enlarging tiny photos",async () => {
    const encoded = await source(120,60).jpeg().withMetadata({orientation:6}).toBuffer();
    const result = await webpPair(encoded);
    expect(await sharp(result.pos).metadata()).toMatchObject({width:60,height:120});
  });
  it("converts and replays a 10 MiB photo but rejects one extra byte even with the same base64 length", async () => {
    const bytes = Buffer.alloc(10 * 1024 * 1024 + 1);
    (await source(80, 60).jpeg().toBuffer()).copy(bytes);
    const exact = bytes.subarray(0, -1);
    const {pos} = await webpPair(exact, "image/jpeg");
    expect((await sharp(pos).metadata()).format).toBe("webp");
    await expect(webpPair(bytes, "image/jpeg")).rejects.toThrow();
    const path = "/api/v1/admin/items/" + crypto.randomUUID() + "/image";
    const body = {operationId: crypto.randomUUID(), mime:"image/jpeg", previous:null, base64:exact.toString("base64")};
    expect(resourceFor(path, "POST", body)).toBe(path);
    const form = wireBody(path, body, new Headers()) as FormData;
    expect((form.get("image") as Blob).size).toBe(exact.length);
    expect(resourceFor(path, "POST", {...body, base64:bytes.toString("base64")})).toBeUndefined();
  });
  it("rejects invalid data and spoofed MIME labels",async () => {
    await expect(webpPair(Buffer.from("fake"),"image/webp")).rejects.toThrow();
    await expect(webpPair(await source().png().toBuffer(),"image/jpeg")).rejects.toThrow();
  });
  it("cleans up the two new keys on partial failure and leaves legacy keys intact",async () => {
    const storage = new StorageService();
    const removed: string[] = [];
    const send = vi.fn(async ({input}:{input:{Key:string; Body?:Buffer}}) => {
      if (!input.Body) removed.push(input.Key);
      else if (input.Key.endsWith("-pos.webp")) throw new Error("Storage unavailable");
    });
    vi.spyOn(storage,"client").mockReturnValue({send} as never);
    await expect(storage.storePair("abc",await source(5,10).png().toBuffer())).rejects.toThrow("Storage unavailable");
    expect(removed).toHaveLength(2);
    expect(removed).toContain(posKey(removed[0]!));
    expect(posKey("items/abc/old.png")).toBe("items/abc/old.png");
  });
  it("deduplicates a lost acknowledgement and refuses an obsolete replacement",async () => {
    let key:string|null = null;
    const tx = {item:{findUnique:async()=>({imageObjectKey:key}),
      updateMany:vi.fn(async ({data})=>{key=data.imageObjectKey;return {count:1};})},auditLog:{create:vi.fn()}};
    const db = {...tx,$transaction:(work:Function)=>work(tx)};
    const storage = {putItemImage:vi.fn(async (id,bytes,type,size,fingerprint)=>"items/"+id+"/webp-v1/"+fingerprint+"-abc.webp")};
    const items = new ItemsService(db as never,storage as never);
    const replace = (operation:string)=>items.replaceImage("abc",Buffer.from("img"),"image/png",3,"actor",{id:operation,previous:null});
    const first = await replace("one");
    expect(await replace("one")).toEqual(first);
    await expect(replace("two")).rejects.toThrow("changed");
    expect(storage.putItemImage).toHaveBeenCalledOnce();
    expect(tx.item.updateMany).toHaveBeenCalledOnce();
  });
});

describe("background uploads", () => {
  it("refuses invalid uploads before publishing the source and queues no re-encode inside storage", async () => {
    const storage = new StorageService();
    const send = vi.fn().mockResolvedValue({});
    vi.spyOn(storage,"client").mockReturnValue({send} as never);
    const jpg = await source(50,50).jpeg().toBuffer();
    await expect(storage.putItemImage("x",jpg,"image/png",jpg.length)).rejects.toThrow();
    await expect(storage.putItemImage("x",jpg,"image/jpeg",jpg.length+1)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    const key = await storage.putItemImage("x",jpg,"image/jpeg",jpg.length);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].input).toMatchObject({Key:key,ContentType:"image/jpeg",Body:jpg});
    expect(key).toMatch(/\/upload-v1\/.+\.jpeg$/);
  });

  it("backs off failed conversions without abandoning a valid source", async () => {
    const {retryMs} = await import("../apps/api/src/image-worker");
    expect([1,2,3,12,100].map(retryMs)).toEqual([30000,60000,120000,3600000,3600000]);
  });
});
