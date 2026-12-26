import { expect, it } from "vitest";
import { submittedQuantity, summarizeQuantities } from "../apps/api/src/quantity-summaries.js";

it("reconstructs only exact legacy submissions and rejects ambiguous or broken evidence", () => {
  const legacy = { baseQuantitySnapshot: "36", conversionFactorSnapshot: "12" };
  expect(submittedQuantity(legacy)).toBe("3");
  expect(submittedQuantity({ ...legacy, baseQuantitySnapshot: "1" })).toBeNull();
  expect(submittedQuantity({ ...legacy, conversionFactorSnapshot: "0.1" })).toBeNull();
  expect(submittedQuantity({ ...legacy, requestedQuantity: "0" })).toBeNull();
  expect(submittedQuantity({ requestedQuantity: "0.000001" })).toBe("0.000001");
  expect(submittedQuantity({})).toBeNull();
});

it("preserves exact decimals and never mixes documents, units, identities or branches", () => {
  const row = { kind: "transfer" as const, documentId: "one", occurredAt: new Date(), number: "T1",
    name: "Milk", sku: "001", unit: "PC", branchId: "b", quantity: "0.1" };
  const output = summarizeQuantities([row, { ...row, quantity: "0.2" }, { ...row, unit: "kg" },
    { ...row, documentId: "two" }, { ...row, name: "Milk 2" }, { ...row, branchId: "other" }]);
  expect(output).toHaveLength(5);
  expect(output.map(x => x.quantity).sort()).toEqual(["0.1","0.1","0.1","0.1","0.3"]);
});
