const caseProgressLabels={PASS:'PASS',FAIL:'FAIL',RUNNING:'执行中',WAITING:'等待下一阶段',PENDING:'待执行',UNRESOLVED:'未完成 / 待核对'};
const caseDurationScope='RTL 逐例实际耗时，含编译和自动重试；不含排队、GEN 和 REF。来自 CGen batch.log 的 Tsim。';
function caseDuration(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return '—';
  return (seconds>0&&seconds<6?'< 0.1':(seconds/60).toFixed(1))+' 分钟';
}
function caseProgressBar(p){
  const total=p.exact?p.total:p.observed;
  return '<div class="cp-bar" role="img" aria-label="'+escapeHtml(Object.entries(p.counts||{}).map(([k,v])=>(caseProgressLabels[k]||k)+' '+v).join('，'))+'">'+
    Object.entries(p.counts||{}).filter(([,n])=>n>0).map(([s,n])=>'<span class="cp-segment" data-state="'+s+'" style="flex:'+Number(n)+'" title="'+escapeHtml(caseProgressLabels[s]+' '+n)+'"></span>').join('')+
    (total?'':'<span class="cp-segment cp-unavailable"></span>')+'</div>';
}
function caseProgressMini(p){
  if(!p)return '';
  const c=p.counts||{},done=Number(p.done)||0;
  return '<div class="cp-mini"><div class="cp-mini-head"><strong>'+done+' / '+(p.exact?p.total:'—')+' 完成</strong><span>'+(p.exact?'剩余 '+p.remaining:'总数待确认')+'</span></div>'+caseProgressBar(p)+
    '<div class="cp-mini-legend"><span data-state="PASS">PASS '+(c.PASS||0)+'</span><span data-state="FAIL">FAIL '+(c.FAIL||0)+'</span><span>执行中 '+(c.RUNNING||0)+'</span></div></div>';
}
function jobProgress(r){
  return r.caseProgress?caseProgressMini(r.caseProgress):legacyJobProgress(r);
}

function caseSeedSummary(r){
  const value=key=>r[key]!==undefined&&r[key]!==null&&/^\d+$/.test(String(r[key]))?String(r[key]):r.status==='PENDING'?'待产生':'未记录';
  return 'gseed: '+(r.kind==='native'?'不适用':value('gseed'))+'\nsseed: '+value('sseed');
}

function createCaseProgress(host,onCase){
  host.className='nr-panel cp-panel';host.hidden=true;
  host.innerHTML='<header class="cp-header"><div><h2>回归 Case 进度</h2><p class="cp-subtitle">按执行实例统计 · GEN → REF → RTL · 重复运行分别计数</p></div><span class="cp-stamp"></span></header>'+
    '<div class="cp-overview"></div><div class="cp-filters" role="group" aria-label="筛选 Case 状态"></div>'+
    '<div class="cp-tools"><label>查找 Case <input type="search" placeholder="输入名称或源码路径" aria-label="查找 Case"></label><span class="cp-matched"></span></div>'+
    '<p class="cp-warning" role="status"></p><div class="cp-scroll"><table class="cp-table"><thead><tr><th>Case 名称</th><th>Seed</th><th>GEN</th><th>REF</th><th>RTL</th><th title="'+caseDurationScope+'">本次耗时</th><th>当前结果</th></tr></thead><tbody></tbody></table></div>'+
    '<footer class="cp-footer"><button class="btn" data-page="-1">上一页</button><span></span><button class="btn" data-page="1">下一页</button></footer>';
  const $=s=>host.querySelector(s),input=$('input');
  let data,filter='all',page=0,key='';const size=50;
  const isIncomplete=r=>!['PASS','FAIL'].includes(r.status);
  function badge(value){
    const state=value==='PASS'?'PASS':String(value).startsWith('FAIL')?'FAIL':value==='RUNNING'?'RUNNING':'';
    const label=({RUNNING:'执行中',WAIT_RESULT:'待结果',UNRUN:'未执行',UNKNOWN:'待确认'})[value]||value||'—';
    return '<span class="cp-badge" data-state="'+state+'">'+escapeHtml(label)+'</span>';
  }
  function draw(){
    if(!data)return;
    const p=data,c=p.counts||{},total=p.exact?p.total:p.observed;
    $('.cp-overview').innerHTML='<div class="cp-completion"><strong>'+p.done+'<small> / '+(p.exact?p.total:'—')+'</small></strong><div>Case 已完成'+
      (p.exact&&p.total?' · '+Math.floor(p.done/p.total*100)+'%':' · 范围待确认')+'</div><span>'+(p.exact?'还有 '+p.remaining+' 个未完成':'已取得 '+p.observed+' 个实例的证据')+'</span></div><div class="cp-distribution">'+caseProgressBar(p)+
      '<p>PASS / FAIL 才计入完成；阶段通过不等于整条 Case 通过。</p></div>';
    const groups=[['all','全部',total],['incomplete','未完成',p.exact?p.remaining:total-p.done],...Object.entries(caseProgressLabels).map(([s,n])=>[s,n,c[s]||0])];
    $('.cp-filters').innerHTML=groups.map(([s,label,n])=>'<button type="button" data-filter="'+s+'" data-state="'+s+'" aria-pressed="'+(filter===s)+'">'+label+' <b>'+n+'</b></button>').join('');
    const query=input.value.trim().toLowerCase();
    const rows=(p.rows||[]).filter(r=>(filter==='all'||filter==='incomplete'&&isIncomplete(r)||r.status===filter)&&
      (!query||[r.name,r.caseName,r.path].some(v=>String(v||'').toLowerCase().includes(query))));
    page=Math.min(page,Math.max(0,Math.ceil(rows.length/size)-1));
    const selected=rows.slice(page*size,(page+1)*size);
    $('tbody').innerHTML=selected.map(r=>'<tr><td>'+(onCase?'<button type="button" class="cp-case-name nr-case-link" data-instance="'+escapeHtml(r.id)+'">'+escapeHtml(r.name)+'</button>':'<strong class="cp-case-name">'+escapeHtml(r.name)+'</strong>')+'<small>'+escapeHtml([r.env,
      '第 '+(r.iteration||1)+' 次 RTL',r.path].filter(Boolean).join(' · '))+'</small>'+
      (r.reason?'<details class="cp-reason"><summary>'+(r.status==='FAIL'?'失败原因':'查看说明')+'</summary><p>'+escapeHtml(r.reason)+'</p></details>':'')+'</td><td class="cp-seeds"><code>'+escapeHtml(caseSeedSummary(r))+'</code></td>'+r.stages.map(s=>'<td>'+badge(s)+'</td>').join('')+
      '<td class="cp-duration" title="'+caseDurationScope+'">'+caseDuration(['PASS','FAIL'].includes(r.status)?r.durationSeconds:null)+'</td>'+
      '<td><span class="cp-status" data-state="'+r.status+'">'+escapeHtml(caseProgressLabels[r.status]||r.status)+'</span>'+
      (r.status==='RUNNING'?'<small>'+escapeHtml((r.phase==='RTL'?'RTL 编译 / 仿真':r.phase)+'阶段')+'</small>':'')+'</td></tr>').join('')||'<tr><td colspan="7" class="cp-empty">'+(p.rows?.length?'没有符合筛选条件的 Case。':'等待本轮 CGen 展开清单或执行证据。')+'</td></tr>';
    $('.cp-matched').textContent=rows.length+' 条匹配';
    $('.cp-warning').textContent=(p.warnings||[]).join('；');$('.cp-warning').hidden=!p.warnings?.length;
    $('.cp-footer span').textContent=rows.length?(page*size+1)+'–'+Math.min((page+1)*size,rows.length)+' / '+rows.length:'0 条';
    $('[data-page="-1"]').disabled=page===0;$('[data-page="1"]').disabled=(page+1)*size>=rows.length;
  }
  host.addEventListener('click',e=>{
    const instance=e.target.closest('[data-instance]');if(instance&&onCase)onCase(instance.dataset.instance);
    const f=e.target.closest('[data-filter]'),pg=e.target.closest('[data-page]');
    if(f){filter=f.dataset.filter;page=0;draw();host.querySelector('[data-filter="'+filter+'"]').focus()}
    if(pg){page+=Number(pg.dataset.page);draw()}
  });
  input.addEventListener('input',()=>{page=0;draw()});
  return p=>{
    host.hidden=!p;if(!p)return;
    $('.cp-stamp').textContent=(p.finished?'结果自动补齐':'每 10 秒刷新')+' · '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format((p.updated||Date.now()/1000)*1000);
    const next=JSON.stringify({...p,updated:0});data=p;
    if(next!==key){key=next;draw()}
  };
}
