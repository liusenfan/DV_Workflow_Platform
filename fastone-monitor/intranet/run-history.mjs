import {groupScheduleRows} from './schedule-view.mjs';
import {executionRecords} from './task-data.mjs';
import {canViewTask} from './data-identity.mjs';
const DAY=86400,PERIOD=90*DAY;
const valid=/^[a-f0-9]{32}$/;
const fail=(code,message)=>Object.assign(Error(message),{code});
export function historyMatch(r,q){
  const keyword=(q.get('q')||'').trim().toLowerCase(),date=new Date((r.time+28800)*1000).toISOString().slice(0,10);
  return (!keyword||[r.command,r.job,r.note,r.bug,r.baseline,r.schedule?.title].some(x=>String(x||'').toLowerCase().includes(keyword)))&&
    (!q.get('owner')||r.owner===q.get('owner'))&&(!q.get('from')||date>=q.get('from'))&&(!q.get('to')||date<=q.get('to'))&&
    (!q.get('result')||r.result===q.get('result')||q.get('result')==='OTHER'&&!['PASS','FAIL'].includes(r.result))&&
    (!q.get('kind')||(q.get('kind')==='batch')===/^cgen\s+sim_batch\s/.test(r.command))&&
    (q.get('saved')!=='1'||r.saved);
}
export async function runHistory(db,bindings,tasks,agentCall,clock=()=>Math.floor(Date.now()/1000),records=null,scheduleProjection=null){
  const sql=(s,...a)=>db.prepare(s).bind(...a);
  await sql(`CREATE TABLE IF NOT EXISTS run_history (
    owner TEXT,uid INTEGER,request TEXT,data TEXT NOT NULL,ended INTEGER NOT NULL,saved INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',bug TEXT NOT NULL DEFAULT '',baseline TEXT NOT NULL DEFAULT '',waves INTEGER NOT NULL DEFAULT 0,
    evidence TEXT NOT NULL DEFAULT '{}',revision INTEGER NOT NULL DEFAULT 0,cleared INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner,uid,request))`).run();
  records=records||await executionRecords(db,()=>clock()*1000);
  const hasArchive=!!await sql("SELECT name FROM sqlite_master WHERE type='table' AND name='regression_evidence'").first();
  const hasScheduled=!!await sql("SELECT name FROM sqlite_master WHERE type='table' AND name='schedule_storage'").first();
  const hasRounds=!!await sql("SELECT name FROM sqlite_master WHERE type='table' AND name='schedule_rounds'").first();
  const scheduledMatch='(EXISTS(SELECT 1 FROM schedule_storage a WHERE a.owner=run_history.owner AND a.uid=run_history.uid AND a.request=run_history.request)'+(hasRounds?' OR EXISTS(SELECT 1 FROM schedule_rounds r JOIN schedules s ON s.id=r.plan WHERE s.owner=run_history.owner AND r.uid=run_history.uid AND r.request=run_history.request)':'')+')';
  const evidenceMatch='EXISTS(SELECT 1 FROM regression_evidence a WHERE a.owner=run_history.owner AND a.uid=run_history.uid AND a.request=run_history.request)';
  const archiveColumn=hasArchive?',EXISTS(SELECT 1 FROM regression_evidence a WHERE a.owner=h.owner AND a.uid=h.uid AND a.request=h.request) AS has_archive':'';
  let pending,lastSync=0,lastOffline=[];
  async function cleanup(){
    if(hasArchive)await sql('UPDATE run_history SET cleared=0 WHERE cleared!=0 AND '+evidenceMatch).run();
    if(hasScheduled)await sql('UPDATE run_history SET cleared=0 WHERE cleared!=0 AND '+scheduledMatch).run();
    await sql("UPDATE run_history SET cleared=?,data='{}' WHERE cleared=0 AND saved=0 AND bug='' AND baseline='' AND ended>0 AND ended<=? AND EXISTS (SELECT 1 FROM execution_records e WHERE e.owner=run_history.owner AND e.uid=run_history.uid AND e.request=run_history.request AND e.finished=1)"+(hasArchive?' AND NOT '+evidenceMatch:'')+(hasScheduled?' AND NOT '+scheduledMatch:''),clock(),clock()-PERIOD).run();
  }
  async function sync(){
    if(pending)return pending;
    if(clock()-lastSync<60)return;
    pending=(async()=>{
      const data=await tasks({username:'',role:'admin'},true);lastOffline=data.offline||[];
      if(!records.shared){
        const accounts=bindings(),groups=new Map();
        for(const r of data.rows){const uid=r.executionUid??accounts[r.owner];if(!Number.isSafeInteger(uid)||uid!==accounts[r.owner]||!valid.test(r.request))continue;
          const key=r.owner+':'+uid;if(!groups.has(key))groups.set(key,{owner:r.owner,uid,rows:[]});groups.get(key).rows.push(r);}
        for(const g of groups.values())await records.ingest(g.rows,g.owner,g.uid);
      }
      await sql(`UPDATE run_history SET ended=0,cleared=0 WHERE EXISTS
        (SELECT 1 FROM execution_records e WHERE e.owner=run_history.owner AND e.uid=run_history.uid AND e.request=run_history.request AND e.finished=0)`).run();
      await sql(`INSERT INTO run_history(owner,uid,request,data,ended)
        SELECT owner,uid,request,'{}',ended FROM execution_records WHERE finished=1
        ON CONFLICT(owner,uid,request) DO UPDATE SET ended=CASE WHEN run_history.ended=0 THEN excluded.ended ELSE run_history.ended END,data='{}'`).run();
      await cleanup();lastSync=clock();
    })().finally(()=>pending=null);
    return pending;
  }

  function unpack(r,actor){const data=JSON.parse(r.task_data);return {...data,owner:r.owner,uid:r.uid,saved:!!r.saved,note:r.note,bug:r.bug,baseline:r.baseline,
    waves:!!r.waves,evidence:JSON.parse(r.evidence),revision:r.revision,endedAt:r.ended,coreRetained:!!r.has_archive,expiresAt:r.saved||r.bug||r.baseline||r.has_archive?null:r.ended+PERIOD,
    mine:r.owner===actor.username,manage:r.owner===actor.username||actor.role==='admin'};}
  async function list(actor,q){
    for(const k of ['from','to'])if(q.get(k)&&(!/^\d{4}-\d\d-\d\d$/.test(q.get(k))||!Number.isFinite(Date.parse(q.get(k)+'T00:00:00Z'))||new Date(q.get(k)+'T00:00:00Z').toISOString().slice(0,10)!==q.get(k)))throw fail(400,'日期格式无效。');
    if(q.get('from')&&q.get('to')&&q.get('from')>q.get('to'))throw fail(400,'起始日期不得晚于结束日期。');
    const count=await sql('SELECT COUNT(*) AS n FROM run_history').first();
    if(!count.n)await Promise.race([sync(),new Promise(resolve=>setTimeout(resolve,1500))]);else sync().catch(()=>{});
    await cleanup();
    let rows=(await sql('SELECT h.*,e.data AS task_data'+archiveColumn+' FROM run_history h JOIN execution_records e ON h.owner=e.owner AND h.uid=e.uid AND h.request=e.request WHERE h.cleared=0').all()).results.map(r=>unpack(r,actor))
      .filter(r=>r.finished&&canViewTask(actor,r)&&(q.get('scope')==='all'||r.mine)).map(r=>r.manage?r:{...r,note:'',bug:'',baseline:'',evidence:{}});
    if(scheduleProjection)rows=(await scheduleProjection.annotate(actor,rows)).map(r=>r.schedule?{...r,expiresAt:null,coreRetained:true}:r);
    const owners=[...new Set(rows.map(r=>r.owner))].sort();
    rows=rows.filter(r=>historyMatch(r,q)).sort((a,b)=>b.time-a.time||b.request.localeCompare(a.request));
    const matchedRuns=rows.length;
    if(q.get('plan'))rows=rows.filter(r=>r.schedule?.id===q.get('plan'));
    else rows=groupScheduleRows(rows).map(r=>r.type==='schedule'?{...r,roundCount:r.rounds.length,rounds:undefined}:r);
    const page=Math.max(1,parseInt(q.get('page'),10)||1),total=rows.length;
    return {rows:rows.slice((page-1)*24,page*24).map(r=>r.manage?r:{...r,evidence:{},note:'',bug:'',baseline:''}),total,matchedRuns,page,owners,offline:lastOffline,updating:!!pending,retentionDays:90};
  }
  async function save(actor,b){
    if(typeof b.owner!=='string'||!valid.test(b.request)||!Number.isSafeInteger(b.uid)||!Number.isSafeInteger(b.revision)||typeof b.saved!=='boolean'||typeof b.waves!=='boolean')throw fail(400,'保存参数无效。');
    if(actor.username!==b.owner&&actor.role!=='admin')throw fail(403,'只能保留自己的运行历史。');
    for(const [key,max] of [['note',1000],['bug',200],['baseline',200]])if(typeof b[key]!=='string'||b[key].length>max)throw fail(400,'备注或关联信息过长。');
    const old=await sql('SELECT * FROM run_history WHERE owner=? AND uid=? AND request=? AND cleared=0',b.owner,b.uid,b.request).first();
    if(!old)throw fail(404,'运行历史不存在或已清理。');
    if(old.revision!==b.revision)throw fail(409,'记录已更新，请刷新后重试。');
    const saved=b.saved||!!b.bug.trim()||!!b.baseline.trim();
    let evidence=JSON.parse(old.evidence);
    if(saved){
      if(bindings()[b.owner]!==b.uid)throw fail(409,'原执行账号未连接，无法核验并保留证据。');
      try{evidence=await agentCall(b.owner,'/api/retain-history',{request:b.request,waves:b.waves},b.uid)}
      catch(err){if(err.code===404||err.status===404)throw fail(409,'个人执行端尚未支持证据保留，请在环境配置中升级执行端。');throw err}
    }
    const changed=await sql(`UPDATE run_history SET saved=?,note=?,bug=?,baseline=?,waves=?,evidence=?,revision=revision+1
      WHERE owner=? AND uid=? AND request=? AND revision=? AND cleared=0 RETURNING revision`,Number(saved),b.note.trim(),b.bug.trim(),b.baseline.trim(),Number(b.waves),JSON.stringify(evidence),b.owner,b.uid,b.request,b.revision).first();
    if(!changed)throw fail(409,'记录已更新，请刷新后重试。');
    return {...changed,saved,evidence,message:saved?'已长期保留。'+(evidence.warnings?.length?'请查看证据清单中的缺失或截取说明。':''):'已取消长期保留，将按结束后 90 天的规则清理历史入口。'};
  }
  async function item(actor,q){
    const owner=q.get('owner')||actor.username,request=q.get('request');
    if(!valid.test(request))throw fail(400,'记录编号无效。');
    if(owner!==actor.username&&actor.role!=='admin')throw fail(403,'无权读取保留证据。');
    const r=await sql('SELECT h.*,e.data AS task_data'+archiveColumn+' FROM run_history h JOIN execution_records e ON h.owner=e.owner AND h.uid=e.uid AND h.request=e.request WHERE h.owner=? AND h.request=? AND h.cleared=0 ORDER BY h.ended DESC LIMIT 1',owner,request).first();
    if(!r)throw fail(404,'暂无保留信息，或历史入口已过期。');
    return unpack(r,actor);
  }
  return {list,save,sync,cleanup,item};
}
