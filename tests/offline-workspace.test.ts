import { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { AdminService } from "../apps/api/src/admin.service.js";
import { workspaceScope, type UserAccess } from "../apps/api/src/security.js";

describe("Offline access and concurrency", () => {
  const user: UserAccess = { id: "actor", username: "test", status: "active", email: null,
    permissions: ["review", "approve"], roles: ["manager", "viewer"], branchIds: ["one", "two"] };

  it("isolates each actor, branch assignment, role and permission but ignores ordering", () => {
    const key = workspaceScope(user);
    expect(workspaceScope({ ...user, branchIds: ["two", "one"], roles: ["viewer", "manager"],
      permissions: ["approve", "review"] })).toBe(key);
    for (const changes of [{ id: "other" }, { branchIds: ["one"] }, { roles: [] }, { permissions: ["review"] }]) {
      expect(workspaceScope({ ...user, ...changes })).not.toBe(key);
    }
  });

  it("checks the original values atomically and turns a concurrent update into a conflict", async () => {
    const original = { code: "CAT", nameAr: "قديم", nameEn: "Old", nameUr: null, status: "active" as const };
    const update = vi.fn().mockRejectedValue(new Prisma.PrismaClientKnownRequestError("changed", {
      code: "P2025", clientVersion: "test",
    }));
    const tx = { category: { findUnique: async () => original, update } };
    const admin = new AdminService({ $transaction: (fn: Function) => fn(tx) } as never, {} as never, {} as never);
    await expect(admin.updateCategory("c", { nameEn: "New" }, "actor", original)).rejects.toMatchObject({ status: 409 });
    expect(update).toHaveBeenCalledWith({ where: { id: "c", AND: original }, data: { nameEn: "New" } });
  });
});
