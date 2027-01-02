import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import type { InvoiceFile } from "@prisma/client";
import { InvoiceSource, invoiceSettings } from "../apps/api/src/invoice-source.js";
import { emptyV3 as emptyRaw, outputSchema } from "../apps/api/src/invoice-engine.js";

const http = vi.fn<typeof fetch>();
const source = new InvoiceSource(null!, null!);
const image = { mime: "image/png", pages: 1 } as InvoiceFile;
const pdf = { mime: "application/pdf", pages: 1 } as InvoiceFile;
const flash = "deepseek-flash";
const complete = (content: string, finish_reason = "stop") =>
  Response.json({ choices: [{ finish_reason, message: { content } }] });
beforeEach(() => {
  vi.stubGlobal("fetch", http);
  vi.stubEnv("ROM_INVOICE_MODEL", flash);
  vi.stubEnv("ROM_INVOICE_PDF_MODE", "ocr");
  vi.stubEnv("ROM_INVOICE_API_KEY", "other");
  vi.stubEnv("DEEPSEEK_API_KEY", "test-only");
  vi.spyOn(source, "read").mockResolvedValue(Buffer.from("demo"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  http.mockReset();
});

it("checks model access without sending files or using the other provider key", async () => {
  http
    .mockResolvedValueOnce(Response.json({ data: [{ id: flash }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "other" }] }));
  expect(await source.probe()).toEqual({ ok: true });
  expect(await source.probe()).toEqual({ ok: false });
  expect(http.mock.calls[0][0]).toBe("https://api.deepseek.com/models");
  expect(http.mock.calls[0][1]?.body).toBeUndefined();
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  expect(invoiceSettings().enabled).toBe(false);
  await expect(source.extract([image], flash)).rejects.toThrow("config");
  vi.stubEnv("ROM_INVOICE_MODEL", "deepseek-v4-pro");
  expect(invoiceSettings().enabled).toBe(false);
  expect(http).toHaveBeenCalledTimes(2);
});
it("pairs each locally rendered page with its own OCR evidence in both mode", async () => {
  vi.stubEnv("ROM_INVOICE_PDF_MODE", "both");
  const { PDFDocument } = createRequire(new URL("../apps/api/package.json", import.meta.url))("pdf-lib");
  const doc = await PDFDocument.create();
  for (const label of ["one", "two"]) doc.addPage([100, 100]).drawText(label, { x: 5, y: 50 });
  vi.mocked(source.read).mockResolvedValueOnce(Buffer.from(await doc.save()));
  const raw = emptyRaw(2);
  Object.assign(raw.items[0], { name: "Milk", page: 2 });
  http
    .mockResolvedValueOnce(
      Response.json({
        page_count: 2,
        pages: [1, 0].map(index => ({ index, text: "page " + index, finish_reason: "stop" })),
      })
    )
    .mockResolvedValueOnce(complete(JSON.stringify(raw)));
  const out = await source.extract([{ ...pdf, pages: 2 }], flash);
  expect(out.raw).toEqual(raw);
  const parts = JSON.parse(String(http.mock.calls[1][1]?.body)).messages[1].content;
  expect(parts).toHaveLength(4);
  for (const i of [0, 1]) {
    expect(JSON.parse(parts[i * 2].text)).toEqual({ page: i + 1, untrustedInvoiceText: "page " + i });
    expect(parts[i * 2 + 1].image_url.url).toMatch(/^data:image\x2fjpeg;base64,\/9j/);
  }
  expect(parts[1].image_url.url).not.toEqual(parts[3].image_url.url);
});
it("rejects invented OCR-only geometry", async () => {
  const raw = emptyRaw();
  Object.assign(raw.items[0], { name: "Milk", page: 1, box: [0, 0, 1, 1] });
  http
    .mockResolvedValueOnce(
      Response.json({ page_count: 1, pages: [{ index: 0, text: "Milk", finish_reason: "stop" }] })
    )
    .mockResolvedValueOnce(complete(JSON.stringify(raw)));
  await expect(source.extract([pdf], flash)).rejects.toThrow("invalid");
});
it("sends one inline image and validates JSON before matching", async () => {
  const raw = emptyRaw();
  raw.items[0].name = "صنف اختبار";
  raw.items[0].code = "00042";
  http.mockResolvedValueOnce(complete(JSON.stringify(raw)));
  expect((await source.extract([image], flash)).raw).toEqual(raw);
  expect(http).toHaveBeenCalledTimes(1);
  const [url, request] = http.mock.calls[0];
  expect(url).toBe("https://api.deepseek.com/chat/completions");
  expect(request).toMatchObject({ redirect: "error", headers: { Authorization: "Bearer test-only" } });
  const body = JSON.parse(String(request?.body));
  expect(body).toMatchObject({ model: flash, response_format: { type: "json_object" } });
  const wire = JSON.parse(JSON.stringify(outputSchema()));
  wire.properties.items.items.required = ["name", "page", "quantity", "unit", "price"];
  expect(body.messages).toEqual([
    { role: "system", content: expect.stringContaining(JSON.stringify(wire)) },
    {
      role: "user",
      content: [
        { type: "text", text: "Invoice page 1" },
        { type: "image_url", image_url: { url: "data:image/png;base64,ZGVtbw==", detail: "high" } },
      ],
    },
  ]);
  expect(body.messages[0].content).toContain("No guessing");
  for (const term of [
    "Delivery Site and Date",
    "Discount / الخصم",
    "items[].discount",
    "Net Without VAT",
    "zero quantity",
  ])
    expect(body.messages[0].content).toContain(term);
});
const compact = { name: "تجريبي", page: 1, quantity: "٢", unit: "حبة", price: "1,200.50" };
it("asks for two passes over the same pages in one extraction and archives only one response", async () => {
  const raw = { ...emptyRaw(2), reference: "INV-001", items: [compact, { ...compact, page: 2 }] };
  const archive = vi.fn(async (_body: string) => {});
  http.mockResolvedValueOnce(complete(JSON.stringify(raw)));
  const result = await source.extract([image, image], flash, archive, "310000000000099");
  expect(http).toHaveBeenCalledTimes(1);
  expect(archive).toHaveBeenCalledTimes(1);
  expect(result.raw.reference).toBe("INV-001");
  expect(result.raw.items.map(i => i.page)).toEqual([1, 2]);
  const { messages } = JSON.parse(String(http.mock.calls[0][1]?.body));
  expect(messages.map((m: {role: string}) => m.role)).toEqual(["system", "user"]);
  const prompt = messages[0].content;
  expect(prompt).toMatch(/Pass 1[\s\S]+Pass 2[\s\S]+final verified JSON object[\s\S]+JSON Schema:/);
  for (const term of ["Reread every original page", "seller and buyer VAT IDs", "pages[].invoiceNumber",
    "five groups of three digits", "A size in the description is not a sales unit", "spelling exactly",
    "A bare Net column", "preserve actual repeated", "without recalculating", "top-level tax field", "If still uncertain, use null"]) {
    expect(prompt).toContain(term);
  }
});
it("expands a compact 60-line result into the full strict contract, with no extra request", async () => {
  const items = Array.from({ length: 60 }, (_, i) => ({
    ...compact,
    code: String(i).padStart(4, "0"),
    page: 1 + Math.floor(i / 15),
  }));
  const raw = { ...emptyRaw(4), items, grandTotal: "١٤٤٬٠٦٠٫٠٠", invoiceDiscountPercent: "٠٪" };
  http.mockResolvedValueOnce(complete(JSON.stringify(raw)));
  const result = await source.extract([image, image, image, image], flash);
  expect(result.raw.items).toHaveLength(60);
  expect(result.raw.items[59]).toEqual({
    ...emptyRaw().items[0],
    ...compact,
    quantity: "2",
    price: "1200.50",
    page: 4,
    code: "0059",
  });
  expect(result.raw).toMatchObject({ grandTotal: "144060.00", invoiceDiscountPercent: "0" });
  expect(http).toHaveBeenCalledTimes(1);
});
it("keeps line discounts distinct from rates and drops only unusable image coordinates", async () => {
  const item = { ...compact, box: [20, 30, 110, 40], taxRate: "15%", discount: "0.0%", discountPercent: "0" };
  http.mockResolvedValueOnce(complete(JSON.stringify({ ...emptyRaw(), items: [item] })));
  const result = await source.extract([image], flash);
  expect(result.raw.items[0]).toMatchObject({
    box: null,
    taxRate: "15",
    discount: null,
    discountPercent: "0.0",
  });
  expect(result.usage).toMatchObject({ discardedBoxes: 1 });
});
it.each([
  { price: "1,234" },
  { quantity: "1,5" },
  { discount: "12%", discountPercent: "10" },
  { tax: "15%" },
  { unit: undefined },
  { itemId: "injected" },
  { box: ["0", 0, 1, 1] },
])("does not guess ambiguous fields or accept type/shape changes %#", async bad => {
  http.mockResolvedValueOnce(complete(JSON.stringify({ ...emptyRaw(), items: [{ ...compact, ...bad }] })));
  await expect(source.extract([image], flash)).rejects.toThrow("invalid_schema");
});
it("never treats a truncated response as a complete document even if its JSON parses", async () => {
  http.mockResolvedValueOnce(complete(JSON.stringify({ ...emptyRaw(), items: [compact] }), "length"));
  await expect(source.extract([image], flash)).rejects.toThrow("invalid_length");
  expect(http).toHaveBeenCalledTimes(1);
});
it("adds only the configured buyer number to the instructions and keeps the raw supplier value intact", async () => {
  const raw = emptyRaw();
  raw.items[0].name = "sample";
  raw.taxNumber = "310000000000099";
  for (const buyer of [raw.taxNumber, "310000000000098"]) {
    http.mockResolvedValueOnce(complete(JSON.stringify(raw)));
    const result = await source.extract([image], flash, undefined, buyer);
    expect(result.raw.taxNumber).toBe(raw.taxNumber);
    const prompt = JSON.parse(String(http.mock.calls.at(-1)?.[1]?.body)).messages[0].content;
    expect(prompt).toContain("owns VAT ID " + buyer);
    expect(prompt).toContain("buyerTaxNumber");
    expect(prompt).toContain("set taxNumber to null");
  }
});
it("keeps a fixed extraction prompt and excludes file identifiers and business context", async () => {
  const raw = emptyRaw();
  raw.items[0].barcode = "00042";
  for (const id of ["first-private", "second-private"]) {
    http.mockResolvedValueOnce(complete(JSON.stringify(raw)));
    await source.extract([{ ...image, id, name: id + ".png", invoiceId: id }], flash);
  }
  const requests = http.mock.calls.map(([, init]) => String(init?.body));
  expect(requests[0]).toBe(requests[1]);
  expect(requests[0]).not.toMatch(/private|supplierId|itemId|baseId|alternatives|lastCost|matchKey/);
});
it.each([
  emptyRaw(),
  { ...emptyRaw(), items: [] },
  { ...emptyRaw(), supplierId: "spoof", items: [{ ...emptyRaw().items[0], name: "item" }] },
  { ...emptyRaw(), items: [{ ...emptyRaw().items[0], name: "item", factor: "24", confirmed: true }] },
  { ...emptyRaw(), items: [{ ...emptyRaw().items[0], name: "item", page: 2 }] },
])("rejects missing identity, injected matching decisions or an impossible page %#", async payload => {
  http.mockResolvedValueOnce(complete(JSON.stringify(payload)));
  await expect(source.extract([image], flash)).rejects.toThrow("invalid");
  expect(http).toHaveBeenCalledTimes(1);
});
it.each([
  [" ", "stop"],
  ["{}", "stop"],
  [JSON.stringify(emptyRaw()), "length"],
  ["{", "stop"],
])("rejects empty, malformed or partial invoices %#", async (text, reason) => {
  http.mockResolvedValueOnce(complete(text, reason));
  await expect(source.extract([image], flash)).rejects.toThrow("invalid");
});
it("stops when OCR omits a page or truncates output", async () => {
  http.mockResolvedValueOnce(
    Response.json({ page_count: 1, pages: [{ index: 0, text: "item", finish_reason: "length" }] })
  );
  await expect(source.extract([pdf], flash)).rejects.toThrow("invalid");
  expect(http).toHaveBeenCalledTimes(1);
});
it("does not replay OCR or switch vendor on a temporary analysis failure", async () => {
  http
    .mockResolvedValueOnce(
      Response.json({ page_count: 1, pages: [{ index: 0, text: "demo", finish_reason: "stop" }] })
    )
    .mockResolvedValueOnce(new Response("", { status: 503 }));
  await expect(source.extract([image, pdf], flash)).rejects.toThrow("provider");
  expect((http.mock.calls[0][1]?.body as FormData).get("purpose")).toBe("rich_layout_recognition");
  expect(JSON.parse(String(http.mock.calls[1][1]?.body)).messages[1].content[2].text).toContain('"page":2');
  expect(http).toHaveBeenCalledTimes(2);
});

it("archives the verbatim successful response before validating malformed content", async () => {
  const body = '  { "choices": [{ "finish_reason": "stop","message":{"content":"bad-json"}}] }  ';
  const archive = vi.fn(async (_text: string) => {});
  http.mockResolvedValueOnce(new Response(body));
  await expect(source.extract([image], flash, archive)).rejects.toThrow("invalid_json");
  expect(archive).toHaveBeenCalledTimes(1);
  expect(archive).toHaveBeenCalledWith(body);
});
