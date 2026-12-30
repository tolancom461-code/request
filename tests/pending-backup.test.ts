import { describe, expect, it, vi, afterEach } from "vitest";
import { decryptBackup, deriveSecret, encryptBackup, restorePending, validateSnapshot, type Snapshot } from "../apps/web/src/pending-backup";
import { updateFile, type Setting } from "../apps/web/src/backup-folder";
import { CART_GENERATION, CART_PREFIX } from "../apps/web/src/cart-storage";

const branch = "10000000-0000-4000-8000-000000000001";
const key = "20000000-0000-4000-8000-000000000001";
const owner = { actor:"user", scope:"pos:user:" + branch, branch, cart:true };
const raw = JSON.stringify({branch:{id:branch}, base:null, pending:[
  {key, kind:"add", line:{branchItemId:key,itemUnitId:branch,unit:{code:"secret-item"}}}
],submitKey:branch});
const pending: Snapshot = {generation:CART_GENERATION,owner,carts:[{branch:{id:branch},raw}],work:[],count:2};
const empty = {...pending,carts:[],count:0};
const phrase = "a test password 123";
const secret = deriveSecret(phrase);
function directory() {
  let file:Blob | undefined;
  const dir = {
    getFileHandle: async (_name:string, options?:{create:boolean}) => {
      if (!file && !options?.create) throw new DOMException("file missing","NotFoundError");
      return {getFile: async () => file, createWritable: async () => ({
        write:async (data:Blob) => { file=data; }, close:async () => {},
      })};
    },
    removeEntry:vi.fn(async () => { file=undefined; }),
  };
  return { dir, read:() => file, replace:() => { file=new Blob(["not a ROM file"]); } };
}
afterEach(() => vi.unstubAllGlobals());
describe("Encrypted pending operation backups", () => {
  it("rejects pre-cutover cart backups even after a site data reset", async () => {
    await expect(restorePending({...pending,generation:"2"},owner,()=>true)).rejects.toThrow("Retired cart backup");
    const old = {...pending,generation:undefined};
    await expect(restorePending(old,owner,()=>true)).rejects.toThrow("Retired cart backup");
  });
  it("preserves cart and submit identifiers, cannot decrypt with wrong phrase and rejects tampering",async () => {
    const file = await encryptBackup(pending,await secret);
    expect(await file.text()).not.toContain("secret-item");
    expect((await decryptBackup(file, phrase, owner)).data).toEqual(pending);
    await expect(decryptBackup(file,"wrong password",owner)).rejects.toThrow();
    const altered = new Uint8Array(await file.arrayBuffer());
    altered[altered.length-1] ^= 1;
    await expect(decryptBackup(new Blob([altered]),phrase,owner)).rejects.toThrow();
    await expect(decryptBackup(file,phrase,{...owner,actor:"other"})).rejects.toThrow();
  });
  it("validates request paths, branch and access scope before importing",async () => {
    const manager = {...owner,scope:"manager",branch:undefined,cart:false};
    const row = { generation:CART_GENERATION, path:"/api/v1/manager/requests/"+branch+"/approve",method:"POST",body:{expectedRowVersion:1},
      key,resource:branch,label:"Approval",scope:"manager",created:1,problem:409 };
    const snapshot = {owner:manager,work:[row],carts:[],count:1};
    expect(() => validateSnapshot({...snapshot,work:[{...row,generation:undefined}]},manager)).toThrow("Invalid work");
    expect((await decryptBackup(await encryptBackup(snapshot,await secret),phrase,manager)).data).toEqual(snapshot);
    expect(() => validateSnapshot(snapshot,{...manager,scope:"changed"})).toThrow();
    expect(() => validateSnapshot(pending,{...owner,branch:key})).toThrow();
    expect(() => validateSnapshot({...snapshot,work:[{...row,path:"/api/v1/admin/users"}]},manager)).toThrow();
  });
  it("restores a branch after site storage loss and never overwrites another pending queue",async () => {
    const store = new Map<string,string>();
    vi.stubGlobal("localStorage",{
      get length(){return store.size;},key:(i:number)=>[...store.keys()][i],
      getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>store.set(k,v),
    });
    await restorePending(pending,owner,()=>true);
    expect(store.get(CART_PREFIX+"user:"+branch)).toEqual(raw);
    await expect(restorePending(pending,owner,()=>true)).rejects.toThrow();
  });
  it("updates one managed file, retains partial work and removes only the drained queue",async () => {
    const device = directory();
    const initial = {name:"ROM-"+key+".romq",dir:device.dir as unknown as Setting["dir"],secret:await secret};
    const saved = await updateFile(initial,pending,()=>true);
    const first = device.read();
    await updateFile(saved,pending,()=>true);
    expect(device.read()).toBe(first);
    const partial = {...pending,count:1,carts:[{branch:{id:branch},raw:JSON.stringify({...JSON.parse(raw),submitKey:undefined})}]};
    const next = await updateFile(saved,partial,()=>true);
    expect((await decryptBackup(device.read()!,phrase,owner)).data).toEqual(partial);
    expect(device.dir.removeEntry).not.toHaveBeenCalled();
    await updateFile(next,empty,()=>true);
    expect(device.read()).toBeUndefined();
    expect(device.dir.removeEntry).toHaveBeenCalledWith(initial.name);
  });
  it("never overwrites or deletes a file that has been replaced externally",async () => {
    const device = directory();
    const saved = await updateFile({name:"ROM-"+key+".romq",dir:device.dir as unknown as Setting["dir"],secret:await secret},pending,()=>true);
    device.replace();
    await expect(updateFile(saved,pending,()=>true)).rejects.toThrow();
    await expect(updateFile(saved,empty,()=>true)).rejects.toThrow();
    expect(device.dir.removeEntry).not.toHaveBeenCalled();
    expect(await device.read()!.text()).toBe("not a ROM file");
  });
});
