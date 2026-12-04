import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {environmentConfig} from '../intranet/environment.mjs';
function database(){const sql=new DatabaseSync(':memory:');return {prepare:s=>({bind:(...a)=>({run:async()=>sql.prepare(s).run(...a),first:async()=>sql.prepare(s).get(...a)})})}}
const actor={username:'alice',role:'member'},token='a'.repeat(64);
test('ordinary members manage only their bound executor, diagnostics remain owner scoped',async()=>{
 const db=database(),calls=[],bindings={alice:1001,bob:1002};
 const broker={request:async b=>({state:'bound',uid:bindings[b.owner],login:b.owner}),upgrade:'bootstrap'};
 const manager=async(uid,action,target)=>{calls.push({uid,action,target});return {installed:true,current:'old',latest:'new'}};
 const agent=async(owner,path)=>path.startsWith('/api/environment-health')?{protocol:1,uid:bindings[owner],login:owner,gatewayUid:process.getuid?.()}:path.startsWith('/api/regression-options')?{partitions:[{name:'compute',maxCores:64}]}:{uid:bindings[owner],login:owner,checks:[],repo:'~/dv_bachcore',capabilities:{submit:true},checkedAt:1};
 const service=await environmentConfig(db,broker,agent,async()=>{},manager);
 await service.page(actor,token,{action:'update',uid:1001,target:'new'});assert.deepEqual(calls[0],{uid:1001,action:'update',target:'new'});
 const n=calls.length;await assert.rejects(service.page(actor,token,{action:'update',uid:1002,target:'new'}),{code:409});assert.equal(calls.length,n);
 await assert.rejects(service.page(actor,token,{action:'restart',uid:1002}),{code:409});
 await assert.rejects(service.page(actor,token,{action:'status',owner:'bob'}),{code:400});
 await service.page(actor,token,{action:'defaults',uid:1001,repo:'~/dv_bachcore',partition:'compute',cores:2});
 const checked=await service.page(actor,token,{action:'verify',uid:1001,repo:'~/dv_bachcore'});assert.equal(checked.check.repo,'~/dv_bachcore');
 const bob=await service.page({username:'bob',role:'member'},token,{action:'status'});assert.equal(bob.check,null);assert.notEqual(bob.defaults.repo,'~/dv_bachcore');
});
test('unbound members cannot start a manager or claim another UID',async()=>{
 let called=false;const service=await environmentConfig(database(),{request:async()=>({state:'unbound'})},async()=>{},async()=>{},async()=>{called=true});
 await assert.rejects(service.page(actor,token,{action:'update',uid:1001}),{code:409});assert.equal(called,false);
});
