async function opsRequest(path,body){
  const response=await fetch('/api/operations/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
  const data=await response.json();
  if(!response.ok)throw Object.assign(Error(data.message||'操作未完成。'),{status:response.status});
  return data;
}
function gitLaunchDialog(full){
  const mode=full?'full':'daily';
  const repos=['dv','rtl'];
  function versionField(k){
    const key=k.toUpperCase();
    if(full)return '<label>'+key+' 版本<input name="'+k+'" value="HEAD" required></label>';
    return '<div class="git-picker" data-repo="'+k+'"><label for="git-ref-'+k+'">'+key+' 分支 / 提交</label>'+
      '<div class="git-ref-control"><input id="git-ref-'+k+'" type="text" name="'+k+'" value="HEAD" required autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="git-list-'+k+'">'+
      '<button class="git-dropdown" type="button" aria-label="选择 '+key+' 分支" aria-expanded="false" aria-controls="git-list-'+k+'">▾</button></div>'+
      '<ul class="git-branch-list" role="listbox" aria-label="'+key+' 版本候选" id="git-list-'+k+'" hidden></ul><small class="git-list-note" role="status">正在读取远端分支…</small></div>';
  }
  const review=full?'':'<section class="git-review" aria-label="远端版本核对" hidden><div class="git-repos"></div>'+
    '<div class="git-decide" hidden><p class="git-warning"></p><button id="git-update" type="button" class="btn">本轮使用远端最新版本</button>'+
    '<label class="git-keep"><input type="checkbox" name="keep">我已确认，保留当前锁定版本运行</label></div></section>';
  dialog(full?'全量 Git 回归':'日常 Git 回归','<form id="git-launch" class="ops-form" data-mode="'+mode+'">'+
    '<p id="git-workspace" class="git-list-note">工作区：读取个人配置…</p>'+
    '<div class="git-inputs">'+repos.map(versionField).join('')+'</div>'+
    '<button type="button" class="btn" id="git-preview">'+(full?'锁定版本并读取范围':'重新核对版本')+'</button>'+review+
    '<div class="git-resources"><label>批次<select name="batch" required></select></label>'+
    '<label>申请 CPU 核数<input name="cores" type="number" value="2" min="1" max="64" step="1" required aria-describedby="git-cores-help"></label></div><small id="git-cores-help" role="status"></small>'+
    '<div data-sim-editor></div><details><summary>其他提交设置</summary><label>交付清单（选填，每行填写环境、Case 名称、次数）<textarea name="manifest"></textarea></label></details>'+
    '<pre id="git-scope"></pre><button type="submit" class="btn" disabled>提交锁定版本</button><p role="status" id="git-status"></p></form>');
  const form=$('git-launch'),f=form.elements,submit=form.querySelector('[type=submit]'),msg=$('git-status');
  const sim=simulationEditor(form.querySelector('[data-sim-editor]'),()=> 'sim_batch',()=>f.cores.value);
  form.addEventListener('input',()=>sim.update());
  const preview=$('git-preview'),scope=$('git-scope'),update=$('git-update'),reviewBox=form.querySelector('.git-review');
  const catalogs={},pickers={};
  function refs(){
    return Object.fromEntries(repos.map(k=>{
      const value=f[k].value.trim(),remote=catalogs[k];
      const branch=value!=='HEAD'&&!/^[a-f0-9]{40}$/i.test(value)&&remote?.branches.includes(value);
      return [k,pickers[k]?.selected||(branch?'refs/remotes/'+remote.remote+'/'+value:value)];
    }));
  }
  let plan=null,generation=0,request='',checking=false,sending=false,done=false,checkTimer,previousBatch='';
  const alive=()=>form.isConnected&&form.closest('dialog')?.open;
  const mismatch=()=>!full&&plan&&repos.some(k=>plan.freshness[k].state!=='current');
  function controls(){
    for(const input of [f.dv,f.rtl,f.manifest])input.disabled=sending||done;
    f.batch.disabled=checking||sending||done||!plan;
    f.cores.disabled=checking||sending||done||!plan;
    preview.disabled=checking||sending||done||!f.dv.value.trim()||!f.rtl.value.trim();
    if(!full){
      update.disabled=!mismatch()||repos.some(k=>plan.freshness[k].state==='unknown')||checking||sending||done;
      f.keep.disabled=!mismatch()||checking||sending||done;
      for(const picker of Object.values(pickers))picker.toggle.disabled=sending||done;
    }
    submit.disabled=!plan||!f.batch.value||checking||sending||done||Boolean(mismatch()&&!f.keep.checked)||!f.cores.validity.valid;
  }
  function drawReview(){
    if(full)return;
    reviewBox.hidden=!plan;
    if(!plan)return;
    const commit=value=>value?'<code title="'+escapeHtml(value)+'">'+escapeHtml(value.slice(0,12))+'</code>':'—';
    const rows=repos.map(k=>{
      const info=plan.freshness[k],target=[info.remote,info.branch].filter(Boolean).join('/');
      return '<article class="git-repo"><header><strong>'+k.toUpperCase()+'</strong><span data-state="'+escapeHtml(info.state)+'">'+
        ({current:'已是最新',different:'版本不同',unknown:'远端未确认'})[info.state]+'</span></header><dl>'+
        '<div><dt>本轮锁定</dt><dd>'+commit(plan[k])+'</dd></div><div><dt>远端最新</dt><dd>'+commit(info.latest)+'</dd></div>'+
        '<div class="git-target"><dt>跟踪分支</dt><dd>'+escapeHtml(target||'未确定')+'</dd></div></dl></article>';
    });
    reviewBox.querySelector('.git-repos').innerHTML=rows.join('');
    reviewBox.querySelector('.git-decide').hidden=!mismatch();
    if(mismatch())reviewBox.querySelector('.git-warning').textContent=repos.some(k=>plan.freshness[k].state==='unknown')?
      '有仓库未能核实远端版本。可以重新核对，或确认按上方锁定的提交运行。':
      '本轮版本与远端分支有差异。可以改用远端最新版本，或确认保留当前版本。';
  }
  function drawScope(){
    const batch=f.batch.value;
    const minimum=plan?.resources?.minCores||1,maximum=plan?.resources?.maxCores||64;
    f.cores.min=minimum;f.cores.max=maximum;
    $('git-cores-help').textContent=plan?'默认 2 核，可调 '+minimum+'～'+maximum+' 核。并发默认跟随核数，可在「更多配置」中手动设置 PROC。'+(f.cores.validity.valid?'':' 请输入范围内的整数核数。'):'';
    const detail=plan&&batch?(batch==='all'?'注册 Scene '+plan.sceneCount+' 个；手工项与重复次数以本轮 CGen 展开为准。\n'+plan.registry:plan.scope[batch]):'';
    const workers=form.querySelector('[data-sim=proc]').value||f.cores.value||'随分配';
    scope.textContent=plan&&batch?(full?'DV '+plan.dv+'\nRTL '+plan.rtl+'\n':'')+'compute · '+(f.cores.value||'—')+' 核 · GEN/REF 并发 '+workers+' · RTL 并发 '+workers+'\n'+'cgen sim_batch '+batch+' rsim=rsim_w3\n'+(detail||''):'';
  }
  function clearPlan(){
    if(f.batch.value)previousBatch=f.batch.value;
    plan=null;request='';
    f.batch.replaceChildren();
    if(!full)f.keep.checked=false;
    drawReview();drawScope();
  }
  sim.ready.then(()=>{if(alive()){drawScope();controls()}}).catch(()=>{});
  async function check(action='preview',locked=null,prefix='',selection=refs()){
    if(!alive()||sending||done)return;
    clearTimeout(checkTimer);
    const ticket=++generation,prior=f.batch.value||previousBatch;
    // Keep the user's revision expressions to resolve the same upstream branches at submission.
    clearPlan();checking=true;controls();
    msg.textContent=prefix+(full?'正在读取 Git 对象…':action==='update'?'正在获取并锁定远端版本…':'正在向 Git 核对 DV 和 RTL…');
    try{
      const data=await opsRequest('git-launch',{mode,action,...selection,...(locked?{locked}:{})});
      if(ticket!==generation||!alive())return;
      $('git-workspace').textContent='个人工作区：'+data.workspace;
      if(!full&&(!data.check||repos.some(k=>!['current','different','unknown'].includes(data.freshness?.[k]?.state)))){
        throw Error('双仓版本核对信息不完整，请重新核对。');
      }
      if(!Number.isInteger(data.resources?.maxCores)||!Number.isInteger(data.resources?.minCores)||data.resources?.concurrencyLinked!==true){
        throw Error('个人执行端尚未支持核数与并发联动，请在环境配置中升级执行端后重新核对。');
      }
      const names=full?['all']:data.batches.filter(n=>n!=='all');
      plan={...data,selection};
      f.batch.replaceChildren(...names.map(n=>new Option(n,n)));
      let note='';
      if(prior&&names.includes(prior))f.batch.value=prior;
      else if(prior&&names.length){
        const placeholder=new Option('请选择批次','');placeholder.disabled=true;
        f.batch.prepend(placeholder);f.batch.value='';note='此前选择的批次不在这个版本中，请重新选择。';
      }else if(!full&&names.includes('smoke'))f.batch.value='smoke';
      drawReview();drawScope();
      msg.textContent=prefix+(note||(!names.length?'所选版本没有可运行的批次。':action==='update'?'已为本轮锁定远端版本，请确认批次后提交。':''));
    }catch(err){if(ticket===generation&&alive())msg.textContent=prefix+err.message;}
    finally{if(ticket===generation&&alive()){checking=false;controls();}}
  }
  function setupPicker(k){
    const editor=f[k],wrap=editor.closest('.git-picker'),toggle=wrap.querySelector('button'),list=wrap.querySelector('ul');
    let showAll=false,items=[],index=-1;
    function highlight(next){
      index=next;
      [...list.children].forEach((item,i)=>item.setAttribute('aria-selected',String(i===index)));
      const current=list.children[index];
      if(current){editor.setAttribute('aria-activedescendant',current.id);current.scrollIntoView({block:'nearest'});}
      else editor.removeAttribute('aria-activedescendant');
    }
    function close(){
      list.hidden=true;index=-1;
      editor.removeAttribute('aria-activedescendant');editor.setAttribute('aria-expanded','false');toggle.setAttribute('aria-expanded','false');
    }
    function open(all){
      showAll=all;
      const cat=catalogs[k],filter=all?'':editor.value.trim().toLowerCase();
      items=['HEAD',...(cat?.branches||[])].filter(v=>v.toLowerCase().includes(filter));
      list.replaceChildren();
      for(const [i,value] of items.entries()){
        const item=document.createElement('li');
        item.setAttribute('role','option');item.id='git-option-'+k+'-'+i;item.dataset.index=i;item.setAttribute('aria-selected','false');
        item.textContent=value==='HEAD'?'HEAD · 当前工作区':value;
        list.append(item);
      }
      if(!items.length){close();return;}
      list.hidden=false;index=-1;editor.removeAttribute('aria-activedescendant');
      editor.setAttribute('aria-expanded','true');toggle.setAttribute('aria-expanded','true');
    }
    function pick(i){
      const value=items[i];if(!value)return;
      editor.value=value;
      pickers[k].selected=value==='HEAD'?'HEAD':'refs/remotes/'+catalogs[k].remote+'/'+value;
      close();editor.focus();
      if(f.dv.value.trim()&&f.rtl.value.trim())check();
    }
    toggle.onclick=()=>{if(!list.hidden){close();editor.focus();return;}editor.focus();open(true);};
    list.onmousedown=e=>e.preventDefault();
    list.onclick=e=>{const li=e.target.closest('[data-index]');if(li)pick(Number(li.dataset.index));};
    wrap.onfocusout=e=>{if(!wrap.contains(e.relatedTarget))close();};
    editor.onkeydown=e=>{
      if(e.key==='/')e.stopPropagation();
      if(e.key==='Escape'&&!list.hidden){e.preventDefault();e.stopPropagation();close();}
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault();if(list.hidden)open(true);
        if(items.length)highlight(e.key==='ArrowDown'?Math.min(index+1,items.length-1):index<0?items.length-1:Math.max(0,index-1));
      }
      if(e.key==='Enter'){
        e.preventDefault();
        if(!list.hidden&&index>=0)pick(index);
        else{close();if(f.dv.value.trim()&&f.rtl.value.trim())check();}
      }
    };
    return {toggle,selected:'',filter:()=>open(false),refresh:()=>{if(!list.hidden)open(showAll);}};
  }
  async function loadBranches(){
    let lists={};
    try{lists=await opsRequest('git-launch',{mode,action:'branches'});}catch{}
    if(!alive())return;
    for(const k of repos){
      const list=lists[k];
      if(list?.available&&list.remote&&Array.isArray(list.branches))catalogs[k]=list;
      const note=f[k].closest('.git-picker').querySelector('.git-list-note');
      note.textContent=catalogs[k]?'':'远端分支清单暂不可用，可输入 HEAD 或提交号。';
      pickers[k].refresh();
    }
  }
  form.oninput=e=>{
    if(sending||done)return;
    request='';
    if(e.target===f.dv||e.target===f.rtl){
      generation++;checking=false;clearTimeout(checkTimer);clearPlan();
      msg.textContent=full?'请重新锁定版本并读取范围。':'版本输入已变更，请重新核对。';
      if(!full){
        const k=e.target.name,value=e.target.value.trim();
        pickers[k].selected='';pickers[k].filter();
        if(value==='HEAD'||/^[0-9a-f]{40}$/i.test(value)||catalogs[k]?.branches.includes(value)){
          checkTimer=setTimeout(()=>{if(f.dv.value.trim()&&f.rtl.value.trim())check();},650);
        }
      }
    }else drawScope();
    controls();
  };
  preview.onclick=()=>check();
  if(update)update.onclick=()=>check('update',null,'',plan.selection);
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!plan||submit.disabled)return;
    sending=true;controls();
    request||=crypto.randomUUID().replaceAll('-','');
    const locked={dv:plan.dv,rtl:plan.rtl};
    msg.textContent=full?'正在提交…':'正在复核远端版本并提交…';
    try{
      const choice={cores:Number(f.cores.value),...(full?{}:{refs:plan.selection,check:plan.check,keepCurrent:Boolean(mismatch()&&f.keep.checked)})};
      await sim.ready;
      const r=await opsRequest('git-launch',{mode,action:'submit',workspace:plan.workspace,...locked,...choice,name:f.batch.value,manifest:f.manifest.value,request,simulation:sim.value()});
      if(alive()){done=true;msg.textContent='已提交 Slurm 作业 #'+r.job;}
    }catch(err){
      if(!alive())return;
      if(!full&&err.status===409&&err.message.startsWith('版本核对')){
        sending=false;
        await check('preview',locked,err.message+' ',plan.selection);
      }else msg.textContent=err.message;
    }finally{if(alive()){sending=false;controls();}}
  };
  if(full)controls();
  else{for(const k of repos)pickers[k]=setupPicker(k);check();loadBranches();}
}
function opsTime(stamp){
  return new Date(stamp*1000).toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});
}
function opsTable(head,rows){
  return '<div class="scroll"><table><thead><tr>'+head.map(h=>'<th>'+escapeHtml(h)+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function recentTaskInfo(r,source){
  const command=String(r.command||''),words=command.trim().split(/\s+/);
  const cgen=words[0]==='cgen'&&['sim','sim_batch','sim_only','run','gen','run_batch'].includes(words[1]);
  const single=words[0]==='case-run'&&words[1]==='single';
  const name=(cgen||single)&&words[2]?words[2]:command||'未记录任务名';
  const kind=cgen&&words[1].endsWith('_batch')?'Batch':cgen||single?'单 Case':'';
  return '<div class="w3-task-name">'+escapeHtml(name)+'</div><div class="w3-task-meta">'+
    '<span class="w3-job">'+escapeHtml(r.job?'#'+r.job:'未分配作业号')+'</span><span>'+escapeHtml(r.owner)+'</span>'+
    (kind?'<span class="w3-task-kind">'+kind+'</span>':'')+'</div>'+
    (command&&command!==name?'<code class="w3-task-command">'+escapeHtml(command)+'</code>':'')+
    (source?'<div class="w3-task-source">'+source+'</div>':'');
}
function recentTaskTime(stamp){
  const [date,time]=opsTime(stamp).split(' ');
  return '<span class="w3-task-time">'+escapeHtml(date)+'<small>'+escapeHtml(time||'')+'</small></span>';
}
function recentTaskTable(head,rows,label='最近回归任务'){
  const columns=['task','cores','state','progress','diagnosis','time','actions'];
  return '<div class="w3-runs"><table aria-label="'+escapeHtml(label)+'"><colgroup>'+columns.map(c=>'<col class="w3-col-'+c+'">').join('')+
    '</colgroup><thead><tr>'+head.map((h,i)=>'<th scope="col" class="w3-cell-'+columns[i]+'">'+escapeHtml(h)+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map((cell,i)=>'<td class="w3-cell-'+columns[i]+'" data-label="'+escapeHtml(head[i])+'">'+
      (i===6?'<div class="w3-task-actions">'+cell+'</div>':cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function initialAnalysis(a,open=false,key=''){
  if(!a?.finding)return '';
  const facts=(a.facts||[]).map(f=>'<li>'+escapeHtml(f)+'</li>').join('');
  return '<details class="run-analysis" data-run="'+escapeHtml(key)+'"'+(open?' open':'')+'><summary>初步定位分析</summary>'+
    '<small>'+escapeHtml(a.source)+'</small><p>'+escapeHtml(a.finding)+'</p>'+(facts?'<ul>'+facts+'</ul>':'')+
    (a.check?'<p><strong>建议核对</strong> '+escapeHtml(a.check)+'</p>':'')+'</details>';
}
function runDiagnosisCell(d,open=false,key=''){
  if(!d)return '—';
  return '<div class="run-diagnosis">'+(d.stage?'<strong>'+escapeHtml(d.stage)+'</strong>':'')+
    (d.reason?'<span>'+escapeHtml(d.reason)+'</span>':'')+'<small>DUT '+escapeHtml(d.dut)+'</small>'+initialAnalysis(d.analysis,open,key)+'</div>';
}
function failureDialog(r){
  dialog('失败分析 · '+(r.job||r.request),'<label>失败实例 <select id="failure-case"><option value="0">首个失败实例</option></select></label><p id="failure-message" role="status"></p><pre id="failure-facts" style="white-space:pre-wrap"></pre><button class="btn" id="failure-queue">加入分析 / 重新核对</button> <button class="btn" id="failure-read">刷新</button> <button class="btn" id="failure-replay" hidden>用原版本与原种子补跑</button>');
  const cases=$('failure-case'),message=$('failure-message'),facts=$('failure-facts'),replay=$('failure-replay');
  const form=document.createElement('form');
  form.innerHTML='<label>补充证据 <select name="kind"><option>设计文档</option><option>源码差异</option><option>波形</option><option>日志</option></select></label> <label>来源与观察结果 <input name="body" required maxlength="2000" placeholder="文档章节、文件行号或波形路径"></label> <button class="btn">保存到本次分析</button>';
  replay.after(form);
  let generation=0;
  async function update(action,extra={}){
    const serial=++generation,occurrence=Number(cases.value);
    try{
      const v=await opsRequest('failure-review',{request:r.request,occurrence,action,...extra});
      if(serial!==generation||!message.isConnected)return;
      const data=v.data||{},a=data.diagnosis||r.diagnosis||{};
      if(data.choices?.length){cases.replaceChildren(...data.choices.map((x,i)=>new Option((i+1)+' · '+x.name+' '+x.command,i)));cases.value=occurrence}
      message.textContent=[({new:'未建立待办',queued:'已入队',active:'正在分析',waiting:'待补证',ready:'分析就绪',running:'正在补证'})[v.state],v.message,v.job?'补证作业 #'+v.job:''].filter(Boolean).join(' · ');
      replay.hidden=!data.replay||!!v.job;
      form.hidden=v.state==='new';
      facts.textContent=[a.stage,a.reason,data.failure,a.analysis?.finding,
        data.versions?'DV / RTL\n'+data.versions.join('\n'):'',
        data.seeds?'种子：'+Object.entries(data.seeds).map(([k,v])=>k+'='+v).join(' '):'',
        data.history?'同 Case 历史：'+(data.history.map(j=>'#'+j.job+' '+j.result).join('、')||'无历史记录'):'',
        ...Object.entries(data.changes||{}).map(([k,files])=>k+' 相对最近通过版本的差异：\n'+(files.join('\n')||'无')),
        data.sceneDiff?'Scene 定义差异\n'+data.sceneDiff:'',
        ...(v.notes||[]).map(n=>n.kind+' · '+opsTime(n.stamp)+'\n'+n.body),
        data.followup?'补证结果：'+(data.followup.result||data.followup.state):''].filter(Boolean).join('\n\n');
      if(action==='evidence')form.elements.body.value='';
    }catch(e){if(serial===generation)message.textContent=e.message}
  }
  cases.onchange=()=>update('get');$('failure-queue').onclick=()=>update('queue');$('failure-read').onclick=()=>update('get');
  replay.onclick=()=>{if(confirm('按原双仓版本与原种子提交一笔补证作业？'))update('replay')};
  form.onsubmit=e=>{e.preventDefault();update('evidence',{id:crypto.randomUUID().replaceAll('-',''),kind:form.elements.kind.value,body:form.elements.body.value})};
  update('get');
}
function mountOperations(page){
  const panel=$('catalog-panels');
  if(!panel)return;
  const plan=page==='plan', recent=page==='w3', admin=document.body.dataset.role==='admin';
  const history=page==='history';
  const mergedTasks=recent||page==='tasks';
  const filters=page==='mine'?'':'<label>显示 <select id="ops-scope"><option value="mine">我的任务</option><option value="all">所有人的任务</option></select></label>';
  const node=id=>panel.querySelector('#'+id);
  panel.innerHTML=(recent?'<div id="ops-preview"></div>':'')+section(plan?'工作台定时任务':recent?'最近回归任务':history?'运行历史':page==='mine'?'我的任务':'任务列表',
    plan?'plan':'list','<div id="ops-rows"></div><p class="empty" role="status" id="ops-status"></p>',
    plan?'<button id="ops-new" class="btn">新建定时任务</button>':filters+(page==='tasks'?'<button id="ops-adopt" class="btn">接管我的 Slurm 作业</button>':''))+(plan?'<div id="ops-native"></div>':'');
  if(mergedTasks)node('ops-rows').closest('section').classList.add('w3-recent');
  const head=history?['提交人','Slurm ID','用例 / 批次','工作区','核数','Slurm 状态','执行进度','提交时间','结果','运行诊断','详情']:mergedTasks?['任务信息','核数','状态','进度 / 结果','运行诊断','提交时间','操作']:
    ['提交人','Slurm ID','用例 / 批次','核数','状态','进度 / 结果','运行诊断','提交时间','操作'];
  let seq=0,entries=[],busy=false,note='';
  function taskTable(data){
    const open=new Set(Array.from(node('ops-rows').querySelectorAll('.run-analysis[open]'),d=>d.dataset.run));
    const expanded=new Set(Array.from(node('ops-rows').querySelectorAll('.sv-group[open]'),d=>d.dataset.plan));
    entries=recent?groupScheduleRows(data.rows).slice(0,10).flatMap(r=>r.type==='schedule'?r.rounds:[r]):data.rows;
    const rows=entries.map((r,i)=>{
      const key=r.owner+'/'+r.request,diagnosis=runDiagnosisCell(r.diagnosis,open.has(key),key);
      const source=r.schedule?'<small class="empty">定时计划 · '+escapeHtml(r.schedule.title)+(r.schedule.ordinal?' · 第 '+r.schedule.ordinal+' 轮':'')+'</small>':'';
      const btn=(action,label)=>'<button type="button" class="btn" data-op="'+action+'" data-row="'+i+'">'+label+'</button>';
      const controls=[];
      if(r.job||r.diagnosis)controls.push(r.mine?link('run/'+r.request,'详情'):btn('details','详情'));
      if(r.mine&&r.finished&&r.result==='FAIL')controls.push(btn('review','失败分析'));
      if(history)return [escapeHtml(r.owner),escapeHtml(r.job||'—'),escapeHtml(r.command),escapeHtml(r.repo||'—'),
        escapeHtml(r.cores),escapeHtml(r.state),jobProgress(r),escapeHtml(opsTime(r.time)),escapeHtml(r.result||'无判定'),diagnosis,controls.join(' ')];
      if(r.manage&&r.job&&!r.finished)controls.push(btn('stop','停止'));
      if(r.manage&&r.job&&recent)controls.push(btn('delete','删除'));
      if(mergedTasks)return [recentTaskInfo(r,source),escapeHtml(r.cores),'<span class="w3-task-state" data-state="'+escapeHtml(r.state)+'" data-result="'+escapeHtml(r.result||'')+'">'+escapeHtml(r.state)+'</span>',
        r.caseProgress?jobProgress(r):r.result?escapeHtml(r.result):jobProgress(r),diagnosis,recentTaskTime(r.time),controls.join('')];
      return [escapeHtml(r.owner),escapeHtml(r.job||'—'),escapeHtml(r.command)+(source?'<br>'+source:''),escapeHtml(r.cores),escapeHtml(r.state),
        r.caseProgress?jobProgress(r):r.result?escapeHtml(r.result):jobProgress(r),diagnosis,escapeHtml(opsTime(r.time)),controls.join(' ')];
    });
    const rendered=new Map(entries.map((r,i)=>[r,rows[i]]));
    const grouped=groupScheduleRows(entries),plain=grouped.filter(r=>r.type!=='schedule');
    const table=mergedTasks?(head,rows)=>recentTaskTable(head,rows,recent?'最近回归任务':'任务列表'):opsTable;
    node('ops-rows').innerHTML=rows.length?(plain.length?table(head,plain.map(r=>rendered.get(r))):'')+grouped.filter(r=>r.type==='schedule').map(g=>scheduleGroupHtml(g,table(head,g.rounds.map(r=>rendered.get(r))),expanded.has(g.schedule.id))).join(''):'<p class="empty">'+(data.offline.length?'未取得任务记录。':'暂无符合条件的任务。')+'</p>';
    return data.offline.length?'执行端暂不可用，显示已同步快照：'+data.offline.join('、'):data.updating?'正在后台更新任务，先显示已同步快照。':'';
  }
  const states={draft:'草稿',paused:'已暂停后续轮次',waiting:'待执行',running:'本轮运行中',dispatching:'正在提交',blocked:'未执行 / 待处理',finished:'已完成',cancelled:'已停止后续轮次'};
  function planTable(data){
    entries=data;
    const rows=data.map((r,i)=>{
      const rule=r.repeat==='rounds'?'连续 '+r.limit_count+' 轮':r.repeat==='always'?'Always online · 每轮更新双仓':r.repeat==='once'?'仅一次':r.repeat==='count'?'每日，共 '+r.limit_count+' 次':'每日，至 '+r.until_day+'（含当日）';
      const controls=['<button class="btn" data-op="events" data-row="'+i+'">执行记录</button>'];
      controls.push('<button class="btn" data-op="copy" data-row="'+i+'">复制配置</button>');
      for(const [op,label] of ({draft:[['edit','编辑'],['activate','启用']],waiting:[['pause','暂停']],running:[['pause','暂停后续']],paused:[['resume','恢复']]}[r.status]||[]))
        controls.push('<button class="btn" data-op="'+op+'" data-row="'+i+'">'+label+'</button>');
      if(r.status==='blocked')controls.push('<button class="btn" data-op="retry" data-row="'+i+'">重试</button>');
      if(['blocked','waiting','draft','paused','running'].includes(r.status))controls.push('<button class="btn" data-op="cancel" data-row="'+i+'">停止计划</button>');
      return [r.owner,[r.spec.title,r.spec.name].filter(Boolean).join(' · '),opsTime(r.due),[r.spec.days?.map(d=>'周'+'日一二三四五六'[d]).join('、')||rule,r.spec.onChange?'变更时提交':'',r.spec.weeklyFull?'每周附加全量':''].filter(Boolean).join(' · '),String(r.done),states[r.status]||r.status,r.job||'—',r.message||'—'].map(escapeHtml).concat(controls.join(' '));
    });
    node('ops-rows').innerHTML=rows.length?opsTable(['创建人','配置 / Batch','计划时间（北京）','回归策略','已完成轮数¹','状态','最近作业','说明','操作'],rows)+'<p class="empty">¹ 连续策略统计完成轮数；旧每日计划统计提交次数。暂停或停止计划不终止正在运行的作业。</p>':'<p class="empty">暂无工作台定时任务。可为不同 Batch 分别创建配置，独立排期、并行运行。</p>';
    return '';
  }
  async function refresh(){
    const current=++seq,scope=node('ops-scope')?.value||'mine';
    try{
      const data=await opsRequest(plan?'plans':(recent?'schedule-overview':history?'history':'tasks')+'?scope='+scope);
      if(!panel.isConnected||seq!==current)return;
      if(recent)node('ops-preview').innerHTML=section('项目已有定时回归','plan',scheduleOverviewHtml(data),link('plan','管理定时任务'));
      const warning=plan?planTable(data):taskTable(data);
      node('ops-status').textContent=[note,warning].filter(Boolean).join(' · ');
    }catch(e){if(panel.isConnected&&seq===current)node('ops-status').textContent=e.message}
  }
  if(node('ops-scope'))node('ops-scope').onchange=()=>{entries=[];node('ops-rows').textContent='读取中…';refresh()};
  if(node('ops-new'))node('ops-new').onclick=()=>scheduleDialog(admin,refresh);
  if(node('ops-adopt'))node('ops-adopt').onclick=async()=>{
    const job=prompt('输入本人 Slurm 作业号');if(!job)return;
    try{const r=await opsRequest('adopt-job',{job:job.trim()});note='已接管作业 #'+r.job;await refresh()}
    catch(e){node('ops-status').textContent=e.message}
  };
  panel.addEventListener('click',async e=>{
    const btn=e.target.closest('[data-op]');if(!btn||busy)return;
    const r=entries[Number(btn.dataset.row)],op=btn.dataset.op;if(!r)return;
    if(op==='review'){failureDialog(r);return}
    if(op==='edit'){scheduleDialog(admin,refresh,r);return}
    if(op==='copy'){scheduleDialog(admin,refresh,r,true);return}
    if(op==='events'){
      try{const data=await opsRequest('plan-events?id='+r.id);dialog('计划执行记录',data.length?opsTable(['窗口 / 轮次','事件','说明','作业 / 当前结果'],data.map(x=>[x.kind.startsWith('轮次')?'第 '+x.due+' 轮':opsTime(x.due),x.kind,x.detail].map(escapeHtml).concat(x.request&&x.kind==='轮次完成'?link('run/'+x.request+'?view=export&owner='+encodeURIComponent(r.owner),'#'+x.job)+' · '+escapeHtml(x.result||x.state||'待同步'):escapeHtml(x.job||'—')))):'<p>暂无执行记录。</p>')}
      catch(err){node('ops-status').textContent=err.message}return
    }
    if(op==='details'){
      dialog('任务详情','<dl>'+[['提交人',r.owner],['作业 ID',r.job||'未分配'],['运行命令',r.command],['Slurm 状态',r.state],['结果',r.result||'未判定']].map(([k,v])=>'<dt>'+escapeHtml(k)+'</dt><dd>'+escapeHtml(v)+'</dd>').join('')+'</dl><section id="ops-case-progress"></section>'+runDiagnosisCell(r.diagnosis,true));
      if(r.caseProgress){
        const host=$('ops-case-progress'),update=createCaseProgress(host),modal=host.closest('dialog');let timer;
        const refreshCases=async()=>{
          if(!host.isConnected||!modal?.open)return;
          try{const data=await opsRequest('case-progress?'+new URLSearchParams({owner:r.owner,request:r.request}));if(host.isConnected)update(data.caseProgress)}
          catch(e){if(host.isConnected)host.textContent=e.message}
          if(host.isConnected&&modal.open)timer=setTimeout(refreshCases,10000);
        };
        modal.addEventListener('close',()=>clearTimeout(timer),{once:true});refreshCases();
      }
      return;
    }
    const desc=op==='delete'?(r.finished?'移除已结束任务记录':'停止作业，确认结束后删除任务记录'):op==='stop'?'停止此 Slurm 作业':({cancel:'取消后续计划',activate:'启用此版计划',pause:'暂停此计划',resume:'恢复此计划',retry:'重试本次计划'})[op];
    const needsUid=plan&&['activate','resume','retry'].includes(op)&&r.currentUid!=null&&r.currentUid!==r.uid;
    if(!confirm(desc+'？\n'+r.owner+' · '+(r.spec?.name||r.command)+' · '+(r.job||opsTime(r.due))+
        (needsUid?'\n确认以后使用当前绑定的 Fastone 身份（UID '+r.currentUid+'）执行此计划？':'')))return;
    busy=true;btn.disabled=true;
    try{
      const result=plan?await opsRequest('plan-action',{id:r.id,action:op,revision:r.revision,...(needsUid?{confirmUid:r.currentUid}:{})}):await opsRequest('stop',{owner:r.owner,request:r.request,remove:op==='delete'});
      note=result.message||(op==='delete'?'已移除任务记录。':'计划已更新。');await refresh();
    }catch(error){if(node('ops-status'))node('ops-status').textContent=error.message}
    finally{busy=false;btn.disabled=false}
  });
  const ticker=setInterval(()=>{if(!busy)refresh()},10000);
  stopFrame=()=>{++seq;clearInterval(ticker)};refresh();
}
function scheduleDialog(admin,refresh,existing,copy=false){
  const start=new Date(Date.now()+8*3600000+600000).toISOString().slice(0,16);
  const field=(label,input)=>'<label>'+label+input+'</label>';
  const repeat=field('回归策略','<select name="repeat"><option value="rounds">跑指定轮数（1 轮 / N 轮）</option>'+(admin?'<option value="always">Always online · 持续回归</option><option value="count">每日，按次数结束</option><option value="until">每日，按日期结束</option>':'')+'<option value="once">一次定时提交（兼容单 Case）</option></select>')+
    '<label id="op-count">总轮数（含首次）<input type="number" name="count" min="1" max="10000" value="1"></label><label hidden id="op-until">截止日期（含当天）<input type="date" name="until"></label>';
  dialog(copy?'复制回归配置':existing?'编辑回归配置':'新建定时回归','<form id="ops-form" class="ops-form">'+field('配置名称','<input name="title" maxlength="100" placeholder="例如：TS 每晚验证">')+field('首次执行时间（北京时间）','<input type="datetime-local" name="start" value="'+start+'" required>')+
    repeat+field('Fastone 工作区','<input name="repo" value="~/proj_lsf/ai_core/dv_bachcore" required>')+
    field('分区','<input name="partition" maxlength="128" placeholder="使用默认分区">')+
    field('代码来源','<select name="source"><option value="local">个人工作区（包含本地修改）</option>'+(admin?'<option value="git">每轮读取 Git 双仓最新版本</option>':'')+'</select>')+
    '<div id="op-git" hidden>'+field('DV 分支','<input name="dvBranch" value="HEAD" maxlength="200">')+field('RTL 分支','<input name="rtlBranch" value="HEAD" maxlength="200">')+'<small>HEAD 表示当前跟踪分支；也可填写分支名。只更新每轮独立目录，不 pull 或覆盖个人工作区。Git 回归使用 compute 分区。</small></div>'+
    field('类型','<select name="mode"><option value="sim_batch">批次</option><option value="sim">单个 Case</option></select>')+
    field('Case / Batch 名称','<input name="name" list="op-batches" required maxlength="128"><datalist id="op-batches"></datalist>')+'<button type="button" id="op-load" class="btn">读取工作区批次</button>'+field('仿真目录（选填）','<input name="rsim" maxlength="128">')+
    field('申请 CPU 核数','<input type="number" name="cores" min="1" max="64" value="2" required>')+'<div data-sim-editor></div>'+
    (admin?'<fieldset id="op-week" hidden><legend>执行星期（默认每天）</legend>'+Array.from('日一二三四五六',(v,i)=>'<label><input type="checkbox" name="day" value="'+i+'">周'+v+'</label>').join('')+
      '<label><input type="checkbox" name="onChange">双仓或配置变化时提交</label><label><input type="checkbox" name="weeklyFull">每周追加一次全量 all</label></fieldset>':'')+
    '<p class="empty">每套配置独立计轮；上轮结束后启动下轮，不同配置可并行。每轮结果、失败关键日志、版本和复现命令持续归档；每套配置只保留最新完成轮的仿真文件，新轮运行期间保留上一轮，归档失败不清理。手动保留的轮次除外；暂停只影响后续轮次。</p>'+
    '<button class="btn" type="submit">'+(existing&&!copy?'保存草稿修改':'启用计划')+'</button>'+(!existing||copy?'<button class="btn" type="submit" value="draft">存为草稿</button>':'')+'<p id="ops-form-msg" role="status"></p></form>');
  const f=$('ops-form'),fields=f.elements;
  if(!existing){
    const touched=new Set();f.addEventListener('input',e=>touched.add(e.target.name));
    fetch('/api/environment',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(d=>{
      if(d?.binding&&f.isConnected)for(const key of ['repo','partition','cores']){
        if(!touched.has(key))fields[key].value=d.defaults[key];
      }
      if(f.isConnected)sim.update();
    }).catch(()=>{});
  }
  function strategy(){
    const continuous=['rounds','always'].includes(fields.repeat.value),always=fields.repeat.value==='always';
    for(const key of ['count','until']){const active=fields.repeat.value===key||key==='count'&&fields.repeat.value==='rounds';$('op-'+key).hidden=!active;fields[key].required=active}
    if(admin)$('op-week').hidden=!['count','until'].includes(fields.repeat.value);
    if(always)fields.source.value='git';if(!continuous)fields.source.value='local';fields.source.disabled=always||!continuous;
    if(continuous)fields.mode.value='sim_batch';fields.mode.disabled=continuous;
    $('op-git').hidden=fields.source.value!=='git';
    if(fields.source.value==='git')fields.partition.value='compute';
  }
  fields.repeat.onchange=strategy;fields.source.onchange=strategy;
  if(existing){
    fields.partition.value=existing.spec.partition||'';
    for(const k of ['name','repo','mode','rsim','cores'])fields[k].value=existing.spec[k];
    fields.title.value=existing.spec.title||existing.spec.name;
    fields.source.value=existing.spec.source||'local';
    for(const key of ['dvBranch','rtlBranch'])fields[key].value=existing.spec[key]||'HEAD';
    fields.start.value=copy?start:new Date((existing.first+28800)*1000).toISOString().slice(0,16);
    fields.repeat.value=existing.repeat;fields.count.value=existing.limit_count;fields.until.value=existing.until_day;
    if(admin){
      for(const el of f.querySelectorAll('[name=day]'))el.checked=existing.spec.days?.includes(Number(el.value));
      for(const k of ['onChange','weeklyFull'])fields[k].checked=!!existing.spec[k]}
  }
  strategy();
  $('op-load').onclick=async()=>{
    try{const r=await fetch('/api/regression-options?'+new URLSearchParams({repo:fields.repo.value}),{cache:'no-store'}),d=await r.json();if(!r.ok)throw Error(d.message||'读取失败');
      $('op-batches').replaceChildren(...['all',...(d.batches||[])].filter((v,i,a)=>a.indexOf(v)===i).map(n=>new Option(n,n)));$('ops-form-msg').textContent='已读取工作区批次；Git 运行前会按锁定版本重新校验。';
    }catch(e){$('ops-form-msg').textContent=e.message}
  };
  const sim=simulationEditor(f.querySelector('[data-sim-editor]'),()=>fields.mode.value,()=>fields.cores.value,{initial:existing?.spec.simulation});
  f.addEventListener('input',()=>sim.update());f.addEventListener('change',()=>sim.update());
  let submission=null;
  f.oninput=()=>{submission=null};
  f.onsubmit=async e=>{
    e.preventDefault();const btn=e.submitter;btn.disabled=true;
    const b=Object.fromEntries(new FormData(f));b.cores=Number(b.cores);b.count=Number(b.count);b.repeat||='once';
    b.mode=fields.mode.value;b.source=fields.source.value;
    submission||=crypto.randomUUID().replaceAll('-','');b.id=submission;
    b.draft=!!existing&&!copy||e.submitter?.value==='draft';
    if(existing&&!copy){b.id=existing.id;b.revision=existing.revision}
    const daily=['count','until'].includes(b.repeat);b.days=daily?new FormData(f).getAll('day').map(Number):[];
    for(const k of ['onChange','weeklyFull'])b[k]=daily&&!!fields[k]?.checked;
    try{await sim.ready;b.simulation=sim.value();await opsRequest('plans',b);$('modal').close();refresh()}catch(error){$('ops-form-msg').textContent=error.message}finally{btn.disabled=false}
  };
}
