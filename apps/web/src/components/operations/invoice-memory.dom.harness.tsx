import {it,expect,vi} from "vitest";
import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import LearningMemory from "./invoice-memory";
import {resolveWorkspaceAccess} from "../../workspace-access";
import {workspaceFetch,cacheable} from "../../workspace-store";
import i18n from "../../i18n";
vi.mock("../../workspace-store",async original=>({...await original<typeof import("../../workspace-store")>(), workspaceFetch:vi.fn()}));
it("restricts learning to managers and admins with purchase.assign, online only",async()=>{
  const route="#/warehouse/memory";
  for (const role of ["warehouse_manager","system_admin"])
    expect(resolveWorkspaceAccess(route,["purchase.assign"],[role]).path).toBe(route);
  expect(resolveWorkspaceAccess(route,["purchase.assign"],["data_entry"]).path).toBeUndefined();
  expect(resolveWorkspaceAccess(route,["invoice.workspace"],["warehouse_manager"]).path).not.toBe(route);
  expect(cacheable("/api/v1/invoices/memory/queue")).toBe(false);
  vi.mocked(workspaceFetch).mockClear();
  render(<LearningMemory live={false}/>);
  expect(workspaceFetch).not.toHaveBeenCalled();
});
it("requires a positive factor, chooses a unit, then submits only the explicitly selected group",async()=>{
  await i18n.changeLanguage("ar");
  const refs=[1,2].map(n=>({invoiceId:"d"+n,position:1,version:n,number:"N"+n,date:"2026-12-10"}));
  const row={supplier:"المورد",supplierId:"S",key:"key",name:"صنف",refs};
  const writes:any[]=[];
  vi.mocked(workspaceFetch).mockImplementation(async(path,opt)=>{
    if(path.includes("/csrf"))return Response.json({csrfToken:"x"});
    if(path.includes("/decide")){writes.push(JSON.parse(String(opt?.body)));return Response.json({lines:2})}
    if(path.includes("/detail"))return Response.json({files:[],line:{name:"صنف"},items:[{id:"m",sku:"M01",base:"حبة",
      nameAr:"حليب",last:"10",date:"2026-11-01",itemUnits:[{unitId:"u",unit:{nameAr:"حبة"},conversionFactorToBase:1}]}]});
    return Response.json({rows:[row],count:2,groups:1})
  });
  render(<LearningMemory live/>);
  fireEvent.click(await screen.findByText("صنف"));
  fireEvent.click(await screen.findByText("M01"));
  const approve=screen.getByText("اعتماد المطابقة") as HTMLButtonElement;
  expect(approve.disabled).toBe(true);
  fireEvent.click(screen.getByText("حبة × 1"));
  fireEvent.click(screen.getByRole("checkbox"));
  expect(approve.disabled).toBe(false);
  fireEvent.click(approve);
  await waitFor(()=>expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({targets:refs.map(({version,invoiceId,position})=>({version,invoiceId,position})),state:"approved",mapping:{itemId:"m",unit:"حبة",factor:"1"}});
  expect(await screen.findByText("حُفظ القرار")).toBeTruthy();
});
it("resumes the selected supplier, waits for approval and advances to the following imported line",async()=>{
  await i18n.changeLanguage("ar");
  const writes:any[]=[];
  let rows=[1,2,3].map(n=>({key:"k"+n,supplier:"مورد",supplierId:"s",name:"بند"+n,imported:true,
    refs:[{invoiceId:"d"+n,position:n,version:1,number:"N"+n,date:"2026-12-10"}]}));
  vi.mocked(workspaceFetch).mockImplementation(async(path,opt)=>{
    if(path.includes("/csrf"))return Response.json({csrfToken:"x"});
    if(path.includes("/stats"))return Response.json({totals:{matched:0,total:3,pending:3,imported:3},suppliers:[{id:"s",name:"مورد",imported:3}]});
    if(path.includes("/decide")){
      const body=JSON.parse(String(opt?.body));writes.push(body);
      rows=rows.filter(r=>r.refs[0].invoiceId!==body.targets[0].invoiceId);
      return Response.json({lines:1});
    }
    if(path.includes("/detail"))return Response.json({files:[],line:{name:"اسم"},suggestion:{unit:"حبة",itemId:"a",factor:"1"},
      items:[{id:"a",base:"حبة",nameAr:"حليب",itemUnits:[],sku:"milk"}]});
    return Response.json({rows,count:rows.length,groups:rows.length});
  });
  const desk=render(<LearningMemory live scope="local-a"/>);
  fireEvent.click(await screen.findByRole("button",{name:/مقترحات مستوردة/}));
  fireEvent.change(screen.getByLabelText("المورد"),{target:{value:"s"}});
  fireEvent.click(await screen.findByText("بند2"));
  await screen.findByText("milk");
  expect(writes).toHaveLength(0);
  desk.unmount();
  const other=render(<LearningMemory live scope="local-b"/>);
  expect(screen.queryByText("استكمال التدريب")).toBeNull();
  other.unmount();
  render(<LearningMemory live scope="local-a"/>);
  fireEvent.click(screen.getByText("استكمال التدريب"));
  await screen.findByText("milk");
  expect(screen.getByText(/N2 · #2/)).toBeTruthy();
  fireEvent.click(screen.getByText("اعتماد والتالي"));
  await screen.findByText(/N3 · #3/);
  await screen.findByText("milk");
  fireEvent.click(screen.getByRole("button",{name:"صنف غير موجود"}));
  await screen.findByText("حُفظ القرار");
  expect(writes.map(w=>w.state)).toEqual(["approved","missing"]);
  expect(writes[0].mapping).toEqual({itemId:"a",unit:"حبة",factor:"1"});
  expect(writes[1].mapping).toBeUndefined();
  expect((screen.getByLabelText("المورد") as HTMLSelectElement).value).toBe("s");
});
