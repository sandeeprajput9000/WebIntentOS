import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { Types } from 'mongoose';
import { Engineer, Report, Ticket, User, WorkflowRun } from './models.js';
import { allow, authenticate, issueToken, sessionCookieOptions, type AuthUser } from './auth.js';
import { audit } from './audit.js';
import { executeAllowedTool, historyFor, setFailureSimulation } from './tools.js';
import { approveWorkflow, executeWorkflow, listWorkflows, planWorkflow, visibleWorkflow } from './workflows.js';

const orgScope=(user:AuthUser)=>({organizationId:user.organizationId});
const asyncRoute=(fn:(req:Request,res:Response,next:NextFunction)=>Promise<unknown>)=>(req:Request,res:Response,next:NextFunction)=>Promise.resolve(fn(req,res,next)).catch(next);
const roles=['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'] as const;

export function createApp(io:Server){
  const app=express();
  app.disable('x-powered-by');
  app.use(helmet({crossOriginResourcePolicy:{policy:'cross-origin'}}));
  const clientOrigins=process.env.CLIENT_URL?.split(',')??['http://localhost:5173'];
  app.use(cors({origin:clientOrigins,credentials:true,methods:['GET','POST','PATCH','DELETE']}));
  app.use(express.json({limit:'1mb'}));
  app.use((req,res,next)=>{
    if(['POST','PATCH','DELETE','PUT'].includes(req.method)&&req.header('origin')&&!clientOrigins.includes(req.header('origin')!))return res.status(403).json({error:'This request origin is not allowed.'});
    next();
  });
  const authLimiter=rateLimit({windowMs:15*60_000,limit:40,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Too many sign-in attempts. Try again shortly.'}});
  const commandLimiter=rateLimit({windowMs:60_000,limit:25,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Command rate limit reached. Try again in a minute.'}});
  app.get('/api/health',(_req,res)=>res.json({ok:true,service:'ResolveAI API',aiProvider:process.env.OPENAI_API_KEY?'openai':'local-demo',database:'mongodb'}));

  app.post('/api/auth/login',authLimiter,asyncRoute(async(req,res)=>{
    const input=z.object({email:z.string().email(),password:z.string().min(1)}).parse(req.body);
    const user:any=await User.findOne({email:input.email.toLowerCase(),isActive:true}).lean();
    const bcrypt=await import('bcryptjs');
    if(!user||!await bcrypt.default.compare(input.password,user.passwordHash))return res.status(401).json({error:'Email or password is incorrect.'});
    const authUser:AuthUser={id:String(user._id),name:user.name,email:user.email,role:user.role,department:user.department,organizationId:user.organizationId};
    res.cookie('resolveai_session',issueToken(authUser),sessionCookieOptions());
    return res.json({user:authUser});
  }));
  app.get('/api/auth/me',authenticate,(req,res)=>res.json({user:req.user}));
  app.post('/api/auth/logout',authenticate,(_req,res)=>{res.clearCookie('resolveai_session',{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/'});res.json({ok:true});});

  app.get('/api/dashboard',authenticate,asyncRoute(async(req,res)=>{
    const result=await executeAllowedTool('getDashboardMetrics',{}, {user:req.user!,workflowId:'dashboard',command:'Dashboard metrics',approved:true});res.json(result);
  }));
  app.get('/api/tickets',authenticate,asyncRoute(async(req,res)=>{
    const input=z.object({q:z.string().max(80).optional(),category:z.enum(['network','hardware','software','access','email','infrastructure','other']).optional(),priority:z.enum(['low','medium','high','critical']).optional(),status:z.enum(['open','in_progress','waiting','resolved','closed']).optional(),department:z.string().max(60).optional(),overdue:z.enum(['true','false']).optional(),unassigned:z.enum(['true','false']).optional(),olderThanHours:z.coerce.number().min(0).max(8760).optional(),dueWithinHours:z.coerce.number().min(0).max(720).optional(),assignedToMe:z.enum(['true','false']).optional(),requesterIsMe:z.enum(['true','false']).optional(),groupBy:z.enum(['department','category','priority','assignee']).optional(),page:z.coerce.number().int().min(1).default(1),limit:z.coerce.number().int().min(1).max(50).default(20)}).parse(req.query);
    const query:any={...orgScope(req.user!)};if(req.user!.role==='ENGINEER')query.assigneeId=req.user!.id;if(req.user!.role==='EMPLOYEE')query.requesterId=req.user!.id;
    if(input.category)query.category=input.category;if(input.priority)query.priority=input.priority;if(input.status)query.status=input.status;if(input.department)query.department=new RegExp(input.department.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i');
    if(input.overdue==='true'){query.status={$in:['open','in_progress','waiting']};query.slaDueAt={$lt:new Date()};}
    if(input.olderThanHours!==undefined){query.status={$in:['open','in_progress','waiting']};query.createdAt={$lte:new Date(Date.now()-input.olderThanHours*3600000)};}
    if(input.dueWithinHours!==undefined){query.status={$in:['open','in_progress','waiting']};query.slaDueAt={$gte:new Date(),$lte:new Date(Date.now()+input.dueWithinHours*3600000)};}
    if(input.assignedToMe==='true')query.assigneeId=req.user!.id;if(input.requesterIsMe==='true')query.requesterId=req.user!.id;
    if(input.unassigned==='true'){if(req.user!.role==='ADMIN'||req.user!.role==='IT_MANAGER'||req.user!.role==='EMPLOYEE')query.assigneeId=null;else query._id={$exists:false};query.status={$in:['open','in_progress','waiting']};}
    if(input.q)query.$or=[{ticketNumber:new RegExp(input.q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i')},{title:new RegExp(input.q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i')}];
    const [tickets,total]=await Promise.all([Ticket.find(query).sort({updatedAt:-1}).skip((input.page-1)*input.limit).limit(input.limit).populate('requesterId','name email').populate('assigneeId','name email').lean(),Ticket.countDocuments(query)]);
    const grouped=input.groupBy?await Ticket.aggregate([{$match:query},{$group:{_id:input.groupBy==='assignee'?'$assigneeId':`$${input.groupBy}`,count:{$sum:1}}},{$sort:{count:-1}}]):undefined;
    let groupedRows:any=grouped;
    if(input.groupBy==='assignee'&&grouped){const ids=grouped.map((x:any)=>x._id).filter(Boolean);const owners=await User.find({_id:{$in:ids},organizationId:req.user!.organizationId}).select('name').lean();const labels=new Map(owners.map((u:any)=>[String(u._id),u.name]));groupedRows=grouped.map((x:any)=>({_id:x._id?labels.get(String(x._id))??'Unassigned':'Unassigned',count:x.count}));}
    res.json({tickets,total,page:input.page,pages:Math.ceil(total/input.limit),grouped:groupedRows});
  }));
  app.get('/api/tickets/:ticketNumber',authenticate,asyncRoute(async(req,res)=>{
    const ticket=await executeAllowedTool('getTicketDetails',{ticketNumber:String(req.params.ticketNumber)},{user:req.user!,workflowId:'ticket-view',command:'View ticket detail',approved:true});res.json(ticket);
  }));
  app.post('/api/tickets',authenticate,asyncRoute(async(req,res)=>{
    const requestKey=req.header('idempotency-key')?.trim().slice(0,100);
    const ticket=await executeAllowedTool('createTicket',req.body,{user:req.user!,workflowId:`direct-${req.user!.id}-${requestKey??new Types.ObjectId().toString()}`,command:'Create support ticket',approved:true});res.status(201).json(ticket);
  }));
  app.patch('/api/tickets/:ticketNumber/status',authenticate,asyncRoute(async(req,res)=>{
    const status=z.enum(['open','in_progress','waiting','resolved','closed']).parse(req.body.status);
    const result=await executeAllowedTool('updateTicketStatus',{ticketNumber:String(req.params.ticketNumber),status},{user:req.user!,workflowId:`direct-${new Types.ObjectId().toString()}`,command:'Update ticket status',approved:true});res.json(result);
  }));
  app.post('/api/tickets/:ticketNumber/comments',authenticate,asyncRoute(async(req,res)=>{
    const comment=z.string().min(4).max(1000).parse(req.body.comment);
    const requestKey=req.header('idempotency-key')?.trim().slice(0,100);
    const result=await executeAllowedTool('addTicketComment',{ticketNumber:String(req.params.ticketNumber),comment},{user:req.user!,workflowId:`direct-${req.user!.id}-${requestKey??new Types.ObjectId().toString()}`,command:'Add ticket comment',approved:true});res.status(201).json(result);
  }));
  app.get('/api/engineers',authenticate,asyncRoute(async(req,res)=>{
    const result=await executeAllowedTool('getEngineers',{skill:typeof req.query.skill==='string'?req.query.skill:null,availability:typeof req.query.availability==='string'?req.query.availability:null,sort:req.query.sort==='workload'?'workload':undefined},{user:req.user!,workflowId:'engineer-directory',command:'View engineer availability',approved:true});res.json(result);
  }));
  app.patch('/api/engineers/:userId',authenticate,allow('ADMIN','IT_MANAGER'),asyncRoute(async(req,res)=>{
    const body=z.object({availability:z.enum(['available','busy','away']).optional(),skills:z.array(z.string().min(2).max(40)).max(15).optional(),maximumCapacity:z.number().int().min(1).max(30).optional()}).refine((v)=>Object.keys(v).length>0).parse(req.body);
    const engineer:any=await Engineer.findOneAndUpdate({userId:String(req.params.userId),...orgScope(req.user!)},{ $set:body },{new:true,runValidators:true}).lean();if(!engineer)return res.status(404).json({error:'Engineer not found.'});
    await audit(req.user!,{actionName:'updateEngineer',targetType:'engineer',targetId:String(req.params.userId),newState:body,status:'success'});res.json(engineer);
  }));

  app.post('/api/ai/plan',authenticate,commandLimiter,asyncRoute(async(req,res)=>{
    const body=z.object({command:z.string().trim().min(3).max(1000),idempotencyKey:z.string().max(100).optional()}).parse(req.body);
    res.status(201).json(await planWorkflow(req.user!,body.command,io,body.idempotencyKey));
  }));
  app.get('/api/workflows',authenticate,asyncRoute(async(req,res)=>res.json(await listWorkflows(req.user!))));
  app.get('/api/workflows/:workflowId',authenticate,asyncRoute(async(req,res)=>{
    const workflow=await visibleWorkflow(req.user!,String(req.params.workflowId));if(!workflow)return res.status(404).json({error:'Workflow not found.'});res.json(workflow);
  }));
  app.post('/api/workflows/:workflowId/approve',authenticate,asyncRoute(async(req,res)=>{
    const workflow=await approveWorkflow(req.user!,String(req.params.workflowId));io.to(`user:${workflow.userId}`).emit('workflow:approved',{workflowId:workflow.workflowId});res.json(workflow);
  }));
  app.post('/api/workflows/:workflowId/execute',authenticate,asyncRoute(async(req,res)=>res.json(await executeWorkflow(req.user!,String(req.params.workflowId),io))));
  app.post('/api/workflows/:workflowId/retry',authenticate,asyncRoute(async(req,res)=>{
    const visible:any=await visibleWorkflow(req.user!,String(req.params.workflowId));if(!visible)return res.status(404).json({error:'Workflow not found.'});
    if(!['failed','partially_completed'].includes(visible.executionStatus))return res.status(409).json({error:'Only a failed or partially completed workflow can resume.'});
    await WorkflowRun.updateOne({workflowId:String(req.params.workflowId),organizationId:req.user!.organizationId},{$set:{executionStatus:'queued',completedAt:null,finalResult:null}});
    res.json(await executeWorkflow(req.user!,String(req.params.workflowId),io));
  }));

  app.get('/api/history',authenticate,asyncRoute(async(req,res)=>res.json(await historyFor(req.user!,req.query))));
  app.get('/api/reports',authenticate,allow('ADMIN','IT_MANAGER'),asyncRoute(async(req,res)=>res.json(await Report.find(orgScope(req.user!)).sort({generatedAt:-1}).limit(50).populate('createdBy','name email').lean())));
  app.get('/api/reports/:reportId.csv',authenticate,allow('ADMIN','IT_MANAGER'),asyncRoute(async(req,res)=>{
    const report:any=await Report.findOne({reportId:String(req.params.reportId),...orgScope(req.user!)}).lean();if(!report)return res.status(404).json({error:'Report not found.'});
    const escape=(value:unknown)=>{const raw=String(value??'');const safe=/^[=+\-@\t\r]/.test(raw)?`'${raw}`:raw;return `"${safe.replace(/"/g,'""')}"`;};
    const rows:any[][]=[];
    if(report.reportType==='weekly_compare')rows.push(['Current week tickets',report.snapshot?.summary?.currentWeek??0],['Previous week tickets',report.snapshot?.summary?.previousWeek??0],['Week over week change',report.snapshot?.summary?.change??0],[]);
    if(report.reportType==='workload'){
      rows.push(['Engineer','Department','Skills','Availability','Active tickets','Capacity','Remaining capacity'],...(report.snapshot?.engineers??[]).map((e:any)=>[e.name,e.department,e.skills?.join('; '),e.availability,e.activeTicketCount,e.maximumCapacity,e.remainingCapacity]));
    }else{
      if(report.reportType==='department'){rows.push(['Department','Ticket count'],...(report.snapshot?.departmentCounts??[]).map((d:any)=>[d._id,d.count]),[]);}
      rows.push(['Ticket','Title','Category','Priority','Status','Department','Requester','Assignee','Created','SLA due']);
      const source=report.reportType==='sla'?(report.snapshot?.tickets??[]).filter((t:any)=>['open','in_progress','waiting'].includes(t.status)&&new Date(t.slaDueAt)<=new Date(Date.now()+24*3600000)):(report.snapshot?.tickets??[]);
      rows.push(...source.map((t:any)=>[t.ticketNumber,t.title,t.category,t.priority,t.status,t.department,t.requesterId?.name??'',t.assigneeId?.name??'',new Date(t.createdAt).toISOString(),new Date(t.slaDueAt).toISOString()]));
    }
    res.type('text/csv').attachment(`resolveai-${report.reportType}-${report.reportId.slice(0,8)}.csv`).send(rows.map((row:any[])=>row.map(escape).join(',')).join('\r\n'));
  }));
  app.get('/api/reports/:reportId.pdf',authenticate,allow('ADMIN','IT_MANAGER'),asyncRoute(async(req,res)=>{
    const report:any=await Report.findOne({reportId:String(req.params.reportId),...orgScope(req.user!)}).lean();if(!report)return res.status(404).json({error:'Report not found.'});
    res.type('application/pdf').attachment(`resolveai-${report.reportType}-${report.reportId.slice(0,8)}.pdf`);
    const pdf=new PDFDocument({margin:48});pdf.pipe(res);pdf.fontSize(22).fillColor('#122038').text('ResolveAI · IT support report');pdf.moveDown(.4).fontSize(11).fillColor('#607087').text(`${report.reportType.toUpperCase()} · Generated ${new Date(report.generatedAt).toLocaleString()}`);pdf.moveDown();pdf.fontSize(14).fillColor('#122038').text(`Tickets: ${report.snapshot?.total??0}     Open: ${report.snapshot?.open??0}     Resolved: ${report.snapshot?.resolved??0}     Overdue: ${report.snapshot?.overdue??0}`);pdf.moveDown();
    if(report.reportType==='weekly_compare'){pdf.fontSize(11).fillColor('#33435a').text(`This week: ${report.snapshot?.summary?.currentWeek??0}    Previous week: ${report.snapshot?.summary?.previousWeek??0}    Change: ${report.snapshot?.summary?.change??0}`);pdf.moveDown();}
    if(report.snapshot?.departmentCounts?.length){pdf.fontSize(13).fillColor('#122038').text('Tickets by department');pdf.moveDown(.3);for(const d of report.snapshot.departmentCounts)pdf.fontSize(9).fillColor('#516176').text(`${d._id}: ${d.count}`);pdf.moveDown();}
    if(report.snapshot?.engineers?.length){pdf.fontSize(13).fillColor('#122038').text('Engineer workload');pdf.moveDown(.3);for(const e of report.snapshot.engineers)pdf.fontSize(9).fillColor('#516176').text(`${e.name} — ${e.activeTicketCount}/${e.maximumCapacity} active · ${e.availability} · ${e.skills.join(', ')}`);pdf.moveDown();}
    const pdfTickets=report.reportType==='sla'?(report.snapshot?.tickets??[]).filter((t:any)=>['open','in_progress','waiting'].includes(t.status)&&new Date(t.slaDueAt)<=new Date(Date.now()+24*3600000)):(report.snapshot?.tickets??[]);
    for(const t of pdfTickets){if(pdf.y>700)pdf.addPage();pdf.fontSize(10).fillColor('#122038').text(`${t.ticketNumber}  ·  ${t.priority.toUpperCase()}  ·  ${t.status.replace('_',' ')}`,{continued:false});pdf.fontSize(9).fillColor('#516176').text(`${t.title} | ${t.category} | ${t.department} | SLA ${new Date(t.slaDueAt).toLocaleDateString()}`);pdf.moveDown(.35);}pdf.end();
  }));

  app.get('/api/admin/users',authenticate,allow('ADMIN'),asyncRoute(async(req,res)=>res.json(await User.find(orgScope(req.user!)).select('name email role department isActive createdAt').sort({role:1,name:1}).lean())));
  app.patch('/api/admin/users/:userId/role',authenticate,allow('ADMIN'),asyncRoute(async(req,res)=>{
    const role=z.enum(roles).parse(req.body.role);const target=await User.findOneAndUpdate({_id:String(req.params.userId),...orgScope(req.user!)},{$set:{role}},{new:true}).select('name email role department isActive').lean();if(!target)return res.status(404).json({error:'User not found.'});
    await audit(req.user!,{actionName:'changeUserRole',targetType:'user',targetId:String(req.params.userId),newState:{role},status:'success'});res.json(target);
  }));

  if(process.env.NODE_ENV!=='production'){
    app.post('/api/dev/failure-simulation',authenticate,allow('ADMIN','IT_MANAGER'),asyncRoute(async(req,res)=>{
      const scenario=z.enum(['engineer-unavailable','transient-db','clear']).parse(req.body.scenario);setFailureSimulation(scenario==='clear'?null:scenario);res.json({scenario,armed:scenario!=='clear'});
    }));
  }

  app.use((req,res)=>res.status(404).json({error:`No route for ${req.method} ${req.path}`}));
  app.use((error:any,_req:Request,res:Response,_next:NextFunction)=>{
    if(error instanceof z.ZodError)return res.status(400).json({error:'Input validation failed.',details:error.issues.map((i)=>({path:i.path.join('.'),message:i.message}))});
    const status=Number(error.status)||500;
    if(status>=500)console.error('API error:',error);
    return res.status(status).json({error:status>=500?'The server could not complete this request.':error.message,details:error.details});
  });
  return app;
}

export function attachSocket(io:Server){
  io.use((socket,next)=>{
    try{const cookie=socket.handshake.headers.cookie?.split(';').map((part)=>part.trim()).find((part)=>part.startsWith('resolveai_session='));const token=socket.handshake.auth?.token??(cookie?decodeURIComponent(cookie.slice('resolveai_session='.length)):undefined);if(!token)return next(new Error('Authentication required.'));const payload=jwt.verify(token,process.env.JWT_SECRET||'resolveai-development-only-change-me',{issuer:'resolveai'}) as AuthUser;socket.data.user=payload;next();}
    catch{next(new Error('Invalid session.'));}
  });
  io.on('connection',(socket)=>{const user=socket.data.user as AuthUser;socket.join(`user:${user.id}`);});
}

