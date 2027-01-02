import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { InvoiceSplit } from "./invoice-split";
import { Variances } from "./variances";
import { workspaceFetch, cacheable } from "../../workspace-store";
import i18n from "../../i18n";
vi.mock("../../workspace-store",async orig=>({...await orig<typeof import("../../workspace-store")>(),workspaceFetch:vi.fn()}));

it("SP-006 keeps manager evidence and policies out of offline caches",()=>{
  for(const suffix of ["","?page=1","/outside","/sheet?id=1","/policy","/decision"])
    expect(cacheable("/api/v1/operations/variances"+suffix)).toBe(false);
});
it("allocates 60 and 40, showing the outside reason only when needed",async()=>{
  await i18n.changeLanguage("ar");
  const submit=vi.fn();
  const doc={id:"test",version:5,purchaseDraft:{snapshot:{supplierId:"s",lines:[{
    itemId:"i",position:1,name:"Test",baseQuantity:"100",base:"kg",unitCost:"6",baseId:"u"
  }]}}};
  const option=(n:string,quantity:string)=>({sheetId:n,sheetLineId:n,itemId:"i",unitId:"u",supplierId:"s",quantity,received:"0",number:n});
  vi.mocked(workspaceFetch).mockImplementation(async()=>Response.json({version:5,options:[option("a","60"),option("b","40")]}));
  render(<InvoiceSplit doc={doc} disabled={false} confirm="OK" submit={submit}/>);
  const select=await screen.findByLabelText("قائمة الشراء 1");
  const ok=screen.getByText("OK") as HTMLButtonElement;
  expect(ok.disabled).toBe(true);
  fireEvent.change(select,{target:{value:"a:a"}});
  expect(screen.getByText("خارج القوائم 40")).toBeTruthy();
  fireEvent.change(select,{target:{value:"b:b"}});
  expect(ok.disabled).toBe(false);
  const second=screen.getByDisplayValue("40");
  fireEvent.change(second,{target:{value:"41"}});
  expect(ok.disabled).toBe(true);
  fireEvent.change(second,{target:{value:"40"}});
  fireEvent.click(ok);
  expect(submit).toHaveBeenCalledWith({parts:[{position:1,quantity:"60",sheetId:"a",lineKey:"a"},{position:1,quantity:"40",sheetId:"b",lineKey:"b"}]});
});
it("opens the selected sheet and shows the buyer, split effects and reason before saving",async()=>{
  await i18n.changeLanguage("ar");
  const writes:unknown[]=[];
  vi.mocked(workspaceFetch).mockImplementation(async(path,opt)=>{
    if(path.includes("/csrf"))return Response.json({csrfToken:"x"});
    if(opt?.method==="POST"){writes.push(JSON.parse(String(opt.body)));return Response.json({repeated:false});}
    if(path.includes("/sheet?"))return Response.json({rows:[{name:"حليب",supplier:"شركة",sheetId:"s",sheetLineId:"l",target:"s:l",
      request:"REQ",branch:"اختبار",number:"PUR",unit:"حبة",quantity:"10",actual:"8",amount:"96",diff:"-2",status:"shortage",
      marks:[{id:"a",agent:"BUY",event:{status:"purchased"}}],proofs:[],history:[],fingerprint:"abc",pending:true,options:["close"],
      priceEffect:"16",quantityEffect:"-20",unitDelta:"2",priceChanged:true}]});
    return Response.json({sheets:[{id:"s",number:"PUR",supplier:{supplierName:"شركة"}}]});
  });
  render(<Variances back={()=>{}}/>);
  fireEvent.click(await screen.findByText(/حليب · حبة/));
  expect(screen.getByText("-20")).toBeTruthy();expect(screen.getByText("16")).toBeTruthy();
  const save=screen.getByText("حفظ القرار") as HTMLButtonElement;
  fireEvent.change(screen.getByLabelText("القرار"),{target:{value:"close"}});
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByPlaceholderText("السبب والتفاصيل"),{target:{value:"verified"}});
  fireEvent.click(save);
  await waitFor(()=>expect(writes).toMatchObject([{sheetId:"s",lineKey:"l",note:"verified",action:"close",fingerprint:"abc"}]));
});
