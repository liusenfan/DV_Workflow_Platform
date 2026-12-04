import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {operations} from '../intranet/operations.mjs';
import {createHash} from 'node:crypto';
const admin={username:'alice',role:'admin'},member={username:'bob',role:'member'};
test('my-task schedules restrict both admins and members to their own plans without remote calls',async()=>{
 const x=await setup();await x.svc.save(member,x.config('a',{draft:true}));await x.svc.save(admin,x.config('b',{draft:true}));
 assert.deepEqual((await x.svc.plans(admin,'mine')).map(r=>r.owner),['alice']);
 assert.deepEqual((await x.svc.plans(member,'mine')).map(r=>r.owner),['bob']);
 assert.deepEqual((await x.svc.plans(member,'all')).map(r=>r.owner),['bob']);
 assert.equal((await x.svc.plans(admin)).length,2);assert.equal(x.calls.length,0);x.sqlite.close();
});
async function setup(){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec("CREATE TABLE accounts(username TEXT,status TEXT,role TEXT);INSERT INTO accounts VALUES('alice','active','admin'),('bob','active','member')");
 const db={prepare:s=>({bind:(...a)=>({run:async()=>sqlite.prepare(s).run(...a),first:async()=>sqlite.prepare(s).get(...a),all:async()=>({results:sqlite.prepare(s).all(...a)})})})};
 const bindings={alice:10,bob:20},jobs=[],calls=[],requests=new Map();let lose=false,revision=1;
 const reader={catalog:async owner=>jobs.filter(j=>j.owner===owner),tasks:async(actor,all)=>({rows:jobs.filter(j=>all||j.owner===actor.username).map(j=>({...j,executionUid:j.executionUid??bindings[j.owner],mine:j.owner===actor.username})),offline:[]}),invalidate:()=>{}};
 const agent=async(owner,path,b,uid)=>{
  assert.equal(uid,bindings[owner]);calls.push({owner,path,body:b});
  if(path.endsWith('health'))return {gitWorkspace:1};
  if(b?.action==='update')return {dv:String(revision).repeat(40),rtl:'b'.repeat(40),check:'c'.repeat(64),freshness:{dv:{state:'current'},rtl:{state:'current'}}};
  assert.ok(path==='/api/regressions'||path==='/api/git-launch');
  if(!requests.has(b.request)){const j={owner,job:String(100+jobs.length),request:b.request,finished:false,state:'PENDING'};jobs.push(j);requests.set(b.request,j)}
  if(lose){lose=false;throw Error('receipt lost')}
  return requests.get(b.request);
 };
 const svc=await operations(db,()=>bindings,agent,reader);
 const config=(id,extra={})=>({id:id.repeat(32),start:'2099-01-01T09:00',repo:'~/dv_bachcore',mode:'sim_batch',name:'smoke',cores:2,repeat:'rounds',count:2,...extra});
 const due=id=>sqlite.prepare('UPDATE schedules SET due=0 WHERE id=?').run(id.repeat(32));
 const plan=id=>sqlite.prepare('SELECT * FROM schedules WHERE id=?').get(id.repeat(32));
 return {sqlite,svc,jobs,calls,config,due,plan,bindings,reopen:()=>operations(db,()=>bindings,agent,reader),lose:()=>lose=true,revision:n=>revision=n};
}
test('independent Batch configurations run concurrently; each waits for prior completion; N means completed rounds',async()=>{
 const x=await setup();await x.svc.save(member,x.config('a'));await x.svc.save(member,x.config('b',{name:'ts_smoke'}));x.due('a');x.due('b');
 await x.svc.tick();await x.svc.tick();await x.svc.tick();assert.equal(x.jobs.length,2);assert.equal(x.plan('a').done,0);
 x.jobs[0].finished=true;x.jobs[0].state='FAILED';await x.svc.tick();assert.equal(x.jobs.length,3);assert.equal(x.plan('a').done,1);
 x.jobs[2].finished=true;x.jobs[2].state='COMPLETED';await x.svc.tick();assert.equal(x.plan('a').status,'finished');assert.equal(x.plan('a').done,2);assert.equal(x.jobs.length,3);
 assert.equal(new Set(x.jobs.map(j=>j.request)).size,3);
});
test('board associates canonical jobs with plans, keeps ordinary jobs and never copies execution results',async()=>{
 const x=await setup();await x.svc.save(member,x.config('a'));x.due('a');await x.svc.tick();
 x.jobs[0].progress={stage:'DUT'};x.jobs[0].elapsedSeconds=120;
 x.jobs.push({owner:'bob',request:'f'.repeat(32),job:'999',state:'RUNNING',command:'cgen sim_batch smoke'});
 let b=await x.svc.board(member);assert.equal(b.rows.length,2);assert.equal(b.plans.length,1);
 const scheduled=b.rows.find(j=>j.schedule);assert.equal(scheduled.schedule.id,'a'.repeat(32));assert.equal(scheduled.schedule.ordinal,1);assert.equal(scheduled.progress.stage,'DUT');assert.equal(scheduled.elapsedSeconds,120);
 assert.equal(b.rows.find(j=>j.job==='999').schedule,null);
 x.jobs[0].finished=true;x.jobs[0].result='FAIL';x.jobs[0].state='FAILED';
 b=await x.svc.board(member);assert.equal(b.rows.find(j=>j.schedule).result,'FAIL');assert.equal(b.plans[0].done,0);
 // Same request under another execution UID must not acquire the old plan association.
 x.jobs[0].executionUid=21;b=await x.svc.board(member);assert.equal(b.rows[0].schedule,null);
 assert.equal((await x.svc.board(admin)).rows.length,0);x.sqlite.close();
});
test('legacy once/daily jobs use deterministic request identity, including missing receipts',async()=>{
 const x=await setup();await x.svc.save(member,x.config('a',{repeat:'once'}));
 const p=x.plan('a'),request=createHash('sha256').update('plan/'+p.id+'/'+p.due).digest('hex').slice(0,32);
 x.sqlite.prepare("UPDATE schedules SET status='blocked' WHERE id=?").run(p.id);
 x.jobs.push({owner:'bob',request,job:'555',state:'RUNNING'});
 assert.equal((await x.svc.board(member)).rows[0].schedule.id,p.id);
 x.sqlite.prepare("INSERT INTO schedule_events VALUES(?,?,'提交','已提交','555')").run(p.id,p.due);
 x.sqlite.prepare("UPDATE schedules SET status='finished' WHERE id=?").run(p.id);
 assert.equal((await x.svc.board(member)).rows[0].schedule.id,p.id);x.sqlite.close();
});
test('lost receipt retries same persisted request, pause does not kill active job, restart resumes same round',async()=>{
 const x=await setup();await x.svc.save(member,x.config('a',{count:1}));x.due('a');x.lose();await x.svc.tick();assert.equal(x.plan('a').status,'blocked');
 await x.svc.change(member,{id:'a'.repeat(32),action:'retry'});await x.svc.tick();assert.equal(x.jobs.length,1);assert.equal(x.plan('a').status,'running');
 await x.svc.change(member,{id:'a'.repeat(32),action:'pause'});x.jobs[0].finished=true;x.jobs[0].state='COMPLETED';await x.svc.tick();assert.equal(x.plan('a').done,1);
 await x.svc.change(member,{id:'a'.repeat(32),action:'resume'});await x.svc.tick();assert.equal(x.plan('a').status,'finished');assert.equal(x.jobs.length,1);
 assert.equal(x.calls.filter(c=>c.path.includes('stop')).length,0);
});
test('always online refreshes two Git branches each round, preserves locked retry version and checks administrator role',async()=>{
 const x=await setup(),cfg=x.config('a',{repeat:'always',source:'git',dvBranch:'main',rtlBranch:'branch_85p_full'});
 await assert.rejects(x.svc.save(member,cfg),{code:403});await assert.rejects(x.svc.save(member,{...cfg,repeat:'rounds'}),{code:403});
 await x.svc.save(admin,cfg);x.due('a');x.lose();await x.svc.tick();x.revision(2);
 await x.svc.change(admin,{id:cfg.id,action:'retry'});await x.svc.tick();assert.equal(x.calls.filter(c=>c.body?.action==='update').length,1);
 const submits=x.calls.filter(c=>c.body?.action==='submit');assert.equal(submits[0].body.dv,submits[1].body.dv);
 x.jobs[0].finished=true;x.jobs[0].state='FAILED';await x.svc.tick();assert.equal(x.calls.filter(c=>c.body?.action==='update').length,2);assert.equal(x.jobs.length,2);
 assert.equal(x.calls.filter(c=>c.body?.action==='submit').at(-1).body.dv,'2'.repeat(40));
 x.sqlite.exec("UPDATE accounts SET role='member' WHERE username='alice'");x.jobs[1].finished=true;x.jobs[1].state='COMPLETED';await x.svc.tick();assert.equal(x.plan('a').status,'blocked');assert.equal(x.jobs.length,2);
});
test('resource failures block only affected configuration, identity changes do not submit',async()=>{
 const x=await setup();await x.svc.save(member,x.config('a'));x.due('a');await x.svc.tick();x.jobs[0].finished=true;x.jobs[0].state='OUT_OF_MEMORY';await x.svc.tick();assert.equal(x.plan('a').status,'blocked');assert.equal(x.plan('a').done,1);
 x.bindings.bob=21;await assert.rejects(x.svc.change(admin,{id:'a'.repeat(32),action:'retry'}),{code:409});assert.equal(x.jobs.length,1);
});
test('gateway restart and concurrent ticks recover pending receipt without duplicate execution',async()=>{
 const x=await setup();await x.svc.save(member,x.config('a'));x.due('a');x.lose();await x.svc.tick();
 x.sqlite.exec("UPDATE schedules SET status='dispatching',lease=0");
 const restored=await x.reopen();await Promise.all([restored.tick(),x.svc.tick()]);assert.equal(x.jobs.length,1);assert.equal(x.plan('a').status,'running');
 x.jobs[0].finished=true;x.jobs[0].state='COMPLETED';await restored.tick();assert.equal(x.jobs.length,2);assert.equal(x.plan('a').done,1);
});
