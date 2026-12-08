// Print is a view of one canonical job snapshot, never another result database.
function regressionPrintStatus(row){
  const s=row.status;
  return s==='PASS'||s==='FAIL'?s:['UNRUN','NOT_RUN','PENDING','CANCELLED','SKIPPED'].includes(s)?'UNRUN':'UNKNOWN';
}
function regressionPrintModel(data,mode='ALL',module='ALL'){
  const key=r=>r.env+' / '+r.module;
  const rows=(data.rows||[]).filter(r=>(mode==='ALL'||regressionPrintStatus(r)===mode)&&(module==='ALL'||key(r)===module));
  const counts={PASS:0,FAIL:0,UNRUN:0,UNKNOWN:0},groups=new Map();
  for(const row of rows){
    const k=key(row);if(!groups.has(k))groups.set(k,{name:k,rows:[],counts:{PASS:0,FAIL:0,UNRUN:0,UNKNOWN:0}});
    const g=groups.get(k),s=regressionPrintStatus(row);counts[s]++;g.counts[s]++;g.rows.push(row);
  }
  return {rows,counts,groups:[...groups.values()].sort((a,b)=>b.counts.FAIL-a.counts.FAIL||a.name.localeCompare(b.name)),mode,module};
}
// Ordinal anchors keep repeated names, seeds and legacy instance IDs distinct.
function regressionPrintAnchor(groupIndex,rowIndex){return 'rp-case-'+(groupIndex+1)+'-'+(rowIndex+1)}
function regressionPrintIndexHtml(model){
  const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const label=s=>({UNRUN:'未执行',UNKNOWN:'待核对'}[s]||s);
  let ordinal=0;
  const groups=model.groups.map((group,groupIndex)=>{
    const names=new Map();for(const row of group.rows)names.set(row.name,(names.get(row.name)||0)+1);
    return '<details class="rp-index-group" open><summary><span>'+e(group.name)+'</span><small>'+group.rows.length+'</small></summary><ol>'+group.rows.map((row,rowIndex)=>{
      const status=regressionPrintStatus(row),number=++ordinal;
      const seeds=names.get(row.name)>1?'<small class="rp-index-seeds">gseed '+e(row.seeds?.gseed??'未记录')+' · sseed '+e(row.seeds?.sseed??'未记录')+'</small>':'';
      return '<li><a href="#'+regressionPrintAnchor(groupIndex,rowIndex)+'"><span class="rp-index-number">'+String(number).padStart(2,'0')+'</span><span class="rp-index-name">'+e(row.name)+seeds+'</span><span class="rp-status rp-'+status+'">'+label(status)+'</span></a></li>';
    }).join('')+'</ol></details>';
  }).join('');
  return '<aside class="rp-index"><details class="rp-index-panel" open><summary class="rp-index-heading"><strong>Case 索引</strong><span>'+model.rows.length+' 个实例</span></summary><nav class="rp-index-content" aria-label="报告 Case 索引"><div class="rp-index-shortcuts"><a href="#rp-report-top">报告概览</a><a href="#rp-distribution">Case 分布</a></div>'+groups+(!model.rows.length?'<p class="rp-index-empty">当前筛选没有 Case</p>':'')+'</nav></details></aside>';
}
function regressionPrintHtml(data,model){
  const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels={ALL:'完整回归报告',FAIL:'FAIL 分析报告',PASS:'PASS 结果报告',UNRUN:'未执行报告',UNKNOWN:'待核对报告'};
  const result=s=>({UNRUN:'未执行',UNKNOWN:'待核对'}[s]||s||'待核对');
  const chip=s=>'<span class="rp-status rp-'+e(s)+'">'+e(result(s))+'</span>';
  const time=t=>t?new Date(t*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'未记录';
  const value=v=>e(v===undefined||v===null||v===''?'未记录':v);
  const minutes=n=>Number.isFinite(n)?(n/60).toFixed(1)+' 分钟':'未记录';
  const bars=(counts,total)=>'<div class="rp-bar" role="img" aria-label="'+e(Object.entries(counts).map(([k,n])=>result(k)+' '+n).join('，'))+'">'+Object.entries(counts).filter(([,n])=>n>0).map(([k,n])=>'<span class="rp-'+k+'" style="width:'+100*n/(total||1)+'%" title="'+e(result(k)+' '+n)+'"></span>').join('')+'</div>';
  const field=(k,v)=>'<div><dt>'+e(k)+'</dt><dd>'+value(v)+'</dd></div>';
  const changes=kind=>{
    const d=data.changes?.[kind];if(!d)return '本轮差异证据未记录';
    return [Number.isFinite(d.trackedBytes)?d.trackedBytes?'有已跟踪改动 · patch SHA256 '+(d.sha256||'未记录'):'无已跟踪改动':'改动情况未知',d.untracked?'未归档 '+d.untracked+' 个未跟踪文件':'',d.complete===false?'证据不完整：'+(d.reason||'待核对'):''].filter(Boolean).join('；');
  };
  const env=data.runtime||{},version=k=>data[k]?data[k]+(data.versionEvidence?.[k]?' · '+data.versionEvidence[k]:''):'未记录';
  let html='<header class="rp-heading"><div><p>BACH CORE DV · 回归报告</p><h1>'+e(labels[model.mode])+'</h1></div><div><strong>作业 #'+value(data.job)+'</strong><p>本轮结果 '+chip(data.result||'UNKNOWN')+'</p></div></header>';
  html+='<p class="rp-caption">提交人 '+value(data.owner)+' · 开始 '+time(env.start)+'（北京时间） · '+e(model.module==='ALL'?'全部模块':model.module)+' · 本次导出 '+model.rows.length+' / 本轮 '+(data.rows||[]).length+' 个执行实例</p>';
  html+='<section class="rp-section"><h2>本轮版本与执行环境</h2><dl class="rp-versions">'+field('DV 提交',version('dv'))+field('RTL 提交',version('rtl'))+field('DV 工作树',changes('dv'))+field('RTL 工作树',changes('rtl'))+field('执行工作区',env.executionWorkspace||env.workspace)+field('调度资源',[env.node,env.partition,env.cores&&env.cores+' 核'].filter(Boolean).join(' · '))+'</dl><pre class="rp-command">'+value(data.submission)+'</pre><p class="rp-note">版本优先使用本轮运行快照；仅有提交锁定版本时单独标注。复现需匹配以上提交、已跟踪差异及运行配置，未归档内容不能由提交号还原。</p></section>';
  if(data.exact===false||data.warnings?.length)html+='<p class="rp-warning">'+e(['本轮清单可能不完整，以下仅统计已关联实例。',...(data.warnings||[])].join(' '))+'</p>';
  html+='<section class="rp-section" id="rp-distribution"><h2>Case 分布'+(model.mode==='ALL'?'':' · 当前筛选')+'</h2><div class="rp-metrics">'+Object.entries(model.counts).map(([k,n])=>'<div>'+chip(k)+'<strong>'+n+'</strong></div>').join('')+'</div>'+bars(model.counts,model.rows.length)+'<p class="rp-note">按执行实例计数：同一 Case 的不同种子、生成轮次和重复运行分别保留；不按名称合并。</p>';
  html+='<table class="rp-modules"><thead><tr><th>模块 / 环境</th><th>实例</th><th>PASS</th><th>FAIL</th><th>未执行</th><th>待核对</th><th>分布</th></tr></thead><tbody>'+model.groups.map(g=>'<tr><th>'+e(g.name)+'</th><td>'+g.rows.length+'</td>'+Object.values(g.counts).map(n=>'<td>'+n+'</td>').join('')+'<td>'+bars(g.counts,g.rows.length)+'</td></tr>').join('')+'</tbody></table></section>';
  if(!model.rows.length)html+='<p class="rp-empty">本轮没有符合当前筛选的 Case。</p>';
  for(const [groupIndex,group] of model.groups.entries()){
    const entries=group.rows.map((row,rowIndex)=>({row,anchor:regressionPrintAnchor(groupIndex,rowIndex),evidence:regressionPrintStatus(row)==='FAIL'||model.mode!=='ALL'}));
    html+='<section class="rp-section rp-group"><h2>'+e(group.name)+' <small>'+group.rows.length+' 个执行实例</small></h2>';
    html+='<table class="rp-cases"><thead><tr><th>Case / 定义位置</th><th>结果</th><th>GEN / REF / RTL</th><th>gseed / sseed</th><th>耗时</th></tr></thead><tbody>'+entries.map(({row:r,anchor,evidence})=>'<tr'+(evidence?'':' id="'+anchor+'"')+'><td><strong>'+e(r.name)+'</strong><small>'+value(r.path)+'</small><small>生成轮次 '+value(r.generation)+' · 重复 '+value(r.iteration)+' · 实例 '+value(r.id)+'</small></td><td>'+chip(regressionPrintStatus(r))+'</td><td>'+e((r.stages||[]).join(' / ')||'未记录')+'</td><td class="rp-seeds">'+value(r.seeds?.gseed)+' / '+value(r.seeds?.sseed)+'</td><td>'+minutes(r.durationSeconds)+'</td></tr>').join('')+'</tbody></table>';
    // Failure explanations are already canonical. Do not infer a new root cause here.
    for(const {row:r,anchor} of entries.filter(entry=>entry.evidence)){
      const d=r.diagnosis||{},a=d.analysis||{};
      html+='<article class="rp-evidence" id="'+anchor+'"><h3>'+chip(regressionPrintStatus(r))+' '+e(r.name)+'</h3><p class="rp-caption">'+value(r.path)+' · 实例 '+value(r.id)+'</p>';
      if(r.reason||d.stage||d.dut)html+='<p>'+e([d.stage,r.reason,d.dut&&'DUT '+d.dut].filter(Boolean).join(' · '))+'</p>';
      if(a.finding)html+='<p><strong>初步定位：</strong>'+e(a.finding)+'</p>';
      if(a.facts?.length)html+='<ul>'+a.facts.map(x=>'<li>'+e(x)+'</li>').join('')+'</ul>';
      if(a.check)html+='<p>建议核对：'+e(a.check)+'</p>';
      html+='<dl class="rp-versions">'+field('DV 提交',r.dv)+field('RTL 提交',r.rtl)+field('gseed',r.seeds?.gseed)+field('sseed',r.seeds?.sseed)+'</dl>';
      if(r.reproduction)html+='<h4>复现命令</h4><pre class="rp-command">'+e(r.reproduction.command)+'</pre><p class="rp-note">来源：'+e(r.reproduction.source)+' · 执行目录：'+e(r.reproduction.cwd)+'</p>';
      if(r.reproductionNote)html+='<p class="rp-warning">'+e(r.reproductionNote)+'</p>';
      html+='</article>';
    }
    html+='</section>';
  }
  if(data.diagnosis?.reason)html+='<section class="rp-section"><h2>本轮作业诊断</h2><p>'+e([data.diagnosis.stage,data.diagnosis.reason].filter(Boolean).join(' · '))+'</p></section>';
  const sim=data.simulation;
  if(sim&&(sim.requested||sim.groups?.length))html+='<section class="rp-section"><h2>本轮仿真配置</h2><pre class="rp-command">'+e(JSON.stringify(sim,null,2))+'</pre></section>';
  return html+'<footer class="rp-footer">请求 '+value(data.request)+'<br>结果版本 '+value(data.resultVersion)+'<br>归档报告 '+value(data.report)+' · 模块按本轮定义路径归类；无定位证据的实例列为未归类。</footer>';
}
function regressionExportDocument(data,model,css){
  const title=('回归 #'+data.job+' · '+model.mode).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>'+title+'</title><style>'+css+'\n:root{--ink:#25343b;--muted:#596b73;--line:#cdd6d8;--panel:#fff;--bg:#f3f5f4;--theme-subtle:#f3f5f4;--mono:ui-monospace,Consolas,monospace}*{box-sizing:border-box}body{margin:0;padding:24px;background:#f3f5f4;color:var(--ink)}.rp-paper{box-shadow:0 3px 15px #243a4610}@media(max-width:760px){body{padding:10px}}</style></head><body><div class="rp-export-layout">'+regressionPrintIndexHtml(model)+'<main><article class="rp-paper" id="rp-report-top">'+regressionPrintHtml(data,model)+'</article></main></div></body></html>';
}
function mountRegressionPrint(root,id,back,owner=''){
  const controller=new AbortController();let data,disposed=false;const urls=new Set();
  root.innerHTML='<div class="rp-toolbar"><button class="btn" data-rp-back>返回作业详情</button><label>导出内容<select data-rp-mode><option value="ALL">全部 · 完整回归</option><option value="FAIL">FAIL · 失败分析</option><option value="PASS">PASS · 通过结果</option><option value="UNRUN">未执行</option><option value="UNKNOWN">待核对</option></select></label><label>模块<select data-rp-module><option value="ALL">全部模块</option></select></label><button class="btn" data-rp-export disabled>导出 HTML</button><button class="btn" data-rp-refresh>重新读取</button><span data-rp-message role="status">正在读取本轮报告…</span></div><article class="rp-paper"></article>';
  const select=s=>root.querySelector(s),paper=select('.rp-paper'),message=select('[data-rp-message]'),print=select('[data-rp-export]');
  function render(){if(data){paper.innerHTML=regressionPrintHtml(data,regressionPrintModel(data,select('[data-rp-mode]').value,select('[data-rp-module]').value));print.disabled=false}}
  async function load(){
    print.disabled=true;message.textContent='正在读取本轮报告…';select('[data-rp-refresh]').disabled=true;
    try{
      const r=await fetch('/api/operations/regression-archive?'+new URLSearchParams({request:id,...(owner?{owner}:{})}),{cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(45000)])});
      const d=await r.json().catch(()=>null);if(!r.ok)throw Error(d?.message||'读取失败（'+r.status+'），请确认本人执行端已更新。');
      if(d.schema!==1||!d.finished||!Array.isArray(d.rows))throw Error('执行端尚不支持此报告导出，请到个人配置更新执行端。');
      if(disposed)return;data=d;
      const mod=select('[data-rp-module]'),current=mod.value;mod.replaceChildren(new Option('全部模块','ALL'));
      [...new Set(data.rows.map(r=>r.env+' / '+r.module))].sort().forEach(m=>mod.add(new Option(m,m)));
      if([...mod.options].some(o=>o.value===current))mod.value=current;
      render();message.textContent=(data.historical?'当前是历史证据版本，最新结果尚待归档。 ':'')+'导出仅包含当前筛选；HTML 自带图表与样式，可离线打开。';
    }catch(e){if(!disposed){data=null;paper.replaceChildren();message.textContent=e.message}}
    finally{if(!disposed)select('[data-rp-refresh]').disabled=false}
  }
  select('[data-rp-back]').onclick=back;select('[data-rp-mode]').onchange=render;select('[data-rp-module]').onchange=render;select('[data-rp-refresh]').onclick=load;
  print.onclick=()=>{
    if(!data||print.disabled)return;
    const model=regressionPrintModel(data,select('[data-rp-mode]').value,select('[data-rp-module]').value);
    const html=regressionExportDocument(data,model,regressionReportCss),url=URL.createObjectURL(new Blob(['\uFEFF',html],{type:'text/html;charset=utf-8'}));urls.add(url);
    const a=document.createElement('a');a.href=url;a.download=('回归-'+data.job+'-'+model.mode+'-'+(model.module==='ALL'?'全部模块':model.module)).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_')+'.html';
    document.body.append(a);a.click();a.remove();message.textContent='已生成 HTML：'+a.download+'。可直接打开查看。';
    setTimeout(()=>{URL.revokeObjectURL(url);urls.delete(url)},60000);
  };load();
  return ()=>{disposed=true;controller.abort();for(const url of urls)URL.revokeObjectURL(url);urls.clear()};
}
