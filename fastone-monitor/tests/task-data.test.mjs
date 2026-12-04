import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {executionRecords,taskData} from '../intranet/task-data.mjs';import {runHistory} from '../intranet/run-history.mjs';import {reportScopes} from '../intranet/report-scopes.mjs';
import {taskId,caseId,caseRunId,bugId} from '../intranet/data-identity.mjs';
const rid='a'.repeat(32),row={resultVersion:'canonical-v1',factsAt:100,request:rid,job:'753908',command:'cgen sim_batch smoke',time:1790000000,finished:true,result:'FAIL',state:'FAILED'};
function database(){const sql=new DatabaseSync(':memory:');const db={prepare:s=>({bind:(...a)=>({run:async()=>sql.prepare(s).run(...a),first:async()=>sql.prepare(s).get(...a),all:async()=>({results:sql.prepare(s).all(...a)})})})};return {db,sql}}
test('task, report and history reuse IDs and task facts; report metadata cannot override state',async()=>{
 const {db,sql}=database(),bind=()=>({alice:1}),actor={username:'alice',role:'user'},calls=[];
 const records=await executionRecords(db);records.shared=true;
 const agent=async(owner,path)=>{calls.push(path);return path==='/api/task-catalog'?{rows:[row]}:{rows:[{request:rid,report:'b'.repeat(64),result:'PASS',state:'COMPLETED'}],archives:[]}};
 const tasks=taskData(bind,agent,records),reports=reportScopes(bind,agent,tasks),history=await runHistory(db,bind,tasks.tasks,agent,undefined,records);
 await tasks.catalog('alice');await history.sync();
 const [t,r,h]=await Promise.all([tasks.tasks(actor,false),reports.list(actor,false),history.list(actor,new URLSearchParams())]);
 for(const data of [t,r,h]){assert.equal(data.rows[0].taskId,taskId('alice',1,rid));assert.equal(data.rows[0].result,'FAIL');assert.equal(data.rows[0].state,'FAILED')}
 assert.equal(calls.filter(p=>p==='/api/task-catalog').length,1);
 assert.equal(sql.prepare('SELECT data FROM run_history').get().data,'{}');
 assert.equal((await reports.list({username:'bob',role:'user'},true)).rows.length,0);
});
test('slow executor: cached reads stay fast; TTL expiry does not duplicate in-flight queries',async()=>{
 const {db}=database(),records=await executionRecords(db);let now=100000,calls=0,release;
 const reader=taskData(()=>({alice:1}),async()=>{calls++;if(calls>1)await new Promise(r=>release=r);return {rows:[row]}},records,()=>now);
 await reader.catalog('alice');now+=11000;
 const start=performance.now(),a=await reader.tasks({username:'alice',role:'user'},false);assert.ok(performance.now()-start<100);assert.equal(a.updating,true);
 now+=20000;const b=await reader.tasks({username:'alice',role:'user'},false);assert.equal(b.rows[0].taskId,a.rows[0].taskId);assert.equal(calls,2);
 const done=reader.catalog('alice');release();await done;assert.equal(calls,2);
 // New service starts from the persisted snapshot without waiting for an offline executor.
 const offline=taskData(()=>({alice:1}),async()=>{throw Error('offline')},records,()=>now);
 assert.equal((await offline.tasks({username:'alice',role:'user'},false)).rows.length,1);
 await assert.rejects(()=>offline.catalog('alice'));
});
test('binding changes reject late replies and never relabel old data as the new UID',async()=>{
 const {db}=database(),records=await executionRecords(db),accounts={alice:1};let release;
 const reader=taskData(()=>accounts,async()=>{await new Promise(r=>release=r);return {rows:[row]}},records);
 const p=reader.catalog('alice');accounts.alice=2;release();await assert.rejects(p,{code:409});
 assert.equal((await records.snapshot('alice',1)).rows.length,0);assert.equal((await records.snapshot('alice',2)).rows.length,0);
});
test('explicit invalidation rejects an earlier in-flight result',async()=>{
 let release;const reader=taskData(()=>({alice:1}),async()=>{await new Promise(r=>release=r);return {rows:[row]}});
 const p=reader.catalog('alice');reader.invalidate('alice');release();await assert.rejects(p,{code:409});
});
test('legacy history migration preserves saved metadata and runs only once',async()=>{
 const {db,sql}=database();await runHistory(db,()=>({alice:1}),async()=>({rows:[],offline:[]}),async()=>({}));
 sql.prepare('INSERT INTO run_history(owner,uid,request,data,ended,saved,note,evidence,revision) VALUES(?,?,?,?,?,?,?,?,?)').run('alice',1,rid,JSON.stringify({...row,owner:'alice'}),1790000100,1,'retain','{"fileCount":3}',4);
 const records=await executionRecords(db),history=await runHistory(db,()=>({alice:1}),async()=>({rows:[],offline:[]}),async()=>({}),undefined,records);
 const h=(await history.list({username:'alice',role:'user'},new URLSearchParams())).rows[0];assert.equal(h.saved,true);assert.equal(h.note,'retain');assert.equal(h.revision,4);assert.equal(h.evidence.fileCount,3);assert.equal(h.result,'FAIL');
 await executionRecords(db);assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM execution_records').get().n,1);assert.equal(sql.prepare('SELECT data FROM run_history').get().data,'{}');
});
test('IDs isolate owners, execution identities, same-name definitions and Bug environments',()=>{
 assert.notEqual(taskId('alice',1,rid),taskId('bob',1,rid));assert.notEqual(taskId('alice',1,rid),taskId('alice',2,rid));
 assert.notEqual(caseId('scene','st/pre_sim/test/ts/a.lst','same'),caseId('scene','st/pre_sim/test/ts/b.lst','same'));
 assert.notEqual(caseId('scene','st/pre_sim/test/ts/a.lst','same'),caseId('native','st/pre_sim/test/ts/a.lst','same'));
 assert.equal(caseId('scene','','same'),null);assert.notEqual(bugId('bach_dv','BUG-1'),bugId('rvcore_dv','BUG-1'));
 assert.notEqual(caseRunId('task','1'),caseRunId('task','2'));
});
