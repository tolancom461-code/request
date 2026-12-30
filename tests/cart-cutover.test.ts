import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { RequisitionController } from "../apps/api/src/requisition.controller";
import { CART_GENERATION } from "../apps/web/src/cart-storage";

it("rejects retired submissions before touching the draft service and accepts the pilot client", () => {
  const createDraft = vi.fn();
  const controller = new RequisitionController({createDraft} as unknown as ConstructorParameters<typeof RequisitionController>[0]);
  const userId = randomUUID(), branchId = randomUUID(), operation = randomUUID();
  const send = (generation?: string) => controller.create({
    restaurantSession: {userId},
    headers: {"x-cart-operation":operation,"x-cart-actor":userId,"x-cart-generation":generation},
  } as Parameters<typeof controller.create>[0], {branchId});
  for (const old of [undefined, "1", "2"]) expect(() => send(old)).toThrow(expect.objectContaining({status:410}));
  expect(createDraft).not.toHaveBeenCalled();
  send(CART_GENERATION);
  expect(createDraft).toHaveBeenCalledTimes(1);
  expect(createDraft).toHaveBeenCalledWith(userId,branchId,undefined,operation);
});
