import {taskId,taskView,canViewTask} from './data-identity.mjs';
import {createHash} from 'node:crypto';
const valid=/^[a-f0-9]{32}$/;
const fail=(code,message)=>Object.assign(Error(message),{code});
// This is the only projection of executor task facts used by list/history/report pages.
export function taskRecord(owner,uid,r){
  return {taskId:taskId(owner,uid,r.request),owner,executionUid:uid,request:r.request,job:r.job,command:r.command,time:r.time,
    cores:r.cores,state:r.state,result:r.result,finished:!!r.finished,progress:r.progress,caseProgress:r.caseProgress,report:r.report,resultVersion:r.resultVersion,factsAt:r.factsAt,factsSource:r.factsSource,
    elapsedSeconds:r.elapsedSeconds??null,queueReason:r.queueReason,startedAt:r.startedAt,endedAt:r.endedAt,endSource:r.endSource,
    diagnosis:r.diagnosis?{stage:r.diagnosis.stage,reason:r.diagnosis.reason,dut:r.diagnosis.dut,stimulus:r.diagnosis.stimulus,analysis:r.diagnosis.analysis}:null,
    repo:String(r.repo||'').split('/').pop()};
}
export async function executionRecords(db,clock=()=>Date.now(),cases=null){
  const sql=(s,...a)=>db.prepare(s).bind(...a),batch=queries=>db.batch?db.batch(queries):Promise.all(queries.map(q=>q.run()));
  await sql(`CREATE TABLE IF NOT EXISTS execution_records(
    id TEXT PRIMARY KEY,owner TEXT NOT NULL,uid INTEGER NOT NULL,request TEXT NOT NULL,data TEXT NOT NULL,
    finished INTEGER NOT NULL,present INTEGER NOT NULL DEFAULT 1,updated INTEGER NOT NULL,ended REAL NOT NULL DEFAULT 0,
    UNIQUE(owner,uid,request))`).run();
  await sql('CREATE INDEX IF NOT EXISTS execution_owner ON execution_records(owner,uid,present)').run();
  function put(owner,uid,r,at=clock(),present=1){
    const data=taskRecord(owner,uid,r),end=r.finished?(Number.isFinite(r.endedAt)&&r.endedAt>0&&r.endedAt<=at/1000?r.endedAt:at/1000):0;
    return sql(`INSERT INTO execution_records(id,owner,uid,request,data,finished,present,updated,ended) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner,uid,request) DO UPDATE SET data=excluded.data,finished=excluded.finished,present=excluded.present,updated=excluded.updated,
      ended=CASE WHEN excluded.finished=0 THEN 0 WHEN execution_records.ended>0 THEN execution_records.ended ELSE excluded.ended END`,
      data.taskId,owner,uid,r.request,JSON.stringify(data),Number(data.finished),present,at,end);
  }
  // One-time backfill before dropping the obsolete copy of task facts in history.
  if(await sql("SELECT name FROM sqlite_master WHERE type='table' AND name='run_history'").first()){
    const old=(await sql("SELECT * FROM run_history WHERE data!='{}'").all()).results;
    const queries=[];
    for(const r of old){
      const data=JSON.parse(r.data);if(!valid.test(r.request)||!Number.isSafeInteger(r.uid))throw Error('Invalid historical task identity');
      queries.push(put(r.owner,r.uid,{...data,endedAt:r.ended},clock(),0));
      queries.push(sql("UPDATE run_history SET data='{}' WHERE owner=? AND uid=? AND request=?",r.owner,r.uid,r.request));
    }
    if(queries.length)await batch(queries);
  }
  const writes=new Map();
  async function ingestNow(rows,owner,uid,complete=false){
    const queries=complete?[sql('UPDATE execution_records SET present=0 WHERE owner=? AND uid=?',owner,uid)]:[];
    for(const r of rows)if(valid.test(r.request)){
      const old=await sql('SELECT data FROM execution_records WHERE owner=? AND uid=? AND request=?',owner,uid,r.request).first();
      if(old&&Number(JSON.parse(old.data).factsAt||0)>Number(r.factsAt||0)){
        queries.push(sql('UPDATE execution_records SET present=1 WHERE owner=? AND uid=? AND request=?',owner,uid,r.request));continue;
      }
      queries.push(put(owner,uid,r));if(cases)queries.push(...await cases.prepare(owner,uid,r));
    }
    if(queries.length)await batch(queries);
  }
  async function ingest(rows,owner,uid,complete=false){
    const key=owner+':'+uid,work=(writes.get(key)||Promise.resolve()).catch(()=>{}).then(()=>ingestNow(rows,owner,uid,complete));
    writes.set(key,work);try{return await work}finally{if(writes.get(key)===work)writes.delete(key)}
  }
  async function snapshot(owner,uid){
    const rows=(await sql('SELECT data,ended,updated FROM execution_records WHERE owner=? AND uid=? AND present=1',owner,uid).all()).results;
    return {rows:rows.map(r=>({...JSON.parse(r.data),endedAt:r.ended||null})),at:rows.length?Math.max(...rows.map(r=>r.updated)):0};
  }
  return {ingest,snapshot};
}

// One in-flight query per bound identity, independent of TTL; pages read the same snapshot.
export function taskData(bindings,agent,records=null,clock=()=>Date.now()){
  const entries=new Map();
  function slot(owner){const uid=bindings()[owner];if(!Number.isSafeInteger(uid))throw fail(409,'个人执行端未绑定。');const key=owner+':'+uid;
    if(!entries.has(key))entries.set(key,{owner,uid,rows:null,at:0,until:0,generation:0});return entries.get(key);}
  async function refresh(e){
    if(e.pending)return e.pending;
    if(e.rows&&clock()<e.until){if(e.error)throw fail(503,'执行端暂不可用。');return e.rows;}
    const generation=e.generation;
    const pending=(async()=>{
      try{
        const observedAt=clock()/1000;
        const data=await agent(e.owner,'/api/task-catalog',undefined,e.uid);
        if(!Array.isArray(data.rows))throw fail(503,'任务列表暂不可读。');
        // Old personal agents remain readable during a rolling upgrade. Import
        // their already-produced facts together, never run another diagnosis.
        if(data.rows.some(r=>!r.resultVersion)&&records){
          const legacy=await agent(e.owner,'/api/case-result-rows',undefined,e.uid);
          if(!Array.isArray(legacy))throw fail(503,'个人执行端需升级，暂显示已同步记录。');
          const groups=new Map();for(const row of legacy){if(!groups.has(row.request))groups.set(row.request,[]);groups.get(row.request).push(row)}
          for(const row of data.rows)if(!row.resultVersion){
            row.cases=groups.get(row.request)||[];row.factsAt=observedAt;row.factsSource='legacy-import';
            if(row.cases.some(c=>c.result==='FAIL'))row.result='FAIL';
            row.resultVersion=createHash('sha256').update(JSON.stringify([row.state,row.result,row.diagnosis,row.cases])).digest('hex');
          }
        }
        if(bindings()[e.owner]!==e.uid||e.generation!==generation)throw fail(409,'执行身份或任务已变化，请刷新。');
        let rows=data.rows.map(r=>taskRecord(e.owner,e.uid,r));
        if(records){await records.ingest(data.rows,e.owner,e.uid,true);rows=(await records.snapshot(e.owner,e.uid)).rows;}
        if(e.generation!==generation||bindings()[e.owner]!==e.uid)throw fail(409,'执行身份或任务已变化，请刷新。');
        e.rows=rows;e.at=clock();e.until=e.at+10000;e.error=false;return rows;
      }catch(err){if(e.generation===generation){e.error=true;e.until=clock()+10000}throw err}
    })();e.pending=pending;
    try{return await pending}finally{if(e.pending===pending)e.pending=null}
  }
  async function catalog(owner){return refresh(slot(owner))}
  async function peek(owner){
    const e=slot(owner);
    if(!e.rows&&records){
      if(!e.hydrating)e.hydrating=records.snapshot(owner,e.uid).then(s=>{if(!e.rows&&s.rows.length){e.rows=s.rows;e.at=s.at}}).finally(()=>e.hydrating=null);
      await e.hydrating;
    }
    if(!e.rows||clock()>=e.until){const p=refresh(e).catch(()=>{});if(!e.rows){let timer;await Promise.race([p,new Promise(r=>timer=setTimeout(r,1500))]);clearTimeout(timer)}}
    if(bindings()[owner]!==e.uid)throw fail(409,'执行身份已变化。');
    return {rows:e.rows||[],offline:!!e.error,updating:!!e.pending,at:e.at};
  }
  async function tasks(actor,all){
    const accounts=bindings(),owners=all?Object.keys(accounts):Object.hasOwn(accounts,actor.username)?[actor.username]:[],rows=[],offline=[],sync=[];
    for(let i=0;i<owners.length;i+=4)await Promise.all(owners.slice(i,i+4).map(async owner=>{
      try{const s=await peek(owner);rows.push(...s.rows);if(s.offline)offline.push(owner);sync.push({owner,at:s.at,updating:s.updating})}catch{offline.push(owner)}
    }));
    return {rows:rows.filter(r=>canViewTask(actor,r)).sort((a,b)=>b.time-a.time).map(r=>taskView(actor,r)),offline,
      updating:sync.some(s=>s.updating),syncedAt:sync.length?Math.min(...sync.map(s=>s.at))/1000:0};
  }
  function invalidate(owner){for(const e of entries.values())if(!owner||owner===e.owner){e.until=0;e.generation++;e.pending=null}}
  async function observe(owner,uid,row){if(bindings()[owner]!==uid)throw fail(409,'执行账号已变化');if(records)await records.ingest([row],owner,uid);invalidate(owner);}
  return {tasks,catalog,invalidate,observe};
}
