function mountReportCenter(){
  const root=$('catalog-panels');if(!root)return;
  const tabs=[['weekly','项目周报'],['batch','回归报告'],['cases','Case 总数'],['bugs','Bug 报告'],['coverage','覆盖率报告']];
  const esc=v=>escapeHtml(String(v??''));
  const btn=(label,action)=>'<button type="button" class="btn" data-action="'+action+'">'+label+'</button>';
  root.innerHTML='<div class="rh"><nav class="rh-nav" aria-label="报告板块">'+tabs.map(([id,title])=>'<button type="button" data-tab="'+id+'">'+title+'</button>').join('')+
    '</nav><section class="rh-panel"><div class="rh-heading"><h2></h2><div class="rh-tools"></div></div><div class="rh-content"></div><p class="rh-status" role="status"></p></section></div>';
  const find=s=>root.querySelector(s),body=find('.rh-content'),tools=find('.rh-tools'),status=find('.rh-status');
  let active='',generation=0,timer,admin=document.body.dataset.role==='admin',scope='mine',busy=false;
  const picked=new Set(),folds=new Set();let weekly,selectedModule='',bugFilters={};
  const key=r=>JSON.stringify([r.week,r.owner]);
  const plus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
  const range=w=>w+' — '+plus(w,6);
  const empty=(s)=>'<p class="rh-empty">'+esc(s)+'</p>';
  function exportRows(rows){
    if(!rows.length)return;
    const parts=rows.map(r=>'<article><h2>'+esc(range(r.week))+'</h2><h3>'+esc(r.owner)+'</h3><p>'+esc(r.body)+'</p></article>');
    const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>项目周报</title><style>body{max-width:780px;margin:48px auto;padding:0 20px;font:16px/1.65 system-ui;color:#17263b}article{border-top:1px solid #bbc6d2;margin-top:28px}p{white-space:pre-wrap;overflow-wrap:anywhere}h3{color:#326580}</style><h1>项目周报</h1>'+parts.join('')+'</html>';
    const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),a=document.createElement('a');
    a.href=url;a.download='项目周报_'+rows[rows.length-1].week+'_'+rows[0].week+'.html';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  function exportDialog(){
    dialog('导出项目周报','<form id="rh-export" class="rh-form"><label>导出范围<select name="mode"><option value="range">按日期范围</option><option value="selection">已勾选的报告</option></select></label><fieldset><legend>纳入与所选日期相交的报告周</legend><div class="rh-dates"><label>开始日期<input name="start" type="date" required></label><label>结束日期<input name="end" type="date" required></label></div></fieldset><p role="status"></p><button class="btn">导出 HTML</button></form>');
    const f=$('rh-export'),v=f.elements;
    v.start.value=weekly.rows.at(-1)?.week||weekly.today;v.end.value=plus(weekly.rows[0]?.week||weekly.today,6);
    v.mode.value=picked.size?'selection':'range';
    const matches=()=>weekly.rows.filter(r=>v.mode.value==='selection'?picked.has(key(r)):v.start.value<=v.end.value&&r.week<=v.end.value&&plus(r.week,6)>=v.start.value);
    function count(){const sel=v.mode.value==='selection',fs=f.querySelector('fieldset');fs.hidden=fs.disabled=sel;const n=matches().length;f.querySelector('p').textContent=n+' 份周报';f.querySelector('button').disabled=!n}
    f.oninput=count;count();f.onsubmit=e=>{e.preventDefault();exportRows(matches());$('modal').close()};
  }
  function edit(r){
    const own=new Map(weekly.rows.filter(x=>x.mine).map(x=>[x.week,x]));
    dialog(r?'编辑我的周报':'写我的周报','<form id="rh-edit" class="rh-form"><label>报告周（周一）<input name="week" type="date" required step="7" min="1970-01-05"></label><label>本周工作<textarea name="body" rows="9" maxlength="6000" required></textarea></label><p role="status"></p><button class="btn">保存周报</button></form>');
    const f=$('rh-edit'),v=f.elements;v.week.value=r?.week||weekly.today;v.week.disabled=!!r;
    v.body.value=(r||own.get(v.week.value))?.body||'';
    let shown=v.week.value;
    v.week.onchange=()=>{if(own.has(v.week.value)&&v.body.value&&v.body.value!==(own.get(shown)?.body||'')&&!confirm('切换后将载入该周已保存的正文。继续？')){v.week.value=shown;return}
      if(own.has(v.week.value)||v.body.value===(own.get(shown)?.body||''))v.body.value=own.get(v.week.value)?.body||'';shown=v.week.value};
    f.onsubmit=async e=>{e.preventDefault();const save=f.querySelector('button');save.disabled=true;
      try{await opsRequest('weeklies',{week:v.week.value,body:v.body.value,revision:own.get(v.week.value)?.revision||0});folds.delete(v.week.value);folds.add('open/'+v.week.value);$('modal').close();await load('weekly')}
      catch(err){f.querySelector('p').textContent=err.message}finally{save.disabled=false}};
  }
  function weeklyView(){
    const groups=new Map();weekly.rows.forEach((r,i)=>{if(!groups.has(r.week))groups.set(r.week,[]);groups.get(r.week).push([r,i])});
    tools.innerHTML=btn('导出','export')+btn('写我的周报','write');
    body.innerHTML=groups.size?[...groups].map(([w,rows],i)=>'<details class="rh-week" '+(!folds.has(w)&&(i===0||folds.has('open/'+w))?'open':'')+' data-week="'+w+'"><summary><strong>'+esc(range(w))+'</strong><span>'+rows.length+' 份周报</span></summary>'+rows.map(([r,j])=>'<article class="rh-entry"><div class="rh-author"><label><input type="checkbox" data-pick="'+j+'" aria-label="勾选 '+esc(r.owner)+' 的周报" '+(picked.has(key(r))?'checked':'')+'> '+esc(r.owner)+'</label><span>'+esc(opsTime(r.updated))+(r.mine?' <button class="rh-link" data-edit="'+j+'">编辑</button>':'')+'</span></div><p>'+esc(r.body)+'</p></article>').join('')+'</details>').join(''):empty('还没有项目周报。');
    body.querySelectorAll('details').forEach(d=>d.ontoggle=()=>{const w=d.dataset.week;if(d.open){folds.delete(w);folds.add('open/'+w)}else{folds.add(w);folds.delete('open/'+w)}});
    body.onchange=e=>{if(e.target.dataset.pick!==undefined){const k=key(weekly.rows[Number(e.target.dataset.pick)]);if(e.target.checked)picked.add(k);else picked.delete(k)}};
    body.onclick=e=>{const el=e.target.closest('[data-edit]');if(el)edit(weekly.rows[Number(el.dataset.edit)])};
    tools.onclick=e=>{if(e.target.dataset.action==='export')exportDialog();if(e.target.dataset.action==='write')edit()};
  }
  function batchView(data){
    if(!tools.firstChild){
      tools.innerHTML=(admin?'<label>显示 <select><option value="mine">我的回归</option><option value="all">所有人的回归</option></select></label>':'')+link('report-import','导入 HTML 报告','btn');
      if(admin){const select=tools.querySelector('select');select.value=scope;select.onchange=e=>{scope=e.target.value;load('batch')}}
    }
    const expanded=new Set(Array.from(body.querySelectorAll('.sv-group[open]'),d=>d.dataset.plan));
    const table=rows=>opsTable(['命名批次','提交人','Slurm 作业','状态','仿真判定','提交时间','报告'],rows.map((r,i)=>[
      '<strong>'+esc(r.command.split(/\s+/)[2])+'</strong>'+(r.schedule?.ordinal?'<br><small>第 '+r.schedule.ordinal+' 轮</small>':''),esc(r.owner),esc(r.job||'—'),esc(r.state),
      '<span class="rh-result" data-verdict="'+(r.result==='PASS'?'pass':r.result==='FAIL'?'fail':'')+'">'+esc(r.result||'—')+'</span>',esc(opsTime(r.time)),r.report?link(nativeArchiveRoute(r.report,r.mine?'':r.owner),'查看报告'):scheduleRoundLink(r,'任务详情')]));
    const grouped=groupScheduleRows(data.rows),plain=grouped.filter(r=>r.type!=='schedule');
    body.innerHTML=data.rows.length?(plain.length?table(plain):'')+grouped.filter(r=>r.type==='schedule').map(g=>scheduleGroupHtml(g,table(g.rounds),expanded.has(g.schedule.id))).join(''):empty('当前范围暂无 sim_batch 回归。');
    if(data.offline.length)status.textContent='执行端暂不可用，显示已同步快照：'+data.offline.join('、');
    else if(data.updating)status.textContent='任务与报告索引正在后台更新。';
  }
  function caseView(data){
    const max=Math.max(1,...data.rows.map(r=>r.count));
    body.innerHTML='<div class="rh-summary"><div><span>Case 总数</span><strong>'+data.total+'</strong></div><p>st/pre_sim/test · 按一级目录统计<br>DV 远端 HEAD <code>'+esc(data.revision.slice(0,12))+'</code></p></div><div class="rh-case-grid">'+data.rows.map(r=>'<div class="rh-case"><div><strong>'+esc(r.name)+'</strong><b>'+r.count+'</b></div><progress max="'+max+'" value="'+r.count+'"></progress></div>').join('')+'</div>';
    if(data.stale)status.textContent='远端暂不可用。显示 '+opsTime(data.checked/1000)+' 已核对的版本。';
  }
  function bugView(data){
    if (!document.getElementById('bug-curve-css')) {
      const style=document.createElement('style');
      style.id='bug-curve-css';style.textContent=bugCurveStyles;document.head.append(style);
    }
    const opts='<option value="">全部模块</option>'+data.modules.map(m=>'<option>'+esc(m.name)+'</option>').join('');
    tools.innerHTML='<label>模块 <select>'+opts+'</select></label>'+btn('导出 HTML','export-bugs');
    const select=tools.querySelector('select'),base=new URL('/',location.href).href;
    if(data.modules.some(m=>m.name===selectedModule))select.value=selectedModule;
    function paint(){
      selectedModule=select.value;
        const filtered=filterBugCurve(data,selectedModule,{...bugFilters,eventDay:''});
        const creators=[...new Set(Object.values(data.bugs).map(b=>b.creator).filter(Boolean))].sort();
        renderBugCurve(body,filtered,selectedModule,base,{filters:bugFilters,creators,
          onFilter:values=>{bugFilters=values;paint()},
          onSelection:day=>{bugFilters={...bugFilters,eventDay:day}}});
      if(data.excluded)status.textContent=data.excluded+' 条 Bug 的状态与事件时间线无法对齐，未计入曲线。';
    }
    select.onchange=paint;
    tools.querySelector('button').onclick=()=>{
        dialog('导出 Bug 报告','<form id="rh-bug-export" class="rh-form"><label>导出范围<select name="module">'+opts+'</select></label><p>沿用已应用的状态、创建人和提交日期筛选。</p><p role="status"></p><button class="btn">下载 HTML</button></form>');
      const form=$('rh-bug-export');
      form.elements.module.value=selectedModule;
      form.onsubmit=e=>{
        e.preventDefault();
          try{exportBugCurve(data,form.elements.module.value,base,bugFilters);$('modal').close()}
          catch(err){form.querySelector('[role="status"]').textContent=err.message}
      };
    };
    paint();
  }
  async function load(id,quiet=false){
    const ticket=++generation,changed=active!==id;active=id;busy=true;
    if(changed||!quiet){tools.innerHTML='';body.onclick=body.onchange=tools.onclick=null;body.innerHTML='';status.textContent=id==='coverage'?'':'正在读取…'}
    root.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-current',b.dataset.tab===id?'page':'false'));
    find('h2').textContent=tabs.find(t=>t[0]===id)[1];
    try{
      if(id==='coverage')return;
      const path={weekly:'weeklies',batch:'reports?scope='+scope,cases:'case-totals',bugs:'bug-curves'}[id],data=await opsRequest(path);
      if(ticket!==generation||!root.isConnected)return;
      status.textContent='';
      if(id==='weekly'){weekly=data;weeklyView()}else if(id==='batch')batchView(data);else if(id==='cases')caseView(data);else bugView(data);
    }catch(e){if(ticket===generation)status.textContent=e.message}finally{if(ticket===generation)busy=false}
  }
  root.querySelector('.rh-nav').onclick=e=>{
    const b=e.target.closest('[data-tab]');
    if(!b||b.dataset.tab===active)return;
    if(location.hash.split('?')[0]==='#/reports'){
      history.replaceState(history.state,'',b.dataset.tab==='bugs'?'#/reports?tab=bugs':'#/reports');
    }
    load(b.dataset.tab);
  };
  timer=setInterval(()=>{if(active==='batch'&&!busy)load(active,true)},10000);
  stopFrame=()=>{++generation;clearInterval(timer)};
  load(new URLSearchParams(location.hash.split('?')[1]).get('tab')==='bugs'?'bugs':'weekly');
}
