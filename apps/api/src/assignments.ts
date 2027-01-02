import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { FastifyRequest } from "fastify";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { currentEvent, eventInput, followUp, lockRun, recordTask } from "./purchase-events.js";
import { extraPrefix } from "./invoice-evidence.js";
import { PrismaService } from "./prisma.service.js";
import { BranchScopeService, Permissions } from "./security.js";
import type { SessionRecord } from "./session.service.js";

type Request = FastifyRequest & { restaurantSession: SessionRecord };
type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal.clone({ precision: 50 });
const id = z.string().uuid().toLowerCase();
const qty = z
  .string()
  .regex(/^\d{1,18}(?:\.\d{1,6})?$/)
  .refine(v => Number(v) > 0);
const part = z.object({ sheetId: id, lineKey: z.string().min(1).max(64), quantity: qty }).strict();
export const assignmentInput = z
  .object({
    operationId: id,
    runId: id,
    revision: z.number().int().min(0).max(2147483646),
    agentId: id,
    fromAgentId: id.optional(),
    reason: z.string().trim().max(500).optional(),
    parts: z.array(part).min(1).max(5000),
  })
  .strict()
  .refine(v => !v.fromAgentId || (v.fromAgentId !== v.agentId && !!v.reason))
  .refine(v => new Set(v.parts.map(p => p.sheetId + ":" + p.lineKey)).size === v.parts.length);
const label = z.string().min(1);
const frozen = z.object({
  request: label,
  branch: label,
  sku: label,
  name: label,
  unit: label,
  supplier: label,
  quantity: qty,
  sheetLineId: id.optional(),
  requestItemId: id.optional(),
  requestId: id.optional(),
  branchId: id.optional(),
  itemId: id.optional(),
  supplierId: id.optional(),
  itemUnitId: id.optional(),
  unitId: id.optional(),
  factor: label.optional(),
});
const agentSelect = { id: true, username: true } as const;
export const activeAgent = {
  status: "active",
  deletedAt: null,
  roles: {
    every: { role: { code: "purchase_agent" } },
    some: {
      role: { code: "purchase_agent", permissions: { some: { permission: { code: "purchase.tasks" } } } },
    },
  },
} satisfies Prisma.UserWhereInput;
const entityType = "purchase_assignment";
const conflict = () => new ConflictException("Review the current assignment balances.");
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

@Injectable()
export class AssignmentService {
  constructor(
    @Inject(PrismaService) private db: PrismaService,
    @Inject(BranchScopeService) private scopes: BranchScopeService
  ) {}
  private async load(tx: Tx, user: string, runId: string) {
    const scope = await this.scopes.scopeFor(user);
    const run = await tx.warehouseRun.findUnique({
      where: { id: runId },
      select: {
        assignmentRevision: true,
        issuedAt: true,
        requests: {
          select: {
            id: true,
            branchId: true,
            requestNumber: true,
            items: {
              where: { lineStatus: "active" },
              select: {
                id: true,
                itemIdSnapshot: true,
                itemSnapshot: {
                  select: {
                    sku: true,
                    itemUnits: {
                      where: { isBaseUnit: true, status: "active" },
                      select: { activeBaseItemId: true, unit: { select: { nameAr: true } } },
                    },
                  },
                },
              },
            },
          },
        },
        sheets: {
          orderBy: { number: "asc" },
          select: {
            id: true,
            supplierId: true,
            number: true,
            snapshot: true,
            invoiceShares: { where: { cost:{reversedVersion:null} },select:{lineKey:true} },
            purchaseAssignments: {
              where: { quantity: { gt: 0 } },
              select: {
                id: true,
                lineKey: true,
                quantity: true,
                requestItemId: true,
                version: true,
                events: { where: { conflict: false }, orderBy: { assignmentVersion: "desc" }, take: 1 },
                agent: { select: agentSelect },
              },
            },
          },
        },
      },
    });
    if (
      !run?.issuedAt ||
      !run.requests.length ||
      run.requests.some(r => !scope.isSystemAdmin && !scope.branchIds.includes(r.branchId))
    )
      throw new ForbiddenException();
    const requests = new Map(run.requests.map(r => [r.requestNumber, r]));
    const sheets = run.sheets.map(s => {
      if (!Array.isArray(s.snapshot)) throw conflict();
      const seen = new Set<string>();
      const lines = s.snapshot.map((raw, index) => {
        const parsed = frozen.safeParse(raw);
        if (!parsed.success) return null;
        const f = parsed.data;
        const request = requests.get(f.request);
        if (
          !request ||
          (f.requestId && f.requestId !== request.id) ||
          (f.branchId && f.branchId !== request.branchId) ||
          (f.supplierId && f.supplierId !== s.supplierId) ||
          (f.sheetLineId &&
            !(
              f.requestItemId &&
              f.requestId &&
              f.branchId &&
              f.supplierId &&
              f.itemUnitId &&
              f.unitId &&
              f.itemId &&
              f.factor === "1"
            ))
        )
          return null;
        const matches = request.items.filter(
          i =>
            (!f.requestItemId || i.id === f.requestItemId) &&
            (f.itemId ? i.itemIdSnapshot === f.itemId : i.itemSnapshot.sku === f.sku)
        );
        const item = matches[0];
        if (!item || matches.length !== 1) return null;
        if (
          !f.sheetLineId &&
          !item.itemSnapshot.itemUnits.some(
            u => u.activeBaseItemId === item.itemIdSnapshot && u.unit.nameAr === f.unit
          )
        )
          return null;
        const lineKey = f.sheetLineId ?? "legacy-" + index;
        if (seen.has(lineKey)) throw conflict();
        seen.add(lineKey);
        const shares = s.purchaseAssignments.filter(a => a.lineKey === lineKey);
        if (shares.some(a => a.requestItemId !== item.id)) throw conflict();
        const free = shares.reduce((left, a) => left.minus(a.quantity), new D(f.quantity));
        if (free.lt(0)) throw conflict();
        return {
          lineKey,
          requestItemId: item.id,
          request: f.request,
          branch: f.branch,
          name: f.name,
          sku: f.sku,
          unit: f.unit,
          supplier: f.supplier,
          quantity: f.quantity,
          free: s.invoiceShares.some(p=>p.lineKey===lineKey)||s.purchaseAssignments.some(a=>a.lineKey===extraPrefix+lineKey) ? "0" : free.toFixed(),
          shares: shares.map(a => ({
            agent: a.agent,
            quantity: a.quantity.toFixed(),
            version: a.version,
            event: currentEvent(a.events, a.version),
          })),
        };
      });
      if (s.purchaseAssignments.some(a => !seen.has(a.lineKey.replace(/^extra:/,"")))) throw conflict();
      return {
        id: s.id,
        number: s.number,
        blocked: lines.filter(l => !l).length,
        lines: lines.filter(l => l !== null),
      };
    });
    return { revision: run.assignmentRevision, sheets };
  }
  board(user: string, runId: string) {
    return this.db.$transaction(
      async tx => {
        const board = await this.load(tx, user, runId);
        const agents = await tx.user.findMany({
          where: activeAgent,
          select: agentSelect,
          orderBy: { username: "asc" },
        });
        const history = await tx.auditLog.findMany({
          where: { entityType, entityId: runId },
          orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
          select: { actorUser: { select: { username: true } }, occurredAt: true, afterData: true },
        });
        return { ...board, agents, history, ...(await followUp(tx, runId)) };
      },
      { timeout: 20000 }
    );
  }
  async write(user: string, a: z.infer<typeof assignmentInput>) {
    const fingerprint = createHash("sha256").update(JSON.stringify(a)).digest("hex");
    return this.db.$transaction(
      async tx => {
        await lockRun(tx, a.runId);
        const board = await this.load(tx, user, a.runId);
        const old = await tx.auditLog.findUnique({ where: { id: a.operationId } });
        if (old) {
          if (
            old.entityType !== entityType ||
            old.entityId !== a.runId ||
            old.actorUserId !== user ||
            (old.afterData as { fingerprint?: string } | null)?.fingerprint !== fingerprint
          )
            throw conflict();
          return { revision: board.revision, replay: true };
        }
        if (board.revision !== a.revision) throw conflict();
        const agent = await tx.user.findFirst({
          where: { ...activeAgent, id: a.agentId },
          select: agentSelect,
        });
        if (!agent) throw new BadRequestException("Select an active purchasing agent.");
        const lines = new Map(
          board.sheets.flatMap(s =>
            s.lines.map(l => [s.id + ":" + l.lineKey, { ...l, number: s.number }] as const)
          )
        );
        const changes = a.parts.map(p => {
          const line = lines.get(p.sheetId + ":" + p.lineKey);
          if (!line) throw conflict();
          const source = line.shares.find(s => s.agent.id === a.fromAgentId);
          if (
            line.shares.some(
              s =>
                (s.agent.id === a.fromAgentId || s.agent.id === a.agentId) && s.event?.status === "purchased"
            )
          )
            throw conflict();
          const available = new D(a.fromAgentId ? (source?.quantity ?? 0) : line.free);
          if (available.lt(p.quantity)) throw conflict();
          const before = new D(line.shares.find(s => s.agent.id === a.agentId)?.quantity ?? 0);
          return {
            ...p,
            number: line.number,
            name: line.name,
            unit: line.unit,
            request: line.request,
            requestItemId: line.requestItemId,
            source: source?.agent,
            available: available.toFixed(),
            left: available.minus(p.quantity).toFixed(),
            before: before.toFixed(),
            after: before.plus(p.quantity).toFixed(),
          };
        });
        // One compare-and-swap covers every supplier sheet in the issued run.
        const cas = await tx.warehouseRun.updateMany({
          where: { id: a.runId, assignmentRevision: a.revision, issuedAt: { not: null } },
          data: { assignmentRevision: { increment: 1 } },
        });
        if (cas.count !== 1) throw conflict();
        const rows = changes.flatMap(c => {
          const row = (agentId: string, value: string) =>
            Prisma.sql`(${randomUUID()},${c.sheetId},${c.lineKey},${c.requestItemId},${agentId},${value},1,UTC_TIMESTAMP(3))`;
          return [row(agent.id, c.after), ...(a.fromAgentId ? [row(a.fromAgentId, c.left)] : [])];
        });
        for (let i = 0; i < rows.length; i += 400)
          await tx.$executeRaw`INSERT INTO purchase_assignments
        (id,sheet_id,line_key,request_item_id,agent_id,quantity,version,updated_at) VALUES ${Prisma.join(rows.slice(i, i + 400))}
        ON DUPLICATE KEY UPDATE quantity=VALUES(quantity),version=version+1,updated_at=VALUES(updated_at)`;
        const revision = a.revision + 1;
        await tx.auditLog.create({
          data: {
            id: a.operationId,
            actorType: "user",
            actorUserId: user,
            entityType,
            entityId: a.runId,
            action: a.fromAgentId ? "transfer" : "assign",
            beforeData: { revision: a.revision },
            afterData: json({ revision, fingerprint, agent, reason: a.reason, changes }),
          },
        });
        return { revision, replay: false };
      },
      { timeout: 20000 }
    );
  }
  mark(user: string, input: z.infer<typeof eventInput>) {
    return recordTask(this.db, user, input);
  }
  async mine(user: string) {
    const rows = await this.db.purchaseAssignment.findMany({
      where: { agentId: user, quantity: { gt: 0 }, sheet: { run: { issuedAt: { not: null } } } },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      select: {
        id: true,
        version: true,
        quantity: true,
        lineKey: true,
        requestItem: {select:{itemIdSnapshot:true}},
        events: { where: { conflict: false }, orderBy: { assignmentVersion: "desc" }, take: 1 },
        sheet: { select: { runId: true, supplierId: true, number: true, snapshot: true } },
      },
    });
    return rows.map(r => {
      const snapshot = r.sheet.snapshot;
      if (!Array.isArray(snapshot)) throw conflict();
      const item = snapshot.find(
        (v, i) => ((v as { sheetLineId?: string } | null)?.sheetLineId ?? "legacy-" + i) === r.lineKey.replace(/^extra:/,"")
      );
      const f = frozen.safeParse(item);
      if (!f.success) throw conflict();
      return {
        id: r.id,
        itemId: r.requestItem.itemIdSnapshot,
        version: r.version,
        runId: r.sheet.runId,
        supplierId: r.sheet.supplierId,
        event: currentEvent(r.events, r.version),
        number: r.sheet.number,
        ...(r.lineKey.startsWith(extraPrefix)?{supplementary:true}:{}),
        supplier: f.data.supplier,
        name: f.data.name,
        sku: f.data.sku,
        unit: f.data.unit,
        quantity: r.quantity.toFixed(),
      };
    });
  }
}
@Controller("operations")
export class AssignmentController {
  constructor(@Inject(AssignmentService) private service: AssignmentService) {}
  @Get("assignments")
  @Permissions("warehouse.process", "purchase.prepare", "purchase.assign")
  board(@Req() r: Request, @Query("runId") runId: unknown) {
    return this.service.board(r.restaurantSession.userId, id.parse(runId));
  }
  @Post("assignments")
  @Permissions("warehouse.process", "purchase.prepare", "purchase.assign")
  save(@Req() r: Request, @Body() body: unknown) {
    return this.service.write(r.restaurantSession.userId, assignmentInput.parse(body));
  }
  @Get("my-assignments")
  @Permissions("purchase.tasks")
  mine(@Req() r: Request) {
    return this.service.mine(r.restaurantSession.userId);
  }
  @Post("task-events")
  @Permissions("purchase.tasks", "purchase.confirm")
  mark(@Req() r: Request, @Body() body: unknown) {
    return this.service.mark(r.restaurantSession.userId, eventInput.parse(body));
  }
  @Get("invoice-workspace")
  @Permissions("invoice.workspace")
  invoices() {
    return { entryEnabled: true };
  }
}
