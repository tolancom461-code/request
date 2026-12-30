import { describe, expect, it, vi } from "vitest";
import { CatalogChanges, recordCatalog } from "../apps/api/src/catalog-changes.js";

const pos = { revision:1, logoDataUrl:null, categories:[] };
const rows = [{id:"one",itemId:"1"},{id:"two",itemId:"2"}];
function db(revision:bigint, changes:unknown[] = []) {
  const $queryRaw = vi.fn(async () => changes.length
    ? changes.map(change=>({head:revision,...change as object})) : [{head:revision,revision:null}]);
  return {tx:{$queryRaw} as never,$queryRaw};
}
function start() {
  const journal = new CatalogChanges();
  const {cursor} = journal.finish("user","A",{revision:1n},rows,pos);
  return {journal,cursor};
}
describe("Offline catalog journal", () => {
  it("reuses a scoped cursor without scanning events or refreshing POS",async () => {
    const {journal,cursor} = start();
    const {tx,$queryRaw} = db(1n);
    const {plan} = await journal.plan(tx,"user","A",cursor);
    expect($queryRaw).toHaveBeenCalledOnce();
    expect(plan.ids).toEqual([]);
    expect(plan.reusePos).toBe(pos);
    expect(journal.finish("user","A",plan,[],pos)).toEqual({cursor,delta:{from:cursor,removed:[],total:2}});
    expect((await journal.plan(tx,"other","A",cursor)).plan.ids).toBeUndefined();
    expect((await journal.plan(tx,"user","B",cursor)).plan.ids).toBeUndefined();
    expect((await new CatalogChanges().plan(tx,"user","A",cursor)).plan.ids).toBeUndefined();
  });
  it("collapses repeated changes, handles deletions and ignores another branch",async () => {
    const {journal,cursor} = start();
    const {tx} = db(4n,[
      {revision:2n,branchId:"B",itemIds:null},
      {revision:3n,branchId:null,itemIds:["2","3"]},
      {revision:4n,branchId:"A",itemIds:["2"]},
    ]);
    const {plan} = await journal.plan(tx,"user","A",cursor);
    expect(plan.ids).toEqual(["2","3"]);
    expect(plan.reusePos).toBeUndefined();
    expect(journal.finish("user","A",plan,[{itemId:"3",id:"three"}],pos).delta)
      .toEqual({from:cursor,removed:["two"],total:2});
  });
  it("refreshes settings alone and falls back on a reset, missing event, oversized change or expiry",async () => {
    const {journal,cursor} = start();
    const read = (rev:bigint, ...changes:unknown[])=>journal.plan(db(rev,changes).tx,"user","A",cursor).then(result=>result.plan);
    const meta = await read(2n,{revision:2n,branchId:"A",itemIds:[]});
    expect(meta.ids).toEqual([]);
    expect(meta.reusePos).toBeUndefined();
    expect((await read(2n,{revision:2n,branchId:null,itemIds:null})).ids).toBeUndefined();
    expect((await read(2n)).ids).toBeUndefined();
    expect((await read(0n)).ids).toBeUndefined();
    expect((await read(130n)).ids).toBeUndefined();
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(31*60_000);
      expect((await read(1n)).ids).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
  it("records each revision and bounds journal retention",async () => {
    const create = vi.fn(), deleteMany = vi.fn();
    await recordCatalog({catalogRevision:{update:async()=>({revision:2304n})},catalogChange:{create,deleteMany}} as never,["1","1"],"A");
    expect(create).toHaveBeenCalledWith({data:{revision:2304n,branchId:"A",itemIds:["1"]}});
    expect(deleteMany).toHaveBeenCalledWith({where:{revision:{lte:256n}}});
  });
});
