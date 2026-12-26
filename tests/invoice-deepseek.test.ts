import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InvoiceFile } from "@prisma/client";
import { InvoiceSource, invoiceSettings } from "../apps/api/src/invoice-source.js";
import { emptyRaw } from "../apps/api/src/invoice-engine.js";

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
it("sends one inline image and validates JSON before matching", async () => {
  const raw = emptyRaw();
  http.mockResolvedValueOnce(complete(JSON.stringify(raw)));
  expect((await source.extract([image], flash)).raw).toEqual(raw);
  expect(http).toHaveBeenCalledTimes(1);
  const [url, request] = http.mock.calls[0];
  expect(url).toBe("https://api.deepseek.com/chat/completions");
  expect(request).toMatchObject({ redirect: "error", headers: { Authorization: "Bearer test-only" } });
  const body = JSON.parse(String(request?.body));
  expect(body).toMatchObject({ model: flash, response_format: { type: "json_object" } });
  expect(body.messages[1].content[1].image_url.url).toMatch(/^data:image\/png;base64,/);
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
