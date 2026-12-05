import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { connectDatabase } from './db.js';
import { ActionLog, Engineer, Report, Ticket, User, WorkflowRun } from './models.js';

const ORG='resolve-demo';

async function seed(){
  await connectDatabase();
  const passwordHash=await bcrypt.hash('ResolveAI!2026',12);
  const previousUsers=await User.find({organizationId:ORG}).select('_id').lean();
  const previousIds=previousUsers.map((u:any)=>u._id);
  await Promise.all([ActionLog.deleteMany({organizationId:ORG}),Report.deleteMany({organizationId:ORG}),WorkflowRun.deleteMany({organizationId:ORG}),Ticket.deleteMany({organizationId:ORG}),Engineer.deleteMany({userId:{$in:previousIds}}),User.deleteMany({organizationId:ORG})]);
  const userRows=[
    {name:'Alex Morgan',email:'admin@resolveai.demo',role:'ADMIN',department:'IT'},
    {name:'Jordan Lee',email:'manager@resolveai.demo',role:'IT_MANAGER',department:'IT'},
    {name:'Taylor Reed',email:'engineer@resolveai.demo',role:'ENGINEER',department:'IT'},
    {name:'Casey Patel',email:'employee@resolveai.demo',role:'EMPLOYEE',department:'Finance'},
    {name:'Maya Chen',email:'maya.chen@resolveai.demo',role:'ENGINEER',department:'IT'},
    {name:'Noah Williams',email:'noah.williams@resolveai.demo',role:'ENGINEER',department:'IT'},
    {name:'Ava Johnson',email:'ava.johnson@resolveai.demo',role:'ENGINEER',department:'IT'},
    {name:'Ethan Shah',email:'ethan.shah@resolveai.demo',role:'ENGINEER',department:'IT'},
    {name:'Priya Nair',email:'priya.nair@resolveai.demo',role:'ENGINEER',department:'IT'},
    {name:'Lucas Martin',email:'lucas.martin@resolveai.demo',role:'ENGINEER',department:'IT'},
    {name:'Zoe Kim',email:'zoe.kim@resolveai.demo',role:'ENGINEER',department:'IT'},
    {name:'Omar Hassan',email:'omar.hassan@resolveai.demo',role:'ENGINEER',department:'IT'},
  ];
  const users=await User.insertMany(userRows.map((u)=>({...u,passwordHash,organizationId:ORG,isActive:true})));
  const byEmail=new Map(users.map((u)=>[u.email,u]));
  const skillSets=[['network','vpn','wireless'],['network','infrastructure','firewall'],['hardware','laptop','endpoint'],['software','windows','installation'],['access','identity','mfa'],['email','microsoft 365','software'],['infrastructure','server','network'],['hardware','network','endpoint'],['network','software','general']];
  const engineerUsers=users.filter((u)=>u.role==='ENGINEER');
  await Engineer.insertMany(engineerUsers.map((u,i)=>({userId:u._id,organizationId:ORG,skills:skillSets[i],department:'IT',availability:i===6?'away':i===5?'busy':'available',maximumCapacity:i===2?5:6,activeTicketCount:0})));
  const departments=['IT','Finance','People','Operations','Engineering','Sales'];
  const categories=['network','hardware','software','access','email','infrastructure','network','software','hardware','access'];
  const titles=[
    'VPN disconnects during client calls','Wireless access point drops connections','Laptop battery will not charge','Unable to install approved design software','Two-factor login prompt loops continuously','Shared inbox missing recent messages','Build server runners reporting disk pressure','Critical branch network latency spike','New employee access request still pending','Email attachments rejected by mail gateway','Docking station display flickers','CRM update fails on launch','Conference room Wi-Fi is unstable','Password reset link has expired','File share unavailable to Finance team','Desktop replacement request','Calendar sync stopped on mobile','Firewall rule request for vendor portal','Printer queue blocked on floor three','VPN certificate renewal needed','SaaS license provisioning delay','Laptop fan runs at maximum speed','DNS resolution failures in regional office','Mailbox quota alert after archive','Critical access outage for payroll staff','Developer environment package install fails','Shared drive latency in operations','MFA device was replaced','Video calls freeze on wireless','Staging application returns gateway errors',
  ];
  const priorityAt=(i:number)=>i===0||i%11===7||i===24?'critical':i%5===0?'high':i%3===0?'medium':'low';
  const statusAt=(i:number)=>i%9===8?'resolved':i%7===6?'waiting':i%4===3?'in_progress':'open';
  const tickets=[];
  for(let i=0;i<30;i++){
    const ageHours=[54,31,29,14,5,80,20,47,8,3,39,62,1,18,28,6,2,75,33,23,9,16,43,4,95,11,37,7,21,52][i];
    const createdAt=new Date(Date.now()-ageHours*3_600_000);
    const priority=priorityAt(i);const status=statusAt(i);
    const requester=i%5===0?byEmail.get('employee@resolveai.demo')!:users[(i%3)+1];
    const assignee=(i%4===1||i%6===2||status==='in_progress')?engineerUsers[(i*3)%engineerUsers.length]:null;
    const dueOffset=i%6===0?-12:i%6===1?5:i%6===2?19:priority==='critical'?8:36;
    tickets.push({ticketNumber:`TKT-${String(1001+i)}`,title:titles[i],description:`${titles[i]}. The issue affects ${departments[i%departments.length]} workflows. User reports began ${ageHours} hours ago.`,category:categories[i%categories.length],priority,status,requesterId:requester?._id,assigneeId:assignee?._id??null,department:departments[i%departments.length],slaDueAt:new Date(Date.now()+dueOffset*3_600_000),organizationId:ORG,createdAt,updatedAt:status==='resolved'?new Date(createdAt.getTime()+Math.min(ageHours,24)*3_600_000):createdAt,comments:i%4===0?[{authorId:byEmail.get('manager@resolveai.demo')?._id,authorName:'Jordan Lee',body:'Initial triage completed; monitoring the next update.',createdAt:new Date(createdAt.getTime()+2*3_600_000)}]:[]});
  }
  await Ticket.insertMany(tickets);
  const historyActors=[byEmail.get('manager@resolveai.demo')!,byEmail.get('engineer@resolveai.demo')!,byEmail.get('employee@resolveai.demo')!];
  await ActionLog.insertMany([
    {actorId:historyActors[0]._id,actorRole:'IT_MANAGER',organizationId:ORG,command:'Show overdue tickets grouped by department',workflowId:'wf_seed_001',actionName:'searchTickets',targetType:'query',status:'success',timestamp:new Date(Date.now()-2*3_600_000)},
    {actorId:historyActors[1]._id,actorRole:'ENGINEER',organizationId:ORG,command:'Resolve TKT-1009',workflowId:'wf_seed_002',actionName:'updateTicketStatus',targetType:'ticket',targetId:'TKT-1009',previousState:{status:'in_progress'},newState:{status:'resolved'},status:'success',timestamp:new Date(Date.now()-5*3_600_000)},
    {actorId:historyActors[2]._id,actorRole:'EMPLOYEE',organizationId:ORG,command:'Show my tickets',workflowId:'wf_seed_003',actionName:'filterTickets',targetType:'query',status:'success',timestamp:new Date(Date.now()-24*3_600_000)},
    {actorId:historyActors[2]._id,actorRole:'EMPLOYEE',organizationId:ORG,command:'Change another user role to Admin',workflowId:'wf_seed_004',actionName:'changeUserRole',targetType:'user',targetId:'example-user',status:'blocked',errorDetails:'Employee role cannot access Admin-only role management.',timestamp:new Date(Date.now()-36*3_600_000)},
  ]);
  console.log(`Seeded ${users.length} users, ${engineerUsers.length} engineers, 30 tickets, and 4 action history entries in ${ORG}.`);
  await (await import('mongoose')).default.disconnect();
}

seed().catch(async(error)=>{console.error(error);await (await import('mongoose')).default.disconnect().catch(()=>undefined);process.exitCode=1;});

