import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspaceCatalogs} from '../intranet/workspace-catalogs.mjs';
import {caseIndex,runRef,scenePath,caseModule} from '../intranet/case-tree.mjs';
import {caseTotals} from '../intranet/report-hub.mjs';
test('case directory and Git count report share Bach/RVCore module classification',()=>{
 const files={'st/bach_dv/rsim/case_lst/ts.lst':[{}], 'st/bach_dv/rsim/case_lst/batch_ts_smoke.lst':[{},{}], 'st/rvcore_dv/rsim/case_lst/base.lst':[{}]};
 assert.equal(caseModule(Object.keys(files)[0]),'ts');assert.equal(caseModule(Object.keys(files)[1]),'ts');
 assert.deepEqual(caseTotals({files,revision:'a'}).rows,[{name:'ts',count:3},{name:'rvcore',count:1}]);
 assert.equal(scenePath('st/bach_dv/rsim/case_lst/../bad.lst'),'');
});
test('personal trees, union, offline snapshots and selected workspace isolation',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'workspace-catalog-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const path='st/pre_sim/test/ts/scene.lst',rv='st/rvcore_dv/rsim/case_lst/rand.lst';
 const inputs={alice:{files:{[path]:[{name:'local',kind:'scene',fingerprint:'case-deps-v1:'+'a'.repeat(64)}]},revision:'a'},bob:{files:{[rv]:[{name:'local',kind:'native',fingerprint:'case-deps-v1:'+'b'.repeat(64)}]},revision:'b'}};
 let repo='~/dv_bachcore';
 const c=workspaceCatalogs(dir,()=>({alice:1,bob:2}),async()=>({repo}),async o=>{if(!inputs[o])throw Error();return inputs[o]});
 assert.deepEqual(Object.keys((await c.catalog('alice')).files),[path]);
 const all=await c.catalog('alice',true);assert.equal(all.files[rv][0].available,false);assert.equal(all.files[path][0].available,true);
 delete inputs.alice;const old=await c.catalog('alice',false,true);assert.equal(old.offline,true);assert.equal(old.files[path][0].available,false);
 repo='~/another/dv_bachcore';assert.deepEqual((await c.catalog('alice')).files,{});
});
test('RVCore paths, hidden demos, and version-qualified results',()=>{
 assert.equal(scenePath('st/pre_sim/test/demo_test/scene.lst'),'');
 assert.equal(scenePath('st/rvcore_dv/rsim/case_lst/../bad.lst'),'');
 const path='st/rvcore_dv/rsim/case_lst/rand.lst';assert.equal(scenePath(path),path);
 const catalog={files:{[path]:[{name:'rv',kind:'native',fingerprint:'case-deps-v1:'+'b'.repeat(64)}]}};
 const row={case_name:'rv',sourceKind:'native',scene:{path,fingerprint:'case-deps-v1:'+'a'.repeat(64)},result:'PASS',at:1};
 let item=[...caseIndex(catalog,[runRef(row)]).entries.values()][0];assert.equal(item.count,1);assert.equal(item.currentResult,undefined);
 row.scene.fingerprint='case-deps-v1:'+'b'.repeat(64);item=[...caseIndex(catalog,[runRef(row)]).entries.values()][0];assert.equal(item.currentResult,'PASS');
});
