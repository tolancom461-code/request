import { BadRequestException, ConflictException } from "@nestjs/common";
import { z } from "zod";

// Only field identifiers and relative timings may cross the lesson boundary.
// The laboratory has no network, credentials, live invoice or arbitrary command executor.
const label = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{M}\p{N} .()_-]+$/u);
const origin = z.string().max(240).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol==="https:" && (value===url.origin || value===url.origin+"/");
  } catch { return false; }
}).transform(s=>new URL(s).origin);
const method=z.enum(["api","browser"]);
export const profileSchema=z.object({
  name:label,company:label,branch:label,warehouse:label,
  language:z.enum(["ar","en","ur"]),mode:z.enum(["api","browser","hybrid"]),
  origin:origin.optional()
}).strict();

export const fields=["session","company","screen","supplier","reference","date","item","unit",
  "quantity","price","tax","total","preview","attachment","verify"] as const;
const field=z.enum(fields);
export const scenarios=["normal","company","screen","unit","item","session","attachment"] as const;
const scenario=z.enum(scenarios);
const step=z.object({
  source:field,target:field,via:method,second:z.number().int().min(0).max(86400)
}).strict();
export const lessonSchema=z.object({
  source:z.enum(["demo","video","guide","watch"]),
  steps:z.array(step).min(1).max(fields.length)
}).strict().refine(v=>v.steps.every((s,i)=>i===0||s.second>=v.steps[i-1].second))
  .refine(v=>v.source!=="watch"||(v.steps.length===fields.length&&
    v.steps.every((s,i)=>s.source===fields[i]&&s.second<=600)));
const command=z.discriminatedUnion("action",[
  z.object({action:z.literal("create"),profile:profileSchema}).strict(),
  z.object({action:z.literal("toggle"),enabled:z.boolean()}).strict(),
  z.object({action:z.literal("draft"),lesson:lessonSchema}).strict(),
  z.object({action:z.literal("review")}).strict(),
  z.object({action:z.literal("start"),scenario}).strict(),
  ...(["step","finish","pause","take","resume","stop","approve","suspend","restore"] as const)
    .map(action=>z.object({action:z.literal(action)}).strict())
]);
export const commandSchema=z.object({
  systemId:z.string().uuid().optional(),revision:z.number().int().positive().optional(),
  lessonId:z.string().uuid().optional(),command
}).strict();
export type Lesson=z.infer<typeof lessonSchema>;
export type Command=z.infer<typeof command>;
export type Profile=z.infer<typeof profileSchema>;
type Scenario=typeof scenarios[number];
export const task="rfq";
export function review(lesson:Lesson,profile:Profile){
  if(lesson.steps.length!==fields.length || lesson.steps.some((s,i)=>
    s.source!==fields[i] || (profile.mode!=="hybrid" && s.via!==profile.mode)))
    throw new BadRequestException("Incomplete or unordered lesson");
}

// A second fictitious document is used for playback. The lesson never supplies the expected values.
export const sample={
  session:"OK",company:"TEST-02",screen:"RFQ-v1",supplier:"S-02",reference:"LAB-202",date:"2027-01-02",
  item:"SKU-02",unit:"kg",quantity:"2",price:"10",tax:"3",total:"23",preview:"RFQ-TEST",
  attachment:"LAB-202.pdf",verify:"LAB-202.pdf"
} as const;
const faults={company:"TEST-03",screen:"RFQ-v2",unit:"box",item:"—",session:"expired",attachment:"—"};
export function trace(lesson:Lesson,mode:Scenario,index:number){
  const {source,target}=lesson.steps[index];
  const actual=mode!=="normal"&&target===mode ? faults[mode] : sample[target];
  const expected=sample[source];
  return {source,target,expected,actual,ok:source===target&&actual===expected};
}
const result=z.object({
  scenario,owner:z.string().uuid(),cursor:z.number().int().nonnegative().max(fields.length),
  state:z.enum(["running","paused","manual","stopped","blocked","passed","failed"]),
  passed:z.array(scenario),at:z.string(),preview:z.boolean()
}).strict();
export type Run=z.infer<typeof result>;
export type Status="draft"|"reviewed"|"approved"|"suspended";
const conflict=():never=>{throw new ConflictException("Training state changed")};
export const inSession=(run:Run)=>["running","manual","paused"].includes(run.state);
export function advance(status:Status,lesson:Lesson,profile:Profile,saved:unknown,cmd:Command,user:string):{status:Status;run:Run|null}{
  const previous=saved?result.parse(saved):null;
  const run=previous?{...previous,at:new Date().toISOString()}:null;
  if(cmd.action==="review"&&status==="draft"){
    review(lesson,profile);
    return {status:"reviewed",run:null};
  }
  if(cmd.action==="suspend"&&status==="approved")return {status:"suspended",run};
  if(cmd.action==="restore"&&status==="suspended"&&run&&scenarios.every(s=>run.passed.includes(s)))
    return {status:"approved",run};
  if(status!=="reviewed")return conflict();
  if(cmd.action==="start"){
    if(run&&inSession(run))return conflict();
    const started:Run={state:"running",scenario:cmd.scenario,cursor:0,owner:user,
      passed:run?.passed??[],at:new Date().toISOString(),preview:false};
    return {status,run:started};
  }
  if(!run)return conflict();
  if(cmd.action==="approve" && ["passed","blocked"].includes(run.state)&&scenarios.every(s=>run.passed.includes(s)))
    return {status:"approved",run};
  if(!inSession(run))return conflict();
  if(cmd.action==="stop")run.state="stopped";
  else if(cmd.action==="take"&&run.state!=="manual"){
    run.owner=user;
    run.state="manual";
  } else if(run.owner!==user)return conflict();
  else if(cmd.action==="pause"&&run.state==="running")run.state="paused";
  else if(cmd.action==="resume"&&run.state!=="running")run.state="running";
  else if(cmd.action==="finish"&&run.state==="running"){
    // The operator can run to the next checkpoint instead of submitting each field separately.
    let next:Run=run;
    while(next.state==="running"){
      const result: {status:string;run:Run|null}=advance(status,lesson,profile,next,{action:"step"},user);
      if(!result.run)return conflict();
      next=result.run;
    }
    return {status,run:next};
  }
  else if(cmd.action==="step"&&run.state!=="paused"){
    const check=trace(lesson,run.scenario,run.cursor);
    if(!check.ok){
      // A wrong mapping never counts as a successful safety stop.
      run.state=check.source===check.target&&check.source===run.scenario?"blocked":"failed";
    } else {
      if(check.source==="preview")run.preview=true;
      run.cursor++;
      if(run.cursor===lesson.steps.length)run.state=run.scenario==="normal"?"passed":"failed";
    }
    if(run.state==="failed")run.passed=[];
    if(run.state==="blocked"||run.state==="passed")run.passed=[...new Set([...run.passed,run.scenario])];
  } else return conflict();
  return {status,run};
}
