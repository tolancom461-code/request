import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { rebuildPriceBatch } from "../apps/api/src/purchase-price-summaries.js";

type Actor = { headers: Record<string,string>; ip: string; id: string };
type Profile = {
  app: NestFastifyApplication; db: PrismaClient; branchId: string; supplierId: string;
  milk: { itemId: string; branchItemId: string; unitId: string };
  branch: Actor; manager: Actor; warehouse: Actor;
};

// Run only the DB-005 case, in a fresh, otherwise idle, local MySQL test instance.
// No SQL text, document numbers or credentials are collected.
export async function profileMonthly({ app, db, branchId, supplierId, milk, branch, manager, warehouse }: Profile) {
  const target = new URL(process.env.TEST_DATABASE_URL!);
  if (target.hostname !== "127.0.0.1" || !/^\/REQUEST_verify_[a-f0-9]{8}$/.test(target.pathname) ||
      process.env.NODE_ENV !== "test" || process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL) {
    throw new Error("The profile requires a disposable loopback database.");
  }
  const { itemId, branchItemId, unitId: itemUnitId } = milk;
  await db.openingPurchase.create({data: {
    itemId, supplierId, itemUnitId, operationId: randomUUID(), unitCode:"TEST", supplierCode:"TEST",
    supplierName:"Test", quantity:2, baseQuantity:2, unitCost:4, netAmount:8,
    purchasedOn:new Date("2026-01-01"), recordedByUserId:warehouse.id,
  }});
  await db.$transaction(tx => rebuildPriceBatch(tx, [itemId], true));
  type Sample = Record<string, number>;
  const observations = new Map<string, Sample[]>();
  for (let round = 0; round <= 20; round++) {
    // Honor the normal rate limit on the warehouse session.
    if (round === 10) await new Promise(resolve => setTimeout(resolve, 61_000));
    await db.$transaction(async monitor => {
      // Pin the measuring connection and exclude it, including the counter queries themselves.
      // MySQL reports prepared statements under com/Execute. Ignore Prepare and Close.
      async function counters() {
        const [row] = await monitor.$queryRaw<{ calls: bigint; ps: bigint }[]>`
          SELECT COALESCE(SUM(e.COUNT_STAR),0) AS calls, COALESCE(SUM(e.SUM_TIMER_WAIT),0) AS ps
          FROM performance_schema.events_statements_summary_by_thread_by_event_name e
          JOIN performance_schema.threads t ON t.THREAD_ID=e.THREAD_ID
          WHERE t.PROCESSLIST_DB=DATABASE() AND t.THREAD_ID<>PS_CURRENT_THREAD_ID()
            AND (e.EVENT_NAME LIKE 'statement/sql/%' OR e.EVENT_NAME = 'statement/com/Execute')`;
        return { calls:Number(row.calls), ps:Number(row.ps) };
      }
      async function measure(label: string, actor: Actor, path: string, payload?: object, extra?: Record<string,string>) {
        const before = await counters();
        const response = await app.inject({method:payload ? "POST" : "GET", url:"/api/v1"+path, payload,
          remoteAddress:actor.ip, headers:{...actor.headers,...extra}});
        const after = await counters();
        expect(response.statusCode, label).toBe(payload ? 201 : 200);
        const timing = String(response.headers["server-timing"]);
        const values: Sample = Object.fromEntries(Array.from(timing.matchAll(/(\w+);dur=([\d.]+)/g),
          ([,key,value])=>[key,Number(value)]));
        values.orm = Number(/desc="(\d+) calls"/.exec(timing)?.[1]);
        values.sql = after.calls - before.calls;
        values.sqlMs = (after.ps - before.ps) / 1e9;
        expect(values.sql, label+" SQL count").toBeGreaterThan(0);
        expect(values.orm, label+" Prisma calls").toBeGreaterThan(0);
        expect(values.rom).toBeGreaterThanOrEqual(values.db);
        if (payload) {
          expect(values.tx_open).toBeGreaterThanOrEqual(0);
          expect(values.tx_close).toBeGreaterThanOrEqual(0);
        }
        if (!observations.has(label)) observations.set(label, []);
        observations.get(label)!.push(values);
        return response.json();
      }
      const cart = () => ({ "x-cart-generation":"2", "x-cart-actor":branch.id, "x-cart-operation":randomUUID() });
      const draft = await app.inject({method:"POST", url:"/api/v1/requisitions",remoteAddress:branch.ip,
        headers:{...branch.headers, ...cart()}, payload:{branchId,firstLine:{branchItemId,itemUnitId,requestedQuantity:"2"}}});
      expect(draft.statusCode).toBe(201);
      const {id,rowVersion} = draft.json();
      const submitted = await measure("submit", branch, "/requisitions/"+id+"/submit", {expectedRowVersion:rowVersion}, cart());
      expect(submitted.status).toBe("pending_approval");
      const inbox = await measure("inbox", manager, "/operations/inbox?history=0&page=1&q=");
      expect(inbox.orders.some((order:{id:string})=>order.id===id)).toBe(true);
      const protect = async (actor: Actor) => {
        const token = await measure("csrf", actor, "/auth/csrf");
        expect(token.csrfToken === actor.headers["x-csrf-token"]).toBe(true);
      };
      await protect(manager);
      await measure("approve", manager, "/manager/requests/"+id+"/approve",
        {expectedRowVersion:submitted.rowVersion,fulfillmentKind:"monthly"}, {prefer:"return=minimal"});
      const board = await measure("queue", warehouse, "/operations/warehouse");
      expect(board.batches).toHaveLength(1);
      const prices = await measure("prices", warehouse, "/operations/prices?ids="+id);
      expect(prices[itemId]).toContainEqual(expect.objectContaining({id:supplierId,last:"4",average:"4"}));
      let current = board.batches[0];
      for (const action of ["buy","defaults","issue"]) {
        await protect(warehouse);
        const op = { kind:"monthly",runId:current.id,revision:current.revision,action,
          requests:current.orders.map((r:{id:string;version:number})=>({id:r.id,version:r.version})),
          ...(action==="buy" ? {itemId,quantity:"1"} : {}) };
        const reply = await measure(action, warehouse, "/operations/"+(action==="issue"?"issue":"warehouse"), op);
        current=reply.batch;
      }
      expect(current.sheets[0].snapshot[0]).toMatchObject({requestId:id,quantity:"1",cost:"4"});
    }, {timeout:60_000});
  }
  for (const [name, records] of observations) {
    // Remove the full first cycle including its four token reads.
    const warm = records.slice(records.length/21);
    const summary = Object.fromEntries(Object.keys(records[0]).map(key=>{
      const sorted=warm.map(row=>row[key]).sort((a,b)=>a-b);
      const mid=sorted.length/2;
      return [key,[(sorted[mid-1]+sorted[mid])/2,sorted[Math.ceil(sorted.length*0.95)-1]].map(n=>+n.toFixed(3))];
    }));
    console.info("DB005 "+JSON.stringify({name,n:warm.length,firstMs:records[0].rom,medianAndP95:summary}));
  }
}
