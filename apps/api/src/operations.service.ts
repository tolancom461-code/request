import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { Prisma, type RequestStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "./prisma.service.js";
import { BranchScopeService, type BranchScope } from "./security.js";
import { NotificationService } from "./notification.service.js";
import { DocumentNumberingService } from "./document-numbering.service.js";
import { PurchaseService } from "./purchase.service.js";
import { writeQuantities } from "./quantity-summaries.js";
import { measuredTransaction, timed } from "./operation-timing.js";
import { activeItemUnits, inboxBranches, orderFields, orderHeader, withLines, type OrderRow as Row } from "./operations-data.js";
import { posKey } from "./item-images.js";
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
const reviewedStatuses: RequestStatus[] = [
  "rejected", "returned", "sent_to_warehouse", "preparing", "ready", "dispatched", "completed",
];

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
    const units = await activeItemUnits(tx, ids);
    const byItem = new Map(ids.map(id => [id, [] as typeof units]));
    for (const unit of units) byItem.get(unit.itemId)!.push(unit);
    return Object.fromEntries(
      await Promise.all(
        [...items].map(async ([id, item]) => {
          const { imageObjectKey, defaultSupplierId, barcode: _barcode, ...labels } = item;
          const image = imageObjectKey
            ? await this.storage.signedItemImageUrl(posKey(imageObjectKey)).catch(() => null)
            : null;
          return [
            id,
            {
              ...labels,
              image,
              ...(manager ? { defaultSupplierId } : {}),
              units: byItem.get(id)!.map(u => ({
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
      status: history ? { in: reviewedStatuses } : "pending_approval",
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
    const { rows, total, pending, rejected, accepted, logos } = await timed("transaction", () => measuredTransaction(this.db, async tx => {
      const orders = await tx.requestRecord.findMany({
        where,
        select: orderFields,
        take: 15,
        skip: (page - 1) * 15,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      });
      const { headers, logos } = await inboxBranches(tx, orders);
      const rows = await withLines(tx, headers);
      const counts = await tx.requestRecord.groupBy({
        by: ["status"], where: scopeWhere(scope), _count: { _all: true, approvedAt: true },
      });
      const pending = counts.find(c => c.status === "pending_approval")?._count._all ?? 0;
      const rejected = counts.find(c => c.status === "rejected")?._count._all ?? 0;
      const accepted = counts.reduce((n, c) => n + c._count.approvedAt, 0);
      // The counters share the inbox scope, but deliberately ignore the search term.
      let total = pending;
      if (q) total = await tx.requestRecord.count({ where });
      else if (history) total = counts.reduce((n, c) => n + (reviewedStatuses.includes(c.status) ? c._count._all : 0), 0);
      return { rows, total, pending, rejected, accepted, logos };
    }, { timeout: 30000 }));
    return {
      orders: this.format(rows),
      total,
      pending,
      accepted,
      rejected,
      logos,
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
    return timed("transaction", () => measuredTransaction(this.db,
      async tx => {
        const rows = await withLines(tx, await tx.requestRecord.findMany({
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
          select: orderHeader,
          orderBy,
        }));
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
    ));
  }
  async prices(user: string, ids: string[]) {
    const scope = await this.scopes.scopeFor(user);
    return timed("transaction", () => measuredTransaction(this.db,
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
          select: { conversionFactorSnapshot: true, itemSnapshot: { select: { id: true, sku: true, barcode: true, nameAr: true } } },
        });
        const items = new Map(lines.map(l => [l.itemSnapshot.id, l.itemSnapshot]));
        return timed("pricing", () => this.purchase.operationsPrices(tx, [...items.values()], undefined,
          lines.map(l => ({ itemId: l.itemSnapshot.id, factor: l.conversionFactorSnapshot }))));
      },
      { timeout: 60000 }
    ));
  }
  async write(user: string, op: Operation) {
    const scope = await this.scopes.scopeFor(user);
    const checking = "counts" in op,
      ids = op.requests.map(r => r.id).sort();
    if (new Set(ids).size !== ids.length) throw new BadRequestException();
    const runId = checking ? op.operationId : (op.runId ?? randomUUID());
    return timed("transaction", () => this.numbers.transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM requests WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
      const current = !checking && !op.runId ? null : await tx.warehouseRun.findUnique({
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
      const rows = await withLines(tx, await tx.requestRecord.findMany({
        where: {
          ...scopeWhere(scope),
          status: { in: ["sent_to_warehouse", "preparing"] },
          warehouseRunId: op.runId,
          fulfillmentKind: op.kind,
          ...(op.runId ? { id: { in: ids } } : {}),
        },
        select: orderHeader,
        orderBy,
      }));
      const versions = new Map(op.requests.map(r => [r.id, r.version]));
      if (rows.length !== ids.length || rows.some(r => versions.get(r.id) !== r.rowVersion || !r.items.length))
        throw conflict();
      const lines = entries(rows),
        itemIds = [...new Set(lines.map(l => l.itemId))];
      const units = await activeItemUnits(tx, itemIds);
      const factors = new Map(itemIds.map(id => [id, new Map<string, string>()]));
      const baseUnits = new Map<string, (typeof units)[number]>();
      const unitsById = new Map(units.map(u => [u.id, u]));
      for (const unit of units) {
        factors.get(unit.itemId)!.set(unit.id, unit.conversionFactorToBase.toFixed());
        if (unit.isBaseUnit && unit.conversionFactorToBase.eq(1)) baseUnits.set(unit.itemId, unit);
      }
      if (baseUnits.size !== itemIds.length) throw conflict();
      const ordersById = new Map(rows.map(r => [r.id, r]));
      const state = current ? (structuredClone(current.state) as unknown as State) : newState();
      const action = checking ? "inspect" : op.action;
      const before = asJson(state);
      const groups = requirements(lines, state);
      const notices = new Map<string, string>();
      const issued: Array<{ id: string; supplierId: string; number: string; runId: string; snapshot: Prisma.InputJsonValue }> = [];
      let issuedAt: Date | null = null;
      if (checking) {
        state.stock = validateCounts(op.counts, factors);
      } else {
        for (const [itemId, a] of Object.entries(state.stock))
          if (factors.get(itemId)?.get(a.unitId) !== a.factor) throw conflict();
        const links = op.action === "buy" || op.action === "edit" || op.action === "issue" ? [] :
          await tx.itemSupplier.findMany({
            where: { itemId: { in: itemIds }, supplier: { status: "active", deletedAt: null } },
            select: { itemId: true, supplierId: true },
          });
        const suppliers = new Map(itemIds.map(id => [id, new Set<string>()]));
        for (const link of links) suppliers.get(link.itemId)!.add(link.supplierId);
        const allowed = (id: string) => suppliers.get(id)!;
        const items = new Map(rows.flatMap(r => r.items.map(l => [l.itemSnapshot.id, l.itemSnapshot] as const)));
        const item = (i: string) => items.get(i)!;
        if (op.action === "edit" || op.action === "buy") {
          const line = op.action === "edit" ? lines.find(l => l.id === op.lineId) : undefined;
          const g = groups.find(x => x.itemId === (op.action === "edit" ? line?.itemId : op.itemId));
          if (!g) throw new BadRequestException();
          if (op.action === "edit") {
            const factor = factors.get(g.itemId)?.get(op.unitId);
            if (!line || !factor || !new D(op.quantity).gt(0)) throw new BadRequestException();
            const prev = state.edits[line.id] ?? line.original;
            const unit = (id: string) => unitsById.get(id)?.unit.nameAr ?? "";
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
          const prices = await timed("pricing", () => this.purchase.operationsPrices(tx, [...items.values()], units));
          for (const g of groups) {
            if (g.buy === null) throw new BadRequestException("Missing purchase quantity.");
            const base = baseUnits.get(g.itemId)!;
            for (const part of g.parts) {
              const a = state.allocation[part.lineId];
              if (!+part.buy) continue;
              if (!a || !a.shares.reduce((n, s) => n.add(s.quantity), new D(0)).eq(part.buy))
                throw new BadRequestException("Incomplete distribution.");
              for (const s of a.shares) {
                const price = prices[g.itemId]?.find(p => p.id === s.supplierId);
                // operationsPrices returns only suppliers linked and active at issue time.
                if (!price) throw conflict();
                const request = ordersById.get(part.requestId)!;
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
          issuedAt = new Date();
          const numbers = await this.numbers.reserve(tx, "purchase", sheets.size, issuedAt);
          for (const [supplierId, snapshot] of sheets)
            issued.push({ id: randomUUID(), supplierId, snapshot: asJson(snapshot), runId, number: numbers[issued.length] });
          if (issued.length) await tx.warehouseSheet.createMany({ data: issued });
        }
      }
      if (!current) {
        await tx.warehouseRun.createMany({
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
            issuedAt: issuedAt ?? undefined,
          },
        });
        if (!saved.count) throw conflict();
      }
      if (issued.length) await writeQuantities(tx, "issued", issued.map(s => s.id));
      await this.notices.operationsChanges(tx, rows.flatMap(request => {
        const reason = notices.get(request.id);
        return reason ? [{ request, reason }] : [];
      }));
      await tx.auditLog.createMany({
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
            changes: [...notices].map(([id, msg]) => ordersById.get(id)?.requestNumber + " · " + msg),
          }),
        },
      });
      if (checking) return { runId };
      // Only publish the result after commit. New monthly batches also increment their request versions.
      return {
        runId,
        batch: {
          id: runId, revision: op.revision + 1, kind: op.kind, state, issuedAt, sheets: issued,
          orders: this.format(rows).map(o => ({ ...o, runId, version: o.version + (current ? 0 : 1) })),
          groups: requirements(lines, state),
        },
      };
    }, Prisma.TransactionIsolationLevel.ReadCommitted));
  }
}
