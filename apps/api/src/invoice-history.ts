import { Prisma } from "@prisma/client";
import { norm, type Draft } from "./invoice-engine.js";

export const historySelection = {
  id: true,
  number: true,
  documentDate: true,
  supplier: { select: { name: true } },
  lines: {
    select: {
      position: true,
      sourceCode: true,
      sourceName: true,
      sourceUnit: true,
      quantity: true,
      unitCost: true,
      reference: true,
    },
    orderBy: { position: "asc" },
  },
} satisfies Prisma.HistoricalDocumentSelect;

type History = Prisma.HistoricalDocumentGetPayload<{ select: typeof historySelection }>;

// Only the server's copy of the historical lines can substantiate a reviewed link.
export function checkHistory(items: Draft["items"], doc: History | null) {
  const lines = new Map(doc?.lines.map(l => [l.position, l]));
  const uses = new Map<number, number>();
  for (const item of items) for (const p of item.historyPositions ?? []) uses.set(p, (uses.get(p) ?? 0) + 1);
  return items.map(item => {
    const positions = item.historyPositions ?? [];
    if (!doc && !positions.length) return null;
    if (!positions.length || positions.some(p => !lines.has(p) || uses.get(p) !== 1)) return "historyLines";
    const line = lines.get(positions[0])!;
    if (
      !item.historyNote?.trim() &&
      (positions.length > 1 ||
        !item.unit ||
        norm(line.sourceUnit) !== norm(item.unit) ||
        !item.quantity ||
        !line.quantity?.eq(item.quantity))
    )
      return "historyExplain";
    return null;
  });
}
