import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { Server } from 'socket.io';
import { createApp } from '../server/app.js';
import { ActionLog, Engineer, Report, Ticket, User, WorkflowRun } from '../server/models.js';

const ORG='resolveai-test-suite';
const FOREIGN='resolveai-other-org';
const password='TestResolveAI!2026';
const io=new Server();
const app=createApp(io);
let tokens:Record<string,string>={};
let ids:Record<string,string>={};

async function login(email:string){const r=await request(app).post('/api/auth/login').send({email,password});expect(r.status).toBe(200);return (r.headers['set-cookie'] as string[])[0].split(';')[0];}
const auth=(cookie:string)=>({cookie});

describe('ResolveAI API and workflow execution',()=>{
  beforeAll(async()=>{
    process.env.MONGODB_URI='mongodb://127.0.0.1:27017/resolveai_test_suite';
    process.env.JWT_SECRET='resolveai-test-secret-long-enough';
    process.env.NODE_ENV='test';
    delete process.env.OPENAI_API_KEY;
    await mongoose.connect(process.env.MONGODB_URI);
    await Promise.all([ActionLog.deleteMany({organizationId:ORG}),Report.deleteMany({organizationId:ORG}),WorkflowRun.deleteMany({organizationId:ORG}),Ticket.deleteMany({organizationId:{$in:[ORG,FOREIGN]}}),Engineer.deleteMany({organizationId:ORG}),User.deleteMany({organizationId:{$in:[ORG,FOREIGN]}})]);
    const hash=await bcrypt.hash(password,4);
    const users=await User.insertMany([
      {name:'Test Admin',email:'admin@test.resolveai',passwordHash:hash,role:'ADMIN',department:'IT',organizationId:ORG,isActive:true},
      {name:'Test Manager',email:'manager@test.resolveai',passwordHash:hash,role:'IT_MANAGER',department:'IT',organizationId:ORG,isActive:true},
      {name:'Engineer One',email:'engineer1@test.resolveai',passwordHash:hash,role:'ENGINEER',department:'IT',organizationId:ORG,isActive:true},
      {name:'Engineer Two',email:'engineer2@test.resolveai',passwordHash:hash,role:'ENGINEER',department:'IT',organizationId:ORG,isActive:true},
      {name:'Test Employee',email:'employee@test.resolveai',passwordHash:hash,role:'EMPLOYEE',department:'Finance',organizationId:ORG,isActive:true},
      {name:'Foreign Employee',email:'foreign@test.resolveai',passwordHash:hash,role:'EMPLOYEE',department:'IT',organizationId:FOREIGN,isActive:true},
    ]);
    for(const user of users)ids[user.email]=String(user._id);
    const engineerIds=[ids['engineer1@test.resolveai'],ids['engineer2@test.resolveai']];
    await Engineer.insertMany(engineerIds.map((userId,i)=>({userId,organizationId:ORG,skills:['network','general'],department:'IT',availability:i===0?'available':'available',maximumCapacity:5,activeTicketCount:0})));
    const now=Date.now();
    await Ticket.insertMany([
      {ticketNumber:'TKT-2001',title:'Employee laptop connection trouble',description:'A Finance laptop cannot join the wireless network.',category:'network',priority:'high',status:'open',requesterId:ids['employee@test.resolveai'],assigneeId:null,department:'Finance',slaDueAt:new Date(now+8*3600000),organizationId:ORG,createdAt:new Date(now-8*3600000)},
      {ticketNumber:'TKT-2002',title:'Assigned engineer VPN issue',description:'VPN disconnects after sleep.',category:'network',priority:'medium',status:'in_progress',requesterId:ids['manager@test.resolveai'],assigneeId:engineerIds[0],department:'IT',slaDueAt:new Date(now+12*3600000),organizationId:ORG,createdAt:new Date(now-6*3600000)},
      {ticketNumber:'TKT-2003',title:'Critical switch outage',description:'Core switch is unavailable.',category:'network',priority:'critical',status:'open',requesterId:ids['employee@test.resolveai'],assigneeId:null,department:'IT',slaDueAt:new Date(now+4*3600000),organizationId:ORG,createdAt:new Date(now-10*3600000)},
      {ticketNumber:'TKT-2004',title:'Critical network route failure',description:'A route is failing in the west office.',category:'network',priority:'critical',status:'open',requesterId:ids['employee@test.resolveai'],assigneeId:null,department:'IT',slaDueAt:new Date(now+4*3600000),organizationId:ORG,createdAt:new Date(now-11*3600000)},
      {ticketNumber:'TKT-9001',title:'Foreign organization record',description:'Must remain hidden.',category:'network',priority:'critical',status:'open',requesterId:ids['foreign@test.resolveai'],assigneeId:null,department:'IT',slaDueAt:new Date(now+4*3600000),organizationId:FOREIGN,createdAt:new Date(now-2*3600000)},
    ]);
    tokens.admin=await login('admin@test.resolveai');tokens.manager=await login('manager@test.resolveai');tokens.engineer=await login('engineer1@test.resolveai');tokens.employee=await login('employee@test.resolveai');tokens.foreign=await login('foreign@test.resolveai');
  });

  afterAll(async()=>{
    await Promise.all([ActionLog.deleteMany({organizationId:ORG}),Report.deleteMany({organizationId:ORG}),WorkflowRun.deleteMany({organizationId:ORG}),Ticket.deleteMany({organizationId:{$in:[ORG,FOREIGN]}}),Engineer.deleteMany({organizationId:ORG}),User.deleteMany({organizationId:{$in:[ORG,FOREIGN]}})]);
    await mongoose.disconnect();
  });

  it('authenticates valid accounts and rejects invalid passwords',async()=>{
    const ok=await request(app).post('/api/auth/login').send({email:'manager@test.resolveai',password});expect(ok.status).toBe(200);expect(ok.body.user.role).toBe('IT_MANAGER');expect(ok.headers['set-cookie'][0]).toContain('HttpOnly');
    const bad=await request(app).post('/api/auth/login').send({email:'manager@test.resolveai',password:'wrong'});expect(bad.status).toBe(401);
    expect((await request(app).get('/api/tickets')).status).toBe(401);
  });

  it('scopes ticket lists and details by role and organization',async()=>{
    const employee=await request(app).get('/api/tickets').set(auth(tokens.employee));expect(employee.status).toBe(200);expect(employee.body.tickets.every((t:any)=>t.requesterId._id===ids['employee@test.resolveai'])).toBe(true);expect(employee.body.total).toBe(3);
    const engineer=await request(app).get('/api/tickets').set(auth(tokens.engineer));expect(engineer.status).toBe(200);expect(engineer.body.total).toBe(1);expect(engineer.body.tickets[0].ticketNumber).toBe('TKT-2002');
    const crossOrg=await request(app).get('/api/tickets/TKT-9001').set(auth(tokens.manager));expect(crossOrg.status).toBe(404);
    const hidden=await request(app).get('/api/tickets/TKT-2002').set(auth(tokens.employee));expect(hidden.status).toBe(404);
  });

  it('returns database-backed dashboard analytics and a complete seven-day trend',async()=>{
    const r=await request(app).get('/api/dashboard').set(auth(tokens.manager));
    expect(r.status).toBe(200);expect(r.body.total).toBe(4);expect(r.body.open).toBe(4);expect(r.body.engineers).toHaveLength(2);
    expect(r.body.trend).toHaveLength(7);expect(r.body.trend.every((point:any)=>Number.isInteger(point.count)&&point.count>=0)).toBe(true);
  });

  it('blocks and audits an employee attempt at Admin-only role management',async()=>{
    const r=await request(app).get('/api/admin/users').set(auth(tokens.employee));expect(r.status).toBe(403);
    for(let i=0;i<10&&!(await ActionLog.exists({organizationId:ORG,actorId:ids['employee@test.resolveai'],status:'blocked'}));i++)await new Promise((resolve)=>setTimeout(resolve,30));
    expect(await ActionLog.exists({organizationId:ORG,actorId:ids['employee@test.resolveai'],status:'blocked'})).toBeTruthy();
  });

  it('asks a targeted clarification for an underspecified assignment',async()=>{
    const r=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send({command:'Assign pending tickets to an engineer'});
    expect(r.status).toBe(201);expect(r.body.workflow.clarification).toContain('Which category or department');expect(r.body.workflow.plan.actions).toHaveLength(0);
  });

  it('previews, requires approval, assigns deterministically, verifies state, and prevents duplicate execution',async()=>{
    const plan=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send({command:'Assign critical network tickets to available network engineers',idempotencyKey:'assignment-2003'});
    expect(plan.status).toBe(201);const workflow=plan.body.workflow;expect(workflow.executionStatus).toBe('awaiting_approval');expect(plan.body.preview.some((t:any)=>t.ticketNumber==='TKT-2003')).toBe(true);
    const early=await request(app).post(`/api/workflows/${workflow.workflowId}/execute`).set(auth(tokens.manager)).send({});expect(early.status).toBe(409);
    const approve=await request(app).post(`/api/workflows/${workflow.workflowId}/approve`).set(auth(tokens.manager)).send({});expect(approve.status).toBe(200);
    const done=await request(app).post(`/api/workflows/${workflow.workflowId}/execute`).set(auth(tokens.manager)).send({});expect(done.status).toBe(200);expect(done.body.workflow.executionStatus).toBe('completed');
    const ticket:any=await Ticket.findOne({organizationId:ORG,ticketNumber:'TKT-2003'}).lean();expect(ticket.assigneeId).toBeTruthy();expect(ticket.assignmentWorkflowId).toBe(workflow.workflowId);
    const again=await request(app).post(`/api/workflows/${workflow.workflowId}/execute`).set(auth(tokens.manager)).send({});expect(again.body.duplicate).toBe(true);
    expect(await ActionLog.countDocuments({organizationId:ORG,workflowId:workflow.workflowId,actionName:'assignTicket',status:'success'})).toBe(2);
  });

  it('recovers from an engineer becoming unavailable without duplicating completed assignments',async()=>{
    await Ticket.create({ticketNumber:'TKT-2005',title:'Critical network outage test',description:'Test route outage.',category:'network',priority:'critical',status:'open',requesterId:ids['employee@test.resolveai'],assigneeId:null,department:'IT',slaDueAt:new Date(Date.now()+4*3600000),organizationId:ORG,createdAt:new Date(Date.now()-2*3600000)});
    await request(app).post('/api/dev/failure-simulation').set(auth(tokens.admin)).send({scenario:'engineer-unavailable'}).expect(200);
    const plan=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send({command:'Assign critical network tickets to available network engineers'});
    const id=plan.body.workflow.workflowId;
    await request(app).post(`/api/workflows/${id}/approve`).set(auth(tokens.manager)).send({}).expect(200);
    const failed=await request(app).post(`/api/workflows/${id}/execute`).set(auth(tokens.manager)).send({});expect(failed.body.workflow.executionStatus).toBe('partially_completed');expect(failed.body.workflow.steps.some((s:any)=>s.error?.includes('Alternative recommendation'))).toBe(true);
    const resumed=await request(app).post(`/api/workflows/${id}/retry`).set(auth(tokens.manager)).send({});expect(resumed.body.workflow.executionStatus).toBe('completed');
    const ticket:any=await Ticket.findOne({organizationId:ORG,ticketNumber:'TKT-2005'}).lean();expect(ticket.assigneeId).toBeTruthy();expect(ticket.assignmentWorkflowId).toBe(id);
  });

  it('safely retries a transient read failure and resumes from its checkpoint',async()=>{
    await request(app).post('/api/dev/failure-simulation').set(auth(tokens.admin)).send({scenario:'transient-db'}).expect(200);
    const plan=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send({command:'Show all critical network tickets'});const id=plan.body.workflow.workflowId;
    const executed=await request(app).post(`/api/workflows/${id}/execute`).set(auth(tokens.manager)).send({});expect(executed.body.workflow.executionStatus).toBe('completed');
    const failedLogs=await ActionLog.countDocuments({organizationId:ORG,workflowId:id,status:'failure'});expect(failedLogs).toBe(1);
  });

  it('executes a natural language ticket search using the local demo interpreter',async()=>{
    const plan=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send({command:'Show all critical network tickets'});expect(plan.body.provider).toBe('local-demo');
    const output=await request(app).post(`/api/workflows/${plan.body.workflow.workflowId}/execute`).set(auth(tokens.manager)).send({});expect(output.body.workflow.executionStatus).toBe('completed');
    expect(output.body.workflow.steps[0].result.tickets.some((t:any)=>t.ticketNumber==='TKT-2003')).toBe(true);
  });

  it('validates the supported command set for weekly comparison and technical comments',async()=>{
    const compare=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send({command:'Compare this week’s tickets with last week’s tickets'});expect(compare.body.workflow.plan.actions[0].arguments.reportType).toBe('weekly_compare');
    const comment=await request(app).post('/api/ai/plan').set(auth(tokens.employee)).send({command:'Add a technical note to ticket TKT-2001: Wi-Fi reset resolved the issue'});expect(comment.body.workflow.plan.actions[0].arguments.comment).toBe('Wi-Fi reset resolved the issue');
  });

  it('creates an idempotent employee ticket using the secure local session cookie',async()=>{
    const payload={title:'Approved laptop replacement',description:'The keyboard is no longer responding to input.',category:'hardware',priority:'high'};
    const first=await request(app).post('/api/tickets').set(auth(tokens.employee)).set('idempotency-key','create-ticket-once').send(payload);expect(first.status).toBe(201);expect(first.body.verified).toBe(true);
    const second=await request(app).post('/api/tickets').set(auth(tokens.employee)).set('idempotency-key','create-ticket-once').send(payload);expect(second.status).toBe(201);expect(second.body.ticketNumber).toBe(first.body.ticketNumber);expect(second.body.alreadyDone).toBe(true);
    expect(await Ticket.countDocuments({organizationId:ORG,title:payload.title})).toBe(1);
  });

  it('generates a persistent report and serves real CSV and PDF downloads',async()=>{
    const plan=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send({command:'Generate today’s IT support report'});const id=plan.body.workflow.workflowId;
    const executed=await request(app).post(`/api/workflows/${id}/execute`).set(auth(tokens.manager)).send({});expect(executed.body.workflow.executionStatus).toBe('completed');
    const reportId=executed.body.workflow.steps[0].result.reportId;expect(await Report.exists({reportId,organizationId:ORG})).toBeTruthy();
    const csv=await request(app).get(`/api/reports/${reportId}.csv`).set(auth(tokens.manager));expect(csv.status).toBe(200);expect(csv.headers['content-type']).toContain('text/csv');expect(csv.text).toContain('"Ticket","Title"');
    const pdf=await request(app).get(`/api/reports/${reportId}.pdf`).set(auth(tokens.manager));expect(pdf.status).toBe(200);expect(pdf.headers['content-type']).toContain('application/pdf');
  });

  it('uses idempotency keys when the same plan request is repeated',async()=>{
    const payload={command:'Show all critical network tickets',idempotencyKey:'same-plan-key'};
    const a=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send(payload);const b=await request(app).post('/api/ai/plan').set(auth(tokens.manager)).send(payload);
    expect(a.body.workflow.workflowId).toBe(b.body.workflow.workflowId);expect(b.body.duplicate).toBe(true);
  });
});
