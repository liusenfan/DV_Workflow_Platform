import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {sceneDevelopment} from '../intranet/scene-development.mjs';

function db(){
  const sql=new DatabaseSync(':memory:');
  const prepare=(text,args=[])=>({bind:(...a)=>prepare(text,a),first:async()=>sql.prepare(text).get(...args)||null,
    all:async()=>({results:sql.prepare(text).all(...args)}),run:async()=>sql.prepare(text).run(...args)});
  return {prepare,batch:async items=>{for(const item of items)await item.run()}};
}
test('W5 documents, ownership, frozen run identity, concurrency and retry receipts',async()=>{
  const bindings={alice:2001,bob:2002},calls=[];let submit=0;
  const agent=async(owner,path,data,uid)=>{
    calls.push({owner,data,uid});
    if(data.action==='run'){submit++;await new Promise(r=>setTimeout(r,15));return {request:data.request,job:'98765'}}
    if(data.action==='options')return {dv:'revision'};
    return {name:data.config.name,source:'scene',repo:'/home/'+owner+'/dv_bachcore',tasks:2,file:'st/pre_sim/test/w5/s/scene.lst'};
  };
  const api=await sceneDevelopment(db(),()=>bindings,async()=>({cores:1,partition:'compute'}),agent,async()=>({rows:[]}));
  const alice={username:'alice',role:'member'},bob={username:'bob',role:'admin'};
  assert.match((await api(alice,{action:'manual'},false)).body,/CGen/);
  const scene=await api(alice,{action:'create',config:{name:'test'}},true);
  assert.equal((await api(bob,{action:'list'},false)).scenes.length,0);
  await assert.rejects(()=>api(bob,{action:'scene',id:scene.id},false),e=>e.code===404);
  await assert.rejects(()=>api(bob,{action:'run',id:scene.id,request:'a'.repeat(32)},true),e=>e.code===404);
  const request='b'.repeat(32);
  const results=await Promise.all([api(alice,{action:'run',id:scene.id,request},true),api(alice,{action:'run',id:scene.id,request},true)]);
  assert.equal(submit,1);assert.deepEqual(results[0],results[1]);
  assert.equal((await api(alice,{action:'list'},false)).runs.length,1);
  await api(alice,{action:'run',id:scene.id,request},true);
  assert.equal((await api(alice,{action:'list'},false)).runs.length,1);
  bindings.alice=3001;
  await assert.rejects(()=>api(alice,{action:'run',id:scene.id,request:'c'.repeat(32)},true),e=>e.code===409);
  delete bindings.alice;
  assert.match((await api(alice,{action:'manual'},false)).title,/CGen/);
  await assert.rejects(()=>api(alice,{action:'options'},false),e=>e.code===409);
  assert.equal(calls.filter(x=>x.data.action==='run').every(x=>x.uid===2001&&x.owner==='alice'),true);
});
