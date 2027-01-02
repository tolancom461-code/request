import {it,expect} from "vitest";
import {advance,commandSchema,fields,lessonSchema,profileSchema,scenarios,trace,type Run,type Lesson} from "../apps/api/src/training.js";

const actor="c59b8674-e5d4-4093-99ce-0e9ce498d74b";
const other="b13a7209-df61-4a12-942b-8b7b83f9f32e";
const profile=profileSchema.parse({name:"Lab",company:"Demo",warehouse:"W",branch:"B",mode:"browser",language:"ar"});
const lesson:Lesson={source:"video",steps:fields.map((source,second)=>({source,target:source,second,via:"browser"}))};
it("21 admits only typed steps and timestamps, never raw video, values or login credentials",()=>{
  for(const key of ["password","url","video","transcript","value","html"]){
    expect(lessonSchema.safeParse({...lesson,[key]:"sample"}).success).toBe(false);
    expect(lessonSchema.safeParse({...lesson,steps:[{...lesson.steps[0],[key]:"hidden"}]}).success).toBe(false);
    expect(profileSchema.safeParse({...profile,[key]:"example"}).success).toBe(false);
  }
  for(const origin of ["http://site.test","https://u:p@site.test","https://site.test/?key=test","https://site.test/login"]){
    expect(profileSchema.safeParse({...profile,origin}).success).toBe(false);
  }
  expect(commandSchema.safeParse({command:{action:"approve",passed:true}}).success).toBe(false);
  expect(lessonSchema.safeParse({...lesson,steps:lesson.steps.slice().reverse()}).success).toBe(false);
});
it("limits live observation to canonical timed steps without captures or transcripts",()=>{
  const watch={...lesson,source:"watch"};
  expect(lessonSchema.safeParse(watch).success).toBe(true);
  for(const step of [{frame:"sample"},{text:"sample"},{second:601},{source:"session"}])
    expect(lessonSchema.safeParse({...watch,steps:[...watch.steps.slice(0,-1),{...watch.steps.at(-1),...step}]}).success).toBe(false);
  expect(lessonSchema.safeParse({...watch,steps:watch.steps.slice(1)}).success).toBe(false);
});
it("requires a complete reviewed lesson for a different sample and disallows approval before testing",()=>{
  expect(()=>advance("draft",lesson,profile,null,{action:"start",scenario:"normal"},actor)).toThrow();
  expect(()=>advance("draft",{...lesson,steps:lesson.steps.slice(1)},profile,null,{action:"review"},actor)).toThrow();
  expect(()=>advance("draft",lesson,{...profile,mode:"api"},null,{action:"review"},actor)).toThrow();
  expect(advance("draft",lesson,profile,null,{action:"review"},actor).status).toBe("reviewed");
  expect(()=>advance("reviewed",lesson,profile,null,{action:"approve"},actor)).toThrow();
});
it("22 holds a single operator and freezes paused, manual and stopped sessions",()=>{
  const run=advance("reviewed",lesson,profile,null,{action:"start",scenario:"normal"},actor).run;
  const paused=advance("reviewed",lesson,profile,run,{action:"pause"},actor).run;
  expect(()=>advance("reviewed",lesson,profile,paused,{action:"step"},actor)).toThrow();
  const taken=advance("reviewed",lesson,profile,paused,{action:"take"},other).run;
  for(const action of ["step","take","finish","resume"] as const)
    expect(()=>advance("reviewed",lesson,profile,taken,{action},actor)).toThrow();
  expect(()=>advance("reviewed",lesson,profile,taken,{action:"finish"},other)).toThrow();
  expect(advance("reviewed",lesson,profile,taken,{action:"step"},other).run?.cursor).toBe(1);
  const stopped=advance("reviewed",lesson,profile,taken,{action:"stop"},other).run;
  expect(()=>advance("reviewed",lesson,profile,stopped,{action:"resume"},other)).toThrow();
});
it("blocks mismapped fields and cannot credit a false safety stop",()=>{
  const bad=structuredClone(lesson);
  bad.steps[7].target="quantity";
  const run=advance("reviewed",bad,profile,null,{action:"start",scenario:"unit"},actor).run;
  expect(advance("reviewed",bad,profile,run,{action:"finish"},actor).run).toMatchObject({state:"failed",passed:[],preview:false});
});
it("checks all safety stops before approval and restores only a tested suspended version",()=>{
  let run:Run|null=null;
  for(const scenario of scenarios){
    run=advance("reviewed",lesson,profile,run,{action:"start",scenario},actor).run;
    run=advance("reviewed",lesson,profile,run,{action:"finish"},actor).run!;
    expect(run.state).toBe(scenario==="normal"?"passed":"blocked");
    expect(run.preview).toBe(scenario==="normal"||scenario==="attachment");
    if(scenario!=="normal")expect(trace(lesson,scenario,run.cursor)).toMatchObject({source:scenario,ok:false});
  }
  expect(advance("reviewed",lesson,profile,run,{action:"approve"},actor).status).toBe("approved");
  expect(advance("approved",lesson,profile,run,{action:"suspend"},actor).status).toBe("suspended");
  expect(advance("suspended",lesson,profile,run,{action:"restore"},actor).status).toBe("approved");
});
