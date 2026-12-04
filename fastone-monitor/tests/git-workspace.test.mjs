import test from 'node:test';import assert from 'node:assert/strict';
import {gitWorkspaceLaunch} from '../intranet/git-workspace.mjs';
const actor={username:'alice',role:'admin'},repo='/fastone/users/alice/project/bach_core/dv_bachcore';
test('all Git operations use saved personal path and pinned UID, ignoring injected repo',async()=>{
 for(const mode of ['daily','full'])for(const action of ['branches','preview','update','submit']){
  const calls=[];
  const result=await gitWorkspaceLaunch(actor,{mode,action,repo:'/other/dv_bachcore'},()=>({alice:2017}),async(owner,uid)=>{assert.equal(owner,'alice');assert.equal(uid,2017);return {repo}},async(owner,path,body,uid)=>{
   assert.equal(owner,'alice');assert.equal(uid,2017);calls.push(path);
   if(path.endsWith('health'))return {gitWorkspace:1};
   assert.equal(body.repo,repo);return {batches:['smoke']};
  });assert.equal(result.workspace,repo);assert.equal(calls.length,2);
 }
});
test('ordinary users, unbound users and changed workspace cannot submit',async()=>{
 const agent=async()=>{throw Error('must not call agent')};
 await assert.rejects(gitWorkspaceLaunch({...actor,role:'member'},{},()=>({alice:2017}),async()=>({repo}),agent),{code:403});
 await assert.rejects(gitWorkspaceLaunch(actor,{},()=>({}),async()=>({repo}),agent),{code:409});
 await assert.rejects(gitWorkspaceLaunch(actor,{action:'submit',workspace:'~/old/dv_bachcore'},()=>({alice:2017}),async()=>({repo}),agent),{code:409});
});
test('legacy executors cannot silently launch from a hardcoded workspace',async()=>{
 let calls=0;await assert.rejects(gitWorkspaceLaunch(actor,{},()=>({alice:2017}),async()=>({repo}),async()=>{calls++;return {}}),{code:409});assert.equal(calls,1);
});
test('unconfigured accounts retain the historical default under their own identity',async()=>{
 const result=await gitWorkspaceLaunch(actor,{},()=>({alice:2017}),async()=>null,async(o,p,b)=>p.endsWith('health')?{gitWorkspace:1}:{repo:b.repo});
 assert.equal(result.repo,'~/proj_lsf/ai_core/dv_bachcore');
});
