import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { InvoicePage } from "./invoices";
import { workspaceFetch, cacheable } from "../../workspace-store";
import i18n from "../../i18n";
vi.mock("../../workspace-store", async original => ({
  ...(await original<typeof import("../../workspace-store")>()),
  workspaceFetch: vi.fn(),
}));
it("never caches invoice searches, files, or drafts for offline display", async () => {
  await i18n.changeLanguage("ar");
  for (const p of ["", "?page=1", "/file/1", "/x/version/2"])
    expect(cacheable("/api/v1/invoices" + p)).toBe(false);
  render(<InvoicePage live={false} />);
  expect(screen.getByRole("alert").textContent).toContain("اتصل");
  expect(workspaceFetch).not.toHaveBeenCalled();
});
it("opens inbox and a reviewed invoice, navigates its lines and locks writes", async () => {
  await i18n.changeLanguage("ar");
  const item = { name: "صنف", alternatives: [], calc: { problems: [] }, confirmed: true };
  const doc = {
    id: "doc",
    number: "Inv-1",
    files: [{ id: "file", name: "test.pdf", mime: "application/pdf", pages: 2 }],
    versions: [],
    jobs: [],
    status: "reviewed",
    draft: { items: [item, { ...item, name: "ثان" }], totals: {}, errors: [], valid: true },
  };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc)
  );
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-1"));
  await screen.findByText("ثان");
  fireEvent.click(screen.getByText("ثان"));
  await waitFor(() => expect((screen.getByLabelText("اسم الصنف بالأصل") as HTMLInputElement).value).toBe("ثان"));
  expect((screen.getByText("حفظ مسودة") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByText("إتمام المراجعة") as HTMLButtonElement).disabled).toBe(true);
});
it("allows rematching persisted raw input when the matching step has not finished", async () => {
  await i18n.changeLanguage("ar");
  const doc = {
    id: "doc",
    number: "Inv-2",
    files: [{ id: "file", name: "test.pdf", mime: "application/pdf", pages: 2 }],
    versions: [{ version: 3, kind: "raw_json", actor: { username: "test" } }],
    version: 3,
    jobs: [],
    status: "attention",
    draft: null,
  };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc)
  );
  const { unmount } = render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-2"));
  expect(((await screen.findByText("إعادة مطابقة المحفوظ")) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByText("إتمام المراجعة")).toBeNull();
  unmount();
});
it("names DeepSeek in the confirmation and never posts when cancelled", async () => {
  await i18n.changeLanguage("ar");
  const doc = {
    id: "demo",
    number: "Inv-3",
    files: [{ id: "f", name: "test.png", mime: "image/png", pages: 1 }],
    versions: [],
    jobs: [],
    status: "received",
    draft: null,
  };
  const http = vi
    .mocked(workspaceFetch)
    .mockClear()
    .mockImplementation(async path =>
      Response.json(
        path.includes("?") ? { settings: { enabled: true, provider: "DeepSeek" }, rows: [doc], counts: [] } : doc
      )
    );
  const prompt = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    render(<InvoicePage live />);
    fireEvent.click(await screen.findByText("Inv-3"));
    fireEvent.click(await screen.findByText("قراءة بالذكاء الاصطناعي"));
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining("DeepSeek"));
    expect(http.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  } finally {
    prompt.mockRestore();
  }
});
