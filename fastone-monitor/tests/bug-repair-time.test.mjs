import test from 'node:test';
import assert from 'node:assert/strict';
import {bugCurves} from '../intranet/report-hub.mjs';

test('repair duration follows effective closures across reopenings, not subsequent notes',()=>{
  const record={env:'bach_dv',id:'BUG-0001',module:'TS',status:'closed',
    occurrences:[{date:'2026-11-30T23:00:00'},{date:'2026-12-01T02:00:00Z'}],
    resolutions:[{date:'2026-12-01T00:00:00Z'},{date:'2026-12-01T03:30:00Z'},{date:'2026-12-01T04:00:00Z'}]};
  const snapshot={records:[record],commit:'qa'};
  const now=Date.parse('2026-12-02T00:00:00Z');
  const data=bugCurves(snapshot,now),bug=data.bugs['bach_dv/BUG-0001'];
  assert.equal(bug.created,'2026-12-01');
  assert.equal(bug.closedAt,Date.parse('2026-12-01T03:30:00Z'));
  assert.equal(bug.repairMs,4.5*3600000);
  assert.equal(data.modules[0].points.at(-1).closed,2);
  record.status='open';record.occurrences.push({date:'2026-12-01T05:00:00Z'});
  const open=bugCurves(snapshot,now).bugs['bach_dv/BUG-0001'];
  assert.equal(open.closedAt,null);
  assert.equal(open.repairMs,null);
});
