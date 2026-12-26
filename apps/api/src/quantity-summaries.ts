import { Prisma } from "@prisma/client";
import { historicalPartyName, isMainWarehouse } from "./historical-relationships.js";

type Tx = Prisma.TransactionClient;
// Capture the live lines before later edits. The audit path below is for verification and backfill only.
export async function captureRequestQuantities(tx: Tx, kind: "requested" | "approved", id: string, at: Date, replace = false) {
  if (replace) await tx.reportQuantitySummary.deleteMany({ where: { kind, documentId: id } });
  const count = await tx.$executeRaw`
    INSERT INTO report_quantity_summaries
      (kind, document_id, position, occurred_at, number, branch_id, request_id, item_id, sku, name, unit, quantity)
    SELECT ${kind}, r.id, ROW_NUMBER() OVER (ORDER BY i.id, u.code), ${at}, r.request_number,
           r.branch_id, r.id, i.id, i.sku, i.name_ar, u.code, SUM(l.requested_quantity)
    FROM requests r JOIN request_items l ON l.request_id = r.id
    JOIN items i ON i.id = l.item_id_snapshot
    JOIN item_units iu ON iu.id = l.item_unit_id_snapshot AND iu.item_id = i.id
    JOIN units u ON u.id = iu.unit_id
    WHERE r.id = ${id} AND l.line_status = 'active'
    GROUP BY r.id, r.request_number, r.branch_id, i.id, i.sku, i.name_ar, u.code`;
  if (!count) throw new Error("No request quantities to record.");
}
export const kinds = ["requested", "approved", "issued", "received", "opening", "imported", "transfer"] as const;
export type QuantityKind = typeof kinds[number];
type Row = Omit<Prisma.ReportQuantitySummaryCreateManyInput, "position" | "quantity"> & {
  kind: QuantityKind; quantity: string | Prisma.Decimal;
};
const Decimal = Prisma.Decimal.clone({ precision: 60 });
const dateOnly = (day: Date) => new Date(day.getTime() - 3 * 3600_000); // midnight in Riyadh
const itemFields = { id: true, sku: true, nameAr: true } as const;
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const str = (v: unknown) => typeof v === "string" ? v : "";

// Legacy snapshots stored only base quantity and factor. Accept a unique reversible
// conversion on the six-place quantity grid, never a guess from today's item card.
export function submittedQuantity(line: Record<string, unknown>) {
  const valid = (v: unknown) => typeof v === "string" && /^\d{1,12}(?:\.\d{1,6})?$/.test(v) && new Decimal(v).gt(0);
  if (line.requestedQuantity !== undefined)
    return valid(line.requestedQuantity) ? str(line.requestedQuantity) : null;
  if (!valid(line.baseQuantitySnapshot) || !valid(line.conversionFactorSnapshot)) return null;
  const factor = new Decimal(str(line.conversionFactorSnapshot));
  const base = new Decimal(str(line.baseQuantitySnapshot));
  const result = base.div(factor);
  return factor.gte(1) && result.decimalPlaces() <= 6 && result.mul(factor).eq(base) ? result.toFixed() : null;
}

// Keep one total for each distinct document, request, item identity, supplier and original unit.
export function summarizeQuantities(rows: Row[]) {
  const groups = new Map<string, Prisma.ReportQuantitySummaryCreateManyInput>();
  for (const row of rows) {
    const key = JSON.stringify([row.kind, row.documentId, row.requestId, row.branchId, row.supplierId,
      row.itemId, row.sku, row.name, row.unit]);
    const prior = groups.get(key);
    if (prior) prior.quantity = new Decimal(String(prior.quantity)).plus(row.quantity).toFixed();
    else groups.set(key, { ...row, quantity: new Decimal(row.quantity).toFixed(), position: 0 });
  }
  let previous = "", position = 0;
  return [...groups.keys()].sort().map(key => {
    const row = groups.get(key)!;
    const doc = row.kind + ":" + row.documentId;
    if (doc !== previous) { previous = doc; position = 0; }
    return { ...row, position: ++position };
  });
}

async function requestRows(tx: Tx, ids: string[], kind: "requested" | "approved") {
  const rows: Row[] = [];
  const requests = await tx.requestRecord.findMany({
    where: { id: { in: ids } },
    select: { id: true, requestNumber: true, branchId: true, approvedAt: true, submittedAt: true },
  });
  const documents = new Map(requests.map(r => [r.id, r]));
  if (kind === "approved") {
    const lines = await tx.requestItem.findMany({ where: { requestId: { in: ids }, lineStatus: "active" },
      select: { requestId: true, requestedQuantity: true, itemSnapshot: { select: itemFields },
        itemUnitSnapshot: { select: { unit: { select: { code: true } } } } } });
    for (const l of lines) {
      const r = documents.get(l.requestId);
      if (!r?.approvedAt) continue;
      rows.push({ kind, requestId: r.id, documentId: r.id, branchId: r.branchId, number: r.requestNumber,
        occurredAt: r.approvedAt, itemId: l.itemSnapshot.id, sku: l.itemSnapshot.sku, name: l.itemSnapshot.nameAr,
        quantity: l.requestedQuantity, unit: l.itemUnitSnapshot.unit.code });
    }
    return rows;
  }
  // The manager may already have changed or removed lines. Never infer the submission from current lines.
  const audits = await tx.auditLog.findMany({ where: { entityType: "request", entityId: { in: ids },
    action: { in: ["first_submitted", "returned_request_resubmitted"] } },
    select: { entityId: true, occurredAt: true, afterData: true }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }] });
  const latest = new Map<string, typeof audits[number]>();
  for (const audit of audits) {
    if (!audit.entityId) continue;
    const prior = latest.get(audit.entityId);
    if (!prior || Number(record(audit.afterData).submissionVersion ?? 0) > Number(record(prior.afterData).submissionVersion ?? 0))
      latest.set(audit.entityId, audit);
  }
  const lines = [...latest.values()].flatMap(a => {
    const snapshots = record(a.afterData).snapshots;
    return Array.isArray(snapshots) ? snapshots.map(s => ({ a, line: record(record(s).snapshot) })) : [];
  });
  const units = await tx.itemUnit.findMany({ where: { id: { in: [...new Set(lines.map(l => str(l.line.itemUnitIdSnapshot)))] } },
    select: { id: true, item: { select: itemFields }, unit: { select: { code: true } } } });
  const index = new Map(units.map(u => [u.id, u]));
  const incomplete = new Set<string>();
  for (const { a, line } of lines) {
    const r = documents.get(a.entityId!), u = index.get(str(line.itemUnitIdSnapshot));
    if (!r?.submittedAt) continue;
    const quantity = submittedQuantity(line);
    if (!u || (line.itemIdSnapshot !== undefined && u.item.id !== line.itemIdSnapshot) || !quantity) {
      incomplete.add(r.id);
      continue;
    }
    rows.push({ kind, requestId: r.id, documentId: r.id, branchId: r.branchId, number: r.requestNumber,
      occurredAt: a.occurredAt, itemId: u.item.id, sku: u.item.sku, name: u.item.nameAr,
      quantity, unit: u.unit.code });
  }
  return rows.filter(row => !incomplete.has(row.documentId));
}

async function sheetRows(tx: Tx, ids: string[]) {
  const sheets = await tx.warehouseSheet.findMany({ where: { id: { in: ids } },
    select: { id: true, number: true, supplierId: true, snapshot: true, runId: true, run: { select: { issuedAt: true } } } });
  const requests = await tx.requestRecord.findMany({ where: { warehouseRunId: { in: sheets.map(s => s.runId) } },
    select: { id: true, branchId: true, requestNumber: true, warehouseRunId: true } });
  const byNumber = new Map(requests.map(r => [r.requestNumber, r]));
  const rows: Row[] = [];
  for (const s of sheets) {
    if (!s.run.issuedAt || !Array.isArray(s.snapshot)) continue;
    for (const value of s.snapshot) {
      const l = record(value), r = byNumber.get(str(l.request));
      if (!r || r.warehouseRunId !== s.runId || (l.requestId && l.requestId !== r.id)
        || (l.branchId && l.branchId !== r.branchId) || !str(l.quantity) || !str(l.unit)) continue;
      rows.push({ kind: "issued", documentId: s.id, sheetId: s.id, requestId: r.id, branchId: r.branchId,
        occurredAt: s.run.issuedAt, number: s.number, supplierId: s.supplierId, supplier: str(l.supplier),
        itemId: str(l.itemId) || null, sku: str(l.sku), name: str(l.name), quantity: str(l.quantity), unit: str(l.unit) });
    }
  }
  return rows;
}

async function purchaseRows(tx: Tx, ids: string[], kind: "opening" | "received"): Promise<Row[]> {
  const where = { id: { in: ids } };
  const select = { id: true, invoiceReference: true, purchasedOn: true, supplierId: true,
    item: { select: itemFields }, quantity: true } as const;
  if (kind === "opening") {
    const data = await tx.openingPurchase.findMany({ where, select: { ...select, unitCode: true, supplierName: true } });
    return data.map(p => ({ kind, documentId: p.id, openingId: p.id, occurredAt: dateOnly(p.purchasedOn),
      number: p.invoiceReference ?? "", supplierId: p.supplierId, supplier: p.supplierName,
      itemId: p.item.id, sku: p.item.sku, name: p.item.nameAr, quantity: p.quantity, unit: p.unitCode }));
  }
  const data = await tx.purchaseReceipt.findMany({ where, select: { ...select,
    supplier: { select: { supplierName: true } }, allocation: { select: {
      sheet: { select: { number: true, supplierName: true } },
      requestItem: { select: { request: { select: { id: true, branchId: true } },
        itemUnitSnapshot: { select: { unit: { select: { code: true } } } } } },
    } } } });
  return data.map(p => ({ kind, documentId: p.id, receiptId: p.id, occurredAt: dateOnly(p.purchasedOn),
    number: p.invoiceReference || p.allocation.sheet?.number || "", supplierId: p.supplierId,
    supplier: p.allocation.sheet?.supplierName ?? p.supplier.supplierName,
    requestId: p.allocation.requestItem.request.id, branchId: p.allocation.requestItem.request.branchId,
    itemId: p.item.id, sku: p.item.sku, name: p.item.nameAr, quantity: p.quantity,
    unit: p.allocation.requestItem.itemUnitSnapshot.unit.code }));
}

async function transferBranches(tx: Tx) {
  const logs = await tx.auditLog.findMany({ where: { entityType: "historical_branch_activation",
    action: "history.branches_activation_prepared" }, select: { afterData: true } });
  const links = new Map<string, string | null>();
  for (const log of logs) {
    const branches = record(log.afterData).branches;
    if (!Array.isArray(branches)) continue;
    for (const value of branches) {
      const b = record(value), id = str(b.branchId), key = str(b.sourceIdentity);
      if (id && key) links.set(key, links.has(key) && links.get(key) !== id ? null : id);
    }
  }
  return links;
}

async function historicalRows(tx: Tx, ids: string[], kind: "transfer" | "imported") {
  const docs = await tx.historicalDocument.findMany({ where: { id: { in: ids }, kind: kind === "transfer" ? "transfer" : "purchase" },
    select: { id: true, number: true, documentDate: true, sourceStatus: true, supplierId: true,
      supplier: { select: { name: true } }, branch: { select: { name: true } },
      lines: { select: { itemId: true, sourceCode: true, sourceName: true, sourceUnit: true, quantity: true } } } });
  const links = kind === "transfer" ? await transferBranches(tx) : new Map<string, string>();
  const rows: Row[] = [];
  for (const doc of docs) {
    if (!doc.documentDate) continue;
    const branch = historicalPartyName(doc.branch?.name ?? "", "branch");
    if (kind === "transfer" && (!branch || isMainWarehouse(branch))) continue;
    if (kind === "imported" && (!doc.supplier || !["أمر شراء", "مقفل"].includes(doc.sourceStatus?.trim().replace(/\s+/gu, " ") ?? ""))) continue;
    for (const l of doc.lines) {
      if (!l.quantity?.gt(0) || !l.sourceUnit.trim() || !l.sourceName.trim()) continue;
      rows.push({ kind, documentId: doc.id, historyId: doc.id, number: doc.number, occurredAt: dateOnly(doc.documentDate),
        branchId: links.get(branch.toLowerCase()) ?? null, sourceBranch: doc.branch?.name,
        supplierId: doc.supplierId, supplier: doc.supplier?.name, itemId: l.itemId,
        sku: l.sourceCode, name: l.sourceName, quantity: l.quantity, unit: l.sourceUnit });
    }
  }
  return rows;
}

export async function collectQuantities(tx: Tx, kind: QuantityKind, ids: string[]) {
  if (!ids.length) return [];
  const rows = kind === "requested" || kind === "approved" ? await requestRows(tx, ids, kind)
    : kind === "issued" ? await sheetRows(tx, ids)
    : kind === "opening" || kind === "received" ? await purchaseRows(tx, ids, kind)
    : await historicalRows(tx, ids, kind);
  return summarizeQuantities(rows);
}

export async function writeQuantities(tx: Tx, kind: QuantityKind, ids: string[]) {
  if (!ids.length) return;
  const rows = await collectQuantities(tx, kind, ids);
  if (kind === "issued" && new Set(rows.map(r => r.documentId)).size !== ids.length)
    throw new Error("Issued sheet is missing quantity rows.");
  for (let offset = 0; offset < rows.length; offset += 250)
    await tx.reportQuantitySummary.createMany({ data: rows.slice(offset, offset + 250) });
}

function fingerprint(rows: Prisma.ReportQuantitySummaryCreateManyInput[]) {
  return rows.map(r => JSON.stringify([r.kind, r.documentId, r.number, new Date(r.occurredAt).toISOString(),
    r.requestId, r.branchId, r.sourceBranch, r.historyId, r.sheetId, r.openingId, r.receiptId,
    r.itemId, r.sku, r.name, r.supplierId, r.supplier, r.unit, new Decimal(String(r.quantity)).toFixed()])).sort().join("\n");
}

// Backfill only missing documents. An existing discrepancy requires review, never a silent rewrite.
export async function checkQuantityBatch(tx: Tx, kind: QuantityKind, ids: string[], write: boolean) {
  if (write && ids.length && (kind === "requested" || kind === "approved"))
    await tx.$queryRaw`SELECT id FROM requests WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const expected = await collectQuantities(tx, kind, ids);
  const read = () => tx.reportQuantitySummary.findMany({ where: { kind, documentId: { in: ids } } });
  let saved = await read();
  const found = new Set(saved.map(r => r.documentId));
  const missing = expected.filter(r => !found.has(r.documentId));
  if (write && missing.length) {
    for (let offset = 0; offset < missing.length; offset += 250)
      await tx.reportQuantitySummary.createMany({ data: missing.slice(offset, offset + 250) });
    saved = await read();
  }
  const matched = fingerprint(saved) === fingerprint(expected);
  if (write && !matched) throw new Error("Quantity summary discrepancy, batch rolled back.");
  return { matched, rows: expected.length, missing: missing.length,
    withoutRows: ids.length - new Set(expected.map(r => r.documentId)).size };
}
