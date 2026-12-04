function mountReportScope(page){
  if(page==='reports')return mountReportCenter();
  const target=$(page==='reports'?'catalog-panels':'project-extra');
  if(!target)return;
  const choose='<label>显示 <select id="report-scope"><option value="mine">我的任务</option><option value="all">所有人的任务</option></select></label>';
  target.innerHTML=section(page==='reports'?'归档回归报告':'回归覆盖率','report',
    '<div id="report-body"></div><p id="report-status" role="status"></p>',choose+
    (page==='reports'?' '+link('report-import','导入 HTML 报告'):''))+'<div id="report-jobs"></div>';
  const select=target.querySelector('#report-scope'),body=target.querySelector('#report-body');
  const jobs=target.querySelector('#report-jobs'),status=target.querySelector('#report-status');
  const esc=v=>escapeHtml(String(v??'—'));
  const message=text=>'<p class="empty">'+esc(text)+'</p>';
  const table=t=>t?.rows?.length?opsTable(t.columns,t.rows.map(r=>r.map(esc))):message('此报告未归档该项数据。');
  const button=(group,i,label)=>'<button type="button" class="btn" data-group="'+group+'" data-index="'+i+'">'+esc(label)+'</button>';
  let data={rows:[],archives:[]},serial=0,polling=false;
  function archiveLink(a,label){
    return link(nativeArchiveRoute(a.meta.id,a.mine?'':a.owner),esc(label));
  }
  function draw(){
    const {archives,rows}=data;
    const empty=data.offline.length?'当前可读取的执行端中暂无记录。':select.value==='mine'?'你还没有这类记录。':'暂无任务记录。';
    status.textContent=data.offline.length?'执行端暂不可用，显示已同步快照：'+data.offline.join('、'):data.updating?'任务与报告索引正在后台更新。':'';
    if(page==='coverage'){
      body.innerHTML=archives.length?archives.map((a,i)=>section(esc(a.meta.title),'data',
        '<p>'+esc(a.owner)+' · '+esc(a.meta.run)+'</p>'+table(a.coverage),archiveLink(a,'查看报告'))).join(''):message(empty);
      return;
    }
    body.innerHTML=archives.length?opsTable(['归属账号','报告','CGen Run','判定','RTL 总数','通过 / 失败 / 未运行','通过率'],
      archives.map(a=>[esc(a.owner),archiveLink(a,a.meta.title),esc(a.meta.run),esc(a.meta.verdict),esc(a.meta.total),
        [a.meta.passed,a.meta.failed,a.meta.unrun].map(esc).join(' / '),esc(a.meta.rate)])):message(empty);
    const reportByOwner=new Map(archives.map((a,i)=>[a.owner+'/'+a.meta.id,i]));
    jobs.innerHTML=section('工作台作业报告','list',rows.length?opsTable(['提交人','Slurm ID','任务','提交时间','结果','详情'],
      rows.map((r,i)=>{
        const index=reportByOwner.get(r.owner+'/'+r.report);
        const action=r.mine?link('run/'+r.request,'详情'):index!==undefined?archiveLink(archives[index],'查看报告'):button('job',i,'详情');
        return [esc(r.owner),esc(r.job),esc(r.command),esc(opsTime(r.time)),esc(r.result||r.state),action];
      })):message(empty));
  }
  async function refresh(){
    const n=++serial;polling=true;
    try{
      const result=await opsRequest('reports?view=coverage&scope='+select.value);
      if(n===serial&&target.isConnected){data=result;draw()}
    }catch(e){if(n===serial&&target.isConnected)status.textContent=e.message}
    finally{if(n===serial)polling=false}
  }
  target.onclick=e=>{
    const btn=e.target.closest('button[data-group]');
    if(!btn)return;
    const i=Number(btn.dataset.index);
    if(btn.dataset.group==='job'){
      const r=data.rows[i];if(r)dialog(r.command,opsTable(['提交人','Slurm ID','状态','结果'],[[r.owner,r.job,r.state,r.result].map(esc)])+runDiagnosisCell(r.diagnosis,true));return;
    }
  };
  select.onchange=()=>{data={rows:[],archives:[]};body.textContent='正在读取…';jobs.replaceChildren();status.textContent='';refresh()};
  select.onchange();
  const ticker=setInterval(()=>{if(!polling)refresh()},10000);
  stopFrame=()=>{++serial;clearInterval(ticker)};
}
