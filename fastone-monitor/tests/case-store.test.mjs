import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {caseStore} from '../intranet/case-store.mjs';import {executionRecords} from '../intranet/task-data.mjs';
import {caseIndex,runRef} from '../intranet/case-tree.mjs';
function database(){const sql=new DatabaseSync(':memory:');function q(s,a=[]){return {sql:s,args:a,bind:(...args)=>q(s,args),run:async()=>sql.prepare(s).run(...a),first:async()=>sql.prepare(s).get(...a),all:async()=>({results:sql.prepare(s).all(...a)})}}
 return {sql,db:{prepare:q,batch:async queries=>{sql.exec('BEGIN');try{for(const q of queries)sql.prepare(q.sql).run(...q.args);sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}}}}}
const request='a'.repeat(32),source='st/pre_sim/test/ts/scene.lst';
const row={case_name:'same',name:'same',sourceKind:'scene',scene:{path:source},request,job:'123',at:100,ordinal:0,result:'PASS',occurrenceId:'b'.repeat(32)};
test('Bach native, RVCore native, Scene and different lst files stay separate; replayed ingestion counts once',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'bach-case-'));t.after(()=>rm(dir,{recursive:true,force:true}));const {db}=database();const store=await caseStore(db,dir),records=await executionRecords(db,undefined,store);
 const paths=[source,'st/bach_dv/rsim/case_lst/ts.lst','st/bach_dv/rsim/case_lst/base.lst','st/rvcore_dv/rsim/case_lst/ts.lst'];
 const cases=paths.map((path,i)=>({...row,scene:{path},sourceKind:i?'native':'scene',result:i%2?'FAIL':'PASS',occurrenceId:String(i).repeat(32)}));
 const task={request,job:'123',command:'cgen sim_batch smoke',result:'FAIL',state:'FAILED',resultVersion:'v1',cases};
 await records.ingest([task],'alice',1);await records.ingest([task],'alice',1);
 let results=(await store.results('member',true)).rows;assert.equal(results.length,4);assert.equal(new Set(results.map(r=>r.caseId)).size,4);
 const catalog={files:Object.fromEntries(paths.map((p,i)=>[p,[{name:'same',kind:i?'native':'scene'}]]))};
 const indexed=[...caseIndex(catalog,results.map(runRef)).entries.values()];assert.equal(indexed.length,4);assert.ok(indexed.every(r=>r.count===1));
 task.resultVersion='v2';task.cases[1].result='PASS';await records.ingest([task],'alice',1);await records.ingest([task],'alice',1);
 results=(await store.results('member',true)).rows;assert.equal(results.length,4);assert.equal(results.find(r=>r.scene.path===paths[1]).result,'PASS');
});
test('migration is once; task and cases commit together; late outcome and source changes preserve the instance',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'case-store-'));t.after(()=>rm(dir,{recursive:true,force:true}));const {db,sql}=database();
 await writeFile(join(dir,'1'.repeat(64)+'.json'),JSON.stringify({owner:'alice',uid:1,rows:[row]}));
 const store=await caseStore(db,dir),records=await executionRecords(db,undefined,store);assert.equal((await store.results('',true)).rows.length,1);
 const task={request,job:'123',command:'cgen sim_batch all',state:'FAILED',result:'FAIL',finished:true,resultVersion:'v1',cases:[{...row,result:'FAIL',planId:'p1'}, {...row,sourceKind:'unresolved',scene:{},occurrenceId:'c'.repeat(32),planId:'p2',result:'UNRESOLVED'}]};
 await records.ingest([task],'alice',1);let rows=(await store.results('',true)).rows;assert.equal(rows.length,2);const pending=rows.find(r=>r.planId==='p2'),id=pending.caseRunId;
 task.resultVersion='v2';task.cases[1]={...task.cases[1],result:'PASS',occurrenceId:'d'.repeat(32),sourceKind:'native',scene:{path:'st/rvcore_dv/rsim/case_lst/a.lst'}};
 await records.ingest([task],'alice',1);await records.ingest([task],'alice',1);rows=(await store.results('',true)).rows;
 assert.equal(rows.length,2);assert.equal(rows.find(r=>r.planId==='p2').caseRunId,id);assert.ok(rows.every(r=>r.resultVersion==='v2'));
 assert.equal((await records.snapshot('alice',1)).rows[0].resultVersion,'v2');
 await caseStore(db,dir);assert.equal((await store.results('',true)).rows.length,2);
 // A failed case write rolls the task projection back too.
 sql.exec("CREATE TRIGGER reject_case BEFORE UPDATE ON case_runs BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
 task.resultVersion='v3';await assert.rejects(records.ingest([task],'alice',1));assert.equal((await records.snapshot('alice',1)).rows[0].resultVersion,'v2');
});
test('same names, independent iterations and users never merge; shared records omit private evidence',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'case-store-'));t.after(()=>rm(dir,{recursive:true,force:true}));const {db}=database();const store=await caseStore(db,dir),records=await executionRecords(db,undefined,store);
 const task={request,job:'123',command:'cgen sim_batch all',cases:[{...row,command:'PRIVATE',reason:'PRIVATE',workspace:'PRIVATE'},{...row,sourceKind:'native',scene:{path:'st/rvcore_dv/rsim/case_lst/a.lst'},occurrenceId:'e'.repeat(32)}]};
 await records.ingest([task],'alice',1);await records.ingest([task],'bob',2);
 assert.equal((await store.results('',true)).rows.length,4);assert.equal((await store.results('alice',false)).rows.length,2);assert.ok(!JSON.stringify((await store.results('',true)).rows).includes('PRIVATE'));
});

test('concurrent and late older snapshots cannot revert task or Case facts',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'case-order-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const {db}=database(),store=await caseStore(db,dir),records=await executionRecords(db,undefined,store);
 const newer={request,job:'123',state:'COMPLETED',result:'PASS',finished:true,resultVersion:'new',factsAt:200,cases:[row]};
 const older={...newer,state:'RUNNING',result:null,finished:false,resultVersion:'old',factsAt:100,cases:[{...row,result:'RUNNING'}]};
 await Promise.all([records.ingest([newer],'alice',1),records.ingest([older],'alice',1,true),records.ingest([newer],'alice',1)]);
 assert.equal((await records.snapshot('alice',1)).rows[0].resultVersion,'new');
 const rows=(await store.results('',true)).rows;assert.equal(rows.length,1);assert.equal(rows[0].result,'PASS');assert.equal(rows[0].resultVersion,'new');
});
