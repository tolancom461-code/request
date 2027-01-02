import {describe,it,expect} from "vitest";
import {D,splitCosts,variance,type Plan,plans} from "../apps/api/src/purchase-variance.js";

describe("SP-006 invoice matching",()=>{
  const plan=(id:string)=>({sheetId:id,sheetLineId:id,itemId:"i",unitId:"u"} as Plan);
  const cost={id:"cost",position:1,itemId:"i",baseUnitId:"u",baseQuantity:"100",netAmount:"35"};
  const part=(id:string,quantity:string)=>({position:1,sheetId:id,lineKey:id,quantity});
  const proof=(quantity:string,net:string,supplierId="s")=>({quantity,net,supplierId});
  it("17 splits between two lists without duplicating the invoice",()=>{
    const r=splitCosts([cost],[plan("a"),plan("b")],[part("a","60"),part("b","40")]);
    expect(r.result.map(p=>String(p.net))).toEqual(["21","14"]);
    expect(r.outside.size).toBe(0);
    expect(variance("200","5","s",[proof("180","900"),proof("20","100")],["purchased"])).toMatchObject({status:"matched",needsDecision:false});
  });
  it("conserves all fractional amounts including the final rounded remainder",()=>{
    const names=["a","b","c"];
    const r=splitCosts([{...cost,baseQuantity:"3",netAmount:"1"}],names.map(plan),names.map(id=>part(id,"1")));
    expect(r.result.reduce((s,p)=>s.plus(String(p.net)),new D(0)).eq(1)).toBe(true);
  });
  it("requires a reason for unallocated quantities and refuses wrong targets",()=>{
    const split=(parts:ReturnType<typeof part>[],reason?:string)=>splitCosts([cost],[plan("a")],parts,reason);
    expect(()=>split([part("a","80")])).toThrow();
    expect(split([part("a","80")],"extra").outside.has("cost")).toBe(true);
    for(const invalid of [[part("a","101")],[part("other","100")],[part("a","20"),part("a","80")]])expect(()=>split(invalid,"x")).toThrow();
    expect(()=>splitCosts([{...cost,baseUnitId:"pack"}],[plan("a")],[part("a","100")])).toThrow();
    expect(plans({id:"a",number:"1",supplierId:"s",snapshot:[{name:"legacy"}]})).toEqual([]);
  });
  it("18 checks independent quantity limits and monetary cap without dividing by zero",()=>{
    const limit={shortage:"2",surplus:"5",ceiling:"20"};
    expect(variance("100","8","s",[proof("103","824")],["purchased"],limit)).toMatchObject({status:"surplus",percent:"3",within:false,value:"24",needsDecision:true});
    expect(variance("100","8","s",[proof("102","816")],["purchased"],limit).within).toBe(true);
    expect(variance("100","8","s",[proof("97","776")],["purchased"],limit).within).toBe(false);
    expect(variance("0",null,"s",[proof("10","120")],[],limit)).toMatchObject({status:"outside",percent:null,estimated:null,priceEffect:null});
  });
  it("20 separates agent statements from proof and a different supplier",()=>{
    expect(variance("10",null,"s",[],["purchased"]).status).toBe("waiting");
    expect(variance("10",null,"s",[],["unavailable"]).status).toBe("missing");
    expect(variance("10",null,"s",[proof("10","120","other")],[])).toMatchObject({unmarked:true,supplierChanged:true,priceEffect:null,needsDecision:true});
  });
  it("does not mistake lower spend due to a shortage for savings",()=>{
    expect(variance("10","10","s",[proof("8","96")],["purchased"])).toMatchObject({estimated:"100",amount:"96",priceEffect:"16",quantityEffect:"-20",unitDelta:"2",diff:"-2"});
  });
});
