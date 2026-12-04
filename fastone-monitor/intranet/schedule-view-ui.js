function scheduleState(s){return ({draft:'草稿',waiting:'等待下一轮',running:'执行中',dispatching:'提交中',blocked:'待处理',paused:'已暂停后续',finished:'计划已结束',cancelled:'已停止后续'})[s]||s||'待确认'}
function scheduleSummary(g){
  const c=g.counts||{},n=g.roundCount??g.rounds?.length??0;
  return [n+' 轮',c.active?'未结束 '+c.active:'', 'PASS '+(c.PASS||0),'FAIL '+(c.FAIL||0),c.other?'其他 '+c.other:''].filter(Boolean).join(' · ');
}
function scheduleStorageLabel(r){
  const s=r.schedule?.storage;
  return ({cleaned:'仿真文件已清理 · 结果保留',cleaning:'正在清理旧轮文件',archived:'结果已归档',waiting:'等待结果完整归档',protected:'手动保留文件',blocked:'归档 / 清理待重试'})[s?.status]||'等待归档';
}
function scheduleStorageHtml(rounds){
  const latest=rounds.filter(r=>r.finished).sort((a,b)=>(b.schedule?.ordinal||0)-(a.schedule?.ordinal||0)||(b.time||0)-(a.time||0))[0];
  const s=latest?.schedule?.storage,e=escapeHtml,held=rounds.filter(r=>r.finished&&r!==latest&&['blocked','protected','waiting'].includes(r.schedule?.storage?.status));
  return '<div class="sv-storage"><span>每轮结果留档 · 仿真文件保留最新一轮</span>'+(latest?'<div>最新完成 '+scheduleRoundLink(latest,'#'+latest.job)+' · '+e(scheduleStorageLabel(latest))+'</div>':'')+
    (s?.paths?.length?'<details><summary>最新仿真目录</summary>'+s.paths.map(p=>'<code>'+e(p)+'</code>').join('')+'</details>':'')+
    (s?.status==='blocked'?'<p>'+e(s.message)+'</p>':'')+
    (held.length?'<details><summary>'+held.length+' 轮文件暂时保留</summary>'+held.map(r=>'<p>#'+e(r.job)+' · '+e(r.schedule.storage.message||scheduleStorageLabel(r))+'</p>').join('')+'</details>':'')+'</div>';
}
function scheduleGroupHtml(g,content,open=false){
  const e=escapeHtml,s=g.schedule;
  return '<details class="sv-group" data-plan="'+e(s.id)+'" '+(open?'open':'')+'><summary><strong>'+e(s.title)+'</strong><span>'+e(g.owner)+' · '+e(scheduleState(s.status))+'</span><span>'+e(scheduleSummary(g))+'</span></summary><div class="sv-rounds">'+scheduleStorageHtml(g.rounds||[])+content+'</div></details>';
}
function scheduleHistoryCard(g,index){
  const e=escapeHtml;
  return '<article class="rh-card sv-history"><div class="rh-top"><span>定时回归</span><span>'+e(scheduleState(g.schedule.status))+'</span></div><a class="rh-title" data-schedule="'+index+'" href="#">'+e(g.schedule.title)+'</a><div class="rh-meta">'+e(g.owner)+' · '+e(g.schedule.batch||'')+'</div><div class="rh-counts">'+e(scheduleSummary(g))+'</div><div class="rh-time">最近提交 '+e(opsTime(g.time))+'</div><footer>每轮结果留档 · 文件保留最新一轮</footer></article>';
}
function scheduleRoundLink(r,label='查看作业'){
  return link('run/'+r.request+'?owner='+encodeURIComponent(r.owner),label);
}
function scheduleOverviewHtml(data){
  const groups=groupScheduleRows(data.rows).filter(r=>r.type==='schedule'),byId=new Map(groups.map(g=>[g.owner+'/'+g.schedule.id,g]));
  const plans=data.plans.filter(p=>!['finished','cancelled'].includes(p.status)||byId.get(p.owner+'/'+p.id)?.counts.active);
  return plans.length?'<div class="sv-overview">'+plans.map(p=>{
    const e=escapeHtml,g=byId.get(p.owner+'/'+p.id),active=g?.rounds.filter(r=>!r.finished)||[],latest=g?.rounds[0];
    const jobs=active.length?active:latest?[latest]:[];
    return '<article class="sv-plan"><header><strong>'+e(p.spec.title||p.spec.name)+'</strong><span>'+e(scheduleState(p.status))+'</span></header><p>'+e(p.owner)+' · '+e(p.spec.name)+' · '+(p.repeat==='always'?'Always online':p.repeat==='rounds'?p.limit_count+' 轮':'定时执行')+'</p><p>'+e(g?scheduleSummary(g):'尚未产生作业')+'</p>'+jobs.map(r=>'<div class="sv-current">'+scheduleRoundLink(r,'#'+(r.job||'待分配'))+' · '+e(r.finished?(r.result||r.state):r.state==='PENDING'?'排队中':myTaskStage(r.progress,r.state))+(r.finished?'':' · '+e(myTaskElapsed(r.elapsedSeconds)))+'</div>').join('')+(['waiting','draft'].includes(p.status)?'<p>计划时间 '+e(opsTime(p.due))+'</p>':'')+(p.message?'<p>'+e(p.message)+'</p>':'')+scheduleStorageHtml(g?.rounds||[])+link('plan','查看计划','sv-plan-link')+'</article>';
  }).join('')+'</div>':'<p class="empty">当前范围没有待执行或正在执行的定时回归。</p>';
}
