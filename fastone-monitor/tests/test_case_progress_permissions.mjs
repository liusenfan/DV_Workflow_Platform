import assert from 'node:assert/strict';
import {operations} from '../intranet/operations.mjs';
const rid='a'.repeat(32),calls=[];
const query={bind(){return this},async run(){return{}},async first(){return{activated:0}},async all(){return{results:[]}}};
const ops=await operations({prepare(){return query}},()=>({alice:1001,bob:1002}),async(owner,path)=>{
  calls.push([owner,path]);
  return path==='/api/task-catalog'?{rows:[{request:rid,command:'cgen sim_batch smoke',caseProgress:{total:10}}]}:
    {caseProgress:{total:10,rows:[{name:'credit'}]},tail:'PRIVATE LOG',report:'PRIVATE REPORT'};
});
assert.deepEqual(await ops.caseProgress({username:'alice',role:'user'},'alice',rid),{caseProgress:{total:10,rows:[{name:'credit'}]}});
assert.deepEqual(await ops.caseProgress({username:'admin',role:'admin'},'bob',rid),{caseProgress:{total:10,rows:[{name:'credit'}]}});
const before=calls.length;
await assert.rejects(ops.caseProgress({username:'alice',role:'user'},'bob',rid),{code:403});
await assert.rejects(ops.caseProgress({username:'alice',role:'admin'},'bob','../bad'),{code:404});
assert.equal(calls.length,before);
assert.equal((await ops.tasks({username:'alice',role:'user'},true)).rows.length,1);
console.log('PASS: owner/admin access; peer denied before agent call; no raw logs/reports; batch visibility unchanged.');
