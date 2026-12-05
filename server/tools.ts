import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthUser, Role } from './auth.js';
import { audit } from './audit.js';
import { ActionLog, Engineer, Report, Ticket, User } from './models.js';

const orgScope = (user: AuthUser) => ({ organizationId: user.organizationId });
const activeStates = ['open','in_progress','waiting'];
const ticketFilter = z.object({ category: z.enum(['network','hardware','software','access','email','infrastructure','other']).nullable().optional(), priority: z.enum(['low','medium','high','critical']).nullable().optional(), status: z.enum(['open','in_progress','waiting','resolved','closed']).nullable().optional(), department: z.string().max(60).nullable().optional(), unassigned: z.boolean().optional(), olderThanHours: z.number().min(0).max(8760).nullable().optional(), overdue: z.boolean().optional(), dueWithinHours: z.number().min(0).max(720).optional(), assignedToMe: z.boolean().optional(), requesterIsMe: z.boolean().optional(), ticketNumber: z.string().max(24).optional(), limit: z.number().int().min(1).max(100).default(50) });
const engineerFilter = z.object({ skill: z.string().max(40).nullable().optional(), availability: z.enum(['available','busy','away']).nullable().optional(), sort: z.enum(['workload','availability']).optional() });
const ticketCreate = z.object({ title: z.string().min(4).max(120), description: z.string().min(8).max(2000), category: z.enum(['network','hardware','software','access','email','infrastructure','other']), priority: z.enum(['low','medium','high','critical']), department: z.string().min(2).max(60).optional() });
const ticketIdArg = z.object({ ticketNumber: z.string().min(3) });
const commentArg = z.object({ ticketNumber: z.string().min(3), comment: z.string().min(4).max(1000) });
const statusArg = z.object({ ticketNumber: z.string().min(3), status: z.enum(['open','in_progress','waiting','resolved','closed']) });
const assignArg = z.object({ ticketNumbers: z.array(z.string().min(3)).max(100) });
const reportArg = z.object({ reportType: z.enum(['daily','weekly','weekly_compare','department','sla','workload']).default('daily') });
const emptyArg = z.object({});

export type ToolName = 'searchTickets'|'getTicketDetails'|'filterTickets'|'getEngineers'|'checkEngineerAvailability'|'calculateSLA'|'assignTicket'|'reassignTicket'|'updateTicketStatus'|'addTicketComment'|'createTicket'|'analyzeTicketTrends'|'generateReport'|'getDashboardMetrics';
type ToolContext = { user: AuthUser; workflowId: string; command: string; approved: boolean };
type Definition = { schema: z.ZodTypeAny; roles: Role[]; execute: (args: any, ctx: ToolContext) => Promise<unknown> };

function canSeeTicket(user: AuthUser, ticket: { requesterId: unknown; assigneeId: unknown }) {
  const id=(value:any)=>String(value?._id??value??'');
  if (user.role === 'ADMIN' || user.role === 'IT_MANAGER') return true;
  if (user.role === 'ENGINEER') return id(ticket.assigneeId) === user.id;
  return id(ticket.requesterId) === user.id;
}

async function search(user: AuthUser, raw: unknown, action = 'searchTickets') {
  const f = ticketFilter.parse(raw);
  const q: Record<string, any> = { ...orgScope(user) };
  if (user.role === 'ENGINEER') q.assigneeId = user.id;
  if (user.role === 'EMPLOYEE') q.requesterId = user.id;
  if (f.category) q.category = f.category;
  if (f.priority) q.priority = f.priority;
  if (f.department) q.department = new RegExp(`^${f.department.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  if (f.status) q.status = f.status;
  else if (f.overdue || f.dueWithinHours || f.olderThanHours !== undefined || f.assignedToMe || f.unassigned) q.status = { $in: activeStates };
  if (f.unassigned) {
    if (user.role === 'ADMIN' || user.role === 'IT_MANAGER' || user.role === 'EMPLOYEE') q.assigneeId = null;
    else q._id = { $exists: false };
  }
  if (f.assignedToMe) q.assigneeId = user.id;
  if (f.requesterIsMe) q.requesterId = user.id;
  if (f.olderThanHours !== undefined && f.olderThanHours !== null) q.createdAt = { $lte: new Date(Date.now() - f.olderThanHours * 3_600_000) };
  if (f.overdue) q.slaDueAt = { $lt: new Date() };
  if (f.dueWithinHours) q.slaDueAt = { $gte: new Date(), $lte: new Date(Date.now() + f.dueWithinHours * 3_600_000) };
  if (f.ticketNumber) q.ticketNumber = f.ticketNumber.toUpperCase();
  const tickets:any[] = await Ticket.find(q).sort({ createdAt: 1 }).limit(f.limit).populate('requesterId','name email department').populate('assigneeId','name email department').lean();
  const weight:Record<string,number>={critical:0,high:1,medium:2,low:3};
  tickets.sort((a,b)=>(weight[a.priority]??9)-(weight[b.priority]??9)||new Date(a.createdAt).getTime()-new Date(b.createdAt).getTime());
  return { action, total: tickets.length, tickets, filters: f };
}

async function getEngineers(user: AuthUser, raw: unknown) {
  const f = engineerFilter.parse(raw);
  const docs = await Engineer.find(orgScope(user)).populate('userId','name email department').lean();
  const rows = await Promise.all(docs.map(async (e: any) => {
    const active = await Ticket.countDocuments({ ...orgScope(user), assigneeId: e.userId?._id, status: { $in: activeStates } });
    const left = Number(e.maximumCapacity ?? 0) - active;
    return { id: String(e.userId?._id), name: e.userId?.name ?? 'Unknown engineer', email: e.userId?.email, department: e.department, skills: e.skills, availability: e.availability, activeTicketCount: active, maximumCapacity: e.maximumCapacity, remainingCapacity: Math.max(0,left), eligible: e.availability === 'available' && left > 0 };
  }));
  return rows.filter((e) => (!f.skill || e.skills.some((skill: string) => skill.toLowerCase().includes(f.skill!.toLowerCase()))) && (!f.availability || e.availability === f.availability)).sort((a,b) => f.sort==='workload' ? b.activeTicketCount-a.activeTicketCount||a.name.localeCompare(b.name) : a.activeTicketCount - b.activeTicketCount || a.name.localeCompare(b.name));
}

const toolRegistry: Record<ToolName, Definition> = {
  searchTickets: { schema: ticketFilter, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: (a,c) => search(c.user,a) },
  filterTickets: { schema: ticketFilter, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: (a,c) => search(c.user,a,'filterTickets') },
  getTicketDetails: { schema: ticketIdArg, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: async (a,c) => {
    const ticket:any = await Ticket.findOne({ ...orgScope(c.user), ticketNumber: a.ticketNumber.toUpperCase() }).populate('requesterId','name email').populate('assigneeId','name email').lean();
    if (!ticket) throw Object.assign(new Error('Ticket not found.'), { status: 404 });
    if (!canSeeTicket(c.user,ticket)) throw Object.assign(new Error('Ticket not found.'), { status: 404 });
    return ticket;
  } },
  getEngineers: { schema: engineerFilter, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: (a,c) => getEngineers(c.user,a) },
  checkEngineerAvailability: { schema: engineerFilter, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: (a,c) => getEngineers(c.user,{ ...a, availability: 'available' }) },
  calculateSLA: { schema: ticketFilter, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: async (a,c) => {
    const { tickets } = await search(c.user,{ ...a, limit: 100 });
    const now = Date.now();
    return tickets.map((t: any) => ({ ticketNumber: t.ticketNumber, title: t.title, slaDueAt: t.slaDueAt, hoursRemaining: Math.round((new Date(t.slaDueAt).getTime()-now)/36_000)/100, state: new Date(t.slaDueAt).getTime() < now ? 'overdue' : new Date(t.slaDueAt).getTime() - now < 24 * 3_600_000 ? 'at_risk' : 'on_track' }));
  } },
  assignTicket: { schema: assignArg, roles: ['ADMIN','IT_MANAGER'], execute: async (a,c) => {
    if (!c.approved) throw Object.assign(new Error('Assignment requires an approved workflow.'), { status: 403 });
    const result: any[] = [];
    for (const number of a.ticketNumbers) {
      const ticket = await Ticket.findOne({ ...orgScope(c.user), ticketNumber: number.toUpperCase() });
      if (!ticket) { result.push({ ticketNumber: number, assigned: false, error: 'Ticket not found.' }); continue; }
      if (ticket.assigneeId && ticket.assignmentWorkflowId === c.workflowId) { result.push({ ticketNumber: number, assigned: true, engineerId: String(ticket.assigneeId), alreadyDone: true, verified: true }); continue; }
      if (ticket.assigneeId) { result.push({ ticketNumber: number, assigned: false, error: 'Ticket is already assigned.' }); continue; }
      const candidates = (await getEngineers(c.user,{ skill: ticket.category, availability: 'available' })).filter((e: any) => e.remainingCapacity > 0 && (e.skills.includes(ticket.category) || e.skills.includes('general')));
      const selected = candidates[0];
      if (!selected) { result.push({ ticketNumber: number, assigned: false, error: 'No available engineer has matching skills and capacity.' }); continue; }
      if (failureSimulation === 'engineer-unavailable') {
        failureSimulation = null;
        await Engineer.updateOne({ userId: selected.id, organizationId: c.user.organizationId },{ availability: 'away' });
        const alternatives=(await getEngineers(c.user,{skill:ticket.category,availability:'available'})).filter((e:any)=>e.remainingCapacity>0&&(e.skills.includes(ticket.category)||e.skills.includes('general')));
        result.push({ ticketNumber: number, assigned: false, error: `${selected.name} became unavailable at execution time. ${alternatives[0]?`Alternative recommendation: ${alternatives[0].name}.`:'No alternative engineer currently has capacity.'}` }); continue;
      }
      const previous = { assigneeId: null };
      ticket.assigneeId = selected.id as any;
      ticket.assignmentWorkflowId = c.workflowId;
      await ticket.save();
      const verified = await Ticket.findOne({ _id: ticket._id, organizationId: c.user.organizationId, assigneeId: selected.id }).lean();
      if (!verified) { result.push({ ticketNumber: number, assigned: false, error: 'Verification failed after assignment.' }); continue; }
      await audit(c.user,{ command: c.command,workflowId:c.workflowId,actionName:'assignTicket',targetType:'ticket',targetId:ticket.ticketNumber,previousState:previous,newState:{assigneeId:selected.id},status:'success',approvalInformation:{ approved:c.approved } });
      result.push({ ticketNumber: number, assigned: true, engineer: selected.name, engineerId: selected.id, verified: true });
    }
    for(const row of result.filter((item)=>!item.assigned))await audit(c.user,{command:c.command,workflowId:c.workflowId,actionName:'assignTicket',targetType:'ticket',targetId:row.ticketNumber,status:'failure',errorDetails:row.error??'Assignment did not complete.',approvalInformation:{approved:c.approved}});
    return result;
  } },
  reassignTicket: { schema: assignArg, roles: ['ADMIN','IT_MANAGER'], execute: async (a,c) => {
    if (!c.approved) throw Object.assign(new Error('Reassignment requires an approved workflow.'), { status: 403 });
    const results:any[]=[];
    for(const number of a.ticketNumbers){
      const ticket=await Ticket.findOne({...orgScope(c.user),ticketNumber:number.toUpperCase()});
      if(!ticket){results.push({ticketNumber:number,assigned:false,error:'Ticket not found.'});continue;}
      const previousId=String(ticket.assigneeId??'');
      const candidates=(await getEngineers(c.user,{skill:ticket.category,availability:'available'})).filter((e:any)=>e.remainingCapacity>0&&e.id!==previousId&&(e.skills.includes(ticket.category)||e.skills.includes('general')));
      const selected=candidates[0];if(!selected){results.push({ticketNumber:number,assigned:false,error:'No alternate available engineer has matching skills and capacity.'});continue;}
      const previous={assigneeId:previousId};ticket.assigneeId=selected.id as any;ticket.assignmentWorkflowId=c.workflowId;await ticket.save();
      const verified=await Ticket.exists({_id:ticket._id,organizationId:c.user.organizationId,assigneeId:selected.id});
      if(!verified){results.push({ticketNumber:number,assigned:false,error:'Reassignment verification failed.'});continue;}
      await audit(c.user,{command:c.command,workflowId:c.workflowId,actionName:'reassignTicket',targetType:'ticket',targetId:ticket.ticketNumber,previousState:previous,newState:{assigneeId:selected.id},status:'success',approvalInformation:{approved:c.approved}});
      results.push({ticketNumber:number,assigned:true,engineer:selected.name,verified:true});
    }
    for(const row of results.filter((r)=>!r.assigned))await audit(c.user,{command:c.command,workflowId:c.workflowId,actionName:'reassignTicket',targetType:'ticket',targetId:row.ticketNumber,status:'failure',errorDetails:row.error,approvalInformation:{approved:c.approved}});
    return results;
  } },
  updateTicketStatus: { schema: statusArg, roles: ['ADMIN','IT_MANAGER','ENGINEER'], execute: async (a,c) => {
    const ticket = await Ticket.findOne({ ...orgScope(c.user), ticketNumber:a.ticketNumber.toUpperCase() });
    if (!ticket) throw Object.assign(new Error('Ticket not found.'),{status:404});
    if (c.user.role === 'ENGINEER' && String(ticket.assigneeId) !== c.user.id) throw Object.assign(new Error('Engineers can update tickets assigned to them.'),{status:403});
    if (c.user.role === 'ENGINEER' && !['in_progress','waiting','resolved'].includes(a.status)) throw Object.assign(new Error('Engineers can set a ticket to in progress, waiting, or resolved.'),{status:403});
    const previous = { status:ticket.status };
    if(ticket.status===a.status){
      const verified=await Ticket.exists({_id:ticket._id,organizationId:c.user.organizationId,status:a.status});
      if(!verified)throw new Error('Ticket status verification failed.');
      await audit(c.user,{command:c.command,workflowId:c.workflowId,actionName:'updateTicketStatus',targetType:'ticket',targetId:ticket.ticketNumber,previousState:previous,newState:{status:a.status},status:'success'});
      return {ticketNumber:ticket.ticketNumber,status:a.status,verified:true,alreadyDone:true};
    }
    ticket.status = a.status;
    await ticket.save();
    const verified = await Ticket.exists({ _id:ticket._id,organizationId:c.user.organizationId,status:a.status });
    if (!verified) throw new Error('Ticket status verification failed.');
    await audit(c.user,{ command:c.command,workflowId:c.workflowId,actionName:'updateTicketStatus',targetType:'ticket',targetId:ticket.ticketNumber,previousState:previous,newState:{status:a.status},status:'success' });
    return { ticketNumber:ticket.ticketNumber, status:ticket.status, verified:true };
  } },
  addTicketComment: { schema: commentArg, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: async (a,c) => {
    const ticket = await Ticket.findOne({ ...orgScope(c.user),ticketNumber:a.ticketNumber.toUpperCase() });
    if (!ticket) throw Object.assign(new Error('Ticket not found.'),{status:404});
    if (c.user.role==='ENGINEER' && String(ticket.assigneeId)!==c.user.id) throw Object.assign(new Error('Engineers can comment on tickets assigned to them.'),{status:403});
    if (c.user.role==='EMPLOYEE' && String(ticket.requesterId)!==c.user.id) throw Object.assign(new Error('Employees can comment on their own tickets.'),{status:403});
    const existing=(ticket.comments as any[]).find((item)=>item.workflowId===c.workflowId&&item.body===a.comment);
    if(existing){await audit(c.user,{command:c.command,workflowId:c.workflowId,actionName:'addTicketComment',targetType:'ticket',targetId:ticket.ticketNumber,newState:{comment:a.comment},status:'success'});return {ticketNumber:ticket.ticketNumber,commentAdded:true,verified:true,alreadyDone:true};}
    ticket.comments.push({ authorId:c.user.id as any,authorName:c.user.name,body:a.comment,workflowId:c.workflowId,createdAt:new Date() } as any);
    await ticket.save();
    const verified = await Ticket.exists({ _id:ticket._id,organizationId:c.user.organizationId,'comments.body':a.comment,'comments.authorId':c.user.id });
    if (!verified) throw new Error('Comment verification failed.');
    await audit(c.user,{ command:c.command,workflowId:c.workflowId,actionName:'addTicketComment',targetType:'ticket',targetId:ticket.ticketNumber,newState:{comment:a.comment},status:'success' });
    return { ticketNumber:ticket.ticketNumber,commentAdded:true,verified:true };
  } },
  createTicket: { schema: ticketCreate, roles: ['ADMIN','IT_MANAGER','EMPLOYEE'], execute: async (a,c) => {
    const existing:any=await Ticket.findOne({organizationId:c.user.organizationId,originWorkflowId:c.workflowId}).lean();
    if(existing)return {ticketNumber:existing.ticketNumber,title:existing.title,status:existing.status,verified:true,alreadyDone:true};
    const number = `RSLV-${String(Date.now()).slice(-6)}-${randomUUID().slice(0,4).toUpperCase()}`;
    const ticket = await Ticket.create({ ...a,ticketNumber:number,originWorkflowId:c.workflowId,requesterId:c.user.id,organizationId:c.user.organizationId,department:a.department ?? c.user.department,slaDueAt:new Date(Date.now()+(a.priority==='critical'?4: a.priority==='high'?24:72)*3_600_000),status:'open',assigneeId:null });
    const verified = await Ticket.exists({ _id:ticket._id,organizationId:c.user.organizationId });
    if (!verified) throw new Error('Created ticket could not be verified.');
    await audit(c.user,{ command:c.command,workflowId:c.workflowId,actionName:'createTicket',targetType:'ticket',targetId:number,newState:{title:a.title,priority:a.priority},status:'success' });
    return { ticketNumber:number,title:ticket.title,status:ticket.status,verified:true };
  } },
  analyzeTicketTrends: { schema: ticketFilter, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: async (a,c) => {
    const {tickets} = await search(c.user,{...a,limit:100});
    const groups: Record<string,number> = {};
    for (const t of tickets as any[]) { const key = a.groupBy==='category'?t.category:a.groupBy==='priority'?t.priority:a.groupBy==='assignee'?(t.assigneeId?.name ?? 'Unassigned'):t.department; groups[key]=(groups[key]??0)+1; }
    return { groupedBy:a.groupBy??'department',groups,matched:tickets.length };
  } },
  generateReport: { schema: reportArg, roles: ['ADMIN','IT_MANAGER'], execute: async (a,c) => {
    const existing:any=await Report.findOne({workflowId:c.workflowId,organizationId:c.user.organizationId}).lean();
    if(existing)return {reportId:existing.reportId,reportType:existing.reportType,total:existing.snapshot?.total??0,summary:existing.snapshot?.summary??{},verified:true,alreadyDone:true};
    const now = new Date();
    const dayStart=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()));
    const weekStart=new Date(dayStart);weekStart.setUTCDate(dayStart.getUTCDate()-((dayStart.getUTCDay()+6)%7));
    const currentFrom=a.reportType==='daily'?dayStart:weekStart;
    const from=a.reportType==='weekly_compare'?new Date(weekStart.getTime()-7*24*3_600_000):currentFrom;
    const tickets = await Ticket.find({ ...orgScope(c.user),createdAt:{$gte:from} }).populate('assigneeId','name').populate('requesterId','name').lean();
    const currentTickets=tickets.filter((t:any)=>new Date(t.createdAt)>=currentFrom);
    const previousTickets=a.reportType==='weekly_compare'?tickets.filter((t:any)=>new Date(t.createdAt)<currentFrom):[];
    const summary={open:currentTickets.filter((t:any)=>activeStates.includes(t.status)).length,resolved:currentTickets.filter((t:any)=>['resolved','closed'].includes(t.status)).length,overdue:currentTickets.filter((t:any)=>activeStates.includes(t.status)&&new Date(t.slaDueAt)<now).length,currentWeek:currentTickets.length,previousWeek:previousTickets.length,change:currentTickets.length-previousTickets.length};
    const departmentCounts=await Ticket.aggregate([{$match:{...orgScope(c.user),createdAt:{$gte:from}}},{$group:{_id:'$department',count:{$sum:1}}},{$sort:{count:-1}}]);
    const engineers=a.reportType==='workload'?await getEngineers(c.user,{sort:'workload'}):[];
    const snapshot = { from, to:now, total:currentTickets.length, open:summary.open, resolved:summary.resolved, overdue:summary.overdue, summary, departmentCounts, engineers, current:currentTickets, previous:previousTickets, tickets };
    const reportId=randomUUID();
    await Report.create({ reportId,workflowId:c.workflowId,createdBy:c.user.id,organizationId:c.user.organizationId,reportType:a.reportType,snapshot });
    await audit(c.user,{command:c.command,workflowId:c.workflowId,actionName:'generateReport',targetType:'report',targetId:reportId,newState:{reportType:a.reportType,total:tickets.length},status:'success'});
    return { reportId,reportType:a.reportType,total:snapshot.total,summary,verified:true };
  } },
  getDashboardMetrics: { schema: emptyArg, roles: ['ADMIN','IT_MANAGER','ENGINEER','EMPLOYEE'], execute: async (_a,c) => {
    const q:any={...orgScope(c.user)}; if(c.user.role==='ENGINEER')q.assigneeId=c.user.id;if(c.user.role==='EMPLOYEE')q.requesterId=c.user.id;
    const [total,open,critical,resolved,overdue,byDepartment,recent] = await Promise.all([
      Ticket.countDocuments(q),Ticket.countDocuments({...q,status:{$in:activeStates}}),Ticket.countDocuments({...q,priority:'critical',status:{$in:activeStates}}),Ticket.countDocuments({...q,status:{$in:['resolved','closed']}}),Ticket.countDocuments({...q,status:{$in:activeStates},slaDueAt:{$lt:new Date()}}),
      Ticket.aggregate([{$match:q},{$group:{_id:'$department',count:{$sum:1}}},{$sort:{count:-1}}]),Ticket.find(q).sort({updatedAt:-1}).limit(6).populate('assigneeId','name').populate('requesterId','name').lean(),
    ]);
    const priority = await Ticket.aggregate([{$match:q},{$group:{_id:'$priority',count:{$sum:1}}}]);
    const engineers=await getEngineers(c.user,{sort:'workload'});
    const closed=await Ticket.find({...q,status:{$in:['resolved','closed']},updatedAt:{$gte:new Date(Date.now()-30*86400000)}}).select('createdAt updatedAt').lean();
    const averageResolutionHours=closed.length?Math.round(closed.reduce((sum:number,t:any)=>sum+(new Date(t.updatedAt).getTime()-new Date(t.createdAt).getTime())/3600000,0)/closed.length):0;
    const trendEnd=new Date();trendEnd.setUTCHours(0,0,0,0);const trendStart=new Date(trendEnd);trendStart.setUTCDate(trendStart.getUTCDate()-6);
    const trendRows=await Ticket.aggregate([{$match:{...q,createdAt:{$gte:trendStart}}},{$group:{_id:{$dateToString:{format:'%Y-%m-%d',date:'$createdAt',timezone:'UTC'}},count:{$sum:1}}}]);
    const trendByDate=new Map(trendRows.map((row:any)=>[row._id,row.count]));
    const trend=Array.from({length:7},(_,i)=>{const date=new Date(trendStart);date.setUTCDate(trendStart.getUTCDate()+i);const key=date.toISOString().slice(0,10);return {date:key,count:trendByDate.get(key)??0};});
    return {total,open,critical,resolved,overdue,averageResolutionHours,byDepartment,priority,recent,engineers:engineers.slice(0,5),trend};
  } },
};

let failureSimulation: string | null = null;
export function setFailureSimulation(value: string | null) { failureSimulation=value; }
export const availableTools = Object.keys(toolRegistry) as ToolName[];
export async function executeAllowedTool(name: ToolName, rawArgs: unknown, ctx: ToolContext) {
  const definition=toolRegistry[name];
  if(!definition)throw Object.assign(new Error('This application action is not allowed.'),{status:400});
  if(!definition.roles.includes(ctx.user.role)) {
    const error='Your role does not have permission to run this action.';
    await audit(ctx.user,{command:ctx.command,workflowId:ctx.workflowId,actionName:name,status:'blocked',errorDetails:error});
    throw Object.assign(new Error(error),{status:403});
  }
  const parsed=definition.schema.parse(rawArgs);
  if(failureSimulation==='transient-db' && ['searchTickets','filterTickets','generateReport'].includes(name)) {
    failureSimulation=null;
    await audit(ctx.user,{command:ctx.command,workflowId:ctx.workflowId,actionName:name,status:'failure',errorDetails:'Development simulation: transient request failure.'});
    throw Object.assign(new Error('Temporary data service failure. Retry the failed step safely.'),{status:503,retryable:true});
  }
  try {
    const result=await definition.execute(parsed,ctx);
    if(name==='assignTicket' && (result as any[]).length>0 && (result as any[]).every((row)=>!row.assigned)) throw Object.assign(new Error((result as any[]).map((r)=>r.error).join(' ')),{status:409,details:result});
    if(!['assignTicket','updateTicketStatus','addTicketComment','createTicket','generateReport'].includes(name)) await audit(ctx.user,{command:ctx.command,workflowId:ctx.workflowId,actionName:name,targetType:name.includes('Ticket')?'ticket':'query',status:'success',newState:{count:Array.isArray(result)?result.length:undefined}});
    return result;
  } catch(error) {
    const e=error as any;
    if(e.status===403) await audit(ctx.user,{command:ctx.command,workflowId:ctx.workflowId,actionName:name,status:'blocked',errorDetails:e.message});
    else if(!['assignTicket','updateTicketStatus','addTicketComment','createTicket','generateReport'].includes(name)) await audit(ctx.user,{command:ctx.command,workflowId:ctx.workflowId,actionName:name,status:'failure',errorDetails:e.message??'Action failed.'});
    throw error;
  }
}

export async function ticketPreview(user: AuthUser, intent: { category?: string|null; priority?: string|null; status?: string|null; department?: string|null; olderThanHours?: number|null; unassigned?: boolean; assignedToMe?: boolean; overdue?: boolean; dueWithinHours?: number }) {
  const q:any={...orgScope(user)};
  if(user.role==='ENGINEER')q.assigneeId=user.id;if(user.role==='EMPLOYEE')q.requesterId=user.id;
  if(intent.category)q.category=intent.category;if(intent.priority)q.priority=intent.priority;if(intent.status)q.status=intent.status;if(intent.department)q.department=new RegExp(`^${intent.department.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}$`,'i');
  if(intent.assignedToMe)q.assigneeId=user.id;
  if(intent.unassigned){if(user.role==='ADMIN'||user.role==='IT_MANAGER'||user.role==='EMPLOYEE')q.assigneeId=null;else q._id={$exists:false};q.status={$in:activeStates};}if(intent.olderThanHours!==undefined&&intent.olderThanHours!==null)q.createdAt={$lte:new Date(Date.now()-intent.olderThanHours*3600000)};
  if((intent.olderThanHours!==undefined&&intent.olderThanHours!==null)||intent.dueWithinHours)q.status={$in:activeStates};
  if(intent.overdue){q.status={$in:activeStates};q.slaDueAt={$lt:new Date()};}if(intent.dueWithinHours)q.slaDueAt={$gte:new Date(),$lte:new Date(Date.now()+intent.dueWithinHours*3600000)};
  return Ticket.find(q).sort({priority:-1,createdAt:1}).limit(100).populate('assigneeId','name').lean();
}

export async function historyFor(user: AuthUser, query: any = {}) {
  const q:any={organizationId:user.organizationId};
  if(user.role==='ENGINEER'||user.role==='EMPLOYEE')q.actorId=user.id;
  if(query.status)q.status=query.status;
  if(query.q){const pattern=String(query.q).slice(0,80).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');q.$or=[{command:new RegExp(pattern,'i')},{actionName:new RegExp(pattern,'i')},{targetId:new RegExp(pattern,'i')}];}
  return ActionLog.find(q).sort({timestamp:-1}).limit(100).populate('actorId','name email').lean();
}

export async function ensureUser(user: AuthUser) { return User.exists({ _id:user.id, organizationId:user.organizationId, isActive:true }); }

