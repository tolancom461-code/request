import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { RequisitionController } from "../apps/api/src/requisition.controller";
import { RequisitionService } from "../apps/api/src/requisition.service";

function setup() {
  const branchId = randomUUID(), userId = randomUUID();
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const assertAllowed = vi.fn().mockResolvedValue(undefined);
  const findMany = vi.fn().mockResolvedValue([
    {id:ids[0], item:{imageObjectKey:"items/x/webp-v1/abc.webp"}},
    {id:ids[1], item:{imageObjectKey:null}},
    {id:ids[2], item:{imageObjectKey:"items/y/fail.jpg"}},
  ]);
  const signedItemImageUrl = vi.fn().mockResolvedValueOnce("signed-preview").mockRejectedValue(new Error("storage"));
  const prisma = {branch:{findFirst:vi.fn().mockResolvedValue({id:branchId})},branchItem:{findMany}};
  const deps = [prisma, {assertAllowed}, {}, {}, {}, {signedItemImageUrl}, {}];
  const service = new RequisitionService(...deps as unknown as ConstructorParameters<typeof RequisitionService>);
  const controller = new RequisitionController(service);
  const call = (keys:string[]) => controller.cartImages({
    restaurantSession:{userId},
  } as Parameters<typeof controller.cartImages>[0], branchId, keys.join(","));
  return {branchId, userId, ids, assertAllowed, findMany, signedItemImageUrl, call};
}

describe("Cart thumbnails", () => {
  it("reads the active branch links together and isolates unavailable previews", async () => {
    const {branchId, userId, ids, assertAllowed, findMany, signedItemImageUrl, call} = setup();
    expect(await call(ids)).toEqual(ids.map((branchItemId, i) => ({branchItemId, imageUrl:i===0 ? "signed-preview" : null})));
    expect(assertAllowed).toHaveBeenCalledWith(userId,branchId);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]![0].where).toMatchObject({
      branchId, status:"active", deletedAt:null, id:{in:ids}, item:{status:"active",deletedAt:null},
    });
    expect(signedItemImageUrl).toHaveBeenCalledWith("items/x/webp-v1/abc-pos.webp");
    expect(signedItemImageUrl).toHaveBeenCalledTimes(2);
  });
  it("checks scope before reading or signing photos", async () => {
    const {assertAllowed,ids,findMany,signedItemImageUrl,call} = setup();
    assertAllowed.mockRejectedValueOnce(new Error("wrong branch"));
    await expect(call(ids)).rejects.toThrow("wrong branch");
    expect(findMany).not.toHaveBeenCalled();
    expect(signedItemImageUrl).not.toHaveBeenCalled();
  });
  it("rejects oversized batches and invalid identifiers before access", () => {
    const {assertAllowed,call} = setup();
    expect(() => call(Array.from({length:49},()=>randomUUID()))).toThrow();
    expect(() => call(["invalid"])).toThrow();
    expect(assertAllowed).not.toHaveBeenCalled();
  });
});
