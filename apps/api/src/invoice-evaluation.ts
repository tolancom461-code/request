import { Prisma } from "@prisma/client";
import { draftSchema, norm, type Draft } from "./invoice-engine.js";

type Answer = Omit<Draft, "items"> & { items: Array<Draft["items"][number] & { baseId?: string | null }> };
const equalNumber = (a: string | null, b: string | null) =>
  a != null && b != null && new Prisma.Decimal(a).eq(b);

// Use positions deliberately: reordering, dropping or inventing a line must
// not increase the score. Never use the latest rematch as the prediction.
export function measureInvoice(first: unknown, reviewed: Answer) {
  const auto = draftSchema.parse(first);
  const original = (first as { items: { baseId?: string; calc?: { problems?: string[] } }[] }).items;
  const supplier = !!auto.supplierId && auto.supplierId === reviewed.supplierId;
  const lines = Math.max(auto.items.length, reviewed.items.length);
  let proposals = 0,
    correct = 0,
    fields = 0,
    read = 0;
  const check = (known: boolean, ok: boolean) => {
    if (known) {
      fields++;
      if (ok) read++;
    }
  };
  check(!!reviewed.reference, norm(auto.reference) === norm(reviewed.reference));
  check(!!reviewed.date, auto.date === reviewed.date);
  for (const key of ["net", "tax", "total"] as const)
    check(reviewed[key] != null, equalNumber(auto[key], reviewed[key]));
  for (let i = 0; i < lines; i++) {
    const a = auto.items[i],
      b = reviewed.items[i];
    if (b) {
      for (const key of ["quantity", "price", "taxRate"] as const)
        check(b[key] != null, !!a && equalNumber(a[key], b[key]));
    }
    if (
      !a?.itemId ||
      !a.confirmed ||
      !a.factor ||
      !norm(a.unit) ||
      !original[i].baseId ||
      original[i].calc?.problems?.some(p => ["unit", "factor", "conflict"].includes(p))
    )
      continue;
    proposals++;
    if (
      supplier &&
      b?.itemId === a.itemId &&
      b.baseId === original[i].baseId &&
      norm(a.unit) === norm(b.unit) &&
      equalNumber(a.factor, b.factor)
    )
      correct++;
  }
  return { supplier, lines, proposals, correct, fields, read };
}

export async function evaluateSample(tx: Prisma.TransactionClient, invoiceId: string, reviewed: Answer) {
  const first = async (kind: string) =>
    tx.invoiceRevision.findFirst({
      where: { invoiceId, kind },
      orderBy: { version: "asc" },
      select: { version: true, payload: true },
    });
  const raw = await first("raw_json"),
    processed = await first("processed_json");
  if (!raw || !processed) return { excluded: "missing" };
  const replaced = await tx.invoiceRevision.findFirst({
    where: { invoiceId, kind: "raw_json", version: { gt: raw.version, lt: processed.version } },
    select: { version: true },
  });
  if (replaced) return { excluded: "replaced" };
  const job = await tx.invoiceJob.findFirst({
    where: { invoiceId, version: raw.version - 1, state: "done" },
    select: { readerModel: true },
  });
  return {
    ...measureInvoice(processed.payload, reviewed),
    rawVersion: raw.version,
    processedVersion: processed.version,
    model: job?.readerModel ?? null,
  };
}
