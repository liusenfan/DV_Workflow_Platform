import {runRef, scenePath} from './case-tree.mjs';

// Only these occurrence fields may leave the owner's execution service.
export function summary(row){
  const ref=runRef(row);
  if(typeof ref.name!=='string'||!ref.name)return null;
  const located=scenePath(ref.path),kind=['scene','native'].includes(ref.kind)?ref.kind:'unresolved';
  return {case_name:ref.name,sourceKind:located?kind:kind==='unresolved'?'unresolved':kind,scene:{path:located,...(/^[a-f0-9]{64}$/.test(ref.sha)?{sha:ref.sha}:{}),...(/^case-deps-v1:[a-f0-9]{64}$/.test(ref.fingerprint)?{fingerprint:ref.fingerprint}:{})},
    result:['PASS','FAIL','UNRUN','UNRESOLVED','PENDING','RUNNING','WAITING'].includes(ref.result)?ref.result:'UNKNOWN',at:Number(ref.at)||0,
    stages:row.stages,diagnosis:row.diagnosis?{stage:row.diagnosis.stage,dut:row.diagnosis.dut}:undefined,
    resultVersion:row.resultVersion,planId:row.planId,
    job:/^\d+$/.test(String(row.job))?String(row.job):'',kind:['批次','批量','单跑','批量回归'].includes(row.kind)?row.kind:'',
    ordinal:Number.isSafeInteger(row.ordinal)?row.ordinal:null,
    ...(/^[a-f0-9]{32}$/.test(row.occurrenceId)?{occurrenceId:row.occurrenceId}:{}),
    request:/^[a-f0-9]{32}$/.test(row.request)?row.request:'',
    ...(Number.isFinite(row.durationSeconds)&&row.durationSeconds>=0&&row.durationSource==='cgen-rtl-batch-v1'?
      {durationSeconds:row.durationSeconds,durationSource:row.durationSource}:{})};
}

// An executor snapshot is evidence to merge, never an instruction to erase history.
// New agents provide durable occurrence IDs. Legacy snapshots are matched as
// multisets so identical repeated Batch cases are not collapsed.
export function mergeResults(previous,incoming,owner){
  const rows=previous.map(r=>({...r})),used=new Set();
  const key=r=>JSON.stringify([r.request,r.job,r.sourceKind,r.case_name,r.scene?.path||'']);
  const groups=new Map(),durable=new Map(),occurrences=new Map(),plans=new Map();
  function index(r,i){const k=key(r);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(i);if(r.occurrenceId){durable.set(k+'|'+r.occurrenceId,i);occurrences.set(r.request+'|'+r.occurrenceId,i)}if(r.planId)plans.set(r.request+'|'+r.planId,i)}
  rows.forEach(index);
  const authors=new Map(previous.filter(r=>r.request).map(r=>[r.request,r.owner]));
  for(const next of incoming){
    const k=key(next),durableIndex=next.occurrenceId?durable.get(k+'|'+next.occurrenceId):undefined;
    let match=durableIndex!==undefined?{r:rows[durableIndex],i:durableIndex}:undefined;
    if(!match){const i=occurrences.get(next.request+'|'+next.occurrenceId)??plans.get(next.request+'|'+next.planId);if(i!==undefined)match={r:rows[i],i};}
    if(!match){
      // Migrate legacy rows once; never merge distinct durable IDs.
      const candidates=(groups.get(k)||[]).map(i=>({r:rows[i],i})).filter(({r,i})=>!used.has(i)&&(!r.occurrenceId||!next.occurrenceId));
      match=candidates.find(({r})=>r.at===next.at&&r.ordinal===next.ordinal)||
        candidates.find(({r})=>r.at===next.at)||
        candidates.find(({r})=>next.ordinal!==null&&r.ordinal===next.ordinal);
    }
    if(match){
      const old=match.r;
      rows[match.i]={...old,...next,owner:old.owner||owner,scene:{...old.scene,...next.scene},
        ...(old.occurrenceId&&!next.occurrenceId?{occurrenceId:old.occurrenceId}:{}),
        ...(['PASS','FAIL'].includes(old.result)&&next.result==='UNKNOWN'?{result:old.result}:{}),
        ...(!next.at&&old.at?{at:old.at}:{})};
      used.add(match.i);
      if(rows[match.i].occurrenceId)durable.set(k+'|'+rows[match.i].occurrenceId,match.i);
    }else{
      rows.push({...next,owner:authors.get(next.request)||owner});used.add(rows.length-1);index(rows[rows.length-1],rows.length-1);
    }
  }
  return rows;
}
