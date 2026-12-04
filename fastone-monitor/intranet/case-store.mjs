import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {summary,mergeResults} from './case-results.mjs';
import {taskId,caseId,caseRunId} from './data-identity.mjs';

export async function caseStore(db,legacyDir){
  const q=(s,...args)=>db.prepare(s).bind(...args);
  const batch=queries=>db.batch?db.batch(queries):Promise.all(queries.map(x=>x.run()));
  await q(`CREATE TABLE IF NOT EXISTS case_runs(id TEXT PRIMARY KEY,task_id TEXT,owner TEXT NOT NULL,uid INTEGER NOT NULL,request TEXT NOT NULL,occurrence TEXT,data TEXT NOT NULL,version TEXT,updated INTEGER NOT NULL)`).run();
  await q('CREATE INDEX IF NOT EXISTS case_runs_task ON case_runs(task_id)').run();
  await q('CREATE INDEX IF NOT EXISTS case_runs_owner ON case_runs(owner,uid)').run();
  await q('CREATE UNIQUE INDEX IF NOT EXISTS case_runs_occurrence ON case_runs(uid,request,occurrence) WHERE occurrence IS NOT NULL').run();
  await q('CREATE TABLE IF NOT EXISTS case_migrations(source TEXT PRIMARY KEY,completed INTEGER NOT NULL)').run();
  function identify(r,owner,uid,i){const task=r.taskId||taskId(r.owner||owner,uid,r.request);return {...r,owner:r.owner||owner,taskId:task,caseId:caseId(r.sourceKind,r.scene?.path,r.case_name),caseRunId:r.caseRunId||caseRunId(task,r.occurrenceId||'legacy:'+i)};}
  function put(r,uid,version){return q(`INSERT INTO case_runs(id,task_id,owner,uid,request,occurrence,data,version,updated) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET task_id=excluded.task_id,occurrence=excluded.occurrence,data=excluded.data,version=excluded.version,updated=excluded.updated`,r.caseRunId,r.taskId,r.owner,uid,r.request,r.occurrenceId||null,JSON.stringify(r),version||r.resultVersion||null,Date.now());}
  let files=[];try{files=await readdir(legacyDir)}catch(e){if(e.code!=='ENOENT')throw e}
  for(const file of files.filter(f=>/^[a-f0-9]{64}\.json$/.test(f))){
    if(await q('SELECT source FROM case_migrations WHERE source=?',file).first())continue;
    const data=JSON.parse(await readFile(join(legacyDir,file),'utf8'));
    const queries=data.rows.map((r,i)=>put(identify(r,data.owner,data.uid,i),data.uid));
    queries.push(q('INSERT INTO case_migrations(source,completed) VALUES(?,?)',file,Date.now()));await batch(queries);
  }
  async function prepare(owner,uid,task){
    if(!Array.isArray(task.cases))return [];
    const previous=(await q('SELECT data FROM case_runs WHERE uid=? AND request=?',uid,task.request).all()).results.map(r=>JSON.parse(r.data));
    if(task.resultVersion&&previous.length===task.cases.length&&previous.every(r=>r.resultVersion===task.resultVersion))return [];
    const incoming=task.cases.map(r=>summary({...r,kind:r.runKind||(/^cgen\s+sim_batch\s/.test(task.command||'')?'批次':'单跑'),request:task.request,job:task.job,resultVersion:task.resultVersion})).filter(Boolean);
    const merged=mergeResults(previous,incoming,owner);
    return merged.map((r,i)=>put(identify(r,owner,uid,i),uid,r.resultVersion));
  }
  async function results(actor,all=true){
    const stored=(await (all?q('SELECT data,updated FROM case_runs'):q('SELECT data,updated FROM case_runs WHERE owner=?',actor)).all()).results;
    const rows=stored.map(r=>JSON.parse(r.data)).sort((a,b)=>b.at-a.at||a.caseRunId.localeCompare(b.caseRunId));
    return {rows,offline:[],syncedAt:stored.length?Math.min(...stored.map(r=>r.updated))/1000:0,updating:false};
  }
  return {prepare,results};
}
