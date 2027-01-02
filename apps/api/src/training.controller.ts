import {BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Post, Req} from "@nestjs/common";
import {Prisma} from "@prisma/client";
import {PrismaService} from "./prisma.service.js";
import {Permissions,type AuthenticatedRequest} from "./security.js";
import {advance,commandSchema,fields,lessonSchema,profileSchema,sample,scenarios,task,trace,type Run,type Status} from "./training.js";

type Request=AuthenticatedRequest;
const json=(data:unknown):Prisma.InputJsonValue=>JSON.parse(JSON.stringify(data));
function access(req:Request){
  const {roles,permissions}=req.restaurantAccess;
  const admin=roles.includes("system_admin")&&permissions.includes("admin.manage");
  if(!admin&&!roles.includes("warehouse_manager"))throw new ForbiddenException();
  return {admin,actor:req.restaurantSession.userId};
}
const audit=async(tx:Prisma.TransactionClient,actorUserId:string,entityId:string,action:string,data:unknown)=>{
  await tx.auditLog.create({data:{actorType:"user",actorUserId,entityType:"training",entityId,
    action:"training."+action,afterData:json(data)}});
};

@Controller("operations/training")
@Permissions("purchase.assign")
export class TrainingController {
  constructor(@Inject(PrismaService) private db:PrismaService){}

  @Get()
  async library(@Req() req:Request){
    const {admin,actor}=access(req);
    const systems=await this.db.trainingSystem.findMany({
      orderBy:[{createdAt:"desc"},{id:"asc"}],
      include:{lessons:{orderBy:{version:"desc"},include:{author:{select:{username:true}}}}}
    });
    return {admin,fields,scenarios,sample,systems:systems.map(system=>({
      ...system,lessons:system.lessons.map(lesson=>{
        const run=lesson.rehearsal as Run|null;
        const steps=lessonSchema.parse(lesson.steps);
        const last=run?run.cursor-(["blocked","failed"].includes(run.state)?0:1):-1;
        return {...lesson,steps,own:run?.owner===actor,
          rehearsal:run&&{...run,owner:undefined,check:last>=0?trace(steps,run.scenario,last):null}};
      })
    }))};
  }

  @Post()
  async command(@Req() req:Request,@Body() raw:unknown){
    const {admin,actor}=access(req);
    const {systemId,lessonId,revision,command:cmd}=commandSchema.parse(raw);
    if((cmd.action==="create"||cmd.action==="toggle")&&!admin)throw new ForbiddenException();
    return this.db.$transaction(async tx=>{
      if(cmd.action==="create"){
        const {name,company,...profile}=cmd.profile;
        const created=await tx.trainingSystem.create({data:{name,company,profile,authorId:actor}});
        await audit(tx,actor,created.id,"create",{revision:1,mode:profile.mode});
        return {systemId:created.id};
      }
      if(!systemId||!revision)throw new BadRequestException();
      // The same compare-and-swap guards concurrent steps, ownership changes and version activation.
      const updated=await tx.trainingSystem.updateMany({where:{id:systemId,revision,
        enabled:cmd.action==="toggle"?!cmd.enabled:true},data:{revision:{increment:1},
        ...(cmd.action==="toggle"?{enabled:cmd.enabled}:{})}});
      if(!updated.count)throw new ConflictException();
      if(cmd.action==="toggle"){
        if(!cmd.enabled){
          await tx.trainingLesson.updateMany({where:{systemId,status:"approved"},data:{status:"suspended"}});
          await tx.trainingLesson.updateMany({where:{systemId,status:"reviewed"},data:{status:"draft",rehearsal:Prisma.DbNull}});
        }
        await audit(tx,actor,systemId,"toggle",{revision:revision+1,enabled:cmd.enabled});
        return {systemId};
      }
      const sys=await tx.trainingSystem.findUniqueOrThrow({where:{id:systemId}});
      const profile=profileSchema.parse({...sys.profile as Prisma.JsonObject,name:sys.name,company:sys.company});
      if(cmd.action==="draft"){
        const prev=await tx.trainingLesson.findFirst({where:{systemId,task},orderBy:{version:"desc"}});
        const lesson=await tx.trainingLesson.create({data:{systemId,task,version:(prev?.version??0)+1,
          authorId:actor,steps:json(cmd.lesson)}});
        await audit(tx,actor,lesson.id,"draft",{systemId,version:lesson.version,source:cmd.lesson.source});
        return {systemId,lessonId:lesson.id};
      }
      if(!lessonId)throw new BadRequestException();
      const lesson=await tx.trainingLesson.findFirst({where:{id:lessonId,systemId,task}});
      if(!lesson)throw new ConflictException();
      const {status,run}=advance(lesson.status as Status,lessonSchema.parse(lesson.steps),profile,lesson.rehearsal,cmd,actor);
      if(status==="approved")await tx.trainingLesson.updateMany({where:{systemId,task,status:"approved"},data:{status:"suspended"}});
      await tx.trainingLesson.update({where:{id:lesson.id},data:{status,rehearsal:run?json(run):Prisma.DbNull}});
      await audit(tx,actor,lesson.id,cmd.action,{systemId,version:lesson.version,revision:revision+1,status,run});
      return {systemId,lessonId};
    },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
  }
}
