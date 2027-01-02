import {afterEach,expect,it,vi} from "vitest";
import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import {classifyFrame,samples,transitions} from "./training-extract";
import * as capture from "./training-observe";
import {Observer} from "./training-observer";
import i18n from "../../i18n";

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()});

it("keeps only known labels and suppresses sensitive frames, ambiguity and repeats",()=>{
  for(const text of ["اسم المستخدم","كَلِمَةُ المـرور","Sign-in","API key","OTP","••••","user@example.test","رمز التحقق"])
    expect(classifyFrame("Quantity\n"+text)).toEqual({blocked:true,fields:[]});
  const next=transitions();
  expect(next(classifyFrame("اسم الشركة\nرمز المورد"))).toBeUndefined();
  expect(next(classifyFrame("اسم الشركة\nرمز المورد\nسعر الوحدة"))).toBe("price");
  expect(next(classifyFrame("سعر الوحدة"))).toBeUndefined();
  expect(next(classifyFrame("Verify attachment"))).toBe("verify");
  expect(classifyFrame("Unit Price")).toEqual({blocked:false,fields:["price"]});
  expect(classifyFrame("معاينة طلب عرض السعر")).toEqual({blocked:false,fields:["preview"]});
  expect(classifyFrame("Supplier <script>private content</script>")).toEqual({blocked:false,fields:["supplier"]});
});
it("bounds sampling and rejects invalid or long recordings",()=>{
  for(const n of [NaN,Infinity,-5,0,1801])expect(()=>samples(n)).toThrow();
  expect(samples(8)).toEqual([0.5,2.5,4.5,6.5]);
  expect(samples(1800)).toHaveLength(120);
});
function setup(surface:string){
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({} as CanvasRenderingContext2D);
  vi.spyOn(HTMLMediaElement.prototype,"load").mockImplementation(()=>{});
  const stop=vi.fn();
  const track={stop,getSettings:()=>({displaySurface:surface}),readyState:"live"};
  const media={getTracks:()=>[track],getVideoTracks:()=>[track],getAudioTracks:()=>[]};
  const acquire=vi.fn(async()=>media);
  vi.stubGlobal("navigator",{mediaDevices:{getDisplayMedia:acquire}});
  return {acquire,stop};
}
it("refuses desktop or window sharing before any recognition",async()=>{
  for(const type of ["monitor","window",""]){
    const {acquire,stop}=setup(type);
    await expect(capture.observe("",new AbortController().signal,vi.fn())).rejects.toThrow("tab");
    expect(acquire).toHaveBeenCalledWith(expect.objectContaining({audio:false}));
    expect(stop).toHaveBeenCalledTimes(1);
  }
});
it("releases even a late tab grant after cancellation",async()=>{
  const {stop}=setup("browser");
  const abort=new AbortController();
  const task=capture.observe("",abort.signal,vi.fn());
  abort.abort();await task;
  expect(stop).toHaveBeenCalledOnce();
});
it("requires ordered human completion before applying suggested timestamps",async()=>{
  await i18n.changeLanguage("ar");
  const lock=vi.fn(),apply=vi.fn();
  vi.spyOn(capture,"observe").mockImplementation(async(_file,_signal,progress)=>{
    progress({marks:[{field:"company",second:2}],frames:3,skipped:1,total:3});
  });
  render(<Observer file="blob:local" fields={["session","company"]} lock={lock} apply={apply}
    video={{duration:8,pause:vi.fn()} as unknown as HTMLVideoElement}/>);
  fireEvent.click(screen.getByText("استخراج خطوات الفيديو"));
  const button=await screen.findByText("تطبيق الخطوات بعد المراجعة") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  const first=screen.getByLabelText("صلاحية الجلسة");
  fireEvent.change(first,{target:{value:"3"}});
  expect(button.disabled).toBe(true);
  fireEvent.change(first,{target:{value:"0"}});
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(apply).toHaveBeenCalledWith([0,2]);
  expect(lock).toHaveBeenLastCalledWith(false);
});
it("stops and discards a running observation on leaving the editor",async()=>{
  await i18n.changeLanguage("ar");
  const abort=vi.fn(),apply=vi.fn();
  vi.spyOn(capture,"observe").mockImplementation((_file,signal)=>new Promise(resolve=>{
    signal.addEventListener("abort",()=>{abort();resolve()});
  }));
  const page=render(<Observer file="blob:local" fields={["session"]} lock={vi.fn()} apply={apply} video={null}/>);
  fireEvent.click(screen.getByText("استخراج خطوات الفيديو"));
  page.unmount();
  await waitFor(()=>expect(abort).toHaveBeenCalledOnce());
  expect(apply).not.toHaveBeenCalled();
});
