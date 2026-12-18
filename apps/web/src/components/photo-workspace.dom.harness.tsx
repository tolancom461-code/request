import { afterEach, expect, test, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import i18n from "../i18n";
import { clearPages } from "../data-pages";
import { current, discardWork, listWork, rememberWorkspace, revokeWorkspace, syncWork } from "../workspace-store";
import { pages } from "../offline-db";
import PhotoWorkspace from "./photo-workspace";

const scope = "f".repeat(64);
const branch = crypto.randomUUID();
const item = crypto.randomUUID();
const path = "/api/v1/item-photos/branches";
const catalogPath = path+"/"+branch;
const run = (online:boolean) => render(<I18nextProvider i18n={i18n}>
  <PhotoWorkspace online={online} pending={[]}/>
</I18nextProvider>);
afterEach(async ()=>{
  revokeWorkspace();
  await pages.bulkDelete([scope+":"+path,scope+":"+catalogPath]);
  for (const work of await listWork(scope)) await discardWork(work.key);
  vi.unstubAllGlobals();
});

test("filters the assigned catalog, restores offline and queues a camera photo until server confirmation",async ()=>{
  await i18n.changeLanguage("en");
  const user = userEvent.setup();
  const names = {nameAr:"أرز",nameEn:"Rice",nameUr:null};
  const rice = {...names,sku:"S1",id:item,categoryId:"c",barcode:"123",imageUrl:null,imageObjectKey:null};
  const json = (data:unknown) => Response.json(data);
  const http = vi.fn(async (url:RequestInfo|URL,init?:RequestInit)=>{
    if (url === path) return json([{id:branch,code:"ABC",nameAr:"فرع",nameEn:"North"}]);
    if (url === catalogPath) return json({
      categories:[{id:"c",code:"CAT-01",nameEn:"Food",nameAr:"طعام",itemCount:2}],
      items:[rice,{...rice,id:"second",nameEn:"Salt",sku:"S2",barcode:null,imageObjectKey:"items/salt.webp"}],
    });
    if (url === "/api/v1/auth/csrf") return json({csrfToken:"test"});
    if (url === catalogPath+"/items/"+item+"/image" && init?.method==="POST") return json({imageObjectKey:"items/rice.webp"});
    throw new Error("Unexpected endpoint "+url);
  });
  vi.stubGlobal("fetch",http);
  vi.stubGlobal("URL",class extends URL {
    static createObjectURL() { return "blob:photo"; }
    static revokeObjectURL() {}
  });
  current.scope=scope;
  current.connected=true;
  rememberWorkspace({id:"a", username:"photo", permissions:["item.photos.manage"], workspaceScope:scope});
  async function selectBranch() {
    await user.click(await screen.findByRole("combobox"));
    await user.click(await screen.findByRole("option",{name:/North/}));
    await screen.findByText("Rice");
  }
  const view = run(true);
  await selectBranch();
  await user.click(screen.getByRole("button",{name:/Without photos/}));
  expect(screen.queryByText("Salt")).toBeNull();
  await user.type(screen.getByRole("searchbox"),"x");
  expect(screen.queryByText("Rice")).toBeNull();
  await waitFor(async ()=>expect(await pages.get(scope+":"+catalogPath)).toBeTruthy());
  view.unmount();
  clearPages();
  current.connected=false;
  http.mockClear();
  run(false);
  await selectBranch();
  await user.click(screen.getByText("Rice"));
  const dialog=within(screen.getByRole("dialog"));
  expect(dialog.getByText(/every branch/)).toBeTruthy();
  expect(dialog.queryByRole("button",{name:/remove/i})).toBeNull();
  await user.upload(dialog.getByLabelText("Take a photo"),new File(["shot"],"shot.jpg",{type:"image/jpeg"}));
  await user.click(dialog.getByRole("button",{name:"Save"}));
  await waitFor(async ()=>expect(await listWork(scope)).toHaveLength(1));
  expect(http).not.toHaveBeenCalled();
  current.connected=true;
  await syncWork(scope,new AbortController().signal);
  expect(http.mock.calls[1]?.[0]).toBe(catalogPath+"/items/"+item+"/image");
  expect(http.mock.calls[1]?.[1]?.body).toBeInstanceOf(FormData);
  expect(await listWork(scope)).toHaveLength(0);
});
