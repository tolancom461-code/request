import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "./prisma.service.js";
import { BranchScopeService, type BranchScope } from "./security.js";
import { NotificationService } from "./notification.service.js";
import { DocumentNumberingService } from "./document-numbering.service.js";
import { PurchaseService } from "./purchase.service.js";
import { StorageService } from "./storage.service.js";
import {
  assign,
  newState,
  requirements,
  validateCounts,
  type Operation,
  type State,
  type Entry,
} from "./operations-domain.js";

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal.clone({ precision: 60 });
const scopeWhere = (s: BranchScope): Prisma.RequestRecordWhereInput =>
  s.isSystemAdmin ? {} : { branchId: { in: s.branchIds } };
const fields = { id: true, code: true, nameAr: true, nameEn: true, nameUr: true };
const select = {
  id: true,
  requestNumber: true,
  branch: { select: fields },
  createdAt: true,
  approvedAt: true,
  rowVersion: true,
  status: true,
  fulfillmentKind: true,
  warehouseRunId: true,
  items: {
    where: { lineStatus: "active" },
    orderBy: { id: "asc" },
    select: {
      id: true,
      requestedQuantity: true,
      conversionFactorSnapshot: true,
      itemUnitIdSnapshot: true,
      itemUnitSnapshot: { select: { unit: { select: { nameAr: true, nameEn: true } } } },
      itemSnapshot: {
        select: {
          id: true,
          sku: true,
          nameAr: true,
          nameEn: true,
          nameUr: true,
          imageObjectKey: true,
          defaultSupplierId: true,
        },
      },
    },
  },
} satisfies Prisma.RequestRecordSelect;
type Row = Prisma.RequestRecordGetPayload<{ select: typeof select }>;
function entries(rows: Row[]): Entry[] {
  return rows.flatMap(r =>
    r.items.map(l => ({
      id: l.id,
      requestId: r.id,
      itemId: l.itemSnapshot.id,
      original: {
        quantity: l.requestedQuantity.toFixed(),
        factor: l.conversionFactorSnapshot.toFixed(),
        unitId: l.itemUnitIdSnapshot,
      },
    }))
  );
}
const asJson = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const conflict = () => new ConflictException("Operations changed. Refresh and review the current quantities.");
const orderBy = [{ approvedAt: "asc" }, { id: "asc" }] satisfies Prisma.RequestRecordOrderByWithRelationInput[];

@Injectable()
export class OperationsService {
  constructor(
    @Inject(PrismaService) private db: PrismaService,
    @Inject(BranchScopeService) private scopes: BranchScopeService,
    @Inject(PurchaseService) private purchase: PurchaseService,
    @Inject(DocumentNumberingService) private numbers: DocumentNumberingService,
    @Inject(NotificationService) private notices: NotificationService,
    @Inject(StorageService) private storage: StorageService
  ) {}

  private async catalogue(tx: Tx, rows: Row[], manager: boolean) {
    const items = new Map(rows.flatMap(r => r.items.map(l => [l.itemSnapshot.id, l.itemSnapshot] as const)));
    const ids = [...items.keys()];
    const units = await tx.itemUnit.findMany({
      where: { itemId: { in: ids }, status: "active", unit: { status: "active" } },
      select: {
        id: true,
        itemId: true,
        conversionFactorToBase: true,
        isBaseUnit: true,
        unit: { select: { nameAr: true, nameEn: true, code: true } },
      },
      orderBy: { isBaseUnit: "desc" },
    });
    return Object.fromEntries(
      await Promise.all(
        [...items].map(async ([id, item]) => {
          const { imageObjectKey, defaultSupplierId, ...labels } = item;
          const image = imageObjectKey
            ? await this.storage.signedItemImageUrl(imageObjectKey).catch(() => null)
            : null;
          return [
            id,
            {
              ...labels,
              image,
              ...(manager ? { defaultSupplierId } : {}),
              units: units
                .filter(u => u.itemId === id)
                .map(u => ({
                  id: u.id,
                  base: u.isBaseUnit,
                  factor: u.conversionFactorToBase.toFixed(),
                  ...u.unit,
                })),
            },
          ] as const;
        })
      )
    );
  }
  private format(rows: Row[]) {
    return rows.map(r => ({
      id: r.id,
      number: r.requestNumber,
      branch: r.branch,
      kind: r.fulfillmentKind,
      status: r.status,
      version: r.rowVersion,
      created: r.createdAt,
      approved: r.approvedAt,
      runId: r.warehouseRunId,
      lines: r.items.map(l => ({
        id: l.id,
        itemId: l.itemSnapshot.id,
        quantity: l.requestedQuantity.toFixed(),
        unitId: l.itemUnitIdSnapshot,
        unit: l.itemUnitSnapshot.unit,
        factor: l.conversionFactorSnapshot.toFixed(),
      })),
    }));
  }
  async inbox(user: string, history: boolean, page: number, q: string) {
    const scope = await this.scopes.scopeFor(user);
    const where: Prisma.RequestRecordWhereInput = {
      ...scopeWhere(scope),
      status: history
        ? { in: ["rejected", "returned", "sent_to_warehouse", "preparing", "ready", "dispatched", "completed"] }
        : "pending_approval",
      ...(q
        ? {
            OR: [
              { requestNumber: { contains: q } },
              { branch: { nameAr: { contains: q } } },
              { branch: { nameEn: { contains: q } } },
              { branch: { nameUr: { contains: q } } },
              { branch: { code: { contains: q } } },
            ],
          }
        : {}),
    };
    const [rows, total, pending, accepted, rejected] = await this.db.$transaction([
      this.db.requestRecord.findMany({
        where,
        select,
        take: 15,
        skip: (page - 1) * 15,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      }),
      this.db.requestRecord.count({ where }),
      this.db.requestRecord.count({ where: { ...scopeWhere(scope), status: "pending_approval" } }),
      this.db.requestRecord.count({ where: { ...scopeWhere(scope), approvedAt: { not: null } } }),
      this.db.requestRecord.count({ where: { ...scopeWhere(scope), status: "rejected" } }),
    ]);
    const logos = await this.db.branchPosSettings.findMany({
      where: { branchId: { in: rows.map(r => r.branch.id) } },
      select: { branchId: true, logoDataUrl: true },
    });
    return {
      orders: this.format(rows),
      total,
      pending,
      accepted,
      rejected,
      logos: Object.fromEntries(logos.map(x => [x.branchId, x.logoDataUrl])),
      items: await this.catalogue(this.db, rows, false),
    };
  }
  async adjustments(user: string, page: number) {
    const scope = await this.scopes.scopeFor(user);
    const allowed = await this.db.warehouseRun.findMany({
      where: { requests: { some: scopeWhere(scope), every: scopeWhere(scope) } },
      select: { id: true },
    });
    const where = {
      entityType: "warehouse_run",
      entityId: { in: allowed.map(x => x.id) },
      action: { in: ["warehouse.edit", "warehouse.buy"] },
    };
    const [logs, total] = await this.db.$transaction([
      this.db.auditLog.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        take: 15,
        skip: (page - 1) * 15,
        select: { afterData: true, occurredAt: true, actorUser: { select: { username: true } } },
      }),
      this.db.auditLog.count({ where }),
    ]);
    return {
      total,
      rows: logs.map(l => ({
        at: l.occurredAt,
        actor: l.actorUser?.username,
        changes: (l.afterData as { changes?: string[] })?.changes ?? [],
      })),
    };
  }
  async list(user: string, worker: boolean, view: "open" | "issued" | "all" = "open") {
    const scope = await this.scopes.scopeFor(user);
    return this.db.$transaction(
      async tx => {
        const rows = await tx.requestRecord.findMany({
          where: {
            ...scopeWhere(scope),
            status: { in: ["sent_to_warehouse", "preparing"] },
            ...(worker || view === "all"
              ? {}
              : view === "issued"
                ? { warehouseRun: { issuedAt: { not: null } } }
                : { OR: [{ warehouseRunId: null }, { warehouseRun: { issuedAt: null } }] }),
            ...(worker
              ? { fulfillmentKind: "daily", warehouseRunId: null }
              : { fulfillmentKind: { in: ["daily", "monthly"] } }),
          },
          select,
          orderBy,
        });
        const runs = worker
          ? []
          : await tx.warehouseRun.findMany({
              where: {
                id: { in: rows.flatMap(r => (r.warehouseRunId ? [r.warehouseRunId] : [])) },
                requests: { every: scopeWhere(scope) },
              },
              include: { sheets: true },
              orderBy: { createdAt: "desc" },
            });
        const visible = rows.filter(r => !r.warehouseRunId || runs.some(x => x.id === r.warehouseRunId));
        const items = await this.catalogue(tx, visible, !worker);
        const batches = [
          ...runs.map(r => ({
            id: r.id as string | null,
            kind: r.kind,
            revision: r.revision,
            state: r.state as unknown as State,
            sheets: r.sheets,
            issuedAt: r.issuedAt,
          })),
          ...["daily", "monthly"].map(kind => ({
            id: null,
            kind,
            revision: 0,
            state: newState(),
            sheets: [],
            issuedAt: null,
          })),
        ]
          .map(run => {
            const orders = visible.filter(r => r.warehouseRunId === run.id && r.fulfillmentKind === run.kind);
            const groups = requirements(entries(orders), run.state);
            return { ...run, orders: this.format(orders), groups };
          })
          .filter(run => run.orders.length);
        return { batches, items };
      },
      { timeout: 30000 }
    );
  }
  async prices(user: string, ids: string[]) {
    const scope = await this.scopes.scopeFor(user);
    return this.db.$transaction(
      async tx => {
        const lines = await tx.requestItem.findMany({
          where: {
            request: {
              ...scopeWhere(scope),
              id: { in: ids },
              fulfillmentKind: { in: ["daily", "monthly"] },
              status: { in: ["sent_to_warehouse", "preparing"] },
            },
            lineStatus: "active",
          },
          select: { id: true, itemIdSnapshot: true },
        });
        return this.purchase.operationsPrices(tx, [...new Map(lines.map(l => [l.itemIdSnapshot, l.id])).values()]);
      },
      { timeout: 60000 }
    );
  }
  async write(user: string, op: Operation) {
    const scope = await this.scopes.scopeFor(user);
    const checking = "counts" in op,
      ids = op.requests.map(r => r.id).sort();
    if (new Set(ids).size !== ids.length) throw new BadRequestException();
    const runId = checking ? op.operationId : (op.runId ?? randomUUID());
    return this.numbers.transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM requests WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
      const current = await tx.warehouseRun.findUnique({
        where: { id: runId },
        include: { requests: { select: { id: true, branchId: true } } },
      });
      if (current) {
        if (current.requests.some(r => !scope.isSystemAdmin && !scope.branchIds.includes(r.branchId)))
          throw new ForbiddenException();
        if (
          current.requests.length !== ids.length ||
          current.requests.some(r => !ids.includes(r.id)) ||
          current.kind !== op.kind
        )
          throw conflict();
        if (checking && current.createdByUserId === user) return { runId };
        if (current.issuedAt || current.revision !== op.revision || runId !== op.runId) throw conflict();
      } else if (op.runId || op.revision || (!checking && op.kind === "daily")) throw conflict();
      const rows = await tx.requestRecord.findMany({
        where: {
          ...scopeWhere(scope),
          status: { in: ["sent_to_warehouse", "preparing"] },
          warehouseRunId: op.runId,
          fulfillmentKind: op.kind,
          ...(op.runId ? { id: { in: ids } } : {}),
        },
        select,
        orderBy,
      });
      const versions = new Map(op.requests.map(r => [r.id, r.version]));
      if (rows.length !== ids.length || rows.some(r => versions.get(r.id) !== r.rowVersion || !r.items.length))
        throw conflict();
      const lines = entries(rows),
        itemIds = [...new Set(lines.map(l => l.itemId))];
      const units = await tx.itemUnit.findMany({
        where: { itemId: { in: itemIds }, status: "active", unit: { status: "active" } },
        include: { unit: true },
      });
      const factors = new Map(
        itemIds.map(i => [
          i,
          new Map(units.filter(u => u.itemId === i).map(u => [u.id, u.conversionFactorToBase.toFixed()])),
        ])
      );
      for (const i of itemIds)
        if (!units.some(u => u.itemId === i && u.isBaseUnit && u.conversionFactorToBase.eq(1))) throw conflict();
      const state = current ? (structuredClone(current.state) as unknown as State) : newState();
      const action = checking ? "inspect" : op.action;
      const before = asJson(state);
      const groups = requirements(lines, state);
      const notices = new Map<string, string>();
      if (checking) {
        state.stock = validateCounts(op.counts, factors);
      } else {
        for (const [itemId, a] of Object.entries(state.stock))
          if (factors.get(itemId)?.get(a.unitId) !== a.factor) throw conflict();
        const links = await tx.itemSupplier.findMany({
          where: { itemId: { in: itemIds }, supplier: { status: "active", deletedAt: null } },
          include: { supplier: { select: { supplierName: true } } },
        });
        const allowed = (i: string) => new Set(links.filter(l => l.itemId === i).map(l => l.supplierId));
        const item = (i: string) => rows.flatMap(r => r.items).find(l => l.itemSnapshot.id === i)!.itemSnapshot;
        if (op.action === "edit" || op.action === "buy") {
          const line = op.action === "edit" ? lines.find(l => l.id === op.lineId) : undefined;
          const g = groups.find(x => x.itemId === (op.action === "edit" ? line?.itemId : op.itemId));
          if (!g) throw new BadRequestException();
          if (op.action === "edit") {
            const factor = factors.get(g.itemId)?.get(op.unitId);
            if (!line || !factor || !new D(op.quantity).gt(0)) throw new BadRequestException();
            const prev = state.edits[line.id] ?? line.original;
            const unit = (id: string) => units.find(u => u.id === id)?.unit.nameAr ?? "";
            notices.set(
              line.requestId,
              `${item(g.itemId).nameAr} · ${prev.quantity} ${unit(prev.unitId)} ← ${op.quantity} ${unit(op.unitId)}`
            );
            state.edits[line.id] = { unitId: op.unitId, quantity: op.quantity, factor };
            delete state.purchase[g.itemId];
          } else {
            if (op.quantity === null) delete state.purchase[g.itemId];
            else state.purchase[g.itemId] = op.quantity;
            for (const p of g.parts)
              notices.set(
                p.requestId,
                `${item(g.itemId).nameAr} · كمية الشراء المجمعة ${g.buy ?? "—"} ← ${op.quantity ?? g.suggested ?? "—"}`
              );
          }
          for (const p of g.parts) delete state.allocation[p.lineId];
        } else if (op.action === "assign") {
          const g = groups.find(x => x.itemId === op.itemId);
          if (!g) throw new BadRequestException();
          assign(state, g, op.requestId, { basis: op.basis, shares: op.shares }, allowed(g.itemId));
        } else if (op.action === "defaults") {
          for (const g of groups) {
            const s = item(g.itemId).defaultSupplierId;
            if (!s || !allowed(g.itemId).has(s)) continue;
            for (const p of g.parts)
              if (+p.buy && !state.allocation[p.lineId])
                state.allocation[p.lineId] = { basis: "last", shares: [{ supplierId: s, quantity: p.buy }] };
          }
        } else {
          if (!current) throw conflict();
          const sheets = new Map<string, Array<Record<string, string | null>>>();
          const prices = await this.purchase.operationsPrices(
            tx,
            groups.map(g => g.parts[0].lineId)
          );
          for (const g of groups) {
            if (g.buy === null) throw new BadRequestException("Missing purchase quantity.");
            const base = units.find(u => u.itemId === g.itemId && u.isBaseUnit)!;
            for (const part of g.parts) {
              const a = state.allocation[part.lineId];
              if (!+part.buy) continue;
              if (!a || !a.shares.reduce((n, s) => n.add(s.quantity), new D(0)).eq(part.buy))
                throw new BadRequestException("Incomplete distribution.");
              for (const s of a.shares) {
                const price = prices[g.itemId]?.find(p => p.id === s.supplierId);
                if (!price || !allowed(g.itemId).has(s.supplierId)) throw conflict();
                const request = rows.find(r => r.id === part.requestId)!;
                const list = sheets.get(s.supplierId) ?? [];
                list.push({
                  // One issued row per supplier share. Historical snapshots stay untouched.
                  sheetLineId: randomUUID(),
                  requestId: request.id,
                  requestItemId: part.lineId,
                  branchId: request.branch.id,
                  supplierId: s.supplierId,
                  itemUnitId: base.id,
                  unitId: base.unitId,
                  factor: base.conversionFactorToBase.toFixed(),
                  basis: a.basis,
                  request: request.requestNumber,
                  branch: request.branch.nameAr,
                  sku: item(g.itemId).sku,
                  itemId: g.itemId,
                  name: item(g.itemId).nameAr,
                  unit: base.unit.nameAr,
                  quantity: s.quantity,
                  supplier: price.name,
                  cost: price[a.basis] ?? price.reference,
                });
                sheets.set(s.supplierId, list);
              }
            }
          }
          const at = new Date();
          for (const [supplierId, snapshot] of sheets)
            await tx.warehouseSheet.create({
              data: {
                supplierId,
                snapshot: asJson(snapshot),
                runId,
                number: await this.numbers.next(tx, "purchase", at),
              },
            });
        }
      }
      if (!current) {
        await tx.warehouseRun.create({
          data: { id: runId, kind: op.kind, state: asJson(state), createdByUserId: user },
        });
        const bound = await tx.requestRecord.updateMany({
          where: { id: { in: ids }, warehouseRunId: null },
          data: { warehouseRunId: runId, rowVersion: { increment: 1 } },
        });
        if (bound.count !== ids.length) throw conflict();
      } else {
        const saved = await tx.warehouseRun.updateMany({
          where: { id: runId, revision: op.revision, issuedAt: null },
          data: {
            state: asJson(state),
            revision: { increment: 1 },
            issuedAt: action === "issue" ? new Date() : undefined,
          },
        });
        if (!saved.count) throw conflict();
      }
      for (const [requestId, message] of notices) await this.notices.operationsChange(tx, requestId, message);
      await tx.auditLog.create({
        data: {
          actorType: "user",
          actorUserId: user,
          entityId: runId,
          entityType: "warehouse_run",
          action: "warehouse." + action,
          beforeData: before,
          afterData: asJson({
            op,
            state,
            changes: [...notices].map(([id, msg]) => rows.find(r => r.id === id)?.requestNumber + " · " + msg),
          }),
        },
      });
      return { runId };
    }, Prisma.TransactionIsolationLevel.ReadCommitted);
  }
}
