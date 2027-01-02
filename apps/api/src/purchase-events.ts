import { ConflictException, ForbiddenException } from "@nestjs/common";
import type { Prisma, PurchaseTaskEvent } from "@prisma/client";
import { z } from "zod";
import type { PrismaService } from "./prisma.service.js";

const uuid = z.string().uuid().toLowerCase();
const counter = z.number().int().min(1).max(2147483646);
export const eventInput = z
  .object({
    operationId: uuid,
    assignmentId: uuid,
    assignmentVersion: counter,
    runId: uuid,
    deviceId: uuid,
    sequence: counter,
    actedAt: z
      .string()
      .datetime()
      .refine(s => Number.isFinite(Date.parse(s)) && +s.slice(0, 4) >= 1000),
    offsetMinutes: z.number().int().min(-720).max(840),
    status: z.enum(["purchased", "pending", "unavailable", "deferred"]),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine(e => (e.status === "purchased" ? !e.note : !!e.note));
export function currentEvent(events: PurchaseTaskEvent[], version: number) {
  const e = events.find(x => !x.conflict && x.assignmentVersion === version - 1);
  return e
    ? {
        status: e.status,
        note: e.note,
        actedAt: e.actedAt,
        offsetMinutes: e.offsetMinutes,
        receivedAt: e.receivedAt,
      }
    : null;
}

// Serialize transfers and device events before taking a transaction snapshot.
export async function lockRun(tx: Prisma.TransactionClient, runId: string) {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM warehouse_runs WHERE id=${runId} AND issued_at IS NOT NULL FOR UPDATE`;
  if (!rows.length) throw new ForbiddenException();
}

export async function recordTask(db: PrismaService, user: string, input: z.infer<typeof eventInput>) {
  const { operationId, runId, actedAt, note, ...body } = input;
  const result = await db.$transaction(
    async tx => {
      await lockRun(tx, runId);
      const task = await tx.purchaseAssignment.findUnique({
        where: { id: input.assignmentId },
        select: {
          version: true,
          quantity: true,
          agentId: true,
          sheet: { select: { runId: true } },
          events: { where: { conflict: false }, orderBy: { assignmentVersion: "desc" }, take: 1 },
        },
      });
      if (!task || task.agentId !== user || task.sheet.runId !== runId) throw new ForbiddenException();
      const old = await tx.purchaseTaskEvent.findUnique({ where: { id: operationId } });
      const data = { ...body, actedAt: new Date(actedAt), note: note ?? null };
      if (old) {
        if ((Object.keys(data) as (keyof typeof data)[]).some(k => old[k]?.valueOf() !== data[k]?.valueOf()))
          throw new ConflictException();
        return old;
      }
      const conflict =
        task.version !== input.assignmentVersion ||
        task.quantity.lte(0) ||
        currentEvent(task.events, task.version)?.status === "purchased";
      if (!conflict) {
        await tx.purchaseAssignment.update({
          where: { id: input.assignmentId },
          data: { version: { increment: 1 } },
        });
        await tx.warehouseRun.update({
          where: { id: runId },
          data: { assignmentRevision: { increment: 1 } },
        });
      }
      return tx.purchaseTaskEvent.create({ data: { id: operationId, ...data, conflict } });
    },
    { timeout: 20000 }
  );
  // Commit the original actor's rejected report so the warehouse can review it.
  if (result.conflict) throw new ConflictException("Assignment changed. Review with the warehouse.");
  return {
    operationId,
    assignmentId: input.assignmentId,
    version: input.assignmentVersion + 1,
    receivedAt: result.receivedAt,
  };
}

type Point = Pick<PurchaseTaskEvent, "actedAt" | "receivedAt" | "deviceId" | "sequence" | "status"> & {
  agent: string;
  agentId: string;
  supplierId: string;
  number: string;
  supplier: string;
};
export function journeys(points: Point[]) {
  const byAgent = new Map<string, Point[]>();
  for (const p of points) {
    const list = byAgent.get(p.agentId) ?? [];
    list.push(p);
    byAgent.set(p.agentId, list);
  }
  return [...byAgent.values()].map(list => {
    const devices = new Map<string, Point>();
    let suspect = false;
    for (const e of list.sort((a, b) => a.sequence - b.sequence)) {
      const prev = devices.get(e.deviceId);
      if (
        (prev && (prev.sequence === e.sequence || prev.actedAt > e.actedAt)) ||
        +e.actedAt > +e.receivedAt + 300000
      )
        suspect = true;
      devices.set(e.deviceId, e);
    }
    suspect ||= devices.size > 1;
    const visits: {
      supplierId: string;
      number: string;
      supplier: string;
      first: Date;
      last: Date;
      count: number;
      gapSeconds: number | null;
    }[] = [];
    for (const e of list
      .filter(e => e.status === "purchased")
      .sort((a, b) => +a.actedAt - +b.actedAt || a.sequence - b.sequence)) {
      const prev = visits.at(-1);
      if (prev?.supplierId === e.supplierId) {
        prev.last = e.actedAt;
        prev.count++;
        continue;
      }
      if (prev && !suspect) prev.gapSeconds = Math.floor((+e.actedAt - +prev.last) / 1000);
      visits.push({
        supplierId: e.supplierId,
        number: e.number,
        supplier: e.supplier,
        first: e.actedAt,
        last: e.actedAt,
        count: 1,
        gapSeconds: null,
      });
    }
    return { agent: list[0]!.agent, suspect, visits };
  });
}

export async function followUp(tx: Prisma.TransactionClient, runId: string) {
  const events = await tx.purchaseTaskEvent.findMany({
    where: { assignment: { sheet: { runId } } },
    select: {
      status: true,
      note: true,
      actedAt: true,
      offsetMinutes: true,
      receivedAt: true,
      conflict: true,
      deviceId: true,
      sequence: true,
      assignment: {
        select: {
          lineKey: true,
          agentId: true,
          agent: { select: { username: true } },
          sheet: { select: { number: true, supplierId: true, snapshot: true } },
        },
      },
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
  });
  const points = events.map(({ assignment, ...event }) => {
    const { sheet, agent, agentId, lineKey } = assignment;
    const row = Array.isArray(sheet.snapshot)
      ? sheet.snapshot.find(
          (v, i) => ((v as { sheetLineId?: string } | null)?.sheetLineId ?? "legacy-" + i) === lineKey.replace(/^extra:/,"")
        )
      : null;
    const frozen = row as { name?: string; supplier?: string } | null;
    return {
      ...event,
      agentId,
      agent: agent.username,
      supplierId: sheet.supplierId,
      number: sheet.number,
      name: frozen?.name ?? "—",
      supplier: frozen?.supplier ?? "—",
    };
  });
  return {
    trips: journeys(points.filter(p => !p.conflict)),
    events: points.map(({ deviceId, sequence, agentId, supplierId, ...p }) => p),
  };
}
