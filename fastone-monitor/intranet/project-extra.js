async function mountProjectExtra(id){
  const target=document.getElementById('project-extra');
  target.textContent='正在读取项目回归记录…';
  const table=(head,rows)=>'<div class="scroll"><table><thead><tr>'+
    head.map(v=>'<th>'+escapeHtml(v)+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(row=>'<tr>'+row.map(v=>'<td>'+escapeHtml(v??'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  try{
    const response=await fetch('/api/project-view/'+id,{cache:'no-store'});
    if(!response.ok)throw Error('读取项目回归记录失败，请刷新重试。');
    const data=await response.json();
    if(!target.isConnected)return;
    if(id==='coverage'){
      target.innerHTML=data.length?data.map(r=>section(r.meta.title,'data',
        r.coverage?.rows?.length?table(r.coverage.columns,r.coverage.rows):'<p class="empty">此报告未归档覆盖率指标。</p>',
        link('project-archive/'+r.meta.id,'查看报告'))).join(''):'<p class="empty">项目尚无关联的覆盖率报告。</p>';
    }else{
      const seen=new Set(), rows=[];
      for(const r of data){
        const key=JSON.stringify([r.job,r.rtl,r.verify,r.rsim,r.node]);
        if(!seen.has(key)){seen.add(key);rows.push([r.job,r.rtl,r.verify,r.rsim,r.node])}
      }
      target.innerHTML=section('运行时版本与环境','settings',rows.length?
        table(['作业','RTL 版本','验证平台版本','仿真目录','节点'],rows):'<p class="empty">项目尚无已记录的运行版本。</p>');
    }
  }catch(e){if(target.isConnected)target.textContent=e.message}
}
