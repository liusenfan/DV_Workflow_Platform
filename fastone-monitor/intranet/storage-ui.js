function diskBytes(n){if(!Number.isFinite(n))return '待采样';const units=['B','KiB','MiB','GiB','TiB'];let i=0;while(n>=1024&&i<4){n/=1024;i++}return n.toFixed(i>1?2:0)+' '+units[i]}
function diskTime(t){return t?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(t*1000):'尚未采样'}
function createStorageView(host,detail=false){
  const e=escapeHtml;let active=true,busy=false,data=null,filter='',limit=15,message='',signature='';
  host.innerHTML=(detail?'<a href="#/resources">‹ 仿真资源</a><div class="ds-heading"><h2>磁盘空间</h2><span>总量每 10 秒刷新 · 目录占用后台采样</span></div>':'')+
    '<'+(detail?'section':'a')+' class="ds-card" '+(detail?'':'href="#/resources?view=disk" aria-label="查看磁盘空间与任务占用"')+'><div class="ds-chart"><svg viewBox="0 0 120 120" role="img" aria-label="磁盘已用和可用空间"><circle class="ds-free" cx="60" cy="60" r="48"/><circle class="ds-used" cx="60" cy="60" r="48" pathLength="100" stroke-dasharray="0 100"/></svg><div><strong data-percent>—</strong><span>已用</span></div></div><div class="ds-capacity"><h3>共享磁盘 <small>/fastone/users</small></h3><div class="ds-numbers"><span>已用<strong data-used>待采样</strong></span><span>可用<strong data-free>待采样</strong></span><span>总容量<strong data-total>待采样</strong></span></div><p data-cap-note>正在采样…</p></div></'+(detail?'section':'a')+'><p class="ds-feedback" role="status"></p>'+
    (detail?'<section class="ds-section"><div class="ds-heading"><h3>每人目录占用</h3><span>仅显示占用数值，不读取他人文件内容</span></div><p class="ds-note">各自执行端统计个人目录，通常每小时重测。未连接、无权限或扫描未完成时显示待采样，不计作 0；数值不等于个人配额。</p><div data-users></div><button class="btn" data-more>显示更多用户</button></section><section class="ds-section"><div class="ds-heading"><h3>我的任务占用</h3><input data-search placeholder="搜索作业号、Case 或 Batch" aria-label="搜索我的任务"></div><p class="ds-note">清理仅删除本人已结束任务的独立运行目录。结果、版本、seed、复现命令及归档报告保留；完整波形、编译产物等删除后无法恢复。</p><p data-task-note class="ds-note"></p><div data-tasks></div></section>':'');
  const feedback=host.querySelector('.ds-feedback');
  function paint(){
    const ratio=data.total?Math.max(0,Math.min(100,100*data.used/data.total)):0;
    host.querySelector('[data-percent]').textContent=ratio.toFixed(1)+'%';
    host.querySelector('.ds-used').setAttribute('stroke-dasharray',ratio+' '+(100-ratio));
    for(const [key,value] of [['used',data.used],['free',data.available],['total',data.total]])host.querySelector('[data-'+key+']').textContent=diskBytes(value);
    host.querySelector('[data-cap-note]').textContent='共享存储，并非个人独享 · '+diskTime(data.at)+(data.stale?' · 当前为旧采样':'')+(detail?'':' · 点击查看用户和任务占用');
    feedback.textContent=message||data.message||'';
    if(!detail)return;
    host.querySelector('[data-users]').innerHTML=opsTable(['Fastone 用户','占用空间','采样时间','状态'],(data.users||[]).slice(0,limit).map(u=>[e(u.login),e(diskBytes(u.bytes)),e(diskTime(u.at)),e(u.offline?'执行端离线，显示已有采样':u.scanning?(u.bytes==null?'首次扫描中':'后台重测中'):u.status==='ok'?'已采样':u.message||'待采样')]));
    host.querySelector('[data-more]').hidden=limit>=(data.users||[]).length;
    host.querySelector('[data-task-note]').textContent=(data.scanningTasks?'正在后台逐笔统计，已完成的采样先显示。':'运行目录占用：活动任务最多每 10 分钟、终态任务最多每天重测。')+' 可释放空间为近似值，以清理后磁盘采样为准。';
    paintTasks();
  }
  function paintTasks(){
    const rows=(data.tasks||[]).filter(r=>[r.job,r.command].some(x=>String(x||'').toLowerCase().includes(filter.toLowerCase()))).sort((a,b)=>(b.bytes??-1)-(a.bytes??-1)||(b.time||0)-(a.time||0));
    const next=JSON.stringify(rows);if(next===signature)return;signature=next;
    host.querySelector('[data-tasks]').innerHTML=rows.length?opsTable(['作业 / 用例或批次','运行状态','目录占用','采样时间','操作'],rows.map(r=>[
      link('run/'+r.request,'#'+r.job)+'<small class="ds-command">'+e(r.command)+'</small>',e(r.result||r.state),e(diskBytes(r.bytes)),e(diskTime(r.at)),
      r.cleanup?.status==='running'?'<span>正在清理…</span>':r.cleanup?.status==='done'?'<span>已清理 · 结果保留</span>':r.retained?'<span>长期保留</span>':!r.finished?'<span>未结束，不能清理</span>':r.canClean?'<button class="btn ds-delete" data-clean="'+e(r.request)+'">删除运行文件</button>'+(r.cleanup?.status==='error'?'<small>'+e(r.cleanup.message)+'</small>':''):'<span>原执行端未连接</span>'
    ])):'<p class="ds-note">没有符合条件的任务。</p>';
  }
  async function refresh(){
    if(!active||busy||!host.isConnected||document.hidden)return;busy=true;
    try{const d=await opsRequest('storage'+(detail?'?details=1':''));if(active&&host.isConnected){data=d;paint()}}
    catch(err){if(active)feedback.textContent=err.message+(data?' · 保留上次采样':'')}
    finally{busy=false}
  }
  if(detail){
    host.querySelector('[data-more]').onclick=()=>{limit+=20;paint()};
    host.querySelector('[data-search]').oninput=ev=>{filter=ev.target.value;paintTasks()};
    host.querySelector('[data-tasks]').onclick=async ev=>{
      const b=ev.target.closest('[data-clean]');if(!b)return;b.disabled=true;const row=data.tasks.find(r=>r.request===b.dataset.clean);
      try{
        const p=await opsRequest('storage',{action:'preview',request:row.request});if(!active)return;
        dialog('删除运行文件 · #'+row.job,'<form id="ds-confirm"><p>本轮目录总占用约 <strong>'+e(diskBytes(row.bytes))+'</strong>。将删除以下独立运行目录：</p><ul>'+p.paths.map(v=>'<li><code>'+e(v)+'</code></li>').join('')+'</ul><p>保留任务与 Case 结果、版本、seed、复现命令和归档报告。完整波形与编译产物删除后无法恢复。</p><label><input type="checkbox" required>我确认删除上述运行文件</label><p role="status"></p><button class="btn ds-delete">确认删除运行文件</button></form>');
        const f=$('ds-confirm');f.onsubmit=async event=>{event.preventDefault();const submit=f.querySelector('button');submit.disabled=true;
          try{const r=await opsRequest('storage',{action:'clean',request:row.request,token:p.token});message=r.message;$('modal').close();refresh()}
          catch(err){f.querySelector('[role=status]').textContent=err.message;submit.disabled=false}};
      }catch(err){feedback.textContent=err.message}finally{b.disabled=false}
    };
  }
  const timer=setInterval(refresh,10000),visible=()=>{if(!document.hidden)refresh()};document.addEventListener('visibilitychange',visible);refresh();
  return {dispose(){active=false;clearInterval(timer);document.removeEventListener('visibilitychange',visible)}};
}
