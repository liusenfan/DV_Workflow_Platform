import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {operations} from '../intranet/operations.mjs';
import {runHistory} from '../intranet/run-history.mjs';
import {reportScopes} from '../intranet/report-scopes.mjs';
import {groupScheduleRows} from '../intranet/schedule-view.mjs';

test('one plan card across pagination; per-round filters, canonical corrections and owner permissions stay consistent',async()=>{
 const sqlite=new DatabaseSync(':memory:');
 const db={prepare:s=>({bind:(...a)=>({run:async()=>sqlite.prepare(s).run(...a),first:async()=>sqlite.prepare(s).get(...a),all:async()=>({results:sqlite.prepare(s).all(...a)})})})};
 sqlite.exec("CREATE TABLE accounts(username TEXT,status TEXT,role TEXT);INSERT INTO accounts VALUES('alice','active','admin'),('bob','active','member')");
 const alice={username:'alice',role:'admin'},bob={username:'bob',role:'member'},bindings={alice:10,bob:20};let now=1800000000;
 const jobs=Array.from({length:31},(_,i)=>({owner:'bob',executionUid:20,request:(i+1).toString(16).padStart(32,'0'),job:String(100+i),command:'cgen sim_batch smoke',time:now-1000+i,finished:true,state:i%2?'FAILED':'COMPLETED',result:i%2?'FAIL':'PASS',endedAt:now-10}));
 jobs.push({...jobs[0],owner:'alice',executionUid:10,request:'f'.repeat(32)});
 jobs.push({...jobs[0],request:'e'.repeat(32)}); // identical Batch name, manually submitted
 const reader={tasks:async(actor,all)=>({rows:jobs.filter(r=>r.owner===actor.username||all&&actor.role==='admin').map(r=>({...r,mine:r.owner===actor.username,manage:r.owner===actor.username||actor.role==='admin'})),offline:[]}),catalog:async owner=>jobs.filter(r=>r.owner===owner)};
 const never=()=>{throw Error('must not submit or contact executor')};
 const ops=await operations(db,()=>bindings,never,reader),id='a'.repeat(32);
 await ops.save(bob,{id,start:'2099-01-01T09:00',repo:'~/dv_bachcore',mode:'sim_batch',name:'smoke',title:'nightly',cores:2,repeat:'rounds',count:40,draft:true});
 for(let i=0;i<31;i++)sqlite.prepare('INSERT INTO schedule_rounds(plan,ordinal,uid,request,job) VALUES(?,?,?,?,?)').run(id,i+1,20,jobs[i].request,jobs[i].job);
 const archive=await runHistory(db,()=>bindings,ops.tasks,never,()=>now,null,ops.scheduleProjection);
 await archive.sync();
 const q=s=>new URLSearchParams(s);
 let data=await archive.list(bob,q(''));
 assert.equal(data.total,2);assert.equal(data.matchedRuns,32);
 const group=data.rows.find(r=>r.type==='schedule');assert.equal(group.roundCount,31);assert.equal(group.rounds,undefined);assert.equal(group.counts.FAIL,15);assert.equal(group.counts.PASS,16);
 let detail=await archive.list(bob,q('plan='+id));assert.equal(detail.total,31);assert.equal(detail.rows.length,24);assert.equal(detail.rows[0].schedule.ordinal,31);
 detail=await archive.list(bob,q('plan='+id+'&page=2'));assert.equal(detail.rows.length,7);
 assert.equal((await archive.list(bob,q('result=FAIL'))).rows[0].roundCount,15);
 assert.equal((await archive.list(bob,q('plan='+id+'&result=FAIL'))).total,15);
 assert.equal((await archive.list(alice,q('scope=all'))).total,3);
 assert.equal((await archive.list(alice,q('scope=mine'))).total,1);
 assert.equal((await archive.list(bob,q('scope=all&owner=alice&plan='+id))).total,0);
 const report=reportScopes(()=>bindings,async()=>({rows:[],archives:[]}),{...reader,tasks:ops.tasks});
 let rr=await report.list(bob,true);assert.equal(rr.rows.length,32);assert.ok(rr.rows.every(r=>r.owner==='bob'));
 assert.equal(groupScheduleRows(rr.rows).find(r=>r.type==='schedule').counts.FAIL,15);
 jobs[0].result='FAIL';jobs[0].state='FAILED';now+=61;await archive.sync();
 data=await archive.list(bob,q(''));rr=await report.list(bob,false);
 assert.equal(data.rows.find(r=>r.type==='schedule').counts.FAIL,16);
 assert.equal(groupScheduleRows(rr.rows).find(r=>r.type==='schedule').counts.FAIL,16);
 assert.equal(groupScheduleRows((await ops.tasks(bob,false)).rows).find(r=>r.type==='schedule').counts.FAIL,16);
 // A paused plan can still have a real running job; no inferred terminal result.
 sqlite.prepare("UPDATE schedules SET status='paused' WHERE id=?").run(id);jobs[30].finished=false;jobs[30].state='RUNNING';jobs[30].result=null;
 const board=await ops.board(bob);const active=groupScheduleRows(board.rows).find(r=>r.type==='schedule');assert.equal(active.counts.active,1);assert.equal(active.schedule.status,'paused');
 // Rebinding does not relabel an unrelated task having the same request.
 jobs[0].executionUid=21;assert.equal((await ops.tasks(bob,false)).rows[0].schedule,null);
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM schedule_rounds').get().n,31);
 // Scheduled results survive the ordinary 90-day history expiry, without retaining raw files.
 now+=100*86400;await archive.cleanup();
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM run_history WHERE owner=? AND uid=20 AND cleared=0').get('bob').n,31);
 assert.equal(sqlite.prepare('SELECT cleared FROM run_history WHERE request=?').get('e'.repeat(32)).cleared,now);
 sqlite.close();
});
