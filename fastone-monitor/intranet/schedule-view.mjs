import {createHash} from 'node:crypto';

// Read-only relation projection. Execution status/result remain owned by execution_records.
export function scheduleView(db){
  const sql=(s,...a)=>db.prepare(s).bind(...a);
  async function annotate(actor,rows){
    const links=(await sql(`SELECT s.id,s.owner,s.spec,s.status,s.repeat,s.limit_count,s.due,
      r.uid,r.request,r.ordinal FROM schedules s JOIN schedule_rounds r ON r.plan=s.id
      WHERE s.owner=? OR ?='admin'`,actor.username,actor.role).all()).results;
    const legacy=(await sql(`SELECT s.*,e.due AS event_due,e.kind,e.detail FROM schedules s
      LEFT JOIN schedule_events e ON e.plan=s.id AND e.kind IN ('提交','周期全量')
      WHERE s.repeat NOT IN ('rounds','always') AND (s.owner=? OR ?='admin')`,actor.username,actor.role).all()).results;
    const index=new Map(),hash=s=>createHash('sha256').update(s).digest('hex').slice(0,32);
    function add(r,request,ordinal){const spec=JSON.parse(r.spec);index.set([r.owner,r.uid,request].join('/'),
      {id:r.id,title:spec.title||spec.name,batch:spec.name,ordinal,status:r.status,repeat:r.repeat,limit:r.limit_count,due:r.due});}
    for(const r of links)add(r,r.request,r.ordinal);
    for(const r of legacy){
      if(r.kind)add(r,hash(r.kind==='周期全量'?'full/'+r.id+'/'+r.detail:'plan/'+r.id+'/'+r.event_due),null);
      if(['dispatching','blocked'].includes(r.status))add(r,hash('plan/'+r.id+'/'+r.due),null);
    }
    const hasStorage=await sql("SELECT name FROM sqlite_master WHERE type='table' AND name='schedule_storage'").first();
    const storage=hasStorage?(await sql("SELECT * FROM schedule_storage WHERE owner=? OR ?='admin'",actor.username,actor.role).all()).results:[];
    const byRequest=new Map(storage.map(r=>[[r.owner,r.uid,r.request].join('/'),{status:r.status,message:r.message,paths:JSON.parse(r.paths),stamp:r.stamp}]));
    return rows.map(r=>{const key=[r.owner,r.executionUid??r.uid,r.request].join('/'),s=index.get(key);
      return {...r,schedule:s?{...s,storage:byRequest.get(key)||null}:null};});
  }
  return {annotate};
}

// Filter rows for the page first, then group, then paginate. No synthetic PASS/FAIL for a plan.
export function groupScheduleRows(rows){
  const groups=new Map(),out=[];
  for(const r of rows){
    if(!r.schedule){out.push(r);continue;}
    const key=r.owner+'/'+r.schedule.id;
    let g=groups.get(key);
    if(!g){g={type:'schedule',owner:r.owner,schedule:r.schedule,time:0,rounds:[],counts:{PASS:0,FAIL:0,active:0,other:0}};groups.set(key,g);out.push(g);}
    g.rounds.push(r);g.time=Math.max(g.time,r.time||0);
    g.counts[!r.finished?'active':['PASS','FAIL'].includes(r.result)?r.result:'other']++;
  }
  for(const g of groups.values())g.rounds.sort((a,b)=>(b.time||0)-(a.time||0)||(b.schedule.ordinal||0)-(a.schedule.ordinal||0));
  return out.sort((a,b)=>(b.time||0)-(a.time||0)||String(a.schedule?.id||a.request).localeCompare(String(b.schedule?.id||b.request)));
}
