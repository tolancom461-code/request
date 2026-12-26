import { describe, expect, it, vi } from "vitest";
import { RequestSubmissionService } from "../apps/api/src/request-submission.service.js";
import { RequisitionController } from "../apps/api/src/requisition.controller.js";

describe("Branch submission replay", () => {
  it.each(["draft", "returned"] as const)("commits a %s submission once after a lost response", async status => {
    const request = { id: "request", rowVersion: 4, status: String(status), branchId: "branch",
      submittedAt: status === "draft" ? null : new Date() };
    const receipts = new Map();
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      reportQuantitySummary: { deleteMany: vi.fn() },
      $queryRaw: vi.fn(async (_sql, key, id, actor) => {
        if (actor !== "actor" || id !== request.id) return [];
        const receipt = receipts.get(key);
        return [{ ...receipt, ...request, receiptId: receipt?.id }];
      }),
      auditLog: {
        createMany: async ({data}: {data: {id?: string}[]}) => { for (const row of data) if (row.id) receipts.set(row.id, row); },
      },
      requestRecord: {
        updateMany: vi.fn(async () => {
          request.rowVersion++;
          request.status = "pending_approval";
          return {count: 1};
        }),
      },
      requestStatusHistory: { createMany: vi.fn() },
    };
    const notifications = { pendingApprovalInTransaction: vi.fn() };
    const db = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
    const lines = { refreshAuthoritativeSnapshots: vi.fn(async () => []) };
    const service = new RequestSubmissionService(db as never, lines as never, notifications as never);
    const send = (version: number, actor = "actor", branch = "branch") =>
      service.submitSavedCart(request.id, actor, version, status, "operation", { isSystemAdmin: false, branchIds: [branch] });
    await send(4);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect((await send(4)).status).toBe("pending_approval");
    await expect(send(4, "other")).rejects.toThrow("not found");
    await expect(send(4, "actor", "other")).rejects.toThrow("not authorized");
    await expect(send(5)).rejects.toThrow("Cart operation mismatch");
    expect(tx.requestRecord.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.requestStatusHistory.createMany).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.reportQuantitySummary.deleteMany).toHaveBeenCalledTimes(status === "returned" ? 1 : 0);
    expect(notifications.pendingApprovalInTransaction).toHaveBeenCalledTimes(1);
  });

  it("limits the offline catalog to a single branch and sole branch role", () => {
    const offlineCatalog = vi.fn();
    const controller = new RequisitionController({ offlineCatalog } as never);
    const load = (roles: string[], branchIds: string[]) => controller.offline({
      restaurantSession: { userId: "user" }, restaurantAccess: { username: "test", roles, branchIds },
    } as never);
    load(["system_admin"], ["A"]);
    load(["branch_employee", "system_admin"], ["A"]);
    load(["branch_employee"], ["A", "B"]);
    load(["branch_employee"], []);
    expect(offlineCatalog).not.toHaveBeenCalled();
    load(["branch_employee"], ["A"]);
    expect(offlineCatalog).toHaveBeenCalledWith("user", "test", "A");
  });

  it("refuses a trial cart from an old tab before creating or submitting a request", () => {
    const controller = new RequisitionController({} as never);
    const req = { restaurantSession: { userId: "actor" },
      headers: { "x-cart-actor": "actor", "x-cart-operation": "f9120a27-955e-4c55-9fec-d3003ae53fd3" } };
    const id = "a980e799-816d-4434-8553-e77bccc99620";
    expect(() => controller.create(req as never, {branchId:id})).toThrow("السلال التجريبية");
    expect(() => controller.submit(req as never, id, {expectedRowVersion:1})).toThrow("السلال التجريبية");
  });

  it("rejects a queued submit from a different actor before writing", () => {
    const controller = new RequisitionController({} as never);
    const request = { restaurantSession: { userId: "other" },
      headers: { "x-cart-actor": "actor", "x-cart-operation": "f9120a27-955e-4c55-9fec-d3003ae53fd3" } };
    expect(() => controller.submit(request as never, "a980e799-816d-4434-8553-e77bccc99620",
      { expectedRowVersion: 1 })).toThrow("different session user");
  });
});
