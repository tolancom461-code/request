import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { InvoicePage } from "./invoices";
import { RuleInbox } from "./invoice-rules";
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
it("reviews a supplier proposal separately and withdraws the approved alias", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  await i18n.changeLanguage("ar");
  const rule = {
    id: "demo",
    supplier: { supplierName: "المورد المسجل" },
    source: { supplier: "الاسم المطبوع" },
    invoice: { number: "QA" },
    version: 4,
    effective: "2026-01-01",
  };
  let status = "pending";
  vi.mocked(workspaceFetch).mockImplementation(async (path, options) => {
    if (path.endsWith("/csrf")) return Response.json({ csrfToken: "test" });
    if (path.endsWith("/rules/demo")) {
      const data = JSON.parse(String(options?.body));
      expect(data.kind).toBe("supplier");
      status = data.status;
      return Response.json({ count: 1 });
    }
    return Response.json(path.includes("kind=supplier&status=" + status) ? [rule] : []);
  });
  render(<RuleInbox />);
  fireEvent.click(screen.getByText("قواعد الفواتير"));
  fireEvent.change(await screen.findByLabelText("النوع"), { target: { value: "supplier" } });
  await screen.findByText(/الاسم المطبوع/);
  fireEvent.click(screen.getByText("اعتماد القاعدة"));
  await screen.findByText("لا توجد قواعد");
  expect(status).toBe("approved");
  fireEvent.change(screen.getByLabelText("الحالة"), { target: { value: "approved" } });
  fireEvent.click(await screen.findByText("سحب الاعتماد"));
  await screen.findByText("لا توجد قواعد");
  expect(status).toBe("withdrawn");
});
it("saves the buyer VAT setting with the current revision from the admin reader settings", async () => {
  await i18n.changeLanguage("ar");
  const taxNumber = "310000000000099";
  const requests: unknown[] = [];
  vi.mocked(workspaceFetch).mockImplementation(async (path, opts) => {
    if (path.endsWith("/csrf")) return Response.json({ csrfToken: "demo" });
    if (path.endsWith("/buyer")) {
      requests.push(JSON.parse(String(opts?.body)));
      return Response.json({ taxNumber, revision: 2 });
    }
    return Response.json({ admin: true, settings: { enabled: false, buyer: { revision: 1, taxNumber: null } },
      rows: [], counts: [] });
  });
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("تهيئة القراءة"));
  const field = screen.getByLabelText("الرقم الضريبي للمؤسسة المشترية");
  const save = screen.getByText("حفظ رقم المشتري") as HTMLButtonElement;
  fireEvent.change(field, { target: { value: "12" } });
  expect(save.disabled).toBe(true);
  fireEvent.change(field, { target: { value: taxNumber } });
  fireEvent.click(save);
  await screen.findByText("حُفظ الرقم الضريبي للمشتري");
  expect(requests).toEqual([{ taxNumber, revision: 1 }]);
});
it("SP-005 requires explicit confirmation, sends no amounts and asks for a cancellation reason",async()=>{
  await i18n.changeLanguage("ar");
  const writes:Record<string,unknown>[]=[];
  const doc={id:"d",number:"SP-005",files:[],version:3,versions:[{version:3,kind:"reviewed_json",actor:{username:"qa"},createdAt:"2027-01-02T00:00:00Z"}],
    mayPost:true,jobs:[],status:"reviewed",purchaseDraft:{version:3,snapshot:{supplier:"Vendor",reference:"T",
      currency:"SAR",totals:{total:"100.00"},lines:[]}}};
  vi.mocked(workspaceFetch).mockImplementation(async(path,opt)=>{
    if(path.includes("/csrf"))return Response.json({csrfToken:"x"});
    if(path.includes("/purchase-options?"))return Response.json({version:3,options:[]});
    if(path.endsWith("/posting")){
      const body=JSON.parse(String(opt?.body));
      writes.push(body);
      doc.status=body.action==="approve"?"approved":"cancelled";
      doc.version++;
      return Response.json({version:doc.version});
    }
    return Response.json(path.includes("?")?{settings:{enabled:false},rows:[doc],counts:[]}:doc);
  });
  render(<InvoicePage live/>);
  fireEvent.click(await screen.findByText("SP-005"));
  fireEvent.click(await screen.findByText("اعتماد الفاتورة"));
  expect(writes).toHaveLength(0);
  await waitFor(()=>expect((screen.getByText("تأكيد · اعتماد الفاتورة") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByText("تأكيد · اعتماد الفاتورة"));
  fireEvent.click(await screen.findByText("إلغاء الاعتماد"));
  expect(writes).toEqual([{version:3,action:"approve",parts:[]}]);
  const confirm=screen.getByText("تأكيد · إلغاء الاعتماد") as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("السبب"),{target:{value:"test"}});
  fireEvent.click(confirm);
  await waitFor(()=>expect(writes[1]).toEqual({version:4,action:"cancel",reason:"test"}));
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
    purchaseDraft: {
      version: 5,
      snapshot: {
        supplier: "متجر اختبار",
        reference: "QA-P",
        currency: "SAR",
        totals: { total: "360.00" },
        lines: [{ position: 1, name: "حليب", baseQuantity: "72", base: "حبة", unitCost: "5" }],
      },
    },
    draft: { items: [item, { ...item, name: "ثان" }], totals: {}, errors: [], valid: true,
      learned: { supplier: true, positions: [1, 2] } },
  };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc)
  );
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-1"));
  expect(await screen.findByText("مسودة شراء بانتظار الاعتماد")).toBeTruthy();
  expect(screen.getByText(/قواعد أصناف جديدة من المراجعة · 2 · حُفظ اسم المورد/)).toBeTruthy();
  expect(screen.getByText("72 حبة")).toBeTruthy();
  await screen.findByText("ثان");
  fireEvent.click(screen.getByText("ثان"));
  await waitFor(() =>
    expect((screen.getByLabelText("اسم الصنف بالأصل") as HTMLInputElement).value).toBe("ثان")
  );
  expect((screen.getByText("حفظ مسودة") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByText("إتمام المراجعة") as HTMLButtonElement).disabled).toBe(true);
});
it("can open an archived record without an attachment", async () => {
  await i18n.changeLanguage("ar");
  const doc = { id: "missing", number: "Inv-empty", versions: [], files: [], jobs: [], status: "attention" };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(path.includes("?") ? { settings: { enabled: true }, rows: [doc], counts: [] } : doc));
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("المرفق غير متاح"));
  expect((await screen.findByRole("alert")).textContent).toContain("المرفق غير متاح");
  expect((screen.getByText("قراءة بالذكاء الاصطناعي") as HTMLButtonElement).disabled).toBe(true);
});
it("previews raw matches without overwriting corrections and submits only saved proposals", async () => {
  await i18n.changeLanguage("ar");
  const doc = {
    id: "doc",
    number: "Inv-preview",
    version: 4,
    status: "attention",
    jobs: [],
    files: [{ id: "file", name: "test.pdf", mime: "application/pdf", pages: 1 }],
    versions: [
      { version: 4, kind: "draft", actor: { username: "test" } },
      { version: 2, kind: "raw_json", actor: { username: "test" } },
    ],
    draft: {
      date: "2026-01-01",
      supplierId: "a",
      supplier: "مصدر",
      romSupplier: "محفوظ",
      proposeSupplier: true,
      items: [{ name: "تصحيح", alternatives: [], calc: { problems: ["unit"] } }],
      errors: ["pageUnknown"],
      totals: {},
      valid: false,
    },
  };
  const posted: unknown[] = [];
  vi.mocked(workspaceFetch).mockImplementation(async (path, options) => {
    if (path.endsWith("/csrf")) return Response.json({ csrfToken: "test" });
    if (path.endsWith("/preview?version=4"))
      return Response.json({
        rawVersion: 2,
        supplier: "نتيجة تجريبية",
        items: [{ name: "أصل", conversion: false }],
      });
    if (options?.method === "POST") {
      posted.push(JSON.parse(String(options.body)));
      doc.draft.proposeSupplier = false;
      return Response.json({});
    }
    return Response.json(
      path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc
    );
  });
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-preview"));
  fireEvent.click(await screen.findByText("اختبار المطابقة دون حفظ"));
  await screen.findByText("نتيجة تجريبية");
  expect(posted).toEqual([]);
  expect((screen.getByLabelText("اسم الصنف بالأصل") as HTMLInputElement).value).toBe("تصحيح");
  expect((screen.getByText("إتمام المراجعة") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText(/إرسال مقترحات التعلّم/));
  await screen.findByText(/ما زالت الفاتورة مفتوحة/);
  expect(posted).toEqual([{ action: "propose", version: 4 }]);
  expect(screen.queryByText("نتيجة تجريبية")).toBeNull();
  expect(screen.queryByText(/إرسال مقترحات التعلّم/)).toBeNull();
});
it.each(["recorded", "different", "refresh-failed"] as const)(
  "checks the saved proposal receipt without another write (%s)",
  async scenario => {
    await i18n.changeLanguage("ar");
    const doc = {
      id: "doc", number: "Inv-receipt", version: 4, status: "attention", jobs: [],
      files: [{ id: "file", name: "test.pdf", mime: "application/pdf", pages: 1 }],
      versions: [{ version: 4, kind: "draft", actor: { username: "test" } }],
      draft: {
        date: "2026-01-01", supplierId: "a", supplier: "مصدر", romSupplier: "محفوظ",
        proposeSupplier: false, errors: [], totals: {}, valid: false,
        items: [{ name: "زيت", unit: "PCS", factor: "1", itemId: "oil", propose: true,
          confirmed: true, alternatives: [], calc: { problems: [] } }],
      },
    };
    let writes = 0;
    let failed = false;
    vi.mocked(workspaceFetch).mockImplementation(async (path, options) => {
      if (path.endsWith("/csrf")) return Response.json({ csrfToken: "test" });
      if (options?.method === "POST") {
        writes++;
        return scenario === "refresh-failed"
          ? Response.json({ version: 5 })
          : Response.json({}, { status: 409 });
      }
      if (path.includes("?")) return Response.json({ settings: { enabled: false }, rows: [doc], counts: [] });
      if (!writes) return Response.json(doc);
      if (scenario === "refresh-failed" && !failed) {
        failed = true;
        return Response.json({}, { status: 409 });
      }
      return Response.json({
        ...doc, version: 5, versions: [{ ...doc.versions[0], version: 5 }],
        draft: {
          ...doc.draft, items: [{ ...doc.draft.items[0], propose: false }],
          submittedRules: { supplier: false, positions: scenario === "different" ? [2] : [1] },
        },
      });
    });
    render(<InvoicePage live />);
    fireEvent.click(await screen.findByText("Inv-receipt"));
    fireEvent.click(await screen.findByText(/إرسال مقترحات التعلّم/));
    if (scenario === "recorded") {
      await screen.findByText(/دون تكرار الإرسال/);
    } else {
      await screen.findByText(scenario === "different" ? /تغيرت النسخة/ : /نجحت العملية/);
      expect((screen.getByText(/إرسال مقترحات التعلّم/) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByText("تحميل آخر نسخة"));
    }
    await waitFor(() => expect(screen.queryByText(/إرسال مقترحات التعلّم/)).toBeNull());
    expect(writes).toBe(1);
  }
);
it("keeps evaluation samples out of training and shows coverage separately from precision", async () => {
  await i18n.changeLanguage("ar");
  const doc = {
    id: "eval",
    number: "Inv-eval",
    status: "attention",
    version: 3,
    jobs: [],
    files: [{ id: "file", name: "test.pdf", mime: "application/pdf", pages: 1 }],
    versions: [{ kind: "sample", version: 1, actor: { username: "test" } }],
    draft: {
      supplier: "اسم",
      supplierId: "s",
      items: [{ name: "صنف", itemId: "i", calc: { problems: [] }, alternatives: [] }],
      totals: {},
      errors: [],
    },
  };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(
      path.endsWith("/evaluation?page=1")
        ? {
            total: 1,
            rows: [
              {
                id: "eval",
                number: "Inv-eval",
                evaluation: { model: null, supplier: true, correct: 1, proposals: 2, lines: 3 },
              },
            ],
          }
        : path.includes("?")
          ? { settings: { enabled: false }, rows: [], counts: [] }
          : doc
    )
  );
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("نتائج عينة القياس"));
  await screen.findAllByText(/50.0%/);
  expect(screen.getAllByText(/66.7%/).length).toBe(2);
  fireEvent.click(screen.getByText("Inv-eval"));
  await screen.findByText(/عينة قياس · التعلّم معطل/);
  expect(screen.queryByText("اقتراح اسم المورد للتعلّم")).toBeNull();
  expect(screen.queryByText("اقتراح قاعدة للمستقبل")).toBeNull();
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
it("keeps a recalled missing sales unit separate until explicitly chosen and confirmed", async () => {
  await i18n.changeLanguage("ar");
  const doc = { id: "hint", number: "Inv-hint", status: "attention", files: [], versions: [],
    draft: { supplierId: "s", items: [{ name: "خبز", unit: null, factor: null, confirmed: false, alternatives: [],
      unitSuggestion: { itemId: "x", name: "خبز", sku: "X1", unit: "حبة", factor: "1", base: "حبة" },
      calc: { problems: ["unit"] } }], totals: {}, errors: [] } };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc));
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-hint"));
  const option = await screen.findByText(/خبز · X1 · حبة/);
  const field = screen.getByLabelText("الوحدة") as HTMLInputElement;
  expect(field.value).toBe("");
  fireEvent.click(option);
  expect(field.value).toBe("حبة");
  expect((screen.getByLabelText("تأكيد الربط") as HTMLInputElement).checked).toBe(false);
});
it("shows the factor hint when reopening a draft whose units come from the saved item alternative", async () => {
  await i18n.changeLanguage("ar");
  const doc = {
    id: "unit-draft",
    number: "Inv-unit",
    files: [{ id: "file", name: "test.pdf", mime: "application/pdf", pages: 1 }],
    versions: [],
    status: "attention",
    draft: {
      supplierId: "supplier",
      items: [
        {
          name: "زيت",
          itemId: "oil",
          unit: "PCS",
          factor: "1",
          confirmed: true,
          alternatives: [
            {
              id: "oil",
              name: "زيت",
              sku: "T1",
              units: [{ unit: { nameAr: "حبة" }, isBaseUnit: true, conversionFactorToBase: "1" }],
            },
          ],
          calc: { problems: [] },
        },
      ],
      totals: {},
      errors: [],
    },
  };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc)
  );
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-unit"));
  const button = await screen.findByText("حبة × 1");
  expect(screen.queryByText(/يبقى نص الوحدة كما هو/)).toBeTruthy();
  fireEvent.click(button);
  const unit = screen.getByLabelText("الوحدة") as HTMLInputElement;
  expect(unit.value).toBe("PCS");
  expect((screen.getByLabelText("تأكيد الربط") as HTMLInputElement).checked).toBe(false);
  fireEvent.change(unit, { target: { value: "" } });
  expect(screen.queryByText(/يبقى نص الوحدة كما هو/)).toBeNull();
});
it("lets the reviewer choose a supplier and the suggested item's unit without keeping an old factor", async () => {
  await i18n.changeLanguage("ar");
  const doc = {
    id: "doc",
    number: "Inv-demo",
    files: [{ id: "file", name: "test.pdf", mime: "application/pdf", pages: 1 }],
    versions: [],
    jobs: [{ error: "invalid" }],
    status: "attention",
    draft: {
      supplierAlternatives: [{ id: "a", supplierName: "المورد التجريبي", supplierCode: "A1" }],
      items: [
        {
          name: "اختبار",
          factor: "42",
          confirmed: true,
          units: [{ unit: { nameAr: "حبة" }, conversionFactorToBase: "42" }],
          alternatives: [
            {
              id: "i",
              sku: "X1",
              name: "قهوة تجريبية",
              units: [{ unit: { nameAr: "كيلوجرام" }, isBaseUnit: true, conversionFactorToBase: "1" }],
            },
          ],
          calc: { problems: [] },
        },
      ],
      totals: {},
      errors: [],
      valid: false,
    },
  };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc)
  );
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-demo"));
  expect(await screen.findByText("حدد المورد أولًا لمطابقة الأصناف والوحدات")).toBeTruthy();
  expect(screen.queryByText(/قهوة تجريبية · X1/)).toBeNull();
  fireEvent.click(await screen.findByText(/المورد التجريبي · A1/));
  expect(screen.getByText("✓ المورد التجريبي")).toBeTruthy();
  expect((screen.getByLabelText("تأكيد الربط") as HTMLInputElement).checked).toBe(false);
  expect((screen.getByLabelText("معامل التحويل") as HTMLInputElement).value).toBe("");
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(
      path.endsWith("/csrf")
        ? { csrfToken: "test" }
        : {
            ...doc,
            draft: { ...doc.draft, supplierId: "a", romSupplier: "المورد التجريبي" },
          }
    )
  );
  fireEvent.click(screen.getByText("حفظ المورد ومطابقة البنود"));
  await screen.findByText(/قهوة تجريبية · X1/);
  fireEvent.click(screen.getByText(/قهوة تجريبية · X1/));
  expect(screen.queryByText("حبة × 42")).toBeNull();
  const factor = screen.getByLabelText("معامل التحويل") as HTMLInputElement;
  expect(factor.value).toBe("");
  fireEvent.click(screen.getByText("كيلوجرام × 1"));
  expect(factor.value).toBe("1");
  const unit = screen.getByLabelText("الوحدة") as HTMLInputElement;
  expect(unit.value).toBe("كيلوجرام");
  fireEvent.change(unit, { target: { value: "KG" } });
  expect(factor.value).toBe("");
  fireEvent.click(screen.getByText("كيلوجرام × 1"));
  expect(unit.value).toBe("KG");
  expect(factor.value).toBe("1");
  expect((screen.getByLabelText("تأكيد الربط") as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByText("invalid")).toBeNull();
});
it("shows V3 review controls, blocks review and invalidates stale confirmations on edit", async () => {
  await i18n.changeLanguage("ar");
  const doc = {
    id: "demo-v3",
    number: "Inv-v3",
    files: [{ id: "file", name: "demo.png", mime: "image/png", pages: 1 }],
    versions: [],
    jobs: [],
    status: "attention",
    draft: {
      supplierId: "a",
      schemaVersion: 3,
      pages: [{ page: 1, printedPageNumber: null, printedTotalPages: null }],
      currencyTotals: [{ currency: "USD", total: "5" }],
      items: [
        {
          name: "Demo",
          price: "0",
          confirmed: true,
          additionalBarcodes: [],
          calc: { problems: ["freeReview"], free: true },
          alternatives: [],
        },
      ],
      totals: { total: null },
      errors: ["currency", "pageUnknown"],
      valid: false,
    },
  };
  vi.mocked(workspaceFetch).mockImplementation(async path =>
    Response.json(path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc)
  );
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-v3"));
  await screen.findByText(/أُوقف حساب الإجمالي/);
  expect((screen.getByText("إتمام المراجعة") as HTMLButtonElement).disabled).toBe(true);
  const free = screen.getByLabelText("أكّد الكمية المجانية") as HTMLInputElement;
  const pages = screen.getByLabelText(/راجعت الأصل/) as HTMLInputElement;
  fireEvent.click(pages);
  fireEvent.change(screen.getByLabelText("رقم الصفحة المطبوع"), { target: { value: "1" } });
  expect(pages.checked).toBe(false);
  fireEvent.click(free);
  expect((screen.getByLabelText("تأكيد الربط") as HTMLInputElement).checked).toBe(true);
  expect(free.checked).toBe(true);
  fireEvent.change(screen.getByLabelText("الكمية"), { target: { value: "2" } });
  expect(free.checked).toBe(false);
  expect((screen.getByLabelText("تأكيد الربط") as HTMLInputElement).checked).toBe(false);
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
        path.includes("?")
          ? { settings: { enabled: true, provider: "DeepSeek" }, rows: [doc], counts: [] }
          : doc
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
it("shows only a conditional quantity hint and keeps local edits on a version conflict", async () => {
  await i18n.changeLanguage("ar");
  const doc = {
    id: "version-test",
    number: "Inv-conflict",
    version: 4,
    files: [{ id: "file", name: "demo.png", mime: "image/png", pages: 1 }],
    versions: [{ version: 4, kind: "processed_json", actor: { username: "demo" } }],
    jobs: [],
    status: "attention",
    draft: {
      date: "2026-01-01",
      schemaVersion: 3,
      pages: [{ page: 1, printedPageNumber: 1, printedTotalPages: 1 }],
      currencyTotals: [],
      items: [
        {
          name: "Demo",
          price: "46",
          quantity: "0",
          total: "11.50",
          unit: "kg",
          additionalBarcodes: [],
          calc: { problems: ["discountColumn", "quantityCheck"], quantityHint: "0.25", price: "-2" },
          alternatives: [],
        },
      ],
      totals: { total: "-7.00" },
      errors: [],
      valid: false,
    },
  };
  let posts = 0;
  vi.mocked(workspaceFetch).mockImplementation(async (path, init) => {
    if (path.includes("/auth/csrf")) return Response.json({ csrfToken: "demo" });
    if (init?.method === "POST") {
      posts++;
      return Response.json({}, { status: 409 });
    }
    return Response.json(
      path.includes("?") ? { settings: { enabled: false }, rows: [doc], counts: [] } : doc
    );
  });
  render(<InvoicePage live />);
  fireEvent.click(await screen.findByText("Inv-conflict"));
  await screen.findByText(/أُوقف حساب الإجمالي/);
  expect(screen.queryByText(/-7\.00/)).toBeNull();
  expect(screen.getAllByRole("note").some(note => note.textContent?.includes("0.25 kg"))).toBe(true);
  expect((screen.getByLabelText("الكمية") as HTMLInputElement).value).toBe("0");
  expect(screen.getByText(/راجع عمود الخصم/)).toBeTruthy();
  const date = screen.getByLabelText("التاريخ") as HTMLInputElement;
  fireEvent.change(date, { target: { value: "2026-01-03" } });
  fireEvent.click(screen.getByText("حفظ مسودة"));
  const reload = await screen.findByText("تحميل آخر نسخة");
  expect(date.value).toBe("2026-01-03");
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    fireEvent.click(reload);
    expect(date.value).toBe("2026-01-03");
    fireEvent.click(reload);
    await waitFor(() => expect(date.value).toBe("2026-01-01"));
    expect(posts).toBe(1);
  } finally {
    confirm.mockRestore();
  }
});
