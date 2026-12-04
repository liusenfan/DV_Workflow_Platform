import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {workspaceCatalogs} from '../intranet/workspace-catalogs.mjs';
test('slow agent does not block cached workspace directory',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cached-cases-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const accounts={a:1,b:2},defs=async()=>({repo:'~/dv_bachcore'}),path='st/pre_sim/test/ts/a.lst';
 const source={files:{[path]:[{name:'a',kind:'scene'}]},revision:'a',at:1};
 const c=workspaceCatalogs(join(dir,'catalog'),()=>accounts,defs,async()=>source);await c.personal('a');
 let unblock,finished;const wait=new Promise(r=>unblock=r);
 const slow=workspaceCatalogs(join(dir,'catalog'),()=>accounts,defs,async()=>{await wait;return source});
 const timeout=()=>new Promise((_,reject)=>{const id=setTimeout(()=>reject(Error('cache blocked')),500);id.unref()});
 const view=await Promise.race([slow.snapshot('a'),timeout()]);assert.ok(view.files[path]);assert.equal(view.updating,true);
 unblock();await slow.personal('a');
});
