import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { DocumentNumberingService, documentYear, formatDocumentNumber } from "../src/document-numbering.service.js";

it("retries a rolled back MySQL deadlock but does not retry unrelated raw errors", async () => {
  const rawError = (code: string) => new Prisma.PrismaClientKnownRequestError("query failed", {
    code: "P2010", clientVersion: "test", meta: { code },
  });
  const transaction = vi.fn().mockRejectedValueOnce(rawError("1213")).mockResolvedValueOnce("saved");
  const service = new DocumentNumberingService({ $transaction: transaction } as never);
  await expect(service.transaction(async () => "saved")).resolves.toBe("saved");
  expect(transaction).toHaveBeenCalledTimes(2);
  const invalid = rawError("1064");
  transaction.mockRejectedValueOnce(invalid);
  await expect(service.transaction(async () => "saved")).rejects.toBe(invalid);
  expect(transaction).toHaveBeenCalledTimes(3);
});

describe("Document number format", () => {
  it("uses at least four digits without wrapping at 9999", () => {
    expect(formatDocumentNumber("Req", 2026, 1n)).toBe("Req-2026-0001");
    expect(formatDocumentNumber("Req", 2026, 9999n)).toBe("Req-2026-9999");
    expect(formatDocumentNumber("Req", 2026, 10000n)).toBe("Req-2026-10000");
  });
  it("changes year at midnight in Riyadh, independently of the server timezone", () => {
    expect(documentYear(new Date("2026-12-31T20:59:59.999Z"))).toBe(2026);
    expect(documentYear(new Date("2026-12-31T21:00:00.000Z"))).toBe(2027);
  });
  it("preserves precision for large sequence values", () => {
    expect(formatDocumentNumber("Req", 2026, 9007199254740993n)).toBe("Req-2026-9007199254740993");
  });
  it("rejects an invalid prefix or non-positive sequence", () => {
    expect(() => formatDocumentNumber("Req-", 2026, 1n)).toThrow();
    expect(() => formatDocumentNumber("Req", 2026, 0n)).toThrow();
  });
});
