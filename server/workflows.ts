import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Server } from 'socket.io';
import type { AuthUser } from './auth.js';
import { audit } from './audit.js';
import { WorkflowRun } from './models.js';
import { interpretCommand, type ParsedIntent } from './intent.js';
import { executeAllowedTool, ticketPreview, type ToolName } from './tools.js';

const actionSchema=z.object({ id:z.string().uuid(),tool:z.enum(['searchTickets','getTicketDetails','filterTickets','getEngineers','checkEngineerAvailability','calculateSLA','assignTicket','reassignTicket','updateTicketStatus','addTicketComment','createTicket','analyzeTicketTrends','generateReport','getDashboardMetrics']),label:z.string().min(2).max(120),arguments:z.record(z.string(),z.unknown()) });
export const workflowPlanSchema=z.object({ intent:z.string(),title:z.string().min(2),summary:z.string(),riskLevel:z.enum(['low','medium','high']),requiresApproval:z.boolean(),actions:z.array(actionSchema).min(1).max(8),ui:z.object({view:z.enum(['dashboard','tickets','engineers','reports']),groupBy:z.enum(['department','category','priority','assignee']).nullable(),filters:z.record(z.string(),z.unknown()) }) });
type Plan=z.infer<typeof workflowPlanSchema>;

function buildPlan(intent: ParsedIntent, command: string): Plan | null {
  const actions: Plan['actions']=[];
  const add=(tool:ToolName,label:string,args:Record<string,unknown>)=>actions.push({id:randomUUID(),tool,label,arguments:args});
  const ticketFilter={category:intent.category,priority:intent.priority,status:intent.status,department:intent.department,unassigned:intent.unassigned,olderThanHours:intent.olderThanHours,limit:100};
  const uiFilters:Record<string,unknown>={};
  if(intent.category)uiFilters.category=intent.category;if(intent.priority)uiFilters.priority=intent.priority;if(intent.department)uiFilters.department=intent.department;
  if(intent.status)uiFilters.status=intent.status;
  if(intent.olderThanHours!==null)uiFilters.olderThanHours=intent.olderThanHours;
  if(intent.unassigned)uiFilters.unassigned=true;
  if(intent.intent==='my_tickets')uiFilters.assignedToMe=true;
  if(intent.intent==='find_engineers'){uiFilters.skill=intent.category;uiFilters.availability='available';}
  if(intent.intent==='workload_analysis')uiFilters.sort='workload';
  if(intent.intent==='sla_watch')uiFilters.dueWithinHours=24;
  if(intent.intent==='department_summary'&&command.toLowerCase().includes('overdue'))uiFilters.overdue=true;
  let view:Plan['ui']['view']='tickets';let riskLevel:Plan['riskLevel']='low';let requiresApproval=false;let title='Ticket search';let summary=intent.summary;
  switch(intent.intent){
    case 'search_tickets':
      add('searchTickets','Search tickets using the detected filters',ticketFilter);
      break;
    case 'my_tickets':
      add('filterTickets','Show tickets assigned to your account',{assignedToMe:true,limit:100});break;
    case 'find_engineers':
      view='engineers';title='Find available engineers';add('checkEngineerAvailability','Check current engineer availability',{skill:intent.category,availability:'available'});break;
    case 'assign_tickets':
      title='Recommend and assign matching tickets';riskLevel='high';requiresApproval=true;
      add('searchTickets','Find eligible unassigned tickets',ticketFilter);
      add('checkEngineerAvailability','Check engineer skills and live capacity',{skill:intent.category,availability:'available'});
      add('assignTicket','Assign approved tickets using workload-aware matching',{ticketNumbers:[]});break;
    case 'department_summary':
      title=command.toLowerCase().includes('overdue')?'Overdue tickets by department':'Ticket trends by department';
      add('searchTickets','Find matching tickets',{...ticketFilter,overdue:command.toLowerCase().includes('overdue'),limit:100});
      add('analyzeTicketTrends','Group results by department',{...ticketFilter,overdue:command.toLowerCase().includes('overdue'),groupBy:'department',limit:100});break;
    case 'create_ticket':
      title='Create support ticket';riskLevel='medium';
      add('createTicket','Create a support ticket',{title:intent.title,description:intent.description,category:intent.category,priority:intent.priority});break;
    case 'add_comment':
      title='Add technical note';
      add('addTicketComment',`Add a note to ${intent.ticketNumber}`,{ticketNumber:intent.ticketNumber,comment:intent.comment});break;
    case 'resolve_ticket':
      title='Resolve support ticket';riskLevel='medium';
      add('updateTicketStatus',`Set ${intent.ticketNumber} to resolved`,{ticketNumber:intent.ticketNumber,status:'resolved'});break;
    case 'report':
      view='reports';title='Generate IT support report';riskLevel='medium';
      add('generateReport','Generate a report from current ticket data',{reportType:/compare.*week|week.*compare/i.test(command)?'weekly_compare':/workload/i.test(command)?'workload':/department/i.test(command)?'department':/sla/i.test(command)?'sla':/week/i.test(command)?'weekly':'daily'});break;
    case 'workload_analysis':
      view='engineers';title='Compare engineer workloads';
      add('getEngineers','Rank engineers by current active workload',{sort:'workload'});break;
    case 'sla_watch':
      title='Monitor approaching SLA deadlines';
      add('searchTickets','Find open tickets due in the next 24 hours',{dueWithinHours:24,limit:100});
      add('calculateSLA','Calculate remaining time and SLA risk',{dueWithinHours:24,limit:100});break;
    default:return null;
  }
  if(intent.groupBy)uiFilters.groupBy=intent.groupBy;
  return workflowPlanSchema.parse({intent:intent.intent,title,summary,riskLevel,requiresApproval,actions,ui:{view,groupBy:intent.groupBy,filters:uiFilters}});
}

export async function planWorkflow(user:AuthUser,command:string,io:Server,idempotencyKey?:string){
  const {parsed,provider,warning}=await interpretCommand(command);
  const key=idempotencyKey?.slice(0,100);
  if(key){const existing=await WorkflowRun.findOne({userId:user.id,idempotencyKey:key});if(existing)return {workflow:existing,provider,warning,duplicate:true};}
  const workflowId=`wf_${randomUUID()}`;
  const plan=buildPlan(parsed,command);
  let clarification=parsed.clarification ?? (plan?null:'I could not map this request to a supported action. Try one of the examples below.');
  let preview:any[]=[];
  let recommendations:any[]=[];
  if(plan && ['search_tickets','my_tickets','department_summary','sla_watch','assign_tickets'].includes(parsed.intent)){
    try{preview=await ticketPreview(user,{category:parsed.category,priority:parsed.priority,status:parsed.status,department:parsed.department,olderThanHours:parsed.olderThanHours,unassigned:parsed.unassigned,assignedToMe:parsed.intent==='my_tickets',overdue:parsed.intent==='department_summary'&&command.toLowerCase().includes('overdue'),dueWithinHours:parsed.intent==='sla_watch'?24:undefined});}
    catch(error){console.error('Workflow preview query failed:',error);}
  }
  if(plan?.actions.some(a=>a.tool==='assignTicket')){
    const assign=plan.actions.find(a=>a.tool==='assignTicket');if(assign)assign.arguments.ticketNumbers=preview.map((t:any)=>t.ticketNumber);
    if(preview.length){
      try{
        const engineers:any[]=await executeAllowedTool('checkEngineerAvailability',{skill:parsed.category,availability:'available'},{user,workflowId,command,approved:false}) as any[];
        const load=new Map(engineers.map((e)=>[e.id,{active:e.activeTicketCount,capacity:e.maximumCapacity,remaining:e.remainingCapacity}]));
        recommendations=preview.map((ticket:any)=>{
          const selected=engineers.find((engineer:any)=>{const current=load.get(engineer.id);return !!current&&current.remaining>0&&(engineer.skills.includes(ticket.category)||engineer.skills.includes('general'));});
          if(!selected)return {ticketNumber:ticket.ticketNumber,engineerName:null,reason:'No available matching engineer has capacity.'};
          const current=load.get(selected.id)!;load.set(selected.id,{...current,active:current.active+1,remaining:current.remaining-1});
          return {ticketNumber:ticket.ticketNumber,engineerName:selected.name,activeTicketCount:current.active,maximumCapacity:current.capacity,reason:`Matching ${ticket.category} skills · lowest active workload`};
        });
      }catch(error){console.error('Engineer recommendation preview failed:',error);}
    }
    if(preview.length===0){clarification='No unassigned active tickets currently match those filters. Adjust the priority, category, or department and try again.';plan.actions=plan.actions.filter((a)=>a.tool!=='assignTicket');plan.requiresApproval=false;plan.riskLevel='low';}
  }
  const steps=(plan?.actions??[]).map((action)=>({id:action.id,tool:action.tool,label:action.label,status:'pending'}));
  const run=await WorkflowRun.create({workflowId,userId:user.id,organizationId:user.organizationId,originalCommand:command.slice(0,1000),intent:parsed.intent,title:plan?.title??'Clarification needed',summary:plan?.summary??parsed.summary,riskLevel:plan?.riskLevel??'low',requiresApproval:plan?.requiresApproval??false,plan:plan??{actions:[],ui:{view:'dashboard',groupBy:null,filters:{}}},steps,clarification,approvalStatus:plan?.requiresApproval?'pending':'not_required',executionStatus:plan?.requiresApproval?'awaiting_approval':'draft',idempotencyKey:key});
  io.to(`user:${user.id}`).emit('workflow:planned',{workflowId,executionStatus:run.executionStatus});
  return {workflow:run,provider,warning,preview:preview.slice(0,12),recommendations};
}

export async function visibleWorkflow(user:AuthUser,workflowId:string){
  const query:any={workflowId,organizationId:user.organizationId};
  if(user.role==='ENGINEER'||user.role==='EMPLOYEE')query.userId=user.id;
  return WorkflowRun.findOne(query).lean();
}

export async function approveWorkflow(user:AuthUser,workflowId:string){
  const query:any={workflowId,organizationId:user.organizationId,executionStatus:'awaiting_approval'};
  if(user.role==='ENGINEER'||user.role==='EMPLOYEE')query.userId=user.id;
  const run=await WorkflowRun.findOne(query);
  if(!run)throw Object.assign(new Error('Workflow is not awaiting approval or is unavailable.'),{status:404});
  if(run.requiresApproval && !['ADMIN','IT_MANAGER'].includes(user.role)){
    await audit(user,{command:run.originalCommand,workflowId,actionName:'approveWorkflow',status:'blocked',errorDetails:'Manager or Admin approval is required.'});
    throw Object.assign(new Error('Only an Admin or IT Manager can approve this workflow.'),{status:403});
  }
  run.approvalStatus='approved';run.executionStatus='queued';await run.save();
  await audit(user,{command:run.originalCommand,workflowId,actionName:'approveWorkflow',targetType:'workflow',targetId:workflowId,status:'success',approvalInformation:{approvedBy:user.id,approvedAt:new Date().toISOString(),role:user.role}});
  return run;
}

const retryableTools:ToolName[]=['searchTickets','filterTickets','getTicketDetails','getEngineers','checkEngineerAvailability','calculateSLA','analyzeTicketTrends','generateReport','getDashboardMetrics'];

export async function executeWorkflow(user:AuthUser,workflowId:string,io:Server){
  const lookup:any={workflowId,organizationId:user.organizationId};if(user.role==='ENGINEER'||user.role==='EMPLOYEE')lookup.userId=user.id;
  let run=await WorkflowRun.findOne(lookup);
  if(!run)throw Object.assign(new Error('Workflow not found.'),{status:404});
  if(run.executionStatus==='completed'||run.executionStatus==='partially_completed')return {workflow:run,duplicate:true};
  if(run.executionStatus==='running')return {workflow:run,duplicate:true,inProgress:true};
  if(run.executionStatus==='awaiting_approval')throw Object.assign(new Error('Approve this workflow before execution.'),{status:409});
  if(run.clarification)throw Object.assign(new Error(run.clarification),{status:409});
  if(run.requiresApproval&&run.approvalStatus!=='approved')throw Object.assign(new Error('This workflow has not been approved.'),{status:403});
  const claimQuery:any={workflowId,organizationId:user.organizationId,executionStatus:run.executionStatus};if(user.role==='ENGINEER'||user.role==='EMPLOYEE')claimQuery.userId=user.id;
  const claimed=await WorkflowRun.findOneAndUpdate(claimQuery,{$set:{executionStatus:'running',startedAt:new Date()}},{new:true});
  if(!claimed)return {workflow:await visibleWorkflow(user,workflowId),duplicate:true,inProgress:true};
  run=claimed;
  const intent=run.plan as any;
  let stepFailure=false;let partial=false;
  for(let i=0;i<intent.actions.length;i++){
    const action=intent.actions[i];const step=run.steps.find((s:any)=>s.id===action.id) as any;
    if(step?.status==='completed')continue;
    step.status='running';step.startedAt=new Date();await run.save();
    io.to(`user:${user.id}`).emit('workflow:progress',{workflowId,stepId:action.id,label:action.label,status:'running',completed:i,total:intent.actions.length});
    try{
      let result:any;
      let attempts=0;
      while(true){
        try{result=await executeAllowedTool(action.tool as ToolName,action.arguments,{user,workflowId,command:run.originalCommand??'',approved:run.approvalStatus==='approved'||run.approvalStatus==='not_required'});break;}
        catch(error){
          const e=error as any;attempts++;
          if(e.retryable && retryableTools.includes(action.tool as ToolName)&&attempts<3){await new Promise((resolve)=>setTimeout(resolve,250*attempts));continue;}
          throw error;
        }
      }
      step.result=result;step.status='completed';step.completedAt=new Date();
      if(action.tool==='assignTicket' && Array.isArray(result) && result.some((row:any)=>!row.assigned)){
        step.status='failed';step.error='One or more assignments need follow-up. Completed assignments were kept; resume will retry only this action safely.';partial=true;
      }
      if(action.tool==='updateTicketStatus' && result?.verified!==true)throw new Error('The backend could not verify the updated ticket state.');
      if(action.tool==='createTicket' && result?.verified!==true)throw new Error('The backend could not verify the created ticket.');
      run.steps=run.steps;await run.save();
      io.to(`user:${user.id}`).emit('workflow:progress',{workflowId,stepId:action.id,label:action.label,status:step.status,result,completed:i+1,total:intent.actions.length});
      if(step.status==='failed'){
        run.executionStatus='partially_completed';run.completedAt=new Date();run.finalResult={message:step.error,results:[{step:action.label,result}],canResume:true};await run.save();stepFailure=true;break;
      }
    }catch(error){
      const e=error as any;step.status='failed';step.error=e.message??'Action failed.';step.completedAt=new Date();
      await audit(user,{command:run.originalCommand,workflowId,actionName:action.tool,targetType:'workflow-step',targetId:action.id,status:e.status===403?'blocked':'failure',errorDetails:step.error});
      run.steps=run.steps;run.executionStatus=run.steps.some((s:any)=>s.status==='completed')?'partially_completed':'failed';run.completedAt=new Date();run.finalResult={message:'Workflow stopped at the failed step. Completed steps are preserved; resume will skip them.',error:step.error,canResume:true};await run.save();
      stepFailure=true;
      io.to(`user:${user.id}`).emit('workflow:progress',{workflowId,stepId:action.id,label:action.label,status:'failed',error:step.error,completed:i,total:intent.actions.length});
      break;
    }
  }
  if(!stepFailure){
    const results=run.steps.filter((s:any)=>s.status==='completed').map((s:any)=>({step:s.label,result:s.result}));
    run.executionStatus=partial?'partially_completed':'completed';run.completedAt=new Date();run.finalResult={message:partial?'Some items need follow-up; successful actions were verified.':'Workflow completed and important changes were verified.',results};await run.save();
  }
  const fresh:any=await WorkflowRun.findOne(lookup).lean();
  io.to(`user:${user.id}`).emit('workflow:completed',{workflowId,executionStatus:fresh?.executionStatus,finalResult:fresh?.finalResult});
  return {workflow:fresh};
}

export async function listWorkflows(user:AuthUser){
  const query:any={organizationId:user.organizationId};if(user.role==='ENGINEER'||user.role==='EMPLOYEE')query.userId=user.id;
  return WorkflowRun.find(query).sort({createdAt:-1}).limit(100).lean();
}

