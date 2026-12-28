import { I18nextProvider } from "react-i18next";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import i18n from "../i18n";
import { AdministrationWorkspace } from "./admin";

test("supplier card saves an alias independently, protects learned names and disables changes offline", async () => {
  await i18n.changeLanguage("ar");
  const user = userEvent.setup();
  const changes: unknown[] = [];
  const learned = { id: "learned", name: "متجر تجريبي", ruleId: "rule" };
  const extra = { id: "manual", name: "Test Shop", ruleId: null };
  const supplier = { id: "s1", supplierCode: "S1", status: "active", supplierName: "تجربة", aliases: [learned] as Array<{ id: string; name: string; ruleId: string | null }> };
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/auth/csrf")) return Response.json({ csrfToken: "test" });
    if (init?.method === "POST" && path.endsWith("/admin/suppliers/s1/aliases")) {
      const body = JSON.parse(String(init.body));
      changes.push(body);
      supplier.aliases = body.name ? [learned, extra] : [learned];
      return Response.json(supplier.aliases);
    }
    return Response.json({ items: [supplier], page: 1, totalPages: 1, total: 1, pageSize: 15 });
  }));
  const app = (live: boolean) => <I18nextProvider i18n={i18n}>
    <AdministrationWorkspace path="#/admin/suppliers" online live={live} />
  </I18nextProvider>;
  const view = render(app(true));
  await user.click(await screen.findByRole("button", { name: i18n.t("manage") }));
  const card = within(await screen.findByRole("dialog"));
  expect(card.getByText(learned.name)).toBeTruthy();
  expect(card.queryByRole("button", { name: i18n.t("removeAlias") })).toBeNull();
  await user.type(card.getByLabelText(i18n.t("newAlias")), extra.name);
  await user.click(card.getByRole("button", { name: i18n.t("saveAlias") }));
  await card.findByText(extra.name);
  expect(card.getByDisplayValue(supplier.supplierName)).toBeTruthy();
  await user.click(card.getByRole("button", { name: i18n.t("removeAlias") }));
  await user.click(card.getByRole("button", { name: i18n.t("confirm") }));
  await waitFor(() => expect(card.queryByText(extra.name)).toBeNull());
  expect(changes).toEqual([{ name: extra.name }, { remove: extra.id }]);
  view.rerender(app(false));
  expect(card.getByLabelText(i18n.t("newAlias"))).toHaveProperty("disabled", true);
});
