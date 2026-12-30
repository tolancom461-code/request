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
it("opens on Create, skips purchasing available ingredients and saves the chef decision inline", async () => {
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
        : { ...data, family: data.id, version: 1, photos: [], tasting: "", state: "ready", revision: 1 };
      return Response.json(recipe);
    }
    throw Error(url);
  });
  render(<ChefPage section="recipes" live />);
  expect((await button(/إنشاء/)).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText("الكل")).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("مثال برجر الدجاج"), { target: { value: "الطبق" } });
  await press(/إضافة مكوّن/);
  await press("اختيار");
  await press("إضافة للرسبي");
  await press("حفظ ومتابعة");
  await button("بدء التجربة الفعلية");
  expect(screen.queryByText("تصوير")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  await button("إرسال لمدير المستودع");
  fireEvent.click(screen.getByRole("checkbox"));
  await press("بدء التجربة الفعلية");
  await screen.findByText("تصوير");
  fireEvent.change(screen.getByLabelText("ملاحظات التجربة"), { target: { value: "جاهزة" } });
  await press("اعتماد الوجبة");
  await button("تعديل الرسبي");
  expect(recipe.state).toBe("approved");
  expect(recipe.tasting).toBe("جاهزة");
  expect(calls.map(s => s.split("/").pop())).toEqual(["recipes", "taste", "taste"]);
  expect(document.querySelector("dialog")).toBeNull();
  await press("التستات");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /معتمد/ }).getAttribute("aria-pressed")).toBe("true")
  );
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
      return sent.length === 1 ? Response.json({ error: "invalid" }, { status: 400 })
        : Response.json({ id: "photo", url: "/fixture" });
    }
    throw Error(url);
  });
  render(<ChefPage section="recipes" live />);
  await press(/إضافة مكوّن/);
  await press("مكوّن جديد");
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
