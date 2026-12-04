function mountRunHistory(){
  const host=document.getElementById('catalog-panels');if(!host)return;
  const e=escapeHtml;let page=1,rows=[],busy=false,disposed=false,generation=0;
  host.innerHTML=`<section class="rh"><form class="rh-filters"><label>记录范围<select name="scope"><option value="mine">我的记录</option><option value="all">所有可见记录</option></select></label><label class="rh-search">关键词<input name="q" placeholder="Case、Batch、作业号或保留备注"></label><label>运行人<select name="owner"><option value="">全部</option></select></label><label>提交日期起<input type="date" name="from"></label><label>提交日期止<input type="date" name="to"></label><label>结果<select name="result"><option value="">全部</option><option>PASS</option><option>FAIL</option><option value="OTHER">取消 / 其他</option></select></label><label>类型<select name="kind"><option value="">全部</option><option value="single">单 Case</option><option value="batch">批量回归</option></select></label><label class="rh-check"><input type="checkbox" name="saved" value="1">仅长期保留</label><button class="btn">筛选</button><button type="reset" class="btn">重置</button></form><p class="rh-policy">每个定时计划一张卡片，展开查看各轮 · 按最近提交时间排列 · 定时回归每轮结果长期保留、仿真文件保留最新一轮；其他未保留记录在结束 90 天后清理历史入口。</p><p class="rh-status" role="status">正在读取运行历史…</p><div class="rh-grid"></div><div class="rh-pager"><button type="button" class="btn" data-prev>上一页</button><span></span><button type="button" class="btn" data-next>下一页</button></div></section>`;
  const root=host.querySelector('.rh'),form=root.querySelector('form'),status=root.querySelector('.rh-status'),grid=root.querySelector('.rh-grid'),pager=root.querySelector('.rh-pager');
  const fmt=t=>Number.isFinite(t)&&t>0?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(t*1000):'未记录';
  function name(r){const w=(r.command||'').split(/\s+/);return ['cgen','case-run'].includes(w[0])?w[2]||r.command:r.command||'未记录任务名称'}
  function label(r){return ['PASS','FAIL'].includes(r.result)?r.result:r.state==='CANCELLED'?'已取消':'结果未完整确认'}
  function minutes(r){return Number.isFinite(r.elapsedSeconds)&&r.elapsedSeconds>=0?(r.elapsedSeconds/60).toFixed(1)+' 分钟':'耗时待确认'}
  function evidence(r){const a=r.evidence||{};return `<p>${r.saved?'已长期保留':'自动清理时间：'+fmt(r.expiresAt)}</p><p>结束时间来自调度终态首次确认；旧记录缺少时间时从首次同步确认起计算。</p>${r.note?'<p>备注：'+e(r.note)+'</p>':''}${r.bug?'<p>关联 Bug：'+e(r.bug)+'</p>':''}${r.baseline?'<p>关联基线：'+e(r.baseline)+'</p>':''}${a.savedAt?'<p>证据保存于 '+fmt(a.savedAt)+' · '+a.fileCount+' 个文件</p>':''}${(a.warnings||[]).map(w=>'<p class="rh-warning">'+e(w)+'</p>').join('')}<details><summary>保存的证据清单</summary><ul>${(a.files||[]).map(f=>'<li><code>'+e(f.path)+'</code> · '+e(({copy:'完整副本','head-tail':'日志头尾摘要',hardlink:'波形保留链接'})[f.mode]||f.mode)+'</li>').join('')||'<li>尚未保留证据</li>'}</ul></details>`}
  function saveDialog(r){
    dialog('保留运行历史 · #'+r.job,`<form id="rh-save" class="ops-form"><label class="rh-check"><input name="keep" type="checkbox" ${r.saved?'checked':''}>长期保留</label><label>保留备注<textarea name="note" maxlength="1000">${e(r.note||'')}</textarea></label><label>关联 Bug 编号 / 链接（选填）<input name="bug" maxlength="200" value="${e(r.bug||'')}"></label><label>关联基线（选填）<input name="baseline" maxlength="200" value="${e(r.baseline||'')}"></label><p>填写关联信息后自动保护此记录，解除关联后才能取消保留。</p><label class="rh-check"><input name="waves" type="checkbox" ${r.waves?'checked':''}>同时保留波形（可能占用较大存储）</label><p>保存报告、配置和关键日志；大日志只保留头尾摘要，缺项将明确显示。原始文件不删除。</p><button class="btn">保存设置</button><p role="status" data-feedback></p><details><summary>当前保留情况</summary>${evidence(r)}</details></form>`);
    const f=document.getElementById('rh-save');if(!r.saved)f.elements.keep.checked=true;
    f.onsubmit=async ev=>{ev.preventDefault();const b=f.querySelector('button'),msg=f.querySelector('[data-feedback]');b.disabled=true;msg.textContent='正在核验并保留证据…';
      try{const data=await opsRequest('history-save',{owner:r.owner,uid:r.uid,request:r.request,revision:r.revision,saved:f.elements.keep.checked,waves:f.elements.waves.checked,note:f.elements.note.value,bug:f.elements.bug.value,baseline:f.elements.baseline.value});r={...r,revision:data.revision,saved:data.saved,evidence:data.evidence};msg.textContent=data.message;await refresh();}
      catch(err){msg.textContent=err.message}finally{b.disabled=false}
    };
  }
  async function openSchedule(g){
    dialog('定时回归 · '+g.schedule.title,'<p class="sv-hint">'+e(scheduleState(g.schedule.status))+' · 仅列出符合当前筛选的已结束轮次。保留设置按每轮分别保存。</p><div class="sv-history-rounds"></div><div class="sv-page"><button class="btn" data-round-prev>上一页</button><span></span><button class="btn" data-round-next>下一页</button></div><p data-round-status role="status"></p>');
    const modal=$('modal'),body=modal.querySelector('.sv-history-rounds'),nav=modal.querySelector('.sv-page'),feedback=modal.querySelector('[data-round-status]');
    const q=new URLSearchParams(new FormData(form));q.set('plan',g.schedule.id);q.set('owner',g.owner);
    let roundPage=1,loading=false;
    async function load(){
      if(loading||!body.isConnected||!modal.open)return;loading=true;feedback.textContent='读取中…';
      q.set('page',roundPage);
      try{
        const data=await opsRequest('history?'+q);if(!body.isConnected)return;
        feedback.textContent=data.total+' 轮 · 每轮状态、结果与原作业一致';
        body.innerHTML=data.rows.length?opsTable(['轮次 / 作业','提交时间','结果','Case 结果','报告与保留'],data.rows.map((r,i)=>{
          const c=r.caseProgress?.counts||{};
          return [e((r.schedule.ordinal?'第 '+r.schedule.ordinal+' 轮 · ':'')+'#'+r.job),e(fmt(r.time)),e(label(r)),e(['PASS','FAIL'].filter(k=>Number.isFinite(c[k])).map(k=>k+' '+c[k]).join(' · ')||'待确认'),'<span class="sv-hint">'+e(scheduleStorageLabel(r))+'</span><br>'+scheduleRoundLink(r,'作业详情')+' '+(r.report?link(nativeArchiveRoute(r.report,r.mine?'':r.owner),'查看报告'):'')+(r.manage?' <button class="btn" data-round-save="'+i+'">'+(r.saved?'保留设置':'保留')+'</button>':'')];
        })):'<p class="empty">当前筛选下没有已结束的轮次。</p>';
        body.onclick=ev=>{const b=ev.target.closest('[data-round-save]');if(b)saveDialog(data.rows[+b.dataset.roundSave])};
        nav.querySelector('span').textContent=roundPage+' / '+Math.max(1,Math.ceil(data.total/24));
        nav.querySelector('[data-round-prev]').disabled=roundPage<=1;nav.querySelector('[data-round-next]').disabled=roundPage*24>=data.total;
      }catch(err){if(body.isConnected)feedback.textContent=err.message}finally{loading=false}
    }
    nav.querySelector('[data-round-prev]').onclick=()=>{if(!loading){roundPage--;load()}};
    nav.querySelector('[data-round-next]').onclick=()=>{if(!loading){roundPage++;load()}};
    load();
  }
  async function refresh(){
    if(disposed||busy||!root.isConnected)return;busy=true;const ticket=++generation;
    const q=new URLSearchParams(new FormData(form));q.set('page',page);
    try{const data=await opsRequest('history?'+q);if(disposed||ticket!==generation)return;rows=data.rows;
      const owner=form.elements.owner.value;form.elements.owner.innerHTML='<option value="">全部</option>'+[...new Set([...data.owners,...(owner?[owner]:[])])].map(o=>'<option value="'+e(o)+'">'+e(o)+'</option>').join('');form.elements.owner.value=owner;
      status.textContent=data.total+' 张卡片 · '+data.matchedRuns+' 次运行'+(data.updating?' · 正在后台同步':'')+(data.offline?.length?' · 部分执行端离线，显示已同步记录':'');
      grid.innerHTML=rows.map((r,i)=>{if(r.type==='schedule')return scheduleHistoryCard(r,i);const batch=/^cgen\s+sim_batch\s/.test(r.command),p=r.caseProgress||{},s=p.counts||p;return `<article class="rh-card" data-result="${e(r.result||'OTHER')}"><div class="rh-top"><span class="rh-result">${e(label(r))}</span><span>${batch?'Batch':'Case'}</span></div><a class="rh-title" data-open="${i}" href="${r.mine?'#/run/'+r.request+'?from=history':'#'}" title="${e(r.command)}">${e(name(r))}</a><div class="rh-meta">${e(r.owner)} · #${e(r.job||'—')}</div>${batch?'<div class="rh-counts">'+(['PASS','FAIL'].filter(k=>Number.isFinite(s[k])).map(k=>k+' '+s[k]).concat(Number.isFinite(p.total)?['总计 '+p.total]:[]).join(' · ')||'逐例统计待确认')+'</div>':''}<div class="rh-time"><span>提交 ${fmt(r.time)}</span><span>开始 ${fmt(r.startedAt)} · ${minutes(r)}</span></div><footer><span>${r.saved?'已长期保留':'保留至 '+fmt(r.expiresAt).split(' ')[0]}</span>${r.manage?'<button class="btn rh-save" type="button" data-save="'+i+'">'+(r.saved?'保留设置':'保留')+'</button>':''}</footer></article>`}).join('')||'<p class="rh-empty">没有符合条件的已结束任务。</p>';
      pager.querySelector('span').textContent=page+' / '+Math.max(1,Math.ceil(data.total/24));pager.querySelector('[data-prev]').disabled=page<=1;pager.querySelector('[data-next]').disabled=page*24>=data.total;
    }catch(err){status.textContent=err.message+' 已显示的记录仍保留。'}finally{busy=false}
  }
  form.onsubmit=ev=>{ev.preventDefault();page=1;refresh()};form.onreset=()=>setTimeout(()=>{page=1;refresh()},0);
  pager.querySelector('[data-prev]').onclick=()=>{page--;refresh()};pager.querySelector('[data-next]').onclick=()=>{page++;refresh()};
  grid.onclick=ev=>{const group=ev.target.closest('[data-schedule]');if(group){ev.preventDefault();openSchedule(rows[+group.dataset.schedule]);return}const save=ev.target.closest('[data-save]');if(save){saveDialog(rows[+save.dataset.save]);return}const link=ev.target.closest('[data-open]');if(!link)return;const r=rows[+link.dataset.open];if(r.mine)return;ev.preventDefault();dialog('作业 #'+r.job,`<h3>${e(name(r))}</h3><p>${e(r.owner)} · ${e(label(r))} · ${minutes(r)}</p><p>提交 ${fmt(r.time)}</p>${runDiagnosisCell(r.diagnosis)}${r.manage?evidence(r):'<p>日志和完整报告沿用原有访问权限。</p>'}`)};
  const timer=setInterval(()=>{if(!document.hidden&&!document.querySelector('#rh-save')?.closest('dialog')?.open)refresh()},10000);
  stopFrame=()=>{disposed=true;clearInterval(timer)};refresh();
}
