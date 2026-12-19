import { expect, it } from "vitest";
import { assign, newState, requirements, validateCounts } from "../apps/api/src/operations-domain";
import { resolveWorkspaceAccess } from "../apps/web/src/workspace-access";
import { resourceFor } from "../apps/web/src/sync-contract";

const lines = ["a", "b"].map(id => ({
  id,
  requestId: id,
  itemId: "milk",
  original: { unitId: "box", quantity: "1", factor: "12" },
}));
it("keeps missing distinct from zero, rejects repeated or obsolete counts", () => {
  const units = new Map([["milk", new Map([["box", "12"]])]]);
  const row = { itemId: "milk", quantity: "0", unitId: "box", factor: "12" };
  expect(() => validateCounts([], units)).toThrow();
  expect(() => validateCounts([row, row], units)).toThrow();
  expect(() => validateCounts([{ ...row, factor: "10" }], units)).toThrow();
  const s = newState();
  expect(requirements(lines, s)[0].buy).toBeNull();
  s.stock = validateCounts([row], units);
  expect(requirements(lines, s)[0].buy).toBe("24");
});
it("subtracts shared stock once and preserves exact splits across requests and overrides", () => {
  const s = newState();
  s.stock.milk = { quantity: "0.5", unitId: "box", factor: "12" };
  const g = requirements(lines, s)[0];
  expect(g.parts.map(p => p.buy)).toEqual(["6", "12"]);
  const allowed = new Set(["A", "B"]);
  const split = {
    basis: "average" as const,
    shares: [
      { supplierId: "A", quantity: "6.1" },
      { supplierId: "B", quantity: "11.9" },
    ],
  };
  expect(() => assign(s, g, null, split, new Set(["A"]))).toThrow();
  expect(() => assign(s, g, "a", split, allowed)).toThrow();
  assign(s, g, null, split, allowed);
  expect(s.allocation.a.shares).toEqual([{ supplierId: "A", quantity: "6" }]);
  expect(s.allocation.b.shares).toEqual([
    { supplierId: "A", quantity: "0.1" },
    { supplierId: "B", quantity: "11.9" },
  ]);
  assign(s, g, "a", { basis: "last", shares: [{ supplierId: "B", quantity: "6" }] }, allowed);
  expect(s.allocation.b.basis).toBe("average");
  s.purchase.milk = "30";
  expect(requirements(lines, s)[0].parts.map(p => p.buy)).toEqual(["18", "12"]);
});
it("routes inspectors only to inspection and queues only the inspection command", () => {
  const path = "#/warehouse/inspection";
  expect(resolveWorkspaceAccess("#/warehouse/requests", ["warehouse.inspect"]).path).toBe(path);
  expect(resolveWorkspaceAccess(path, ["request.review"]).path).toBe("#/manager/requisitions");
  const op = { operationId: "10000000-0000-4000-8000-000000000001", kind: "daily", counts: [{}] };
  expect(resourceFor("/api/v1/operations/inspection", "POST", op)).toBe("inspection:" + op.operationId);
  expect(resourceFor("/api/v1/operations/issue", "POST", op)).toBeFalsy();
});
