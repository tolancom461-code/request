import { expect, it } from "vitest";
import i18n from "./i18n";
import { landingScreen, screens } from "./workspace-screens";

it("preloads only the landing screen permitted for this session", () => {
  const invoices = "#/purchases/invoices";
  expect(landingScreen(invoices, [])).toBeUndefined();
  expect(landingScreen(invoices, ["branch.read","request.submit"])).toBe(screens.requisitions);
  expect(landingScreen(invoices, ["invoice.workspace"])).toBe(screens.invoices);
  expect(landingScreen("#/admin/audit", ["warehouse.inspect"])).toBe(screens.inspect);
  expect(landingScreen("#/admin/audit", ["admin.manage"])).toBe(screens.audit);
  expect(landingScreen("#dashboard", ["reports.view"])).toBeUndefined();
  expect(landingScreen("#/manager/requisitions", ["request.review"])).toBe(screens.manager);
  expect(landingScreen("#/manager/requisitions/"+crypto.randomUUID()+"/review", ["request.review"])).toBe(screens.managerDetail);
});

it("registers feature dictionaries when needed and keeps all three languages available offline", async () => {
  const keys = ["report.title","setup.title","purchasing.referencePrice","h.importManagement"];
  const value = (lang:string,key:string) => i18n.getResource(lang,"translation",key);
  expect(keys.map(k=>value("ar",k))).toEqual([undefined,undefined,undefined,undefined]);
  const pending = landingScreen("", ["branch.read","request.submit"])!();
  expect(screens.requisitions()).toBe(pending);
  await pending;
  expect(keys.map(k=>value("ar",k))).toEqual([undefined,undefined,undefined,undefined]);
  await screens.reports();
  expect(value("en","report.title")).toBe("Operational reporting");
  expect(value("ar","setup.title")).toBeUndefined();
  await screens.items();
  await screens.admin();
  for (const lang of ["ar","en","ur"]) {
    for (const key of [...keys,"reports","historicalRecords","automaticWarehouseHandoff"])
      expect(value(lang,key),lang+" "+key).toBeTruthy();
  }
});
