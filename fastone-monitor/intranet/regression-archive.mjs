// Immutable evidence versions. Live state/results remain owned by execution_records.
export async function regressionArchive(db,bindings,reader,agent){
  const q=(s,...a)=>db.prepare(s).bind(...a),valid=/^[a-f0-9]{32}$/;
  await q(`CREATE TABLE IF NOT EXISTS regression_evidence(owner TEXT,uid INTEGER,request TEXT,version TEXT,data TEXT NOT NULL,
    captured INTEGER NOT NULL,PRIMARY KEY(owner,uid,request,version))`).run();
  let busy=false;const retry=new Map();
  async function capture(task){
    const {owner,request,resultVersion:version,executionUid:uid}=task;
    if(!task.finished||!/^cgen\s+sim_batch\s/.test(task.command||'')||!valid.test(request)||!version||bindings()[owner]!==uid)return;
    if(await q('SELECT version FROM regression_evidence WHERE owner=? AND uid=? AND request=? AND version=?',owner,uid,request,version).first())return;
    const data=await agent(owner,'/api/job-view/'+request+'?print=1',undefined,uid);
    if(data.schema!==1||data.request!==request||!data.finished||data.resultVersion!==version||!Array.isArray(data.rows)||bindings()[owner]!==uid)return;
    // This is already derived from the canonical facts; never re-run failure analysis.
    await q('INSERT OR IGNORE INTO regression_evidence VALUES(?,?,?,?,?,?)',owner,uid,request,version,JSON.stringify({...data,owner,executionLogin:data.owner}),Date.now()).run();
  }
  async function sync(){
    if(busy)return;busy=true;
    try{
      const data=await reader.tasks({username:'',role:'admin'},true);let n=0;
      for(const task of data.rows){
        if(!task.finished||!/^cgen\s+sim_batch\s/.test(task.command||'')||!task.resultVersion)continue;
        const key=task.taskId+':'+task.resultVersion;
        if((retry.get(key)||0)>Date.now())continue;
        if(await q('SELECT version FROM regression_evidence WHERE owner=? AND uid=? AND request=? AND version=?',task.owner,task.executionUid,task.request,task.resultVersion).first())continue;
        retry.set(key,Date.now()+60000);
        try{await capture(task)}catch{/* Keep pending, with original evidence untouched. */}
        if(++n>=3)break;
      }
      if(retry.size>5000)retry.clear();
    }finally{busy=false}
  }
  async function get(actor,query){
    const owner=query.get('owner')||actor.username,request=query.get('request');
    if(owner!==actor.username&&actor.role!=='admin')throw Object.assign(Error('只能查看本人或授权的回归证据。'),{code:403});
    if(!valid.test(request||''))throw Object.assign(Error('任务编号无效。'),{code:400});
    let row=await q('SELECT * FROM regression_evidence WHERE owner=? AND request=? ORDER BY captured DESC LIMIT 1',owner,request).first();
    if(!row){
      const task=(await reader.catalog(owner)).find(t=>t.request===request);
      if(task)await capture(task);
      row=await q('SELECT * FROM regression_evidence WHERE owner=? AND request=? ORDER BY captured DESC LIMIT 1',owner,request).first();
    }
    if(!row)throw Object.assign(Error('本轮回归证据尚未归档，执行端同步完成后可重试。'),{code:409});
    const current=await q('SELECT data FROM execution_records WHERE owner=? AND uid=? AND request=?',owner,row.uid,request).first();
    return {...JSON.parse(row.data),archivedAt:row.captured/1000,historical:!!current&&JSON.parse(current.data).resultVersion!==row.version};
  }
  return {sync,get,capture};
}
