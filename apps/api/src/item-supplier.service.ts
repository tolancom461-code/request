import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "./prisma.service.js";

@Injectable()
export class ItemSupplierService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async resolveForBranchItem(
    tx: Prisma.TransactionClient,
    branchItemId: string,
    branchId?: string,
  ) {
    return (await this.resolveForBranchItems(tx, [branchItemId], branchId)).get(branchItemId) ?? null;
  }

  async resolveForBranchItems(tx: Prisma.TransactionClient, ids: string[], branchId?: string) {
    const links = await tx.branchItem.findMany({
      where: {
        id: { in: ids },
        branchId,
        status: "active",
        deletedAt: null,
        branch: { is: { status: "active" } },
        item: {
          is: {
            status: "active",
            deletedAt: null,
            category: { is: { status: "active", deletedAt: null } },
          },
        },
      },
      select: { id: true, itemId: true, item: { select: { defaultSupplier: true } } },
    });
    return new Map(links.flatMap(link => {
      const supplier = link.item.defaultSupplier;
      return supplier?.status === "active" && !supplier.deletedAt
        ? [[link.id, { itemId: link.itemId, supplierId: supplier.id, supplier }] as const]
        : [];
    }));
  }
}
