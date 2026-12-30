import { describe, expect, test } from "vitest";
import { HistoricalBranchActivationService, planHistoricalBranchActivation,
  type HistoricalBranchActivationInventory } from "../src/historical-branch-activation.js";
import type { HistoricalRelationshipSourceLine } from "../src/historical-relationships.js";

const empty = (): HistoricalBranchActivationInventory => ({ items: [], branches: [], branchItems: [], categories: [], auditMappings: [] });
function source(id: string, code: string | null = "001", name = "حليب", branch = "المطعم الأول"): HistoricalRelationshipSourceLine {
  return { id, sourceCode: code, sourceName: name, sourceUnit: "علبة", quantity: "2", document: { id: "doc-" + id,
    kind: "transfer", number: "T" + id, documentDate: "2026-11-01", sourceStatus: "منجز", supplier: null,
    branch: { name: branch }, warehouse: { name: "المخزن الرئيسي" } } };
}
const existingItem = (extra: Record<string, unknown> = {}) => ({ id: "item-before", sku: "001", barcode: null, nameAr: "حليب",
  status: "inactive", deletedAt: null, defaultSupplierId: "supplier-before", ...extra });
const existingBranch = (extra: Record<string, unknown> = {}) => ({ id: "branch-before", code: "BR01", nameAr: "المطعم الأول",
  nameEn: "First restaurant", status: "active", ...extra });

describe("historical restaurant assignment plan", () => {
  test("assigns one item to multiple restaurants without making duplicate item cards", () => {
    const lines = [source("a"), source("b", "001", "حليب", "المطعم الثاني")];
    const plan = planHistoricalBranchActivation(lines, empty());
    expect(plan.summary).toMatchObject({ sourceItems: 1, sourceBranches: 2, sourceRelationships: 2,
      branchesToCreate: 2, itemsToCreate: 1, linksToCreate: 2, skippedItems: 0 });
    expect(plan.items).toHaveLength(1); expect(plan.links).toHaveLength(2);
    expect(new Set(plan.links.map(row => row.itemId)).size).toBe(1);
    expect(new Set(plan.links.map(row => row.branchId)).size).toBe(2);
    const reversed = planHistoricalBranchActivation([...lines].reverse(), empty());
    expect(reversed.sourceFingerprint).toBe(plan.sourceFingerprint);
    expect(reversed.items).toEqual(plan.items); expect(reversed.links).toEqual(plan.links);
  });

  test("separates reused source codes across purchase and transfer products, retaining leading zeros", () => {
    const purchase = source("purchase", "000003", "شوكولاتة"); purchase.document.kind = "purchase";
    const plan = planHistoricalBranchActivation([purchase, source("transfer", "000003", "لحم"), source("none", null, "بدون كود"), source("numeric", "3", "لحم")], empty());
    expect(plan.items).toHaveLength(3);
    expect(plan.items.find(item => item.sourceCode === "000003")?.sku).toMatch(/^HIST-ITEM-/);
    expect(plan.items.find(item => item.sourceCode === "3")?.sku).toBe("3");
    expect(plan.items.find(item => item.sourceCode === null)?.sku).toMatch(/^HIST-ITEM-/);
    expect(new Set(plan.items.map(item => item.id)).size).toBe(3);
  });

  test("reuses original audited identity after operational SKU and name changes", () => {
    const inventory = empty(); inventory.items.push(existingItem({ sku: "NEW-SKU", nameAr: "اسم جديد" }) as any);
    inventory.auditMappings = [{ items: [{ itemId: "item-before", sourceIdentity: JSON.stringify(["001", "حليب"]) }] }];
    const plan = planHistoricalBranchActivation([source("a")], inventory);
    expect(plan.items[0]).toMatchObject({ id: "item-before", create: false, sku: "NEW-SKU", nameAr: "اسم جديد", sourceName: "حليب" });
    expect(plan.summary.itemsToCreate).toBe(0);
  });

  test("reuses barcode/name matches and restaurant aliases without changing existing statuses or defaults", () => {
    const inventory = empty(); inventory.items.push(existingItem({ sku: "MILK", barcode: "001" }) as any);
    inventory.branches.push(existingBranch({ status: "inactive" }));
    inventory.branchItems.push({ id: "old-link", branchId: "branch-before", itemId: "item-before", status: "inactive", deletedAt: "2026-01-01" });
    const plan = planHistoricalBranchActivation([source("a", "001", "** حليب **", "** المطعم الأول **")], inventory);
    expect(plan.summary).toMatchObject({ itemsToCreate: 0, branchesToCreate: 0, linksToCreate: 0, existingLinks: 1, existingInactiveLinks: 1, inactiveBranches: 1 });
    expect(plan.links[0].id).toBe("old-link"); expect(plan.branches[0].status).toBe("inactive");
  });

  test("excludes zero/negative transfers and the main warehouse but retains legitimate inferred self-named destinations", () => {
    const zero = source("zero"); zero.quantity = "0";
    const negative = source("negative"); negative.quantity = "-1";
    const missing = source("missing"); missing.quantity = null;
    const main = source("main", "002", "سكر", "المخزن الرئيسي");
    const cool = source("cool", "003", "شاي", "COOL BAR"); cool.document.warehouse = { name: "COOL BAR" };
    const plan = planHistoricalBranchActivation([zero, negative, missing, main, cool], empty());
    expect(plan.summary.sourceRelationships).toBe(1); expect(plan.branches[0].nameAr).toBe("COOL BAR");
    expect(plan.items[0].sourceCode).toBe("003");
  });

  test("reports deleted items without recreating them and rejects ambiguous live item or restaurant matches", () => {
    const inventory = empty(); inventory.items.push(existingItem({ deletedAt: "2026-01-01" }) as any);
    const plan = planHistoricalBranchActivation([source("a")], inventory);
    expect(plan.items).toHaveLength(0); expect(plan.links).toHaveLength(0);
    expect(plan.summary).toMatchObject({ skippedItems: 1, skippedRelationships: 1 });
    const ambiguous = empty(); ambiguous.items.push(existingItem() as any, existingItem({ id: "other" }) as any);
    expect(() => planHistoricalBranchActivation([source("a")], ambiguous)).toThrow("More than one operational item");
    const branches = empty(); branches.branches.push(existingBranch(), existingBranch({ id: "other" }));
    expect(() => planHistoricalBranchActivation([source("a")], branches)).toThrow("More than one restaurant");
  });

  test("limits links to the inclusive cutoff, keeps a pair with recent evidence, and excludes old-only or undated evidence", () => {
    const old = source("old"); old.document.documentDate = "2026-09-30";
    const recent = source("recent"); recent.document.documentDate = "2026-10-02";
    const oldOnly = source("old-only", "002", "سكر"); oldOnly.document.documentDate = "2026-09-30";
    const boundary = source("boundary", "003", "شاي"); boundary.document.documentDate = "2026-10-01";
    const undated = source("undated", "004", "ملح"); undated.document.documentDate = null;
    const lines = [old, recent, oldOnly, boundary, undated];
    const inclusive = planHistoricalBranchActivation(lines, empty(), { from: "2026-10-01" });
    expect(inclusive.filters).toEqual({ from: "2026-10-01" });
    expect(inclusive.summary).toMatchObject({ sourceItems: 2, sourceRelationships: 2, sourceBranches: 1 });
    expect(inclusive.items.map(item => item.sourceCode).sort()).toEqual(["001", "003"]);
    expect(inclusive.items.find(item => item.sourceCode === "001")?.sourceLineIds).toEqual(["recent"]);
    expect(inclusive.links.flatMap(link => link.sourceLineIds).sort()).toEqual(["boundary", "recent"]);
    const exclusiveBoundary = planHistoricalBranchActivation(lines, empty(), { from: "2026-10-02" });
    expect(exclusiveBoundary.summary.sourceRelationships).toBe(1);
    expect(exclusiveBoundary.items[0].sourceCode).toBe("001");
  });

  test("binds cutoff changes to the fingerprint even when they select the same rows and rejects impossible dates", () => {
    const lines = [source("recent")];
    const one = planHistoricalBranchActivation(lines, empty(), { from: "2026-10-01" });
    const two = planHistoricalBranchActivation(lines, empty(), { from: "2026-10-02" });
    expect(one.links).toEqual(two.links); expect(one.sourceFingerprint).not.toBe(two.sourceFingerprint);
    expect(planHistoricalBranchActivation(lines, empty()).filters).toEqual({});
    expect(() => planHistoricalBranchActivation(lines, empty(), { from: "2026-02-31" })).toThrow("valid ISO date");
    expect(() => planHistoricalBranchActivation(lines, empty(), { from: "1-10-2026" })).toThrow("valid ISO date");
  });
});

function fixture(inventory = empty()) {
  let state = { items: inventory.items.map(item => ({ ...item })), branches: inventory.branches.map(branch => ({ ...branch })),
    categories: inventory.categories.map(category => ({ ...category })), links: inventory.branchItems.map(link => ({ ...link,
      deletedAt: link.deletedAt ? new Date(link.deletedAt) : null })), audits: [] as any[] };
  let failLinks = false;
  const matches = (row: any, where: any) => Object.entries(where || {}).every(([key, value]: [string, any]) =>
    value && typeof value === "object" && "in" in value ? value.in.includes(row[key]) : row[key] === value);
  const tx = {
    catalogRevision: { update: async () => ({revision:1n}) },
    catalogChange: { create: async () => ({}) },
    itemSearchTerm: { createMany: async ({ data }: any) => ({ count: data.length }) },
    category: {
      createMany: async ({ data }: any) => { let count = 0; for (const row of data) if (!state.categories.some(before => before.id === row.id || before.code === row.code)) { state.categories.push({ deletedAt: null, ...row }); count++; } return { count }; },
      findMany: async ({ where }: any) => state.categories.filter(row => matches(row, where)),
    },
    branch: {
      createMany: async ({ data }: any) => { let count = 0; for (const row of data) if (!state.branches.some(before => before.id === row.id || before.code === row.code)) { state.branches.push({ ...row }); count++; } return { count }; },
      findMany: async ({ where }: any) => state.branches.filter(row => matches(row, where)),
    },
    item: {
      createMany: async ({ data }: any) => { let count = 0; for (const row of data) if (!state.items.some(before => before.id === row.id || before.sku === row.sku)) { state.items.push({ deletedAt: null, defaultSupplierId: null, ...row }); count++; } return { count }; },
      findMany: async ({ where }: any) => state.items.filter(row => matches(row, where)),
    },
    branchItem: {
      createMany: async ({ data }: any) => { if (failLinks) throw new Error("link write failed"); let count = 0; for (const row of data) if (!state.links.some(before => before.id === row.id || before.itemId === row.itemId && before.branchId === row.branchId)) { state.links.push({ deletedAt: null, ...row }); count++; } return { count }; },
      findMany: async ({ where }: any) => state.links.filter(row => matches(row, where)),
    },
    auditLog: { createMany: async ({ data }: any) => { let count = 0; for (const row of data) if (!state.audits.some(before => before.id === row.id)) { state.audits.push(structuredClone(row)); count++; } return { count }; } },
    $queryRaw: async () => [],
  };
  const prisma = { $transaction: async (work: (value: any) => Promise<any>) => {
    const before = structuredClone(state); try { return await work(tx); } catch (error) { state = before; throw error; }
  } };
  return { service: new HistoricalBranchActivationService(prisma as any), state: () => state,
    failLinks: (value: boolean) => { failLinks = value; } };
}

describe("historical restaurant assignment apply", () => {
  test("accepts the existing version-one all-time plan without a filters field", async () => {
    const plan = planHistoricalBranchActivation([source("a")], empty()); delete plan.filters;
    const f = fixture(); const result = await f.service.execute(plan);
    expect(result.counts.linksCreated).toBe(1);
    expect(f.state().audits[0].afterData.filters).toEqual({});
  });

  test("creates missing cards and many-to-many links, replaying without duplicates or status updates", async () => {
    const plan = planHistoricalBranchActivation([source("a"), source("b", "001", "حليب", "المطعم الثاني")], empty());
    const f = fixture(); const first = await f.service.execute(plan);
    expect(first.counts).toEqual({ categoriesCreated: 1, branchesCreated: 2, itemsCreated: 1, linksCreated: 2, linksPreserved: 0 });
    expect(f.state().items[0]).toMatchObject({ status: "inactive", nameEn: null, nameUr: null, barcode: null, defaultSupplierId: null });
    expect(f.state().branches[0].nameEn).toBe(f.state().branches[0].nameAr);
    expect(f.state().links.every(row => row.status === "active")).toBe(true);
    const second = await f.service.execute(plan);
    expect(second.counts).toEqual({ categoriesCreated: 0, branchesCreated: 0, itemsCreated: 0, linksCreated: 0, linksPreserved: 2 });
    expect(f.state().audits).toHaveLength(2);
    const next = planHistoricalBranchActivation([source("a"), source("b", "001", "حليب", "المطعم الثاني")], {
      items: f.state().items, branches: f.state().branches, branchItems: f.state().links, categories: f.state().categories,
      auditMappings: f.state().audits.map(row => row.afterData),
    });
    expect(next.summary).toMatchObject({ branchesToCreate: 0, itemsToCreate: 0, linksToCreate: 0 });
  });

  test("preserves existing inactive branch, link and item state and supplier default", async () => {
    const inventory = empty(); inventory.items.push(existingItem() as any);
    inventory.branches.push(existingBranch({ status: "inactive" }));
    inventory.branchItems.push({ id: "link-old", itemId: "item-before", branchId: "branch-before", status: "inactive", deletedAt: "2026-01-01" });
    const before = structuredClone(inventory); const f = fixture(inventory);
    await f.service.execute(planHistoricalBranchActivation([source("a")], inventory));
    expect(f.state().items).toEqual(before.items); expect(f.state().branches).toEqual(before.branches);
    expect(f.state().links[0]).toMatchObject({ id: "link-old", status: "inactive", deletedAt: new Date("2026-01-01") });
  });

  test("rolls back a failed item/link batch, then resumes the same reviewed plan in bounded batches", async () => {
    const plan = planHistoricalBranchActivation([source("a"), source("b", "002", "سكر")], empty()); const f = fixture();
    f.failLinks(true); await expect(f.service.applyNext(plan, undefined, { batchSize: 1 })).rejects.toThrow("link write failed");
    expect(f.state().items).toHaveLength(0); expect(f.state().links).toHaveLength(0);
    expect(f.state().branches).toHaveLength(1);
    f.failLinks(false); const one = await f.service.applyNext(plan, undefined, { batchSize: 1 });
    expect(one).toMatchObject({ nextOffset: 1, done: false, counts: { itemsCreated: 1, linksCreated: 1 } });
    const two = await f.service.applyNext(plan, undefined, { offset: 1, batchSize: 1 });
    expect(two).toMatchObject({ nextOffset: 2, done: true }); expect(f.state().links).toHaveLength(2);
    await expect(f.service.applyNext(plan, undefined, { batchSize: 101 })).rejects.toThrow("batch size");
  });

  test("refuses concurrent identity changes or deleted items instead of linking a different product", async () => {
    const inventory = empty(); inventory.items.push(existingItem() as any); inventory.branches.push(existingBranch());
    const plan = planHistoricalBranchActivation([source("a")], inventory);
    const renamed = fixture(inventory); renamed.state().items[0].nameAr = "منتج آخر";
    await expect(renamed.service.applyNext(plan)).rejects.toThrow("Operational item identity changed");
    expect(renamed.state().links).toHaveLength(0);
    const deleted = fixture(inventory); deleted.state().items[0].deletedAt = new Date();
    await expect(deleted.service.applyNext(plan)).rejects.toThrow("Operational item identity changed");
    expect(deleted.state().links).toHaveLength(0);
  });
});
