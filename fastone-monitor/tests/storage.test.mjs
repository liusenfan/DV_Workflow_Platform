import test from 'node:test';import assert from 'node:assert/strict';
import {storageService} from '../intranet/storage.mjs';
test('disk inventory exposes aggregate sizes only; cleanup always requires own ended unprotected exact-UID task',async()=>{
 const actor={username:'alice',role:'admin'},bind={alice:10,bob:20};let protectedRun=false;
 const rows=[{owner:'alice',executionUid:10,request:'a'.repeat(32),finished:true,result:'PASS',job:'123',command:'cgen sim_batch smoke'}];
 const calls=[],reader={tasks:async()=>({rows})},db={prepare:()=>({bind:()=>({all:async()=>({results:protectedRun?[{uid:10,request:rows[0].request,saved:1}]:[]}),first:async()=>protectedRun?{saved:1}:null})})};
 const svc=storageService(db,()=>bind,reader,async(owner,path,b,uid)=>{
  calls.push({owner,path,b,uid});return path.startsWith('/api/storage-usage')?{uid,home:{bytes:100,status:'ok',at:1},tasks:{['a'.repeat(32)]:{bytes:50,at:2}},cleanup:{}}:{token:'nonce',paths:['private/run/tree']};
 },async()=>({total:1000,used:400,available:600,at:1,users:[{login:'alice',uid:10},{login:'bob',uid:20},{login:'private',uid:30}]}));
 assert.equal((await svc.snapshot(actor)).used,400);assert.equal(calls.length,0);
 let d=await svc.snapshot(actor,true);assert.equal(d.tasks[0].bytes,50);assert.equal(d.tasks[0].canClean,true);assert.equal(d.users.find(r=>r.login==='private').bytes,null);
 assert.ok(d.users.every(r=>!('tasks' in r)));assert.ok(d.users.every(r=>!('path' in r)));
 const b={action:'preview',request:rows[0].request};await svc.action(actor,b);
 await assert.rejects(svc.action(actor,{...b,owner:'bob'}),{code:403});
 rows[0].finished=false;await assert.rejects(svc.action(actor,b),{code:409});rows[0].finished=true;
 protectedRun=true;await assert.rejects(svc.action(actor,b),{code:409});protectedRun=false;
 bind.alice=11;await assert.rejects(svc.action(actor,b),{code:409});
 d=await svc.snapshot(actor,true);assert.equal(d.tasks[0].canClean,false);assert.equal(d.tasks[0].bytes,null);
});
