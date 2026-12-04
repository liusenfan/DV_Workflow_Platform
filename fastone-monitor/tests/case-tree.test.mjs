import test from 'node:test';
import assert from 'node:assert/strict';
import {caseIndex,runRef,scenePath} from '../intranet/case-tree.mjs';
import {caseId} from '../intranet/data-identity.mjs';

const ep='st/pre_sim/test/workload/EP1PP3TP8/scene_mpw.lst';
const other='st/pre_sim/test/workload/B_R_Core/scene_mpw.lst';
const get=(index,path,name)=>index.entries.get(JSON.stringify([path,name]));
const ref=(path,name,result,at)=>runRef({name,scene:{path},command:'cgen sim '+name,result,at});

test('working-tree runs add the exact file and concrete name without changing the Git definitions',()=>{
  const catalog={files:{[ep]:[{name:'fc1',line:4,kind:'scene'}]}};
  const rows=[ref(ep,'fc1_mpw','FAIL',30),ref(ep,'fc1_mpw','PASS',10),ref(other,'fc1_mpw','PASS',20),
    ref(ep,'fc1','PASS',15),ref(ep,'planned_only','UNRUN',40)];
  const index=caseIndex(catalog,rows);
  assert.equal(index.entries.size,3);
  assert.deepEqual(get(index,ep,'fc1_mpw'),{caseId:caseId('scene',ep,'fc1_mpw'),name:'fc1_mpw',path:ep,kind:'scene',count:2,pass:1,fail:1,historical:true,latestResult:'FAIL'});
  assert.equal(get(index,other,'fc1_mpw').count,1);
  assert.equal(get(index,other,'fc1_mpw').latestResult,'PASS');
  assert.equal(get(index,ep,'fc1').line,4);
  assert.equal(get(index,ep,'fc1').historical,undefined);
  assert.deepEqual(rows.filter(r=>index.resolve(r)===ep&&r.name==='fc1_mpw').map(r=>r.result),['FAIL','PASS']);
});

test('unlocated runs only match a unique catalog definition, independent of incoming row order',()=>{
  const catalog={files:{[ep]:[{name:'shared',kind:'scene'},{name:'unique',kind:'scene'}]}};
  const nameOnly=ref('','shared','FAIL',50), runtime=ref(other,'shared','PASS',10);
  for(const rows of [[runtime,nameOnly],[nameOnly,runtime]]){
    const index=caseIndex(catalog,[...rows,ref('','unique','PASS',15),ref(other,'runtime_only','FAIL',5)]);
    assert.equal(index.resolve(nameOnly),'');
    assert.equal(get(index,ep,'shared').count,0);
    assert.equal(get(index,other,'shared').count,1);
    assert.equal(get(index,ep,'unique').count,1);
    assert.equal(index.resolve(ref('','runtime_only','PASS',18)),'');
  }
});

test('native runs need an exact path and cannot introduce out-of-scope paths',()=>{
  const native=runRef({name:'w1',result:'FAIL',command:'cgen sim_only bach_dv w1',scene:{path:ep},at:1});
  const paths=['/tmp/outside.lst','st/pre_sim/test/../private/x.lst','st/pre_sim/test/x\\a.lst','st/pre_sim/test/x.SV'];
  const index=caseIndex({files:{}},[native,...paths.map(p=>({...native,path:p}))]);
  assert.equal(index.entries.size,1);
  assert.equal(get(index,ep,'w1').latestResult,'FAIL');
  assert.equal(index.resolve({...native,path:''}),'');
  for(const path of paths)assert.equal(scenePath(path),'');
});

test('a stale exact path cannot attach a manual or unresolved row to a Scene',()=>{
  const name='packet_test',scene=ref(ep,name,'PASS',1);
  const native={...scene,path:other,kind:'native',result:'FAIL',at:2};
  const stale={...native,path:ep};
  const unknown=runRef({name,scene:{path:ep},sourceKind:'unresolved',command:'cgen sim '+name,result:'FAIL',at:3});
  const catalog={files:{[ep]:[{name,kind:'scene'}],[other]:[{name,kind:'native'}]}};
  const index=caseIndex(catalog,[scene,native,stale,unknown]);
  assert.equal(index.resolve(stale),'');
  assert.equal(index.resolve(unknown),'');
  assert.equal(get(index,ep,name).count,1);
  assert.equal(get(index,ep,name).latestResult,'PASS');
  assert.equal(get(index,other,name).count,1);
  assert.equal(get(index,other,name).latestResult,'FAIL');
  for(const refs of [[scene,stale],[stale,scene]]){
    assert.equal(caseIndex({files:{}},refs).entries.size,0);
  }
});
