import { describe, expect, test } from "vitest";
import { Prisma } from "@prisma/client";
import { HistoricalSupplierActivationService, planHistoricalSupplierActivation,
  type HistoricalSupplierActivationInventory } from "../src/historical-supplier-activation.js";
import type { HistoricalRelationshipSourceLine } from "../src/historical-relationships.js";

const empty = (): HistoricalSupplierActivationInventory => ({ items: [], suppliers: [], categories: [], itemSuppliers: [] });
function source(id: string, code: string | null = "001", name = "حليب", supplier = "المورد الأول", date = "2026-01-01", number = "P001"): HistoricalRelationshipSourceLine {
  return { id, sourceCode: code, sourceName: name, sourceUnit: "علبة", quantity: "2",
    document: { id: "doc-" + id, kind: "purchase", number, documentDate: date, sourceStatus: "أمر شراء",
      supplier: { name: supplier }, branch: null, warehouse: null } };
}
const beforeSupplier = (id = "supplier-before", name = "المورد الأول") => ({ id, supplierCode: id, supplierName: name,
  taxNumber: null, status: "active", deletedAt: null });
const beforeItem = (extra: Record<string, unknown> = {}) => ({ id: "item-before", sku: "001", barcode: null, nameAr: "حليب",
  status: "inactive", deletedAt: null, defaultSupplierId: null, ...extra });

function assertKnownItemColumns(sql: string) {
  const model = Prisma.dmmf.datamodel.models.find(entry => entry.name === "Item")!;
  const columns = new Set(model.fields.filter(field => field.kind !== "object").map(field => field.dbName || field.name));
  for (const match of sql.matchAll(/\bitem_row\.([a-z_][a-z0-9_]*)/gi)) {
    if (!columns.has(match[1])) throw new Error("Unknown Item column in activation SQL: " + match[1]);
  }
}

describe("historical operational supplier plan", () => {
  test("prepares missing cards and every supplier, selecting the most recent dated purchase", () => {
    const lines = [source("a"), source("b", "001", "حليب", "المورد الثاني", "2026-02-01", "P002")];
    const plan = planHistoricalSupplierActivation(lines, empty());
    expect(plan.summary).toMatchObject({ sourceItems: 1, sourceRelationships: 2, sourceSuppliers: 2,
      itemsToCreate: 1, suppliersToCreate: 2, linksToCreate: 2, defaultsToAssign: 1 });
    expect(plan.items[0]).toMatchObject({ sourceCode: "001", sku: "001", create: true });
    expect(plan.items[0].supplierIds).toHaveLength(2);
    expect(plan.suppliers.find(supplier => supplier.id === plan.items[0].defaultSupplierId)?.supplierName).toBe("المورد الثاني");
    const reversed = planHistoricalSupplierActivation([...lines].reverse(), empty());
    expect(reversed.sourceFingerprint).toBe(plan.sourceFingerprint);
    expect(reversed.items).toEqual(plan.items);
  });

  test("uses code and name together, retaining shared and absent codes through stable internal identifiers", () => {
    const plan = planHistoricalSupplierActivation([source("a", "000003", "شوكولاتة"), source("b", "000003", "لحم"),
      source("c", null, "صنف بلا كود")], empty());
    expect(plan.items).toHaveLength(3);
    expect(new Set(plan.items.map(item => item.id)).size).toBe(3);
    expect(new Set(plan.items.map(item => item.sku)).size).toBe(3);
    expect(plan.items.every(item => item.sku.startsWith("HIST-ITEM-"))).toBe(true);
    expect(plan.items.filter(item => item.sourceCode === "000003")).toHaveLength(2);
    const inventory = empty(); inventory.items.push(beforeItem({ nameAr: "صنف مختلف", sku: "000003" }) as any);
    const conflict = planHistoricalSupplierActivation([source("a", "000003", "شوكولاتة")], inventory);
    expect(conflict.items[0].id).not.toBe("item-before");
    expect(conflict.items[0].sku).toMatch(/^HIST-ITEM-/);
  });

  test("reuses existing barcode/name matches and supplier aliases without replacing manual defaults or inactive status", () => {
    const inventory = empty();
    inventory.items.push(beforeItem({ sku: "MILK", barcode: "001", defaultSupplierId: "manual" }) as any);
    inventory.suppliers.push(beforeSupplier("existing", "شركة اسواق ع .العثيم"));
    inventory.itemSuppliers.push({ itemId: "item-before", supplierId: "existing" });
    const plan = planHistoricalSupplierActivation([source("a", "001", "** حليب **", "** شركة اسواق ع .العثيم ‒ 300057178310003 **")], inventory);
    expect(plan.items[0]).toMatchObject({ id: "item-before", create: false, sku: "MILK", defaultSupplierId: "manual" });
    expect(plan.suppliers[0]).toMatchObject({ id: "existing", create: false, taxNumber: null });
    expect(plan.summary).toMatchObject({ itemsToCreate: 0, suppliersToCreate: 0, linksToCreate: 0, defaultsToAssign: 0 });
  });

  test("does not reactivate deleted cards and does not invent conflicting unique tax numbers", () => {
    const inventory = empty(); inventory.items.push(beforeItem({ deletedAt: "2026-01-01" }) as any);
    const skipped = planHistoricalSupplierActivation([source("a")], inventory);
    expect(skipped.items).toHaveLength(0); expect(skipped.skipped[0].kind).toBe("item");
    const suppliers = planHistoricalSupplierActivation([
      source("a", "001", "حليب", "المورد الأول 300057178310003"),
      source("b", "002", "سكر", "المورد الثاني 300057178310003"),
    ], empty());
    expect(suppliers.suppliers.every(supplier => supplier.taxNumber === null)).toBe(true);
    expect(suppliers.suppliers.every(supplier => supplier.sourceTaxNumbers[0] === "300057178310003")).toBe(true);
    const unique = planHistoricalSupplierActivation([source("a", "001", "حليب", "المورد الأول 300057178310003")], empty());
    expect(unique.suppliers[0].taxNumber).toBe("300057178310003");
  });

  test("ignores quotations, cancelled documents and zero quantities, with deterministic same-day supplier selection", () => {
    const a = source("a", "001", "حليب", "المورد الأول", "2026-01-01", "P001");
    const b = source("b", "001", "حليب", "المورد الثاني", "2026-01-01", "P002");
    const quotation = source("q", "002", "سكر"); quotation.document.sourceStatus = "طلب عرض سعر";
    const cancelled = source("c", "003", "شاي"); cancelled.document.sourceStatus = "ملغي";
    const zero = source("z", "004", "ملح"); zero.quantity = "0";
    const plan = planHistoricalSupplierActivation([a, b, quotation, cancelled, zero], empty());
    expect(plan.items).toHaveLength(1); expect(plan.items[0].sourceLineIds).toEqual(["a", "b"]);
    expect(plan.suppliers.find(supplier => supplier.id === plan.items[0].defaultSupplierId)?.supplierName).toBe("المورد الثاني");
  });

  test("keeps inactive suppliers as linked records while selecting only an active default", async () => {
    const inventory = empty();
    inventory.suppliers.push(beforeSupplier("first", "المورد الأول"), { ...beforeSupplier("second", "المورد الثاني"), status: "inactive" });
    const plan = planHistoricalSupplierActivation([source("a"), source("b", "001", "حليب", "المورد الثاني", "2026-02-01")], inventory);
    expect(plan.items[0].supplierIds).toEqual(["first", "second"]);
    expect(plan.items[0].defaultSupplierId).toBe("first");
    expect(plan.items[0].defaultSupplierCandidates).toEqual(["second", "first"]);
    const f = fixture(inventory); await f.service.execute(plan);
    expect(f.state().items[0].defaultSupplierId).toBe("first");
    expect(f.state().suppliers.find(supplier => supplier.id === "second")!.status).toBe("inactive");
    expect(f.state().links).toHaveLength(2);
    const inactiveOnly = empty(); inactiveOnly.suppliers.push({ ...beforeSupplier(), status: "inactive" });
    const none = planHistoricalSupplierActivation([source("a")], inactiveOnly);
    expect(none.items[0].defaultSupplierId).toBeNull();
    expect(none.summary.defaultsToAssign).toBe(0);
  });
});

function fixture(inventory = empty()) {
  let state = { items: inventory.items.map(item => ({ ...item })), suppliers: inventory.suppliers.map(supplier => ({ ...supplier })),
    categories: inventory.categories.map(category => ({ ...category })), links: [...inventory.itemSuppliers], audits: [] as any[], priceRevision: 1 };
  let failLinks = false;
  const matches = (row: any, where: any) => Object.entries(where || {}).every(([key, value]: [string, any]) =>
    value && typeof value === "object" && "in" in value ? value.in.includes(row[key]) : row[key] === value);
  const tx = {
    catalogRevision: { update: async () => ({revision:1n}) },
    catalogChange: { create: async () => ({}) },
    itemSearchTerm: { createMany: async ({ data }: any) => ({ count: data.length }) },
    invoiceBuyerSettings: { findUniqueOrThrow: async () => ({ taxNumber: null, revision: 0 }) },
    supplierSearchTerm: { createMany: async ({ data }: any) => ({ count: data.length }) },
    category: {
      createMany: async ({ data }: any) => { let count = 0; for (const row of data) if (!state.categories.some(before => before.id === row.id || before.code === row.code)) { state.categories.push({ deletedAt: null, ...row }); count++; } return { count }; },
      findMany: async ({ where }: any) => state.categories.filter(row => matches(row, where)),
    },
    supplier: {
      createMany: async ({ data }: any) => { let count = 0; for (const row of data) if (!state.suppliers.some(before => before.id === row.id || before.supplierCode === row.supplierCode || row.taxNumber && before.taxNumber === row.taxNumber)) { state.suppliers.push({ deletedAt: null, ...row }); count++; } return { count }; },
      findMany: async ({ where }: any) => state.suppliers.filter(row => matches(row, where)),
    },
    item: {
      createMany: async ({ data }: any) => { let count = 0; for (const row of data) if (!state.items.some(before => before.id === row.id || before.sku === row.sku)) { state.items.push({ deletedAt: null, defaultSupplierId: null, ...row }); count++; } return { count }; },
      findMany: async ({ where }: any) => state.items.filter(row => matches(row, where)),
    },
    itemSupplier: { createMany: async ({ data }: any) => { if (failLinks) throw new Error("link write failed"); let count = 0; for (const row of data) if (!state.links.some(before => before.itemId === row.itemId && before.supplierId === row.supplierId)) { state.links.push(row); count++; } return { count }; } },
    auditLog: { createMany: async ({ data }: any) => { let count = 0; for (const row of data) if (!state.audits.some(before => before.id === row.id)) { state.audits.push(structuredClone(row)); count++; } return { count }; } },
    $queryRaw: async () => [],
    $executeRaw: async (parts: TemplateStringsArray, changes: any) => {
      if (parts.join("").includes("UPDATE purchase_price_state")) { state.priceRevision++; return 1; }
      assertKnownItemColumns(parts.join("?"));
      let count = 0;
      for (let index = 0; index < changes.values.length; index += 2) {
        const item = state.items.find(row => row.id === changes.values[index]);
        if (item && !item.deletedAt && !item.defaultSupplierId) { item.defaultSupplierId = changes.values[index + 1]; count++; }
      }
      return count;
    },
  };
  const prisma = { $transaction: async (work: (value: any) => Promise<any>) => {
    const before = structuredClone(state); try { return await work(tx); } catch (error) { state = before; throw error; }
  } };
  return { service: new HistoricalSupplierActivationService(prisma as any), state: () => state, failLinks: (value: boolean) => { failLinks = value; } };
}

describe("historical operational supplier apply", () => {
  test("rejects UPDATE columns absent from the generated Item schema", () => {
    expect(() => assertKnownItemColumns("UPDATE items AS item_row SET item_row.default_supplier_id = ? WHERE item_row.id = ? AND item_row.deleted_at IS NULL"))
      .not.toThrow();
    expect(() => assertKnownItemColumns("UPDATE items AS item_row SET item_row.updated_at = CURRENT_TIMESTAMP(3) WHERE item_row.id = ?"))
      .toThrow("Unknown Item column in activation SQL: updated_at");
  });

  test("creates inactive cards, adds all links and defaults, then replays without duplicate cards, links or audit events", async () => {
    const plan = planHistoricalSupplierActivation([source("a"), source("b", "001", "حليب", "المورد الثاني", "2026-02-01")], empty());
    const f = fixture(); const first = await f.service.execute(plan);
    expect(first.counts).toEqual({ categoriesCreated: 1, suppliersCreated: 2, itemsCreated: 1, linksCreated: 2, defaultsAssigned: 1, itemsSkipped: 0 });
    expect(f.state().items[0]).toMatchObject({ status: "inactive", nameEn: null, nameUr: null, barcode: null, defaultSupplierId: plan.items[0].defaultSupplierId });
    const second = await f.service.execute(plan);
    expect(second.counts).toEqual({ categoriesCreated: 0, suppliersCreated: 0, itemsCreated: 0, linksCreated: 0, defaultsAssigned: 0, itemsSkipped: 0 });
    expect(f.state().audits).toHaveLength(2);
    expect(f.state().priceRevision).toBe(3); // one per new mapping audit, none on replay
    expect(f.state().audits[1].afterData).toMatchObject({ operationId: plan.operationId, sourceFingerprint: plan.sourceFingerprint,
      items: [{ itemId: plan.items[0].id, sourceCode: "001", sourceLineIds: ["a", "b"] }] });
  });

  test("uses short resumable batches and never replaces a default selected after planning", async () => {
    const inventory = empty(); inventory.items.push(beforeItem() as any); inventory.suppliers.push(beforeSupplier());
    const plan = planHistoricalSupplierActivation([source("a"), source("b", "002", "سكر")], inventory);
    const f = fixture(inventory); f.state().items[0].defaultSupplierId = "manually-selected";
    const first = await f.service.applyNext(plan, undefined, { offset: 0, batchSize: 1 });
    expect(first).toMatchObject({ nextOffset: 1, done: false });
    const second = await f.service.applyNext(plan, undefined, { offset: 1, batchSize: 1 });
    expect(second).toMatchObject({ nextOffset: 2, done: true });
    expect(f.state().items.find(item => item.id === "item-before")).toMatchObject({ status: "inactive", defaultSupplierId: "manually-selected" });
    expect(f.state().links).toHaveLength(2);
  });

  test("rolls back a failed item batch and can resume after an uncertain or failed attempt", async () => {
    const plan = planHistoricalSupplierActivation([source("a")], empty()); const f = fixture();
    f.failLinks(true); await expect(f.service.applyNext(plan)).rejects.toThrow("link write failed");
    expect(f.state().items).toHaveLength(0); expect(f.state().links).toHaveLength(0);
    expect(f.state().suppliers).toHaveLength(1); // Bootstrap completed independently.
    f.failLinks(false); await expect(f.service.applyNext(plan)).resolves.toMatchObject({ done: true, counts: { itemsCreated: 1, linksCreated: 1, defaultsAssigned: 1 } });
  });
});
