function nativeArchiveRoute(id,owner=''){
  return 'archive/'+encodeURIComponent(id)+(owner?'?'+new URLSearchParams({owner}):'');
}

function mountNativeRun(route){
  const root=document.getElementById('native-run');
  if(!root)return;
  const [page,id]=route.split('?')[0].split('/');
  const params=new URLSearchParams(location.hash.split('?')[1]);
  const owner=params.get('owner');
  const shared=page==='project-archive'||params.get('scope')==='project'||document.body.dataset.executor!=='ready';
  const api='/api/'+(shared?'project-view/':'');
  const lifetime=new AbortController();
  let timer;
  stopFrame=()=>{lifetime.abort();clearTimeout(timer)};
  const active=()=>root.isConnected&&!lifetime.signal.aborted;
  function el(tag,text,cls){
    const node=document.createElement(tag);
    if(text!==undefined&&text!==null)node.textContent=String(text);
    if(cls)node.className=cls;
    return node;
  }
  function linkTo(path,title){
    const a=el('a',title,'btn');a.href='#/'+path;return a;
  }
  function details(summary){
    const d=el('details');d.append(el('summary',summary));return d;
  }
  function verdict(value){
    const mark=el('strong',value,'nr-verdict');
    if(value==='PASS'||value==='FAIL')mark.dataset.verdict=value;
    return mark;
  }
  async function request(url,options={}){
    const res=await fetch(url,{cache:'no-store',...options,
      signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(30000)])});
    if(!res.ok){
      const message=(await res.json().catch(()=>({}))).message;
      const error=Error(message||(res.status===404?'没有找到这条记录。':'读取失败，请稍后重试。'));error.status=res.status;throw error;
    }
    return res;
  }
  const json=async url=>(await request(url)).json();
  const status=el('p','','nr-notice');status.setAttribute('role','status');
  const content=el('div',null,'nr-content');
  root.replaceChildren(status,content);
  if(page==='run'){
    const retention=el('details',null,'nr-panel');retention.hidden=true;root.append(retention);
    opsRequest('history-item?'+new URLSearchParams({request:id,...(owner?{owner}:{})})).then(r=>{
      if(!active())return;
      retention.hidden=false;retention.append(el('summary',r.saved?'此运行历史已长期保留':'运行历史保留信息'));
      retention.append(el('p',r.saved?'此记录不参与 90 天历史入口清理。':'未保留历史入口在结束后 90 天清理；Case 统计及原始文件不删除。'));
      for(const [label,value] of [['备注',r.note],['关联 Bug',r.bug],['关联基线',r.baseline]])if(value)retention.append(el('p',label+'：'+value));
      for(const warning of r.evidence?.warnings||[])retention.append(el('p',warning,'nr-note'));
      const list=details('证据清单 · '+(r.evidence?.fileCount||0)+' 个文件');
      for(const f of r.evidence?.files||[])list.append(el('p',f.path+' · '+({copy:'完整副本','head-tail':'日志头尾摘要',hardlink:'波形保留链接'}[f.mode]||f.mode),'nr-note'));
      retention.append(list,linkTo('history','管理历史保留设置'));
    }).catch(()=>{});
  }
  function analysis(a){
    const box=el('section',null,'nr-analysis');
    box.append(el('h3','初步定位分析'),el('p',a.finding));
    if(a.source)box.append(el('small',a.source));
    if(a.facts?.length){
      const ul=el('ul');for(const f of a.facts)ul.append(el('li',f));box.append(ul);
    }
    if(a.check)box.append(el('p','建议核对 · '+a.check));
    return box;
  }
  function table(t){
    if(!t)return el('p','本轮未归档。','nr-note');
    const wrap=el('div',null,'scroll'),tbl=el('table'),head=tbl.createTHead().insertRow(),body=tbl.createTBody();
    for(const col of t.columns){const th=el('th',col);th.scope='col';head.append(th)}
    for(const row of t.rows){
      const tr=body.insertRow();
      for(const value of row){
        const td=tr.insertCell();
        if(value&&typeof value==='object'){
          td.textContent=value.label||'';
          if(value.command){const cmd=details(value.summary||'查看命令');cmd.append(el('pre',value.command));td.append(cmd)}
        }else td.textContent=value??'';
      }
    }
    wrap.append(tbl);return wrap;
  }
  function archive(r){
    const m=r.meta,panel=el('article',null,'nr-panel nr-archive');
    const header=el('header',null,'nr-heading');header.append(el('h2',m.title),verdict(m.verdict));panel.append(header);
    if(r.historical)panel.append(el('p','这是历史报告版本；后续补齐的结果请从作业详情打开最新报告。','nr-notice'));
    const attrs=[owner,'CGen Run '+m.run].filter(Boolean);
    panel.append(el('p',attrs.join(' · '),'nr-meta'));
    if(r.diagnosis){
      panel.append(el('h3',r.diagnosis.title));if(r.diagnosis.note)panel.append(el('p',r.diagnosis.note));
      panel.append(table(r.diagnosis.table));
    }else if(r.preliminary?.finding)panel.append(analysis(r.preliminary));
    const metrics=el('dl',null,'nr-metrics');
    const totals=[[m.counting==='case-overall'?'Case 实例总数':'RTL 总例数',m.total],['通过',m.passed],['失败',m.failed],['未运行',m.unrun]];
    if(m.unknown)totals.push([m.counting==='case-overall'?'待核对':'未知',m.unknown]);if(!m.counting)totals.push(['RTL 通过率',m.rate||'—']);
    for(const [label,value] of totals){const cell=el('div');cell.append(el('dt',label),el('dd',value));metrics.append(cell)}
    panel.append(metrics,el('h3','同轮 URG 覆盖率（%）'),table(r.coverage),el('h3','分阶段结果'),table(r.stages));
    const rows=details('本轮逐例结果（'+(r.cases?.rows.length??'—')+' 条）');rows.append(table(r.cases));panel.append(rows);
    for(const s of [r.analysis,r.exceptions].filter(Boolean)){
      panel.append(el('h3',s.title));if(s.note)panel.append(el('p',s.note));panel.append(table(s.table));
    }
    if(r.versions?.length){
      const dl=el('dl',null,'nr-fields');for(const [k,v] of r.versions)dl.append(el('dt',k),el('dd',v));
      panel.append(el('h3','本轮版本和日志'),dl);
    }
    return panel;
  }
  function diagnosis(d,affected){
    const box=el('section',null,'nr-panel');
    box.append(el('h2',d.stage?'失败阶段 · '+d.stage:'仿真执行情况'));
    if(d.reason)box.append(el('p',d.reason));
    const facts=[d.dut&&'DUT '+d.dut,d.stimulus&&'测试激励'+d.stimulus].filter(Boolean);
    if(facts.length)box.append(el('p',facts.join(' · '),'nr-meta'));
    if(d.analysis?.finding)box.append(analysis(d.analysis));
    if(d.evidence?.length){
      const proof=details('判定依据');
      for(const e of d.evidence)proof.append(el('small',e.file+' · 第 '+e.line+' 行'),el('pre',e.text));
      box.append(proof);
    }
    if(affected?.length){
      const items=details('失败或未执行的 Case（'+affected.length+'）');
      for(const c of affected){
        const row=el('div');row.append(el('p',[c.name,c.result,c.stage,c.dut&&'DUT '+c.dut].filter(Boolean).join(' · ')));
        if(c.reason)row.append(el('small',c.reason));
        if(c.analysis?.finding)row.append(analysis(c.analysis));
        items.append(row);
      }
      box.append(items);
    }
    return box;
  }
  function viewRoute(view,instance){
    const q=new URLSearchParams(params);q.set('view',view);q.delete('case');
    if(instance!==undefined)q.set('case',instance);
    return 'run/'+encodeURIComponent(id)+'?'+q;
  }
  function commandBox(r){
    const box=el('div',null,'nr-command');
    if(!r){box.append(el('p','暂无可核验的复现命令。','nr-note'));return box}
    const copy=el('button','复制','btn');copy.type='button';
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(r.command);copy.textContent='已复制'}catch{copy.textContent='请选中命令复制'}};
    box.append(el('pre',r.command),copy,el('small','来源 · '+r.source));
    if(r.cwd)box.append(el('small','执行目录 · '+r.cwd));return box;
  }
  function runtimeInfo(r){
    const box=details('本轮运行版本与环境');box.className='nr-runtime';
    const env=r.runtime||{},fields=el('dl',null,'nr-fields');
    const values=[['DV 版本',r.dv],['RTL 版本',r.rtl],['提交工作区',env.workspace],['本轮执行目录',env.executionWorkspace],
      ['执行账号',env.user],['计算节点',env.node],['仿真目录',env.rsim],['Slurm 分区',env.partition],['申请核数',env.cores],
      ['开始时间',env.start?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'}).format(env.start*1000):'']];
    for(const [label,value] of values)fields.append(el('dt',label),el('dd',value===undefined||value===null||value===''?'未记录':value));
    box.append(fields,el('small','来自本轮保留的运行快照，不使用当前工作区版本替代。'));return box;
  }
  function stageReport(r){
    const box=el('article',null,'nr-panel nr-stage-report');
    const h=el('header',null,'nr-heading');h.append(el('h2',r.name||'单 Case 作业报告'),verdict(r.result||'待确认'));box.append(h);
    if(Number.isFinite(r.durationSeconds))box.append(el('p','本次耗时 · '+caseDuration(r.durationSeconds),'nr-meta'));
    box.append(commandBox(r.reproduction));
    if(r.seeds){
      box.append(el('pre',caseSeedSummary({...r.seeds,status:r.result}),'nr-seeds'));
      const missing=['gseed','sseed'].filter(k=>!(k==='gseed'&&r.seeds.kind==='native')&&(r.seeds[k]===undefined||r.seeds[k]===null));
      if(missing.length)box.append(el('p',missing.join('、')+' 尚未记录，当前证据不足以按原种子完整复现。','nr-note'));
    }
    const labels={PASS:'PASS',FAIL:'FAIL',UNRUN:'未执行',UNKNOWN:'证据缺失',RUNNING:'执行中','不适用':'不适用'};
    const stages=el('div',null,'nr-stages');
    for(const p of r.phases||[]){const cell=el('div');cell.append(el('strong',p.name),verdict(labels[p.status]||p.status));stages.append(cell)}box.append(stages);
    if(r.diagnosis?.reason)box.append(el('p',[r.diagnosis.stage,r.diagnosis.reason,r.diagnosis.dut&&'DUT '+r.diagnosis.dut].filter(Boolean).join(' · ')));
    if(r.diagnosis?.analysis?.finding)box.append(analysis(r.diagnosis.analysis));
    for(const p of r.phases||[]){
      const d=details(p.name+' · '+(labels[p.status]||p.status)+' · 错误现象 / 日志末尾');d.open=p.status==='FAIL';
      if(p.reason)d.append(el('p',p.reason,'nr-stage-error'));
      if(p.missing)d.append(el('p',p.missing,'nr-note'));
      for(const log of p.logs||[]){const l=details(log.source+' · 最近 120 行');l.open=p.status==='FAIL'&&!!log.error;l.append(el('pre',log.tail));d.append(l)}
      box.append(d);
    }
    if(r.jobLog?.tail){const d=details('原始作业日志 · 最近 120 行');d.append(el('pre',r.jobLog.tail));box.append(d)}
    box.append(runtimeInfo(r));
    box.append(simulationEvidence(r.simulation));
    return box;
  }
  function mountView(view){
    if(shared){status.textContent='该作业报告和日志沿用现有个人访问权限。';return}
    content.append(linkTo(params.has('case')?viewRoute('report'):'run/'+id,params.has('case')?'返回本轮回归报告':'返回作业详情'));
    const body=el('div',null,'nr-content');content.append(body);
    let key;
    async function refresh(){
      try{
        const diff=['dv','rtl'].includes(view),query=new URLSearchParams();
        if(diff)query.set('diff',view);else if(params.has('case'))query.set('case',params.get('case'));
        const r=await json('/api/job-view/'+id+(query.size?'?'+query:''));if(!active())return;
        const next=JSON.stringify(r);
        if(next!==key){
          key=next;body.replaceChildren();
          if(r.storageNotice)body.append(el('p',r.storageNotice,'nr-note'));
          if(diff){
            const panel=el('section',null,'nr-panel');panel.append(el('h2','本轮 '+view.toUpperCase()+' 已跟踪差异'),el('p','提交版本 · '+(r.version||'未记录'),'nr-meta'));
            if(r.note)panel.append(el('p',r.note,'nr-note'));if(r.message)panel.append(el('p',r.message));
            for(const file of r.files||[]){const d=details(file.name),pre=el('pre',null,'nr-diff');
              for(const line of file.text.split('\n')){const span=el('span',line+'\n');span.className=line.startsWith('+')?'nr-added':line.startsWith('-')?'nr-removed':line.startsWith('@@')?'nr-hunk':'';pre.append(span)}
              d.append(pre);panel.append(d)}body.append(panel);
          }else if(r.kind==='single'||r.name){body.append(stageReport(r))}
          else{
            const h=el('section',null,'nr-panel');h.append(el('h2','批量回归作业报告 · #'+r.job),el('pre',r.submission),runtimeInfo(r));body.append(h);
            const p=el('section');body.append(p);createCaseProgress(p,instance=>{location.hash='/'+viewRoute('report',instance)})(r.caseProgress);
            if(r.diagnosis)body.append(diagnosis(r.diagnosis));
            if(r.report){const a=await json('/api/w3-reports/'+r.report);if(!active())return;const more=details('本轮归档报告 · 覆盖率与附加证据');more.className='nr-panel';more.append(archive(a));body.append(more)}
          }
        }
        status.textContent='';
        if(!diff)timer=setTimeout(refresh,r.finished?30000:10000);
      }catch(e){if(active()){status.textContent=e.message;timer=setTimeout(refresh,30000)}}
    }
    status.textContent='正在读取本轮报告…';refresh();
  }
  function scope(s){
    const box=details('全量交付清单核对');
    const lines=[(s.finished===false?'运行前核对 · ':'')+'交付清单 '+(s.expected??'未提供')+' · CGen 展开 '+s.planned+' · 有环境和 RTL 终态 '+s.actual+' · 待核对 '+s.unresolved];
    for(const [key,title] of [['missingFromPlan','展开缺少'],['extraInPlan','展开多出'],['missingFromRun','运行缺少'],['extraInRun','运行多出']]){
      for(const r of s[key]||[])lines.push(title+' · '+r.env+' / '+r.case+' × '+r.count);
    }
    box.append(el('pre',lines.join('\n')));return box;
  }
  function mountRun(){
    const summary=el('section',null,'nr-panel'),heading=el('div',null,'nr-heading');
    const title=el('h2'),mark=el('span'),cmd=el('div'),state=el('p','','nr-meta'),actions=el('div',null,'nr-actions');
    heading.append(title,mark);summary.append(heading,cmd,state,actions);
    const proof=el('div'),files=el('div'),report=el('div');
    const log=details('查看原始作业日志'),path=el('small'),tail=el('pre');
    log.className='nr-panel';log.append(path,tail);log.hidden=shared;
    const casePanel=el('section'),updateCases=createCaseProgress(casePanel,shared?null:instance=>{location.hash='/'+viewRoute('report',instance)});
    content.append(summary,casePanel,proof,files,report,log);
    let proofKey,filesKey,reportKey='',logMode,commandKey;
    async function refresh(){
      if(!active())return;
      let delay=10000;
      try{
        const view=shared?null:await json('/api/job-view/'+id);
        const d=shared?await json(api+'regressions/'+id):view.detail||await json(api+'regressions/'+id);if(!active())return;
        updateCases(d.caseProgress);
        const failed=d.result==='FAIL'||(d.finished&&d.state!=='COMPLETED'&&d.result!=='PASS');
        const reportId=/^[a-f0-9]{64}$/.test(d.report||'')?d.report:'';
        title.textContent=d.job?'作业 #'+d.job:'未分配 Slurm ID';
        mark.replaceChildren(verdict(d.result||(d.finished?'未记录最终判定':'等待仿真报告')));
        const runtime=d.state==='RUNNING'&&!shared?[myTaskStage(d.progress,d.state),myTaskElapsed(d.elapsedSeconds)]:[];
        if(!shared){
          let v;
          v=view;
          if(!active())return;
          const ck=JSON.stringify([v.reproduction,v.submission,v.simulation,v.runtime,v.dv,v.rtl]);
          if(ck!==commandKey){commandKey=ck;cmd.replaceChildren();
            if(v.kind==='batch')cmd.append(el('pre',v.submission));else cmd.append(commandBox(v.reproduction));
            if(v.legacy)cmd.append(el('small','个人执行端版本较旧；请在环境配置中重新连接以使用分阶段报告。'));
            const original=details('提交信息');original.append(el('pre',d.command||''));cmd.append(original,runtimeInfo(v),simulationEvidence(v.simulation))}
        }else cmd.textContent=d.command||'';
        state.textContent=['Slurm '+d.state,...runtime,myTaskQueueReason(d.queueReason),d.node!=='(null)'&&d.node,d.finished&&d.exit&&'退出码 '+d.exit].filter(Boolean).join(' · ');
        const key=JSON.stringify([d.diagnosis,d.affected]);
        if(key!==proofKey){proofKey=key;proof.replaceChildren();if(d.diagnosis)proof.append(diagnosis(d.diagnosis,d.affected))}
        const fkey=JSON.stringify([reportId,d.changes,d.dv,d.rtl,d.scopeReview,d.finished,view?.kind]);
        if(fkey!==filesKey){
          filesKey=fkey;actions.replaceChildren();files.replaceChildren();
          if(shared&&reportId)actions.append(linkTo('project-archive/'+reportId,'查看作业报告'));
          if(!shared){
            actions.append(linkTo(viewRoute('report'),'查看作业报告'));
            if(d.finished&&view?.kind==='batch')actions.append(linkTo(viewRoute('export'),'导出回归 HTML'));
            for(const k of ['dv','rtl'])actions.append(linkTo(viewRoute(k),'查看 '+k.toUpperCase()+' 差异'));
          }
          if(d.scopeReview||d.dv||d.rtl){
            const panel=el('section',null,'nr-panel');
            if(d.dv||d.rtl)panel.append(el('p',['DV '+(d.dv||'未知'),'RTL '+(d.rtl||'未知'),
              ...Object.entries(d.changes||{}).filter(([,v])=>!v.complete).map(([k,v])=>k+'：'+v.reason)].join(' · ')));
            if(d.scopeReview)panel.append(scope(d.scopeReview));files.append(panel);
          }
        }
        if(!shared){
          if(logMode!==failed){log.open=!failed&&!d.caseProgress;logMode=failed}
          path.textContent=d.log?'最近 120 行 · '+d.log:'本次没有 Slurm 输出文件';
          const next=d.tail||'等待作业写入日志。';if(tail.textContent!==next)tail.textContent=next;
        }
        status.textContent='';
        if(d.finished)delay=30000;
        if(d.finished&&d.caseProgress&&(!d.caseProgress.exact||d.caseProgress.remaining))delay=30000;
      }catch(e){if(active())status.textContent=e.message}
      if(active()&&delay)timer=setTimeout(refresh,delay);
    }
    status.textContent='正在读取作业详情…';refresh();
  }
  function mountImport(){
    if(shared){status.textContent='绑定本人的 Fastone 执行端后即可导入个人报告。';return}
    const form=el('form',null,'nr-panel nr-import'),label=el('label','选择 W3 回归报告（HTML，最多 8 MiB）'),input=el('input');
    input.type='file';input.accept='.html,.htm,text/html';input.required=true;label.append(input);
    const button=el('button','存入我的报告','btn');button.type='submit';form.append(label,button);content.append(form);
    form.onsubmit=async e=>{
      e.preventDefault();const file=input.files[0];if(!file||button.disabled)return;
      if(file.size>8*1024*1024){status.textContent='请选择不超过 8 MiB 的报告。';return}
      button.disabled=true;status.textContent='正在导入…';
      try{
        const data=await (await request('/api/w3-reports',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file})).json();
        if(!/^[a-f0-9]{64}$/.test(data.id||''))throw Error('未收到归档报告编号。');
        if(active())location.hash='/'+nativeArchiveRoute(data.id);
      }catch(err){if(active())status.textContent=err.message}finally{button.disabled=false}
    };
  }
  if(page==='run'){
    if(['export','print'].includes(params.get('view'))){
      stopFrame=mountRegressionPrint(root,id,()=>{location.hash='/run/'+id},owner||'');return;
    }
    if(['report','dv','rtl'].includes(params.get('view')))mountView(params.get('view'));else mountRun();return;
  }
  if(page==='report-import'){mountImport();return}
  const read=async()=>{
    status.textContent='正在读取归档报告…';content.replaceChildren();
    try{
      const data=await json(owner?'/api/operations/shared-report?'+new URLSearchParams({owner,id}):api+'w3-reports/'+id);
      if(active()){content.replaceChildren(archive(data));status.textContent=''}
    }catch(e){
      if(!active())return;
      status.textContent=e.message;const retry=el('button','重新读取','btn');retry.type='button';retry.onclick=read;content.append(retry);
    }
  };
  read();
}
