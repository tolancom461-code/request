import { randomBytes } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { readBranchPos } from "./branch-pos.js";

type Db = Prisma.TransactionClient;
type Writer = Pick<Db, "catalogRevision" | "catalogChange">;
type Pos = Awaited<ReturnType<typeof readBranchPos>>;
type Link = {id:string; itemId:string};
const limit = 128;
const lifetime = 30 * 60_000;

// Called on the caller's transaction. The single counter lock orders commits,
// unlike an AUTO_INCREMENT id or update time allocated before commit.
// null invalidates the snapshot, [] updates POS metadata only.
export async function recordCatalog(tx:Writer, ids:readonly string[] | null, branchId?:string) {
  const { revision } = await tx.catalogRevision.update({
    where:{id:1}, data:{revision:{increment:1}}, select:{revision:true},
  });
  await tx.catalogChange.create({data:{
    revision, branchId:branchId ?? null,
    itemIds:ids && ids.length <= limit ? [...new Set(ids)] : Prisma.DbNull,
  }});
  if (revision > 2048n && revision % 256n === 0n)
    await tx.catalogChange.deleteMany({where:{revision:{lte:revision-2048n}}});
}

type Baseline = {
  actor:string; branch:string; revision:bigint; deadline:number;
  links:Map<string,string>; pos:Pos;
};
type Plan = {revision:bigint; base?:Baseline; ids?:string[]; reusePos?:Pos; cursor?:string};

type Header = { id:string; code:string; nameAr:string; nameEn:string; nameUr:string|null };
type EventRow = Header & { head:bigint|null; revision:bigint|null; branchId:string|null; itemIds:unknown };

// Keep only IDs and POS metadata in memory. Never retain signed URLs. A replica
// change, an expired cursor or an incomplete journal requires a fresh snapshot.
export class CatalogChanges {
  private readonly history = new Map<string,Baseline>();

  async plan(tx:Pick<Db,"$queryRaw">, actor:string, branch:string, cursor?:string) {
    const snapshot = cursor ? this.history.get(cursor) : undefined;
    const base = snapshot && snapshot.actor===actor && snapshot.branch===branch && snapshot.deadline>Date.now()
      ? snapshot : undefined;
    // The branch, high-water mark and indexed history share one snapshot and one round trip.
    const range = base ? Prisma.sql`c.revision > ${base.revision} AND c.revision <= r.revision` : Prisma.sql`FALSE`;
    const rows = await tx.$queryRaw<EventRow[]>`
      SELECT b.id,b.code,b.name_ar AS nameAr,b.name_en AS nameEn,b.name_ur AS nameUr,
             r.revision AS head,c.revision,c.branch_id AS branchId,c.item_ids AS itemIds
      FROM branches b LEFT JOIN catalog_revision r ON r.id = 1
      LEFT JOIN catalog_changes c ON ${range}
      WHERE b.id = ${branch} AND b.status = 'active'
      ORDER BY c.revision ASC LIMIT 129`;
    const first = rows[0];
    if (!first) throw new BadRequestException("The selected branch is not active.");
    const {id,code,nameAr,nameEn,nameUr,head} = first;
    const plan = head===null ? {revision:-1n} : this.resolve(branch,head,base,cursor,rows);
    return {branch:{id,code,nameAr,nameEn,nameUr},plan};
  }

  private resolve(branch:string,revision:bigint,base:Baseline|undefined,cursor:string|undefined,rows:EventRow[]):Plan {
    if (!base || base.revision<0n || revision<base.revision || revision-base.revision>BigInt(limit)) return {revision};
    const changes = rows[0]?.revision===null ? [] : rows;
    if (BigInt(changes.length)!==revision-base.revision) return {revision};
    const ids = new Set<string>();
    let refresh = false;
    for (const change of changes) {
      if (change.branchId!==null && change.branchId!==branch) continue;
      if (!Array.isArray(change.itemIds)) return {revision};
      refresh = true;
      for (const id of change.itemIds) {
        if (typeof id!=="string" || !id) return {revision};
        ids.add(id);
        if (ids.size>limit) return {revision};
      }
    }
    return {revision,base,ids:[...ids],reusePos:refresh ? undefined : base.pos,cursor};
  }

  finish(actor:string,branch:string,plan:Plan,rows:Link[],pos:Pos) {
    const {base,revision,ids,cursor} = plan;
    if (base && base.revision===revision && cursor)
      return {cursor,delta:{from:cursor,removed:[],total:base.links.size}};
    const links = new Map(base?.links);
    const removed:string[] = [];
    if (base && ids) {
      const current = new Map(rows.map(row=>[row.itemId,row.id]));
      for (const id of ids) {
        const old = links.get(id);
        if (old && old!==current.get(id)) removed.push(old);
        links.delete(id);
      }
    }
    for (const row of rows) links.set(row.itemId,row.id);
    const next = randomBytes(32).toString("hex");
    this.history.set(next,{actor,branch,revision,links,pos,deadline:base?.deadline ?? Date.now()+lifetime});
    if (this.history.size>96) this.history.delete(this.history.keys().next().value!);
    return {cursor:next,delta:base && cursor ? {from:cursor,removed,total:links.size} : undefined};
  }
}
