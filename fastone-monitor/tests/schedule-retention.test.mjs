import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {scheduleRetention} from '../intranet/schedule-retention.mjs';
async function setup(){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec("CREATE TABLE schedules(owner TEXT);INSERT INTO schedules VALUES('alice'),('bob');CREATE TABLE accounts(username TEXT,status TEXT);INSERT INTO accounts VALUES('alice','active'),('bob','active');CREATE TABLE run_history(owner TEXT,uid INTEGER,request TEXT,saved INTEGER,bug TEXT,baseline TEXT)");
 const db={prepare:s=>({bind:(...a)=>({run:async()=>sqlite.prepare(s).run(...a),first:async()=>sqlite.prepare(s).get(...a),all:async()=>({results:sqlite.prepare(s).all(...a)})})})};
 let time=1000,ready=true,failLatest=false;const bindings={alice:10,bob:20},calls=[],cleaned=new Set();
 const job=(id,owner,plan,n,extra={})=>({request:id.repeat(32),owner,executionUid:bindings[owner],schedule:{id:plan,ordinal:n},finished:true,endedAt:1100,time:n,command:'cgen sim_batch smoke',...extra});
 const rows=[job('a','alice','p1',1),job('b','alice','p1',2),job('c','alice','p2',1),job('d','bob','p3',1),job('e','bob','p3',2),job('f','alice','p1',3,{finished:false}),job('0','alice','p1',0,{executionUid:99}),job('1','alice','x',1,{schedule:null})];
 const agent=async(owner,path,b,uid)=>{assert.equal(uid,bindings[owner]);assert.ok(rows.some(r=>r.request===b.request&&r.owner===owner));calls.push({owner,path,...b});
  if(path==='/api/storage-round'){
   if(failLatest&&b.request==='b'.repeat(32))throw Error('archive failed');
   return {ready,status:cleaned.has(b.request)?'cleaned':ready?'archived':'waiting',version:'v1',paths:cleaned.has(b.request)?[]:['private/'+b.request]};
  }
  if(path==='/api/storage-preview')return {token:'nonce'};
  assert.equal(path,'/api/storage-clean');assert.equal(b.version,'v1');cleaned.add(b.request);return {status:'running'};
 };
 const svc=await scheduleRetention(db,()=>bindings,{catalog:async owner=>rows.filter(r=>r.owner===owner)},{annotate:async(a,r)=>r},agent,()=>time);
 return {sqlite,svc,rows,calls,cleaned,bindings,advance:()=>time+=61,ready:v=>ready=v,fail:v=>failLatest=v,reopen:()=>scheduleRetention(db,()=>bindings,{catalog:async o=>rows.filter(r=>r.owner===o)},{annotate:async(a,r)=>r},agent,()=>time)};
}
test('per-plan latest kept; active, ordinary and foreign UID tasks untouched; cleanup survives restart without repeated deletion',async()=>{
 const x=await setup();await x.svc.tick();assert.deepEqual([...x.cleaned].sort(),['a'.repeat(32),'d'.repeat(32)]);
 assert.ok(x.calls.find(c=>c.request==='b'.repeat(32)&&c.path==='/api/storage-round'));
 assert.ok(!x.calls.some(c=>['f','0','1'].includes(c.request[0])));
 x.advance();await x.svc.tick();x.advance();await (await x.reopen()).tick();
 assert.equal(x.calls.filter(c=>c.path==='/api/storage-clean').length,2);
 assert.equal(x.sqlite.prepare("SELECT status FROM schedule_storage WHERE request=?").get('a'.repeat(32)).status,'cleaned');
 x.sqlite.close();
});
test('new round archive failure or unstable results prevent old cleanup; a different configuration still progresses',async()=>{
 const x=await setup();x.fail(true);await x.svc.tick();assert.ok(!x.cleaned.has('a'.repeat(32)));assert.ok(x.cleaned.has('d'.repeat(32)));
 x.fail(false);x.ready(false);x.advance();await x.svc.tick();assert.ok(!x.cleaned.has('a'.repeat(32)));
 x.ready(true);x.advance();await x.svc.tick();assert.ok(x.cleaned.has('a'.repeat(32)));x.sqlite.close();
});
test('protected run and pre-activation latest are kept; binding changes cannot clean an old identity',async()=>{
 const x=await setup();x.sqlite.prepare('INSERT INTO run_history VALUES(?,?,?,?,?,?)').run('alice',10,'a'.repeat(32),1,'','');
 x.rows.find(r=>r.request==='e'.repeat(32)).endedAt=900;
 await x.svc.tick();assert.equal(x.cleaned.size,0);
 x.bindings.alice=11;x.advance();await x.svc.tick();assert.equal(x.cleaned.size,0);x.sqlite.close();
});
