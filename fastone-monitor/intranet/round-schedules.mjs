import {createHash} from 'node:crypto';
const error=(code,message)=>Object.assign(Error(message),{code});
export function roundPolicy(actor,b){
  if(!['rounds','always'].includes(b.repeat))return null;
  if(b.repeat==='always'&&actor.role!=='admin')throw error(403,'Always online 仅限管理员。');
  if(b.repeat==='rounds'&&(!Number.isSafeInteger(b.count)||b.count<1||b.count>10000))throw error(400,'轮数请输入 1～10000 的整数。');
  const source=b.source||'local';
  if(!['local','git'].includes(source)||source==='git'&&actor.role!=='admin')throw error(403,'Git 定时回归仅限管理员。');
  if(b.repeat==='always'&&source!=='git')throw error(400,'Always online 必须每轮更新 DV、RTL 分支。');
  if(b.mode!=='sim_batch')throw error(400,'轮次策略用于 Batch 回归。');
  const policy={source,title:String(b.title||b.name).trim().slice(0,100)};
  if(source==='git'){
    for(const k of ['dvBranch','rtlBranch'])if(typeof b[k]!=='string'||!b[k].trim()||b[k].length>200||! /^(?:HEAD|[A-Za-z0-9_][A-Za-z0-9_./-]*)$/.test(b[k])||/^[a-f0-9]{40}$/i.test(b[k]))throw error(400,'请选择 DV、RTL 分支，不能使用固定提交号。');
    policy.dvBranch=b.dvBranch.trim();policy.rtlBranch=b.rtlBranch.trim();
  }
  if(b.days?.length||b.onChange||b.weeklyFull)throw error(400,'连续轮次不叠加每日排期或每周全量。请另建一套配置。');
  return policy;
}
export async function roundSchedules(db,bindings,agent,catalog,invalidate,clock=()=>Math.floor(Date.now()/1000)){
  const q=(s,...a)=>db.prepare(s).bind(...a);
  await q(`CREATE TABLE IF NOT EXISTS schedule_rounds(plan TEXT,ordinal INTEGER,uid INTEGER,request TEXT UNIQUE,
    payload TEXT NOT NULL DEFAULT '',job TEXT NOT NULL DEFAULT '',finished INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(plan,ordinal))`).run();
  async function dispatch(p){
    if(p.repeat==='rounds'&&p.done>=p.limit_count){await q("UPDATE schedules SET status='finished',lease=0 WHERE id=? AND status='dispatching'",p.id).run();return;}
    const spec=JSON.parse(p.spec),ordinal=p.done+1,uid=bindings()[p.owner];
    const owner=await q('SELECT role,status FROM accounts WHERE username=?',p.owner).first();
    if(owner?.status!=='active'||(p.repeat==='always'||spec.source==='git')&&owner.role!=='admin')throw error(403,'账号状态或持续/Git 回归权限已变化。');
    if(!Number.isSafeInteger(uid)||uid!==p.uid)throw error(409,'个人执行端未绑定或身份已变化，请核对后重试。');
    const request=createHash('sha256').update('round/'+p.id+'/'+uid+'/'+ordinal).digest('hex').slice(0,32);
    await q('INSERT OR IGNORE INTO schedule_rounds(plan,ordinal,uid,request) VALUES(?,?,?,?)',p.id,ordinal,uid,request).run();
    let r=await q('SELECT * FROM schedule_rounds WHERE plan=? AND ordinal=?',p.id,ordinal).first();
    if(r.uid!==uid)throw error(409,'本轮已属于原执行身份，不能在另一个账号重提。');
    if(r.job){
      await q("UPDATE schedules SET status='running',job=?,message='等待本轮完成',lease=0 WHERE id=? AND status='dispatching'",r.job,p.id).run();return;
    }
    if(!r.payload){
      let body={...spec,request};
      if(spec.source==='git'){
        const health=await agent(p.owner,'/api/environment-health',undefined,uid);
        if(health.gitWorkspace!==1)throw error(409,'请更新个人执行端以支持个人 Git 工作区。');
        const refs={dv:spec.dvBranch,rtl:spec.rtlBranch};
        const plan=await agent(p.owner,'/api/git-launch',{mode:'daily',action:'update',repo:spec.repo,...refs},uid);
        if(['dv','rtl'].some(k=>plan.freshness?.[k]?.state!=='current')||!plan.check)throw error(409,'未能确认两个分支最新版本，本轮未提交。');
        body={mode:spec.name==='all'?'full':'daily',action:'submit',repo:spec.repo,request,name:spec.name,cores:spec.cores,
          dv:plan.dv,rtl:plan.rtl,refs,check:plan.check,keepCurrent:false,simulation:spec.simulation||{proc:'allocation'}};
      }
      await q("UPDATE schedule_rounds SET payload=? WHERE plan=? AND ordinal=? AND payload=''",JSON.stringify(body),p.id,ordinal).run();
      r=await q('SELECT * FROM schedule_rounds WHERE plan=? AND ordinal=?',p.id,ordinal).first();
    }
    const result=await agent(p.owner,spec.source==='git'?'/api/git-launch':'/api/regressions',JSON.parse(r.payload),uid);
    if(!/^[1-9]\d*$/.test(String(result.job||''))||result.request&&result.request!==request)throw error(409,'作业回执待核对；重试沿用同一请求，不重复创建。');
    const job=String(result.job);
    await q('UPDATE schedule_rounds SET job=? WHERE plan=? AND ordinal=?',job,p.id,ordinal).run();
    await q("INSERT OR REPLACE INTO schedule_events VALUES(?,?,'轮次提交',?,?)",p.id,ordinal,'第 '+ordinal+' 轮 · '+request,job).run();
    await q("UPDATE schedules SET status='running',job=?,message=?,lease=0 WHERE id=? AND status='dispatching'",job,'第 '+ordinal+' 轮运行中',p.id).run();invalidate(p.owner);
  }
  async function progress(){
    const rows=(await q(`SELECT s.*,r.ordinal,r.request,r.job AS round_job FROM schedules s JOIN schedule_rounds r ON s.id=r.plan
      WHERE s.repeat IN ('rounds','always') AND s.status IN ('running','paused','cancelled') AND r.finished=0 AND r.job!='' ORDER BY s.due LIMIT 30`).all()).results;
    const snapshots=new Map();
    for(const p of rows){
      if(bindings()[p.owner]!==p.uid)continue;
      try{
        if(!snapshots.has(p.owner))snapshots.set(p.owner,await catalog(p.owner));
        const task=snapshots.get(p.owner).find(t=>t.request===p.request&&String(t.job)===p.round_job);
        if(!task?.finished)continue;
        // Record completion, not a second copy of task state/results.
        const next=p.repeat==='always'||p.ordinal<p.limit_count;
        const resource=['OUT_OF_MEMORY','NODE_FAIL','BOOT_FAIL','TIMEOUT','PREEMPTED','CANCELLED'].includes(task.state);
        const state=p.status!=='running'?p.status:!next?'finished':resource?'blocked':'waiting';
        await q(`UPDATE schedules SET done=?,status=CASE WHEN status='running' THEN ? ELSE status END,due=?,message=?,lease=0
          WHERE id=? AND done<?`,p.ordinal,state,clock(),'第 '+p.ordinal+' 轮已结束'+(resource&&next?'；核对资源或取消原因后重试下一轮':''),p.id,p.ordinal).run();
        await q('UPDATE schedule_rounds SET finished=1 WHERE plan=? AND ordinal=?',p.id,p.ordinal).run();
        await q("INSERT OR REPLACE INTO schedule_events VALUES(?,?,'轮次完成',?,?)",p.id,p.ordinal,'第 '+p.ordinal+' 轮 · 结果查看关联作业',p.round_job).run();
      }catch{/* An offline owner must not block other configurations. */}
    }
  }
  return {dispatch,progress};
}
