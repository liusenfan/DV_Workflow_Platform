// A case is identified by its definition file and concrete name.
import {caseId} from './data-identity.mjs';
const unresolved='';
export function caseModule(path){
  if(path.startsWith('st/rvcore_dv/rsim/case_lst/'))return 'rvcore';
  if(path.startsWith('st/bach_dv/rsim/case_lst/'))return path.slice('st/bach_dv/rsim/case_lst/'.length).match(/(?:^|[_/])(ts|dte|mu|vu|path|rvcore|workload)(?=[_/.]|$)/i)?.[1].toLowerCase()||'bach';
  return path.match(/^st\/pre_sim\/test\/([^/]+)\//)?.[1]||'other';
}
export function scenePath(path){
  return typeof path==='string'&&!path.startsWith('st/pre_sim/test/demo_test/')&&/^st\/(?:pre_sim\/test|(?:bach_dv|rvcore_dv)\/rsim\/case_lst)\/.+\.lst$/.test(path)&&!/[\\\x00-\x1f\x7f]/.test(path)&&
    path.split('/').every(s=>s&&s!=='.'&&s!=='..')?path:'';
}
export function sourceKind(row){
  const command=String(row.command||'');
  if(row.sourceKind)return row.sourceKind;
  if(/^cgen\s+sim_only\s/.test(command))return 'native';
  if(/^cgen\s+(?:sim|run|gen)\s/.test(command))return 'scene';
  return '';
}
export function caseIndex(catalog,refs){
  const entries=new Map(), byName=new Map(), historical=new Map();
  const key=(path,name)=>JSON.stringify([path,name]);
  function add(item){
    item.caseId=caseId(item.kind,item.path,item.name);
    entries.set(key(item.path,item.name),item);
    if(!byName.has(item.name))byName.set(item.name,[]);
    byName.get(item.name).push(item);
  }
  for(const [path,defs] of Object.entries(catalog.files)){
    if(!scenePath(path))continue;
    for(const def of defs)add({...def,path,count:0});
  }
  // A run may use uncommitted definitions or a different revision. Register its
  // exact source before resolving older rows whose source path was never recorded.
  for(const ref of refs){
    if(!(ref.count>0)||ref.result==='UNRUN'||!scenePath(ref.path)||!ref.name||
       typeof ref.name!=='string'||!['scene','native'].includes(ref.kind))continue;
    const id=key(ref.path,ref.name);
    if(entries.has(id))continue;
    if(!historical.has(id))historical.set(id,ref);
    else if(historical.get(id)?.kind!==ref.kind)historical.set(id,null);
  }
  for(const ref of historical.values()){
    if(ref)add({name:ref.name,path:ref.path,kind:ref.kind,count:0,historical:true});
  }
  function resolve(ref){
    if(!['native','scene'].includes(ref.kind))return unresolved;
    if(ref.path){
      const def=entries.get(key(ref.path,ref.name));
      return def&&def.kind===ref.kind?ref.path:unresolved;
    }
    if(ref.kind!=='scene')return unresolved;
    const defs=byName.get(ref.name)||[];
    const candidates=defs.filter(d=>d.kind===ref.kind||!d.kind);
    return candidates.length===1&&!candidates[0].historical?candidates[0].path:unresolved;
  }
  const latestTimes=new Map();
  const timingTimes=new Map();
  for(const ref of refs){
    const path=resolve(ref),id=key(path,ref.name);
    if(!path||!(ref.count>0)||ref.result==='UNRUN')continue;
    const item=entries.get(id),at=ref.at||0;
    item.count+=ref.count;
    if(ref.result==='PASS')item.pass=(item.pass||0)+ref.count;
    if(ref.result==='FAIL')item.fail=(item.fail||0)+ref.count;
    if(ref.result==='PASS'&&Number.isFinite(ref.durationSeconds)&&ref.durationSeconds>=0&&ref.durationSource==='cgen-rtl-batch-v1'){
      const stamp=String(at).padStart(16,'0')+'|'+String(ref.job||'').padStart(16,'0');
      if(!timingTimes.has(id)||stamp>timingTimes.get(id)){
        timingTimes.set(id,stamp);
        item.durationReference={seconds:ref.durationSeconds,at,job:ref.job||'',owner:ref.owner||'',source:ref.durationSource};
      }
    }
    if(item.fingerprint&&ref.fingerprint===item.fingerprint&&(!item.currentAt||at>item.currentAt)){item.currentResult=ref.result;item.currentAt=at;}
    if(!latestTimes.has(id)||at>latestTimes.get(id)){
      latestTimes.set(id,at);
      item.latestResult=ref.result==='PASS'||ref.result==='FAIL'?ref.result:'UNKNOWN';
    }
  }
  return {entries,resolve};
}
export function runRef(row){
  let name=row.case_name||row.name;
  const base=(row.command||'').match(/^cgen\s+sim\s+(\S+)/)?.[1];
  if(!row.case_name&&base&&name.replace(/_run_[1-9]\d*$/,'')===base)name=base;
  return {name,fingerprint:row.scene?.fingerprint||'',sha:row.scene?.sha||'',path:row.scene?.path||'',kind:sourceKind(row),count:Number(!['UNRUN','UNRESOLVED','PENDING','WAITING','RUNNING'].includes(row.result)),at:row.at,result:row.result,
    durationSeconds:row.durationSeconds,durationSource:row.durationSource,job:row.job,owner:row.owner};
}
