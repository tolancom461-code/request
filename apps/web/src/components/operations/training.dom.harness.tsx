import {it,vi,expect} from "vitest";
import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import Training from "./training";
import * as capture from "./training-observe";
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
it("sends nothing until watched fields are reviewed and explicitly saved",async()=>{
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
  const observer=vi.spyOn(capture,"observe").mockImplementation(async(_file,_signal,progress)=>{
    progress({marks:[{field:"company",second:8},{field:"session",second:1}],skipped:1,frames:4,total:0});
  });
  const original=Object.getOwnPropertyDescriptor(navigator,"mediaDevices");
  Object.defineProperty(navigator,"mediaDevices",{value:{getDisplayMedia:vi.fn()},configurable:true});
  try{
    render(<Training live/>);
    fireEvent.click(await screen.findByRole("button",{name:/درس جديد/}));
    fireEvent.click(button("مشاهدة تبويب"));
    expect(screen.queryByText("اختيار تبويب التدريب")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(observer).not.toHaveBeenCalled();
    fireEvent.click(button("اختيار تبويب التدريب"));
    const apply=await screen.findByText("تطبيق الخطوات بعد المراجعة");
    expect((button("حفظ إصدار جديد") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(apply);
    expect(writes).toHaveLength(0);
    fireEvent.click(button("حفظ إصدار جديد"));
    await waitFor(()=>expect(writes).toHaveLength(1));
    expect(JSON.parse(writes[0]).command.lesson).toEqual({source:"watch",steps:lib.fields.map((source,i)=>({
      source,target:source,via:"browser",second:i?8:1
    }))});
  }finally{
    if(original)Object.defineProperty(navigator,"mediaDevices",original);
    else Reflect.deleteProperty(navigator,"mediaDevices");
    observer.mockRestore();
  }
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
