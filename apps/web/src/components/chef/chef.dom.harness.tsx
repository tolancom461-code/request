import { beforeEach, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { workspaceFetch } from "../../workspace-store";
import i18n from "../../i18n";
import ChefPage from "./chef";
import { imageUploadFile } from "../upload-file";

vi.mock("../../workspace-store", async orig => ({
  ...(await orig<typeof import("../../workspace-store")>()),
  workspaceFetch: vi.fn(),
}));
const branch = { id: "one", nameAr: "الفرع الأول" },
  item = { id: "a", nameAr: "بطاطس", unit: "كيلو", sku: "T1" };
const work = { categories: [], units: [], photos: [], trials: [] };
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
beforeEach(async () => {
  await i18n.changeLanguage("ar");
  vi.stubGlobal("scrollTo", vi.fn());
});
it("opens on Create and sends every ingredient for inspection before tasting", async () => {
  let recipe: any = null;
  const calls: string[] = [];
  vi.mocked(workspaceFetch).mockImplementation(async (url, init) => {
    if (url.endsWith("csrf")) return Response.json({ csrfToken: "token" });
    if (url.endsWith("branches")) return Response.json([branch]);
    if (url.includes("catalog?")) return Response.json({ total: 1, rows: [item] });
    if (url.endsWith("/work")) return Response.json({ ...work, recipes: recipe ? [recipe] : [] });
    if (init?.method === "POST") {
      calls.push(url);
      const data = JSON.parse(String(init.body));
      recipe = recipe
        ? { ...recipe, ...data, revision: recipe.revision + 1 }
        : { ...data, family: data.id, version: 1, photos: [], tasting: "", state: "checking", revision: 1 };
      return Response.json(recipe);
    }
    throw Error(url);
  });
  render(<ChefPage section="recipes" live />);
  expect((await button(/إنشاء/)).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText("الكل")).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("مثال برجر الدجاج"), { target: { value: "الطبق" } });
  await press(/أصناف متوفرة/);
  await press("اختيار");
  await press("حفظ المكوّن");
  await press("حفظ الوجبة وإرسالها للمستودع");
  await button("التستات");
  expect(screen.queryByText("تصوير")).toBeNull();
  expect(screen.queryByText("اعتماد الوجبة")).toBeNull();
  expect(recipe.lines[0].id).toBe("a");
  expect(calls.map(s => s.split("/").pop())).toEqual(["recipes"]);
  await press("التستات");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /بانتظار الفحص/ }).getAttribute("aria-pressed")).toBe("true")
  );
});
it("requires an explicit zero and sends each inspected line to the manager", async () => {
  const posted: any[] = [];
  vi.mocked(workspaceFetch).mockImplementation(async (url, init) => {
    if (url.endsWith("csrf")) return Response.json({ csrfToken: "t" });
    if (init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return Response.json({});
    }
    return Response.json({
      ...work,
      rows: [
        {
          id: "order",
          number: "TST-1",
          state: "checking",
          recipe: { branch, name: "طبق", version: 1, revision: 1 },
          lines: [{ id: "a", market: "بطاطس", qty: 2, unit: "كيلو" }],
        },
      ],
    });
  });
  render(<ChefPage section="worker" live />);
  await press(/TST-1/);
  await press("حفظ وإرسال لمدير المستودع");
  expect(posted).toHaveLength(0);
  expect(document.querySelector('[aria-invalid="true"]')).toBeTruthy();
  expect(screen.getByText(/أدخل الكمية لكل مكوّن/)).toBeTruthy();
  await press("غير المفحوصة فقط");
  fireEvent.change(screen.getByLabelText("المتوفر بالمستودع"), { target: { value: "0" } });
  expect(screen.getByText("تم فحص 1 من 1")).toBeTruthy();
  expect(screen.queryByText(/أدخل الكمية لكل مكوّن/)).toBeNull();
  expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
  await press("حفظ وإرسال لمدير المستودع");
  await waitFor(() => expect(posted[0]?.lines).toEqual([{ id: "a", stock: 0, stockUnit: "كيلو" }]));
});
it("keeps a completed task out of the inbox until its next revision arrives", async () => {
  const order = {
    id: "shop-order", number: "TST-4", state: "shopping",
    recipe: { branch, name: "طبق", version: 1, revision: 3 },
    lines: [{ id: "a", market: "بطاطس", buy: 1, buyUnit: "كيلو" }],
  };
  vi.mocked(workspaceFetch).mockImplementation(async (url, init) => {
    if (url.endsWith("csrf")) return Response.json({ csrfToken: "t" });
    if (init?.method === "POST") return Response.json({ revision: 4 });
    return Response.json({ ...work, suppliers: [], rows: [order] });
  });
  render(<ChefPage section="agent" live />);
  await press(/TST-4/);
  await press("تم الشراء");
  await press("حفظ نتيجة الشراء");
  await screen.findByText("تم الحفظ");
  expect(screen.queryByRole("button", { name: /TST-4/ })).toBeNull();
  order.recipe.revision = 5;
  await press("تحديث");
  await button(/TST-4/);
});
it("corrects a JPEG named PNG in the new ingredient form and reports file errors separately", async () => {
  const sent: File[] = [];
  vi.mocked(workspaceFetch).mockImplementation(async (url, init) => {
    if (url.endsWith("csrf")) return Response.json({ csrfToken: "token" });
    if (url.endsWith("branches")) return Response.json([branch]);
    if (url.includes("catalog?")) return Response.json({ total: 1, rows: [item] });
    if (url.endsWith("/work")) return Response.json({ ...work, recipes: [] });
    if (url.endsWith("/photo")) {
      sent.push((init!.body as FormData).get("file") as File);
      return sent.length === 1
        ? Response.json({ error: "invalid" }, { status: 400 })
        : Response.json({ id: "photo", url: "/fixture" });
    }
    throw Error(url);
  });
  render(<ChefPage section="recipes" live />);
  fireEvent.change(await screen.findByPlaceholderText("مثال برجر الدجاج"), { target: { value: "وجبة" } });
  await press(/أصناف جديدة/);
  const input = screen.getByLabelText("رفع صورة");
  const upload = (file: File) => fireEvent.change(input, { target: { files: [file] } });
  upload(new File(["damaged"], "bad.png", { type: "image/png" }));
  await screen.findByText(/تعذّر رفع الصورة/);
  expect(screen.queryByText(/المورد الداخلي/)).toBeNull();
  const original = new File([new Uint8Array([255, 216, 255, 224, 0, 16])], "test.png", { type: "image/png" });
  upload(original);
  await screen.findByText("تم حفظ الصورة");
  expect(sent[1].type).toBe("image/jpeg");
  expect(sent[1].name).toBe("test.jpeg");
  expect(sent[1].size).toBe(original.size);
  expect(original.name).toBe("test.png");
});
it("corrects mislabeled PNG and WebP and leaves unknown files for server validation", async () => {
  const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "a.jpg", { type: "image/jpeg" });
  expect((await imageUploadFile(png)).type).toBe("image/png");
  const webp = new File(["RIFF0000WEBP"], "b.jpg", { type: "image/jpeg" });
  expect((await imageUploadFile(webp)).type).toBe("image/webp");
  const other = new File(["RIFF0000WAVE"], "c.wav");
  expect(await imageUploadFile(other)).toBe(other);
});
it("does not post a trial order offline", async () => {
  const before = vi.mocked(workspaceFetch).mock.calls.length;
  render(<ChefPage section="warehouse" live={false} />);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(vi.mocked(workspaceFetch).mock.calls.length).toBe(before);
});

it("opens the correct meal after named receipt, then submits results and photos without an approval button", async () => {
  const order = {
    id: "o",
    recipeId: "r",
    state: "receipt",
    number: "TST-3",
    lines: [],
    canReceive: true,
    recipe: { branch, name: "وجبة", revision: 4, version: 1 },
  };
  let state = "receipt";
  const actions: string[] = [];
  vi.mocked(workspaceFetch).mockImplementation(async (url, init) => {
    if (url.endsWith("csrf")) return Response.json({ csrfToken: "t" });
    if (url.endsWith("branches")) return Response.json([branch]);
    if (url.endsWith("/work"))
      return Response.json({
        ...work,
        recipes: [
          {
            ...order.recipe,
            id: "r",
            state,
            canReceive: true,
            family: "r",
            purchase: { ...order, chefId: "chef" },
            lines: [],
            photos: ["p"],
            tasting: "",
            revision: 5,
          },
        ],
      });
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      actions.push(body.action || body.state);
      state = body.action === "receive" ? "testing" : body.state;
      return Response.json({ revision: 6 });
    }
    return Response.json({ ...work, rows: [order] });
  });
  render(<ChefPage section="purchases" live />);
  await press(/TST-3/);
  expect(screen.queryByText("تصوير")).toBeNull();
  await press(/تم استلام المكونات/);
  await screen.findByText("تصوير");
  fireEvent.change(screen.getByLabelText("ملاحظات التجربة"), { target: { value: "ناجحة" } });
  expect(screen.queryByText(/أضف نتائج التجربة وصورة/)).toBeNull();
  await press(/حفظ النتيجة وإرسالها/);
  await waitFor(() => expect(actions).toEqual(["receive", "review"]));
  expect(screen.queryByText("اعتماد نهائي")).toBeNull();
});
