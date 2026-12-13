import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const directory = resolve(".backups/operational-branch-links");
const read = async name => JSON.parse(await readFile(resolve(directory, name), "utf8"));
const bundle = await read("plan.json");
const expected = await read("independent-expected.json");
const { plan } = bundle;
const itemByKey = new Map(plan.items.map(item => [item.key, item]));
const branchByKey = new Map(plan.branches.map(branch => [branch.key, branch]));
assert.equal(plan.summary.sourceItems, expected.summary.itemIdentities);
assert.equal(plan.summary.sourceBranches, expected.summary.branches);
assert.equal(plan.summary.sourceRelationships, expected.summary.relationships);
assert.equal(plan.summary.itemsToCreate, expected.summary.newItems);
assert.equal(plan.summary.skippedItems, 0);
assert.equal(plan.summary.skippedRelationships, 0);
const pairKey = link => JSON.stringify([link.branchId, link.itemId]);
const expectedPairs = new Map(expected.pairs.map(pair => {
  const branch = branchByKey.get(pair.branchKey);
  assert.ok(branch, "Every expected branch must be represented");
  return [JSON.stringify([branch.id, pair.expectedItemId]), pair];
}));
assert.equal(expectedPairs.size, plan.links.length);
assert.equal(new Set(plan.links.map(pairKey)).size, plan.links.length);
for (const source of expected.items) {
  const item = itemByKey.get(source.key);
  assert.ok(item, "Every exact item identity must be represented");
  assert.equal(item.id, source.expectedNewId);
  assert.equal(item.create, !source.existing);
  if (item.create) assert.equal(item.sku, source.expectedNewSku);
  assert.deepEqual([...item.sourceLineIds].sort(), [...source.lineIds].sort());
}
for (const link of plan.links) {
  const source = expectedPairs.get(pairKey(link));
  assert.ok(source, "Every plan pair must have independent transfer evidence");
  assert.deepEqual([...link.sourceLineIds].sort(), [...source.lineIds].sort());
}
const report = { checkedAt: new Date().toISOString(), operationId: plan.operationId,
  stage: process.argv.includes("--applied") ? "applied" : "plan", verified: true,
  branches: plan.branches.length, items: plan.items.length, links: plan.links.length,
  newItems: plan.items.filter(item => item.create).length, multiBranchItems: expected.summary.multiBranchItems };
if (process.argv.includes("--applied")) {
  const applied = await read("applied-report.json");
  assert.equal(applied.operationId, plan.operationId);
  assert.ok(Object.values(applied.checks).every(value => value === true));
  const byItemId = new Map(applied.after.items.map(item => [item.id, item]));
  const byBranchId = new Map(applied.after.branches.map(branch => [branch.id, branch]));
  const byPair = new Map(applied.after.branchItems.map(link => [pairKey(link), link]));
  for (const wanted of plan.links) {
    const found = byPair.get(pairKey(wanted));
    assert.ok(found);
    if (wanted.create) { assert.equal(found.status, "active"); assert.equal(found.deletedAt, null); }
  }
  for (const wanted of plan.items.filter(item => item.create)) {
    const item = byItemId.get(wanted.id);
    assert.ok(item); assert.equal(item.status, "inactive"); assert.equal(item.defaultSupplierId, null);
    assert.equal(item.nameEn, null); assert.equal(item.nameUr, null); assert.equal(item.imageObjectKey, null);
    assert.equal(item.categoryId, plan.category.id);
  }
  for (const wanted of plan.branches) assert.equal(byBranchId.get(wanted.id)?.nameAr, wanted.nameAr);
  const itemBranchCounts = new Map();
  for (const link of applied.after.branchItems.filter(link => link.status === "active" && !link.deletedAt)) {
    itemBranchCounts.set(link.itemId, (itemBranchCounts.get(link.itemId) ?? 0) + 1);
  }
  assert.equal([...itemBranchCounts.values()].filter(count => count > 1).length, expected.summary.multiBranchItems);
  report.counts = { branches: applied.after.branches.length, items: applied.after.items.length, links: applied.after.branchItems.length,
    multiBranchItems: [...itemBranchCounts.values()].filter(count => count > 1).length };
  report.branchCounts = plan.branches.map(branch => ({ name: branch.nameAr,
    linkedItems: applied.after.branchItems.filter(link => link.branchId === branch.id && link.status === "active" && !link.deletedAt).length }));
}
await writeFile(resolve(directory, report.stage === "applied" ? "independent-apply-verification.json" : "independent-plan-verification.json"), JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify(report));
