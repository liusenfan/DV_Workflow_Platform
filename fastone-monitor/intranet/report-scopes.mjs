// Each agent's catalog belongs to the UID verified by the gateway's binding map.
import {taskData} from './task-data.mjs';
import {reportId,isBatch} from './data-identity.mjs';
export function reportScopes(bindings,callAgent,sharedTasks=null){
  const tasks=sharedTasks||taskData(bindings,callAgent);
  const cache=new Map();
  function catalog(owner){
    const uid=bindings()[owner];
    let entry=cache.get(owner);
    if(entry?.uid!==uid){entry={uid,until:0,data:null};cache.set(owner,entry)}
    if(entry.pending)return entry.pending;
    if(entry.data&&entry.until>Date.now())return Promise.resolve(entry.data);
    const promise=callAgent(owner,'/api/report-index',undefined,uid).catch(e=>{
      if(e.code!==404&&e.code!==405)throw e;
      return callAgent(owner,'/api/report-catalog',undefined,uid);
    }).then(data=>{
      if(!Array.isArray(data.rows)||!Array.isArray(data.archives))throw Error('报告索引不可用');
      if(bindings()[owner]!==uid)throw Error('执行身份已变化');
      // Report data owns artifact links, never task state/result/diagnostics.
      entry.data={rows:data.rows.map(r=>({request:r.request,report:r.report})),archives:data.archives};
      entry.until=Date.now()+60000;entry.error=false;return entry.data;
    }).catch(e=>{entry.error=true;entry.until=Date.now()+10000;throw e}).finally(()=>entry.pending=null);
    entry.pending=promise;
    return promise;
  }
  async function snapshot(owner){
    const p=catalog(owner).catch(()=>{}),entry=cache.get(owner);let timer;
    if(!entry.data){await Promise.race([p,new Promise(r=>timer=setTimeout(r,1500))]);clearTimeout(timer)}
    if(bindings()[owner]!==entry.uid)throw Error('执行身份已变化');
    return {...entry.data||{rows:[],archives:[]},updating:!!entry.pending,offline:!!entry.error};
  }
  async function list(actor,all,batchesOnly=true){
    const accounts=bindings(),user=actor.username;
    const owners=all&&actor.role==='admin'?Object.keys(accounts):Object.hasOwn(accounts,user)?[user]:[];
    const current=await tasks.tasks(actor,all&&actor.role==='admin');
    const rows=[],archives=[],offline=[...current.offline];let updating=current.updating;
    for(let i=0;i<owners.length;i+=4){
      await Promise.all(owners.slice(i,i+4).map(async owner=>{
        try{
          const data=await snapshot(owner),mine=owner===user,links=new Map(data.rows.map(r=>[r.request,r.report]));
          if(data.offline)offline.push(owner);updating||=data.updating;
          const visible=current.rows.filter(r=>r.owner===owner&&(!batchesOnly||isBatch(r))).map(r=>({...r,report:r.report||links.get(r.request)}));
          const linked=new Set(visible.map(r=>r.report).filter(Boolean));
          for(const row of visible)rows.push({...row,owner,mine});
          for(const archive of data.archives)if(linked.has(archive.meta.id)||(!batchesOnly&&mine))archives.push({...archive,reportId:reportId(owner,accounts[owner],archive.meta.id),owner,mine,linked:linked.has(archive.meta.id)});
        }catch{offline.push(owner)}
      }));
    }
    rows.sort((a,b)=>b.time-a.time||a.owner.localeCompare(b.owner));
    archives.sort((a,b)=>String(b.meta.run).localeCompare(String(a.meta.run))||a.owner.localeCompare(b.owner));
    return {rows,archives,offline:[...new Set(offline)],updating,syncedAt:current.syncedAt};
  }
  function safeTable(t,allowed){
    if(!Array.isArray(t?.columns)||!Array.isArray(t?.rows))return null;
    const cols=t.columns.map((k,i)=>allowed.includes(k)?i:-1).filter(i=>i>=0);
    return {columns:cols.map(i=>t.columns[i]),rows:t.rows.filter(row=>cols.length&&row.length===t.columns.length)
      .map(row=>cols.map(i=>typeof row[i]==='object'?row[i]?.label||'':row[i]))};
  }
  async function shared(actor,owner,id){
    if(actor.username!==owner&&actor.role!=='admin')return null;
    if(!Object.hasOwn(bindings(),owner)||!/^[a-f0-9]{64}$/.test(id||''))return null;
    const data=await catalog(owner);
    const raw=await callAgent(owner,'/api/w3-reports/'+id);
    const job=data.rows.find(r=>r.report===id);
    const a=raw?.meta?raw:data.archives.find(a=>a.meta.id===id);
    if(!a)return null;
    const task=(await tasks.catalog(owner)).find(r=>r.report===id||r.request===(a.meta.request||job?.request));
    if(!task)return null;
    return {meta:a.meta,coverage:a.coverage,preliminary:raw.preliminary||(a.meta.resultVersion===task.resultVersion?task.diagnosis?.analysis:null),currentResultVersion:task.resultVersion,historical:!!task.resultVersion&&a.meta.resultVersion!==task.resultVersion,stages:safeTable(raw.stages,['阶段或环境','PASS','FAIL','UNRUN']),
      cases:safeTable(raw.cases,['用例','GEN','REF','RTL'])};
  }
  return {list,shared};
}
