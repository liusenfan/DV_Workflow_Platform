import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeResults,summary} from '../intranet/case-results.mjs';

test('legacy migration is one-to-one and keeps file and Scene/native identity separate',()=>{
  const row=summary({case_name:'same',sourceKind:'scene',scene:{path:'st/pre_sim/test/ts/scene.lst'},
    request:'b'.repeat(32),job:'102',ordinal:0,at:10,result:'PASS'});
  const old=[{...row,owner:'alice'},{...row,ordinal:1,owner:'alice',result:'FAIL'}];
  const incoming=[{...row,ordinal:7,occurrenceId:'4'.repeat(32)},
    {...row,ordinal:8,occurrenceId:'5'.repeat(32),result:'FAIL'},
    {...row,sourceKind:'native',scene:{path:'st/rvcore_dv/rsim/case_lst/base.lst'},occurrenceId:'6'.repeat(32)},
    {...row,scene:{path:'st/pre_sim/test/dte/scene.lst'},occurrenceId:'7'.repeat(32)}];
  const merged=mergeResults(old,incoming,'alice');
  assert.equal(merged.length,4);assert.equal(mergeResults(merged,incoming,'alice').length,4);
  assert.equal(merged.filter(r=>r.owner==='alice').length,4);
  assert.equal(mergeResults(merged,[], 'alice').length,4);
});
