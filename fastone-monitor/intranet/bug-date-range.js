let pbWeekSelection=null;
function pbRangeRows(start,end){
  return pbData.rows.flatMap(r=>{
    const member=pbData.weekly.members?.[r.env+'/'+r.id];
    return member?.created&&member.created>=start&&member.created<=end?[{r,member}]:[];
  });
}
function pbWeekDetails(w){
  const detail=q('pb-week-detail'),selected=pbWeekSelection;
  detail.hidden=!selected;
  if(!selected)return;
  const {kind,value,label}=selected;
  const entries=(kind==='added'||kind==='module'?w.added:w.total).filter(({r})=>
    kind==='module'?(String(r.module||'').trim()||'未标注模块').toLowerCase()===value:
    kind==='env'?r.env===value:true);
  entries.sort((a,b)=>b.member.created.localeCompare(a.member.created)||a.r.env.localeCompare(b.r.env)||b.r.id.localeCompare(a.r.id));
  q('pb-week-detail-title').textContent=label+' · '+entries.length+' 条';
  const body=q('pb-week-rows');body.replaceChildren();
  for(const {r,member} of entries){
    const tr=body.insertRow(),btn=reportElement('button',r.env+' / '+r.id);
    btn.type='button';
    btn.onclick=()=>{if(pbBusy)return;q('pb-env').value=r.env;pbRows();pbOpen(r.env,r.id)};
    tr.insertCell().append(btn);
    for(const v of [member.created,r.module||'未标注模块',r.status,r.creator||'—',r.issue])tr.insertCell().textContent=v;
  }
  q('pb-week-empty').hidden=entries.length>0;
  body.closest('.scroll').hidden=!entries.length;
}
function pbWeek(){
  const start=q('pb-date-start'),end=q('pb-date-end'),error=q('pb-date-error');
  const message=pbData?.weekly?.error||(!start.value||!end.value?'请选择起始日期和结束日期。':
    !start.validity.valid||!end.validity.valid?'请输入有效日期。':
    start.value>end.value?'起始日期不能晚于结束日期。':'');
  error.textContent=message;error.hidden=!message;
  q('pb-weekly').querySelector('ol').hidden=!!message;
  q('pb-week-note').hidden=!!message;
  if(message){q('pb-week-detail').hidden=true;return}
  const w={added:pbRangeRows(start.value,end.value),total:pbRangeRows('',end.value)};
  const modules=new Map();
  for(const {r} of w.added){
    const name=String(r.module||'').trim()||'未标注模块',key=name.toLowerCase();
    const entry=modules.get(key)||{name,count:0};
    entry.count++;modules.set(key,entry);
  }
  if(pbWeekSelection?.kind==='module'&&!modules.has(pbWeekSelection.value))pbWeekSelection=null;
  const stat=(text,kind,label,value='')=>{
    const b=reportElement('button',text);b.type='button';b.className='pb-stat';
    b.setAttribute('aria-controls','pb-week-detail');b.setAttribute('aria-label','查看'+label+'明细');
    b.setAttribute('aria-expanded',String(pbWeekSelection?.kind===kind&&pbWeekSelection.value===value));
    b.onclick=()=>{pbWeekSelection={kind,value,label};pbWeek()};
    return b;
  };
  q('pb-week-count').replaceChildren(stat(w.added.length+'（新增）','added','所选日期新增'),' / ',
    stat(w.total.length+'（total）','total','截至结束日期累计'));
  const mods=q('pb-week-modules');mods.replaceChildren();
  const sorted=[...modules].sort((a,b)=>b[1].count-a[1].count||a[1].name.localeCompare(b[1].name,'zh-CN'));
  if(!sorted.length)mods.textContent='所选日期暂无新增';
  sorted.forEach(([key,m],i)=>{
    const span=reportElement('span','');if(i)span.append('＋ ');
    span.append(stat(m.name+' '+m.count,'module',m.name+' 新增',key));mods.append(span);
  });
  const envStat=env=>stat(env+' '+w.total.filter(x=>x.r.env===env).length,'env',env+' 累计',env);
  q('pb-week-note').replaceChildren('截至 '+end.value+' · ',envStat('bach_dv'),' ＋ ',envStat('rvcore_dv'),'（含已关闭） · 北京时间，含首尾两天'+
    (pbData.weekly.undated?' · '+pbData.weekly.undated+' 条创建日期待核对，未计入日期统计':''));
  pbWeekDetails(w);
}
q('pb-week-close').onclick=()=>{
  const trigger=q('pb-weekly').querySelector('.pb-stat[aria-expanded=true]');
  if(trigger){trigger.setAttribute('aria-expanded','false');trigger.focus()}
  pbWeekSelection=null;q('pb-week-detail').hidden=true;
};
function pbWeeks(data){
  q('pb-weekly').hidden=!data;
  if(!data)return;
  const defaults=data.weeks?.[0];
  if(!q('pb-date-start').value&&defaults)q('pb-date-start').value=defaults.start;
  if(!q('pb-date-end').value&&defaults)q('pb-date-end').value=defaults.end;
  pbWeek();
}
q('pb-date-start').onchange=pbWeek;
q('pb-date-end').onchange=pbWeek;
