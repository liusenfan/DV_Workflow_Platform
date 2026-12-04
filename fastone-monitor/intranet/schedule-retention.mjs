// Storage lifecycle only. Verdicts and Case facts remain in execution_records.
export async function scheduleRetention(db,bindings,reader,projection,agent,clock=()=>Math.floor(Date.now()/1000)){
  const q=(s,...a)=>db.prepare(s).bind(...a);
  await q(`CREATE TABLE IF NOT EXISTS schedule_storage(owner TEXT,uid INTEGER,request TEXT,plan TEXT,
    status TEXT NOT NULL DEFAULT 'waiting',message TEXT NOT NULL DEFAULT '',paths TEXT NOT NULL DEFAULT '[]',
    version TEXT NOT NULL DEFAULT '',stamp INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,uid,request))`).run();
  await q('CREATE TABLE IF NOT EXISTS schedule_storage_policy(id INTEGER PRIMARY KEY,activated INTEGER)').run();
  await q('INSERT OR IGNORE INTO schedule_storage_policy VALUES(1,?)',clock()).run();
  const {activated}=await q('SELECT activated FROM schedule_storage_policy WHERE id=1').first();
  let busy=false,last=-60;
  async function mark(r,state){
    await q(`INSERT INTO schedule_storage(owner,uid,request,plan,status,message,paths,version,stamp) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner,uid,request) DO UPDATE SET status=excluded.status,message=excluded.message,paths=excluded.paths,version=excluded.version,stamp=excluded.stamp`,
      r.owner,r.executionUid,r.request,r.schedule.id,state.status,state.message||'',JSON.stringify(state.paths||[]),state.version||'',clock()).run();
  }
  async function tick(){
    if(busy||clock()-last<60)return;busy=true;last=clock();
    try{
      const owners=(await q("SELECT DISTINCT owner FROM schedules").all()).results;
      for(const {owner} of owners){
        const uid=bindings()[owner];if(!Number.isSafeInteger(uid))continue;
        const account=await q('SELECT status FROM accounts WHERE username=?',owner).first();if(account?.status!=='active')continue;
        try{
          const rows=await projection.annotate({username:owner,role:'member'},await reader.catalog(owner));
          const groups=new Map();
          for(const r of rows){
            if(!r.schedule||r.executionUid!==uid||!r.finished||!/^cgen\s+sim_batch\s/.test(r.command||''))continue;
            if(!groups.has(r.schedule.id))groups.set(r.schedule.id,[]);groups.get(r.schedule.id).push(r);
          }
          for(const group of groups.values()){
            group.sort((a,b)=>(b.schedule.ordinal||0)-(a.schedule.ordinal||0)||(b.time||0)-(a.time||0)||b.request.localeCompare(a.request));
            const latest=group[0];let latestReady=false;
            // Latest first: a failed archive must never trigger deletion of the previous round.
            for(const r of group){
              try{
                const old=await q('SELECT * FROM schedule_storage WHERE owner=? AND uid=? AND request=?',owner,uid,r.request).first();
                if(old?.status==='cleaned')continue;
                const archived=await agent(owner,'/api/storage-round',{request:r.request},uid);await mark(r,archived);
                if(r===latest){latestReady=archived.ready&&archived.paths?.length>0&&(r.endedAt||0)>activated;continue;}
                if(!latestReady||!archived.ready||archived.status==='cleaned')continue;
                const protectedRun=await q('SELECT saved,bug,baseline FROM run_history WHERE owner=? AND uid=? AND request=?',owner,uid,r.request).first();
                if(protectedRun&&(protectedRun.saved||protectedRun.bug||protectedRun.baseline)){
                  await mark(r,{...archived,status:'protected',message:'手动保留或关联 Bug / 基线，未自动清理'});continue;
                }
                const preview=await agent(owner,'/api/storage-preview',{request:r.request},uid);
                await agent(owner,'/api/storage-clean',{request:r.request,token:preview.token,version:archived.version},uid);
                await mark(r,{...archived,status:'cleaning',message:'归档完成，正在清理旧轮仿真文件'});
              }catch(e){await mark(r,{status:'blocked',message:String(e.message||'执行端暂不可用，未清理').slice(0,240)});}
            }
          }
        }catch{/* One offline owner must not block others. */}
      }
    }finally{busy=false}
  }
  return {tick};
}
