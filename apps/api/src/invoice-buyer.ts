import { BadRequestException, ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { digits } from "./invoice-keys.js";

type Tx = Prisma.TransactionClient;
export const compactTax = (value?: string | null) =>
  digits((value ?? "").normalize("NFKC")).replace(/[\s.،,\u200e\u200f\u061c\u200b‐-―-]/gu, "");
export const buyerTax = z.string().max(100).transform(compactTax).pipe(z.string().regex(/^\d{15}$/));
export const buyerSettings = (tx: Pick<Tx, "invoiceBuyerSettings">) =>
  tx.invoiceBuyerSettings.findUniqueOrThrow({
    where: { id: 1 }, select: { taxNumber: true, revision: true },
  });

export function separateBuyer<T extends {
  taxNumber: string | null; supplierCode: string | null; supplier: string | null; buyerTaxNumber?: string | null;
}>(input: T, configured: string | null, atRead?: string | null) {
  const own = (v: string | null | undefined) => {
    const n = compactTax(v);
    return n && (n === configured || n === atRead) ? n : null;
  };
  const buyer = own(input.taxNumber) || own(input.supplierCode) || own(input.supplier);
  return {
    ...input,
    taxNumber: own(input.taxNumber) ? null : input.taxNumber,
    supplierCode: own(input.supplierCode) ? null : input.supplierCode,
    supplier: own(input.supplier) ? null : input.supplier,
    buyerTaxNumber: buyer || own(input.buyerTaxNumber),
  };
}

export async function rejectBuyerAsSeller(tx: Pick<Tx, "invoiceBuyerSettings">, tax?: string | null) {
  if (tax && compactTax(tax) === (await buyerSettings(tx)).taxNumber)
    throw new BadRequestException("Buyer tax ID cannot identify a supplier");
}

export async function configureBuyer(tx: Tx, data: unknown, actor: string | null) {
  const input = z.object({ taxNumber: buyerTax, revision: z.number().int().nonnegative() }).strict().parse(data);
  const prior = await buyerSettings(tx);
  if (prior.revision !== input.revision) throw new ConflictException();
  if (prior.taxNumber === input.taxNumber) return prior;
  const updated = await tx.invoiceBuyerSettings.updateMany({
    where: { id: 1, revision: input.revision },
    data: { taxNumber: input.taxNumber, revision: { increment: 1 } },
  });
  if (!updated.count) throw new ConflictException();
  const next = { taxNumber: input.taxNumber, revision: prior.revision + 1 };
  await tx.auditLog.create({ data: {
    actorType: actor ? "user" : "system", actorUserId: actor, entityType: "invoice_buyer", entityId: "1",
    action: "buyer_tax_changed", beforeData: { revision: prior.revision }, afterData: { revision: next.revision },
  } });
  return next;
}
