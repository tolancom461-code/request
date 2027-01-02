import {it,vi,expect} from "vitest";
import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import Training from "./training";
import {cacheable,workspaceFetch} from "../../workspace-store";
import {resolveWorkspaceAccess} from "../../workspace-access";
import i18n from "../../i18n";

vi.mock("../../workspace-store",async orig=>({...await orig<typeof import("../../workspace-store")>(),workspaceFetch:vi.fn()}));
const system={name:"Lab",company:"Demo",profile:{mode:"browser"},revision:1,enabled:true,id:"lab",lessons:[]};
const lib={fields:["session","company"],scenarios:["normal","company"],sample:{session:"OK",company:"TEST"},systems:[system],admin:false};
const button=(name:string|RegExp)=>screen.getByRole("button",{name});
it("restricts the training lab to authorized online users",async()=>{
  const path="#/warehouse/training";
  for(const role of ["system_admin","warehouse_manager"])expect(resolveWorkspaceAccess(path,["purchase.assign"],[role]).path).toBe(path);
  expect(resolveWorkspaceAccess(path,["purchase.assign"],["data_entry"]).path).toBeUndefined();
  expect(cacheable("/api/v1/operations/training")).toBe(false);
  vi.mocked(workspaceFetch).mockClear();
  render(<Training live={false}/>);
  expect(workspaceFetch).not.toHaveBeenCalled();
});
it("keeps media local and only submits selected field ids, method and times",async()=>{
  await i18n.changeLanguage("ar");
  const writes:string[]=[];
  vi.mocked(workspaceFetch).mockImplementation(async(path,opt)=>{
    if(path.endsWith("/csrf"))return Response.json({csrfToken:"example"});
    if(opt?.method==="POST"){
      writes.push(String(opt.body));
      return Response.json({systemId:"lab"});
    }
    return Response.json(lib);
  });
  const {container}=render(<Training live/>);
  fireEvent.click(await screen.findByRole("button",{name:/درس جديد/}));
  expect(screen.queryByText(/نظام اختبار/)).toBeNull();
  fireEvent.click(button("فيديو محلي"));
  expect(container.querySelector("input[type=file]")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(container.querySelector("input[type=file]")).not.toBeNull();
  fireEvent.click(button("محاكاة على الشاشة"));
  fireEvent.click(button("صلاحية الجلسة"));
  fireEvent.click(button("الشركة"));
  fireEvent.click(button("حفظ إصدار جديد"));
  await waitFor(()=>expect(writes).toHaveLength(1));
  expect(JSON.parse(writes[0]).command.lesson).toEqual({source:"demo",steps:lib.fields.map(source=>({
    source,target:source,via:"browser",second:expect.any(Number)
  }))});
});
it("allows only the manual owner to advance, and cannot grant early approval",async()=>{
  await i18n.changeLanguage("ar");
  const row={id:"v",version:1,status:"reviewed",own:false,author:{username:"Teacher"},
    steps:{steps:[],source:"guide"},rehearsal:{passed:[],cursor:0,state:"manual",scenario:"normal"}};
  vi.mocked(workspaceFetch).mockImplementation(async()=>Response.json({...lib,systems:[{...system,lessons:[row]}]}));
  render(<Training live/>);
  await screen.findByText("إيقاف الاختبار");
  expect(screen.queryByText("تنفيذ خطوة")).toBeNull();
  expect(screen.queryByText("اعتماد إصدار التدريب")).toBeNull();
  expect(screen.queryByText("استلام التحكم")).toBeNull();
});
