import {caseModule} from './case-tree.mjs';
const DAY=86400000;
const date=t=>new Date(t).toISOString().slice(0,10);
function monday(t){
  const calendar=new Date(t+8*3600000);
  return Date.UTC(calendar.getUTCFullYear(),calendar.getUTCMonth(),calendar.getUTCDate()-(calendar.getUTCDay()+6)%7);
}
export async function weeklyJournal(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS project_weeklies (
    week TEXT NOT NULL, owner TEXT NOT NULL, body TEXT NOT NULL, revision INTEGER NOT NULL,
    updated INTEGER NOT NULL, PRIMARY KEY(week,owner))`).run();
  return {
    async list(actor){
      const rows=(await db.prepare('SELECT week,owner,body,revision,updated FROM project_weeklies ORDER BY week DESC,owner').all()).results;
      return {today:date(monday(Date.now())),rows:rows.map(r=>({...r,mine:r.owner===actor.username}))};
    },
    async save(actor,b){
      const t=Date.parse(b.week+'T00:00:00Z');
      if(!/^\d{4}-\d\d-\d\d$/.test(b.week)||!Number.isFinite(t)||date(t)!==b.week||new Date(t).getUTCDay()!==1||
          typeof b.body!=='string'||!b.body.trim()||b.body.length>6000||!Number.isSafeInteger(b.revision)||b.revision<0)
        throw Object.assign(Error('请选择周一并填写周报，正文最多 6000 字。'),{code:400});
      if(b.owner!==undefined&&b.owner!==actor.username)throw Object.assign(Error('只能修改自己的周报。'),{code:403});
      const args=[b.body.trim(),Math.floor(Date.now()/1000),b.week,actor.username];
      const query=b.revision===0
        ?db.prepare('INSERT INTO project_weeklies(body,updated,week,owner,revision) VALUES(?,?,?,?,1) ON CONFLICT DO NOTHING RETURNING revision').bind(...args)
        :db.prepare('UPDATE project_weeklies SET body=?,updated=?,revision=revision+1 WHERE week=? AND owner=? AND revision=? RETURNING revision').bind(...args,b.revision);
      const saved=await query.first();
      if(!saved)throw Object.assign(Error('该周报已有更新，请重新打开并核对内容。'),{code:409});
      return saved;
    }
  };
}

export function caseTotals(source){
  const modules=new Map();
  for(const [path,rows] of Object.entries(source.files)){
    const mod=caseModule(path);
    modules.set(mod,(modules.get(mod)||0)+rows.length);
  }
  const rows=[...modules].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
  return {revision:source.revision,total:rows.reduce((n,r)=>n+r.count,0),rows,checked:Date.now()};
}

export function bugCurves(snapshot,now=Date.now()){
  const beijingDay=t=>Math.floor((t+8*3600000)/DAY)*DAY;
  const current=beijingDay(now), groups=new Map(), bugs={};
  let first=current,excluded=0;
  for(const r of snapshot.records){
    if(!['bach_dv','rvcore_dv'].includes(r.env))continue;
    const label=String(r.module||'').trim()||'未标注模块',key=label.toLowerCase();
    const events=[];
    for(const [i,o] of (r.occurrences||[]).entries())events.push({type:i?'reopened':'found',raw:o.date,order:i*2});
    for(const [i,o] of (r.resolutions||[]).entries())events.push({type:'closed',raw:o.date,order:i*2+1});
    for(const e of events){
      const raw=String(e.raw||'').trim().replace(' ','T');
      e.at=Date.parse(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw)?raw+'Z':raw);
    }
    events.sort((a,b)=>a.at-b.at||a.order-b.order);
    if(!events.length||events[0].type!=='found'||events.some(e=>!Number.isFinite(e.at)||e.at<0||e.at>now)||
        (events[events.length-1].type==='closed')!==(r.status==='closed')){excluded++;continue}
    if(!groups.has(key))groups.set(key,{name:label,periods:new Map()});
    const g=groups.get(key);
    if(label===label.toUpperCase())g.name=label;
    // IDs are unique within a verification environment, not across environments.
    const id=r.env+'/'+r.id;
    bugs[id]={bugId:r.bugId,env:r.env,id:r.id,module:label,creator:r.creator||'',issue:r.issue||'',
      status:r.status,created:date(beijingDay(events[0].at)),createdAt:events[0].at,closedAt:null,repairMs:null};
    let wasOpen=false;
    for(const e of events){
      // Additional resolution notes on an already closed Bug do not close it twice.
      const open=e.type!=='closed';
      if(wasOpen===open)continue;
      wasOpen=open;
      bugs[id].closedAt=open?null:e.at;
      bugs[id].repairMs=open?null:e.at-events[0].at;
      const day=beijingDay(e.at);first=Math.min(first,day);
      if(!g.periods.has(day))g.periods.set(day,{found:[],closed:[],reopened:[]});
      g.periods.get(day)[e.type].push(id);
    }
  }
  for(const bug of Object.values(bugs))bug.module=groups.get(bug.module.toLowerCase()).name;
  const days=[];
  for(let t=first;t<=current;t+=DAY)days.push(t);
  const modules=[...groups.values()].map(g=>{
    let found=0,closed=0,reopened=0;
    return {name:g.name,points:days.map(t=>{
      const events=g.periods.get(t);
      const foundIds=events?.found||[],closedIds=events?.closed||[],reopenedIds=events?.reopened||[];
      found+=foundIds.length;
      closed+=closedIds.length;
      reopened+=reopenedIds.length;
      return {found,closed,reopened,open:found+reopened-closed,foundIds,closedIds,reopenedIds};
    })};
  }).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  return {days:days.map(date),modules,bugs,excluded,commit:snapshot.commit};
}
