import {scheduleView} from './schedule-view.mjs';
import {taskData} from './task-data.mjs';
import {createHash} from 'node:crypto';
import {simulationPolicy} from './simulation-config.mjs';
import {roundPolicy,roundSchedules} from './round-schedules.mjs';
import {scheduleRetention} from './schedule-retention.mjs';

const DAY=86400;
const idPattern=/^[a-f0-9]{32}$/;
const namePattern=/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const now=()=>Math.floor(Date.now()/1000);
const localDate=t=>new Date((t+8*3600)*1000).toISOString().slice(0,10);
const problem=(code,message)=>Object.assign(new Error(message),{code});
const weekday=t=>new Date((t+8*3600)*1000).getUTCDay();
function nextWindow(t,days){
  do{t+=DAY}while(days?.length&&!days.includes(weekday(t)));
  return t;
}

function beijing(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value))throw problem(400,'请填写北京时间。');
  const ms=Date.parse(value+':00+08:00');
  if(!Number.isFinite(ms)||new Date(ms+8*3600000).toISOString().slice(0,16)!==value)throw problem(400,'开始时间无效。');
  return ms/1000;
}
function planInput(actor,b){
  if(!idPattern.test(b.id||''))throw problem(400,'计划编号无效。');
  const first=beijing(b.start);
  const {repo,mode,name,rsim='',cores}=b;
  if(!['sim','sim_batch'].includes(mode)||!namePattern.test(name||'')||typeof name!=='string'||
     typeof repo!=='string'||repo.length>400||! /^(?:~\/|\/)(?:[A-Za-z0-9_.-]+\/)*dv_bachcore$/.test(repo)||
     typeof rsim!=='string'||(rsim&&!namePattern.test(rsim))||!Number.isInteger(cores)||cores<1||cores>64)
    throw problem(400,'请核对工作区、Case / Batch、仿真目录和 CPU 核数。');
  const rounds=roundPolicy(actor,b);
  if(!rounds&&b.source==='git')throw problem(400,'Git 最新版本策略请使用指定轮数或 Always online。');
  if(!['once','count','until','rounds','always'].includes(b.repeat))throw problem(400,'请选择计划类型。');
  if(!rounds&&b.repeat!=='once'&&actor.role!=='admin')throw problem(403,'每日重复计划需要管理员权限。');
  if(b.repeat==='count'&&(!Number.isSafeInteger(b.count)||b.count<1))throw problem(400,'循环次数须为正整数。');
  if(b.repeat==='until'&&(!/^\d{4}-\d\d-\d\d$/.test(b.until)||beijing(b.until+'T23:59')<first))
    throw problem(400,'截止日不得早于首次执行日。');
  const days=b.days??[];
  if(!Array.isArray(days)||days.length>7||days.some(d=>!Number.isInteger(d)||d<0||d>6)||
     (days.length&&!days.includes(weekday(first))))throw problem(400,'首次执行日须符合勾选的星期。');
  if((days.length||b.onChange||b.weeklyFull)&&(actor.role!=='admin'||b.repeat==='once'))
    throw problem(403,'周期配置仅适用于管理员重复计划。');
  const spec={repo,mode,name,rsim,cores};
  if(rounds)Object.assign(spec,rounds);
  if(b.simulation)spec.simulation=simulationPolicy(b.simulation,'计划快照');
  if(mode==='sim_batch'&&Number.isInteger(spec.simulation?.proc)&&spec.simulation.proc>cores)throw problem(400,'PROC 不能超过申请 CPU 核数。');
  if(b.partition){if(typeof b.partition!=='string'||!namePattern.test(b.partition))throw problem(400,'分区名称无效。');spec.partition=b.partition;}
  if(days.length)spec.days=[...new Set(days)].sort();
  if(b.onChange===true)spec.onChange=true;
  if(b.weeklyFull===true)spec.weeklyFull=true;
  return {first,repeat:b.repeat,count:['count','rounds'].includes(b.repeat)?b.count:1,until:b.repeat==='until'?b.until:'',
    spec:JSON.stringify(spec)};
}
export async function operations(db,bindings,agentCall,sharedTasks=null){
  const stmt=(sql,...args)=>db.prepare(sql).bind(...args);
  await stmt(`CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,owner TEXT NOT NULL,uid INTEGER,first INTEGER NOT NULL,due INTEGER NOT NULL,
    repeat TEXT NOT NULL,limit_count INTEGER NOT NULL,until_day TEXT NOT NULL,spec TEXT NOT NULL,
    status TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,message TEXT NOT NULL DEFAULT '',job TEXT NOT NULL DEFAULT '',
    lease INTEGER NOT NULL DEFAULT 0)`).run();
  await stmt('CREATE INDEX IF NOT EXISTS schedules_due ON schedules(status,due)').run();
  const columns=(await stmt('PRAGMA table_info(schedules)').all()).results.map(c=>c.name);
  if(!columns.includes('revision'))await stmt('ALTER TABLE schedules ADD COLUMN revision INTEGER NOT NULL DEFAULT 1').run();
  if(!columns.includes('digest'))await stmt("ALTER TABLE schedules ADD COLUMN digest TEXT NOT NULL DEFAULT ''").run();
  await stmt('CREATE TABLE IF NOT EXISTS schedule_events(plan TEXT,due INTEGER,kind TEXT,detail TEXT,job TEXT,PRIMARY KEY(plan,due,kind))').run();
  const event=(p,t,kind,detail,job='')=>stmt('INSERT OR REPLACE INTO schedule_events VALUES (?,?,?,?,?)',p,t,kind,detail,job).run();
  await stmt(`CREATE TABLE IF NOT EXISTS failure_reviews(owner TEXT,uid INTEGER NOT NULL,request TEXT,occurrence INTEGER,
    state TEXT,stamp INTEGER,data TEXT DEFAULT '{}',message TEXT DEFAULT '',replay TEXT DEFAULT '',
    PRIMARY KEY(owner,request,occurrence))`).run();
  await stmt("CREATE UNIQUE INDEX IF NOT EXISTS one_active_review ON failure_reviews(state) WHERE state='active'").run();
  await stmt(`CREATE TABLE IF NOT EXISTS failure_notes(owner TEXT,uid INTEGER,request TEXT,occurrence INTEGER,id TEXT,
    kind TEXT,body TEXT,stamp INTEGER,PRIMARY KEY(owner,uid,request,occurrence,id))`).run();
  const reader=sharedTasks||taskData(bindings,agentCall);
  const {catalog}=reader;
  const scheduleProjection=scheduleView(db);
  async function tasks(actor,all){
    const data=await reader.tasks(actor,all);
    return {...data,rows:await scheduleProjection.annotate(actor,data.rows)};
  }
  async function board(actor,all=false){
    const data=await tasks(actor,all);
    return {...data,plans:await plans(actor,all?'all':'mine')};
  }
  const rounds=await roundSchedules(db,bindings,agentCall,catalog,reader.invalidate);
  const retention=await scheduleRetention(db,bindings,reader,scheduleProjection,agentCall);
  async function stop(actor,b){
    if(typeof b.owner!=='string'||!idPattern.test(b.request||'')||typeof b.remove!=='boolean')
      throw problem(400,'任务参数无效。');
    if(b.owner!==actor.username&&actor.role!=='admin')throw problem(403,'只可停止本人任务。');
    if(!Object.hasOwn(bindings(),b.owner))throw problem(409,'该任务所属执行端未绑定。');
    const result=await agentCall(b.owner,'/api/stop-record',{request:b.request,remove:b.remove});
    reader.invalidate(b.owner);return result;
  }
  async function plans(actor,scope='all'){
    const data=await stmt("SELECT id,owner,uid,revision,first,due,repeat,limit_count,until_day,spec,status,done,message,job FROM schedules WHERE owner=? OR ?='admin' ORDER BY due DESC,id",actor.username,scope==='mine'?'member':actor.role).all();
    const accounts=bindings();
    return data.results.map(r=>({...r,currentUid:accounts[r.owner]??null,spec:JSON.parse(r.spec)}));
  }
  async function pauseForUnbind(owner,uid){
    const active=await stmt("SELECT id FROM schedules WHERE owner=? AND uid=? AND status='dispatching' LIMIT 1",owner,uid).first();
    if(active)throw problem(409,'有计划正在提交，请在取得作业回执后解绑。');
    await stmt("UPDATE schedules SET status='paused',message='执行账号已解绑，请核对执行身份后恢复计划。',revision=revision+1 WHERE owner=? AND uid=? AND status IN ('waiting','blocked','running')",owner,uid).run();
  }
  async function save(actor,b){
    const x=planInput(actor,b);
    const existing=await stmt('SELECT * FROM schedules WHERE id=?',b.id).first();
    if(existing){
      if(b.revision!==undefined){
        if(x.first<=now())throw problem(400,'请更新首次执行时间。');
        const edited=await stmt("UPDATE schedules SET first=?,due=?,repeat=?,limit_count=?,until_day=?,spec=?,revision=revision+1 WHERE id=? AND owner=? AND status='draft' AND revision=? RETURNING revision",
          x.first,x.first,x.repeat,x.count,x.until,x.spec,b.id,actor.username,b.revision).first();
        if(!edited)throw problem(409,'草稿已变化，请刷新。');
        return edited;
      }
      if(existing.owner===actor.username&&existing.spec===x.spec&&existing.first===x.first&&existing.repeat===x.repeat&&existing.limit_count===x.count&&existing.until_day===x.until)return {id:b.id};
      throw problem(409,'计划编号已使用，请刷新核对。');
    }
    if(x.first<=now())throw problem(400,'首次执行时间必须晚于当前时间。');
    const saved=await stmt(`INSERT INTO schedules (id,owner,uid,first,due,repeat,limit_count,until_day,spec,status)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM accounts WHERE username=? AND status='active')
      RETURNING id`,b.id,actor.username,bindings()[actor.username]??null,x.first,x.first,x.repeat,x.count,x.until,x.spec,b.draft?'draft':'waiting',actor.username).first();
    if(!saved)throw problem(403,'该账号当前无法创建计划。');
    return {id:b.id};
  }
  async function change(actor,b){
    const from={retry:['blocked'],activate:['draft'],pause:['waiting','running'],resume:['paused'],cancel:['draft','waiting','blocked','paused','running']};
    if(!idPattern.test(b.id||'')||!Object.hasOwn(from,b.action))throw problem(400,'计划参数无效。');
    const next=b.action==='cancel'?'cancelled':b.action==='pause'?'paused':'waiting';
    const allowed=from[b.action];
    const plan=await stmt("SELECT owner,uid,revision FROM schedules WHERE id=? AND (owner=? OR ?='admin')",b.id,actor.username,actor.role).first();
    if(!plan)throw problem(404,'未找到计划。');
    let uid=plan.uid;
    if(next==='waiting'){
      const current=bindings()[plan.owner];
      if(!Number.isSafeInteger(current))throw problem(409,'请先绑定该计划创建人的 Fastone 账号。');
      if(current!==uid&&(actor.username!==plan.owner||b.confirmUid!==current))
        throw problem(409,'请由计划创建人核对并确认新的 Fastone 执行身份。');
      uid=current;
    }
    const updated=await stmt(`UPDATE schedules SET status=?,message='',revision=revision+1,uid=?,
      job=CASE WHEN uid IS ? THEN job ELSE '' END,digest=CASE WHEN uid IS ? THEN digest ELSE '' END WHERE id=? AND (owner=? OR ?='admin')
      AND status IN (${allowed.map(()=>'?').join(',')}) AND (?!='activate' OR due>?) AND (? IS NULL OR revision=?) RETURNING id`,
      next,uid,uid,uid,b.id,actor.username,actor.role,...allowed,b.action,now(),b.revision??plan.revision,b.revision??plan.revision).first();
    if(!updated)throw problem(409,'计划已变化或不属于当前账号。');
    if(b.action==='retry'){
      await stmt(`INSERT OR REPLACE INTO schedule_events(plan,due,kind,detail,job)
        SELECT e.plan,e.due,'确认恢复',?,e.job FROM schedule_events e JOIN schedules s ON s.id=e.plan AND s.due=e.due
        WHERE s.id=? AND e.kind='资源影响'`,actor.username+' 确认条件后重试',b.id).run();
    }
    return {id:updated.id};
  }
  async function events(actor,id){
    const p=await stmt('SELECT owner FROM schedules WHERE id=? AND (owner=? OR ?=\'admin\')',id,actor.username,actor.role).first();
    if(!p)throw problem(404,'未找到计划。');
    const rows=(await stmt('SELECT due,kind,detail,job FROM schedule_events WHERE plan=? ORDER BY due DESC,kind',id).all()).results;
    const rounds=(await stmt('SELECT request,job FROM schedule_rounds WHERE plan=?',id).all()).results;
    if(rounds.length||rows.some(r=>['提交','周期全量'].includes(r.kind))){
      const tasks=await catalog(p.owner).catch(()=>[]);
      for(const r of rows){
        const round=rounds.find(x=>x.job&&x.job===r.job);
        const legacy=r.kind==='提交'?'plan/'+id+'/'+r.due:r.kind==='周期全量'?'full/'+id+'/'+r.detail:null;
        const request=round?.request||(legacy?createHash('sha256').update(legacy).digest('hex').slice(0,32):null);
        const task=tasks.find(t=>t.request===request&&String(t.job)===r.job);
        if(round||task){r.request=request;r.result=task?.result;r.state=task?.state;}
      }
    }
    if(rows.some(r=>r.kind==='周期全量')){
      const tasks=await catalog(p.owner).catch(()=>[]);
      for(const r of rows)if(r.kind==='周期全量'){
        const task=tasks.find(t=>String(t.job)===r.job);
        r.detail=task?.finished&&task?.result==='PASS'?'终态 PASS，交付范围仍需对账':'尚未确认全量通过 · '+(task?.result||task?.state||'缺少作业证据');
      }
    }
    return rows;
  }
  async function dispatch(p){
    if(['rounds','always'].includes(p.repeat)){
      try{await rounds.dispatch(p)}catch(e){
        await stmt("UPDATE schedules SET status='blocked',message=?,lease=0 WHERE id=? AND status='dispatching'",String(e.message).slice(0,400),p.id).run();
      }return;
    }
    if(p.repeat==='until'&&localDate(now())>p.until_day){
      await event(p.id,p.due,'错过窗口','已过截止日期，未提交该窗口。');
      if(JSON.parse(p.spec).weeklyFull)await event(p.id,p.due,'周期结束','截止窗口未执行，请核对本周期全量作业。');
      await stmt("UPDATE schedules SET status='finished',message='已过截止日期，后续不再提交。',lease=0 WHERE id=? AND status='dispatching'",p.id).run();
      return;
    }
    const owner=await stmt('SELECT status,role FROM accounts WHERE username=?',p.owner).first();
    const uid=bindings()[p.owner];
    try{
      if(owner?.status!=='active'||(p.repeat!=='once'&&owner.role!=='admin'))throw Error('账号已停用或重复计划权限已变化。');
      if(!Number.isSafeInteger(uid))throw Error('个人执行端未绑定。绑定后可重试。');
      if(p.uid!==uid)throw Error('请在定时计划中确认当前 Fastone 执行身份后重试。');
      const spec=JSON.parse(p.spec);
      if(p.job){
        const previous=(await catalog(p.owner)).find(t=>String(t.job)===p.job);
        const condition={OUT_OF_MEMORY:'申请内存或并发配置已修正',NODE_FAIL:'计算节点已恢复',
          BOOT_FAIL:'节点启动恢复',TIMEOUT:'时间限制或运行范围已修正',PREEMPTED:'可用分区已恢复'}[previous?.state];
        if(condition){
          const ack=await stmt("SELECT job FROM schedule_events WHERE plan=? AND due=? AND kind='确认恢复'",p.id,p.due).first();
          if(ack?.job!==p.job){
            await event(p.id,p.due,'资源影响',previous.state+' · 恢复条件：'+condition,p.job);
            throw Error('#'+p.job+' '+previous.state+'。核对「'+condition+'」后重试此计划。');
          }
        }
      }
      const requestId=key=>createHash('sha256').update(key).digest('hex').slice(0,32);
      const fingerprint=spec.onChange||spec.weeklyFull?await agentCall(p.owner,'/api/plan-fingerprint',{repo:spec.repo},uid):null;
      const submit=async(args,request)=>{
        const result=await agentCall(p.owner,'/api/regressions',{...args,request},uid);
        if(!/^[1-9]\d*$/.test(result.job||''))throw Error('提交回执待核对。');
        return String(result.job);
      };
      let job='',note='已提交';
      if(spec.onChange&&p.digest===fingerprint.digest){note='双仓版本及配置无变化，跳过本窗口';}
      else job=await submit(spec,requestId('plan/'+p.id+'/'+p.due));
      await event(p.id,p.due,job?'提交':'跳过',note,job);
      if(spec.weeklyFull){
        const week=localDate(p.due-((weekday(p.due)+6)%7)*DAY);
        if(!(await stmt("SELECT job FROM schedule_events WHERE plan=? AND kind='周期全量' AND detail=?",p.id,week).first())){
          const full=spec.mode==='sim_batch'&&spec.name==='all'&&job?job:
            await submit({...spec,name:'all',mode:'sim_batch',cores:fingerprint.cores},requestId('full/'+p.id+'/'+week));
          await event(p.id,p.due,'周期全量',week,full);
        }
      }
      const done=p.done+(job?1:0);
      let next=nextWindow(p.due,spec.days);
      if(next<=now()){
        const missed=next;
        while(next<=now())next=nextWindow(next,spec.days);
        await event(p.id,missed,'错过窗口','恢复时已错过排期，下次 '+localDate(next));
      }
      const repeat=(p.repeat==='count'&&done<p.limit_count)||(p.repeat==='until'&&localDate(next)<=p.until_day);
      await stmt("UPDATE schedules SET status=?,due=?,done=?,job=?,message=?,digest=?,lease=0 WHERE id=? AND status='dispatching' AND due=?",
        repeat?'waiting':'finished',repeat?next:p.due,done,job||p.job,note,fingerprint?.digest||'',p.id,p.due).run();
      reader.invalidate(p.owner);
    }catch(e){
      await event(p.id,p.due,'待重评',String(e.message).slice(0,400));
      await stmt("UPDATE schedules SET status='blocked',message=?,lease=0 WHERE id=? AND status='dispatching' AND due=?",
        String(e.message).slice(0,400),p.id,p.due).run();
    }
  }
  async function review(actor,b,action){
    const owner=actor.username,uid=bindings()[owner],n=b.occurrence??0;
    if(!Number.isInteger(uid)||!idPattern.test(b.request||'')||!Number.isInteger(n)||n<0||n>100000)
      throw problem(400,'请核对执行身份与失败实例。');
    const keys=[owner,uid,b.request,n];
    const where='owner=? AND uid=? AND request=? AND occurrence=?';
    const row=()=>stmt('SELECT * FROM failure_reviews WHERE '+where,...keys).first();
    if(action==='queue'){
      const task=(await catalog(owner)).find(r=>r.request===b.request);
      if(!task?.finished||task.result!=='FAIL')throw problem(409,'仅能为已结束的失败作业建立分析。');
      await stmt(`INSERT INTO failure_reviews(owner,uid,request,occurrence,state,stamp) VALUES (?,?,?,?,'queued',?)
        ON CONFLICT(owner,request,occurrence) DO UPDATE SET state='queued',stamp=excluded.stamp,message=''
        WHERE failure_reviews.uid=excluded.uid AND failure_reviews.state IN ('waiting','ready')`,...keys,now()).run();
    }
    if(action==='replay'){
      const item=await row();
      if(!item||!JSON.parse(item.data).replay)throw problem(409,'当前缺少同条件补跑证据。');
      const replayId=createHash('sha256').update('evidence/'+owner+'/'+uid+'/'+b.request+'/'+n).digest('hex').slice(0,32);
      const result=await agentCall(owner,'/api/failure-replay',{request:b.request,occurrence:n,replayId});
      if(!/^[1-9]\d*$/.test(result.job||''))throw problem(409,'补证作业回执待核对。');
      await stmt("UPDATE failure_reviews SET replay=?,state='running',message='等待补证作业终态',stamp=? WHERE "+where,String(result.job),now(),...keys).run();
    }
    if(action==='evidence'){
      if(!['设计文档','源码差异','波形','日志'].includes(b.kind)||typeof b.body!=='string'||!b.body.trim()||b.body.length>2000||!idPattern.test(b.id||''))
        throw problem(400,'请填写证据类型和来源，最多 2000 字。');
      if(!(await row()))throw problem(409,'请先建立分析待办。');
      await db.batch([
        stmt('INSERT OR IGNORE INTO failure_notes VALUES(?,?,?,?,?,?,?,?)',...keys,b.id,b.kind,b.body.trim(),now()),
        stmt("UPDATE failure_reviews SET state='queued',stamp=?,message='收到补充证据' WHERE "+where+" AND state IN ('waiting','ready')",now(),...keys)
      ]);
    }
    const r=await row();
    if(!r)return {state:'new'};
    const notes=(await stmt('SELECT kind,body,stamp FROM failure_notes WHERE '+where+' ORDER BY stamp,id',...keys).all()).results;
    return {state:r.state,message:r.message,data:JSON.parse(r.data),job:r.replay,notes};
  }
  async function reviewTick(){
    const resumed=await stmt("SELECT * FROM failure_reviews WHERE state='running' AND stamp<=? ORDER BY stamp LIMIT 1",now()-30).first();
    if(resumed){
      let result;
      if(bindings()[resumed.owner]===resumed.uid){
        result=(await catalog(resumed.owner).catch(()=>[])).find(r=>String(r.job)===resumed.replay&&r.finished);
      }
      await stmt("UPDATE failure_reviews SET stamp=?,state=?,message=? WHERE owner=? AND request=? AND occurrence=? AND state='running'",
        now(),result?'queued':'running',result?'补证已结束 · '+(result.result||result.state):'等待作业证据',resumed.owner,resumed.request,resumed.occurrence).run();
    }
    await stmt("UPDATE failure_reviews SET state='queued' WHERE state='active' AND stamp<?",now()-300).run();
    const r=await stmt(`UPDATE failure_reviews SET state='active',stamp=? WHERE rowid=(SELECT rowid FROM failure_reviews
      WHERE state='queued' ORDER BY stamp,rowid LIMIT 1) AND NOT EXISTS(SELECT 1 FROM failure_reviews WHERE state='active') RETURNING *`,now()).first();
    if(!r)return;
    let data={},state='waiting',message='';
    try{
      if(bindings()[r.owner]!==r.uid)throw Error('执行身份已变化。');
      data=await agentCall(r.owner,'/api/failure-evidence',{request:r.request,occurrence:r.occurrence});
      if(r.replay){
        const t=(await catalog(r.owner)).find(t=>String(t.job)===r.replay);
        data.followup=t?{job:t.job,state:t.state,result:t.result,diagnosis:t.diagnosis}:null;
      }
      state=data.replay||data.followup?'ready':'waiting';
      message=data.followup?'补证作业已归档':data.replay?'已有同条件补跑所需证据':'待补证：核对版本、原始种子或缺失的现场。';
    }catch(e){message=String(e.message).slice(0,400)}
    await stmt("UPDATE failure_reviews SET state=?,stamp=?,data=?,message=? WHERE owner=? AND uid=? AND request=? AND occurrence=? AND state='active'",
      state,now(),JSON.stringify(data),message,r.owner,r.uid,r.request,r.occurrence).run();
  }
  let working=false;
  async function tick(){
    if(working)return;
    working=true;
    try{
      await rounds.progress();
      const r=await stmt(`UPDATE schedules SET status='dispatching',lease=? WHERE id IN
        (SELECT id FROM schedules WHERE (status='waiting' AND due<=?) OR (status='dispatching' AND lease<?)
         ORDER BY due LIMIT 1) RETURNING *`,now()+300,now(),now()).first();
      if(r)await dispatch(r);
      await reviewTick();
    }finally{working=false}
  }
  async function caseProgress(actor,owner,request){
    if(!idPattern.test(request||'')||!Object.hasOwn(bindings(),owner))throw problem(404,'未找到该作业。');
    if(actor.username!==owner&&actor.role!=='admin')throw problem(403,'只能查看本人的回归详情。');
    if(!(await catalog(owner)).some(r=>r.request===request))throw problem(404,'未找到该作业。');
    const data=await agentCall(owner,'/api/regressions/'+request);
    // Expose only Case progress; raw logs and reports keep their existing guards.
    return {caseProgress:data.caseProgress||null};
  }
  return {tasks,board,scheduleProjection,stop,plans,save,change,events,review,tick,pauseForUnbind,caseProgress,retentionTick:retention.tick};
}
