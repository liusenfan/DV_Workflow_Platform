async function mountNativeRegression(){
  const host=document.getElementById('native-regression');
  if(!host)return;
  const params=new URLSearchParams(location.hash.split('?')[1]),project=params.get('scope')==='project';
  const controller=new AbortController(),active=()=>host.isConnected&&!controller.signal.aborted;
  stopFrame=()=>controller.abort();
  let environment=null;
  if(!project){
    host.innerHTML='<p class="nreg-empty" role="status">正在读取个人执行环境…</p>';
    try{
      environment=await readWorkbenchEnvironment(null,controller.signal);
      if(!active())return;
      updateExecutorState(environment);
    }catch(error){
      if(active()){
        host.innerHTML='<p role="status">'+escapeHtml(error.message)+'</p><div class="nreg-actions"><button class="btn" type="button">重试</button><a class="btn" href="'+escapeHtml(environmentHref(location.hash))+'">查看环境配置</a></div>';
        host.querySelector('button').onclick=()=>{controller.abort();mountNativeRegression();};
      }
      return;
    }
  }
  const personal=Boolean(environment?.binding?.online),defaults=personal?environment.defaults:null;
  host.innerHTML=`
    <section class="nreg-config">
      <div class="nreg-heading"><h2>提交配置</h2><span class="nreg-user"></span></div>
      <form class="nreg-form">
        <label class="nreg-wide">Fastone 工作区<input name="repo" required maxlength="400" value="~/proj_lsf/ai_core/dv_bachcore"></label>
        <label>回归类型<select name="mode"><option value="sim">单个 Case</option><option value="sim_batch">命名 Batch</option></select></label>
        <div class="nreg-name"><label for="nreg-name-input">Case / Batch 名称</label>
          <div class="nreg-combo"><input id="nreg-name-input" name="name" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="nreg-options" required autocomplete="off" spellcheck="false" maxlength="128" placeholder="输入关键字筛选"><button type="button" class="nreg-open" aria-label="展开名称候选" aria-controls="nreg-options" aria-expanded="false">▾</button></div>
          <ul id="nreg-options" role="listbox" aria-label="名称候选" hidden></ul>
        </div>
        <label>提交分区<select name="partition" required><option value="">读取中…</option></select></label>
        <label>申请 CPU 核数<input name="cores" type="number" min="1" max="64" step="1" value="1" required></label>
        <label class="nreg-wide">仿真目录（选填）<input name="rsim" placeholder="使用项目默认目录" spellcheck="false" maxlength="128"></label>
        <div data-sim-editor></div>
        <div class="nreg-hint nreg-wide" role="status"></div>
        ${!project&&!personal?'<div class="nreg-actions nreg-wide"><a class="btn" href="'+escapeHtml(environmentHref(location.hash))+'">配置个人执行环境</a></div>':''}
        <div class="nreg-preview nreg-wide" aria-live="polite"><code></code><span></span></div>
        <div class="nreg-actions nreg-wide"><button class="btn" type="submit" disabled>提交到 Fastone</button><div class="nreg-result" role="status"></div></div>
      </form>
    </section>
    <section class="nreg-history">
      <div class="nreg-heading"><h2>我的最近提交</h2><a href="#/resources?node=compute-1">查看计算节点作业</a></div>
      <div class="nreg-list" aria-live="off"></div>
    </section>`;
  const find=s=>host.querySelector(s);
  const form=find('.nreg-form'),f=form.elements,name=f.namedItem('name');
  const sim=simulationEditor(find('[data-sim-editor]'),()=>f.mode.value,()=>f.cores.value,{signal:controller.signal});
  form.addEventListener('input',()=>sim.update());form.addEventListener('change',()=>sim.update());
  const dropdown=find('.nreg-open'),list=find('#nreg-options'),submit=find('[type=submit]'),message=find('.nreg-result');
  const submitFields=Array.from(form.elements),escape=value=>escapeHtml(String(value??''));
  let catalog=null,ticket=0,timer,lookup=null,optionMessage='',defaultCores=true;
  let busy=false,accepted=false,recentReading=false,recentKnown=false,index=-1;
  let request='',lookupFailed=false;
  const commandView=find('.nreg-preview code'),allocation=find('.nreg-preview span'),hint=find('.nreg-hint');
  if(defaults)f.repo.value=defaults.repo;
  find('.nreg-user').textContent=personal?environment.binding.account:'项目配置预览';
  find('.nreg-list').textContent=personal?'正在读取提交记录…':environment?.binding?'个人执行端离线。':'连接个人执行端后可查看提交记录。';
  f.rsim.pattern='[A-Za-z][A-Za-z0-9_.\\-]*';
  const names=()=>catalog?.[f.mode.value==='sim'?'cases':'batches']||[];
  const minimum=()=>1;
  const startingCores=()=>Math.max(minimum(),defaults?.cores??(f.mode.value==='sim'?catalog?.singleCores:1)??1);
  async function read(path,opts={}){
    const response=await fetch(path,{cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]),...opts});
    const data=await response.json().catch(()=>null);
    if(!response.ok||!data)throw Error(data?.message||'请求未完成（HTTP '+response.status+'）。');
    return data;
  }
  function repaint(){
    sim.update();
    const value=name.value.trim(),partition=f.partition.value,cores=f.cores;
    const min=minimum(),limit=catalog?.partitions.find(p=>p.name===partition)?.maxCores||64;
    cores.min=String(min);cores.max=String(limit);
    const listed=names().includes(value);
    name.setCustomValidity(catalog&&value&&!listed?'请选择当前工作区中的完整名称。':'');
    const notes=[];
    if(optionMessage)notes.push(optionMessage);
    if(catalog&&f.mode.value==='sim_batch'){
      notes.push('Batch 的 GEN/REF、RTL 并发默认跟随申请核数，可在「更多配置」中手动设置 PROC。');
      if(catalog.batchRoute?.partition)notes.push('CGen 指定 '+[catalog.batchRoute.partition,catalog.batchRoute.node].filter(Boolean).join(' / ')+'。');
    }
    if(catalog&&!partition)notes.push(f.partition.options.length>1?'请从当前工作区可用的分区中选择。':'当前没有可选的提交分区。');
    if(catalog&&cores.valueAsNumber>limit)notes.push('当前分区单笔作业最多 '+limit+' 核。');
    if(!personal)notes.push(project?'当前显示项目工作区配置。':environment?.binding?'个人执行端离线，恢复连接后可提交回归。':'请绑定本人的 Fastone 账号，再提交回归。');
    hint.textContent=notes.join(' ');
    commandView.textContent=['cgen',f.mode.value,value||'<名称>',...(f.rsim.value.trim()?['rsim='+f.rsim.value.trim()]:[])].join(' ');
    allocation.textContent=(partition||'待选分区')+' · '+(cores.value||'—')+' 核';
    submit.disabled=busy||accepted||!personal||!catalog?.personal||!listed||!form.checkValidity();
  }
  function setPartitions(prev=f.partition.value){
    const required=f.mode.value==='sim_batch'&&catalog?.batchRoute?.partition;
    const items=catalog?.partitions.filter(p=>!required||required===p.name)||[];
    f.partition.replaceChildren(...(items.length?items.map(p=>new Option(p.name,p.name)):[new Option('无可用分区','')]));
    if(items.some(p=>p.name===prev))f.partition.value=prev;
    else if(prev&&items.length&&!required){
      const choice=new Option('请选择可用分区','');choice.disabled=true;
      f.partition.prepend(choice);f.partition.value='';
    }
  }
  function closeList(){
    list.hidden=true;index=-1;name.removeAttribute('aria-activedescendant');
    for(const el of [name,dropdown])el.setAttribute('aria-expanded','false');
  }
  function openList(all){
    if(!catalog||busy)return closeList();
    const needle=all?'':name.value.trim().toLowerCase();
    const matches=names().filter(value=>value.toLowerCase().includes(needle));
    list.replaceChildren(...matches.map((value,i)=>{
      const li=document.createElement('li');li.id='nreg-option-'+i;li.dataset.value=value;
      li.setAttribute('role','option');li.setAttribute('aria-selected','false');
      li.textContent=value==='all'&&f.mode.value==='sim_batch'?'all · CGen 内建全量':value;return li;
    }));
    if(!matches.length){const li=document.createElement('li');li.textContent='没有匹配的名称';list.append(li);}
    index=-1;name.removeAttribute('aria-activedescendant');list.hidden=false;
    for(const el of [name,dropdown])el.setAttribute('aria-expanded','true');
  }
  function pick(li){
    if(!li?.hasAttribute('data-value'))return;
    name.value=li.dataset.value;name.dispatchEvent(new Event('input',{bubbles:true}));closeList();
  }
  dropdown.onmousedown=e=>e.preventDefault();
  dropdown.onclick=()=>{const show=list.hidden;name.focus();if(show)openList(true);else closeList();};
  name.onfocus=()=>openList(false);name.onclick=()=>{if(list.hidden)openList(false);};
  find('.nreg-name').onfocusout=e=>{if(!e.currentTarget.contains(e.relatedTarget))closeList();};
  list.onmousedown=e=>e.preventDefault();list.onclick=e=>pick(e.target.closest('[role=option]'));
  name.onkeydown=e=>{
    if(e.key==='Escape'){e.stopPropagation();closeList();return;}
    if(e.key==='Enter'&&!list.hidden){e.preventDefault();pick(list.children[index]);return;}
    if(!['ArrowDown','ArrowUp'].includes(e.key))return;
    e.preventDefault();if(list.hidden)openList(true);
    const rows=list.querySelectorAll('[role=option]');if(!rows.length)return;
    if(index>=0)rows[index].setAttribute('aria-selected','false');
    index=index<0?(e.key==='ArrowDown'?0:rows.length-1):Math.max(0,Math.min(rows.length-1,index+(e.key==='ArrowDown'?1:-1)));
    const row=rows[index];row.setAttribute('aria-selected','true');name.setAttribute('aria-activedescendant',row.id);row.scrollIntoView({block:'nearest'});
  };
  form.addEventListener('keydown',e=>{if(e.key==='/')e.stopPropagation();});
  function loadOptions(){
    const repo=f.repo.value.trim(),version=++ticket,previous=f.partition.value||defaults?.partition||'';
    clearTimeout(timer);lookup?.abort();lookup=new AbortController();
    catalog=null;lookupFailed=false;closeList();f.partition.replaceChildren(new Option('读取中…',''));
    optionMessage=repo?'正在读取工作区配置…':'请输入工作区路径。';repaint();if(!repo)return;
    timer=setTimeout(async()=>{
      try{
        const path=personal?'/api/regression-options':'/api/project-view/regression-options';
        const data=await read(path+'?'+new URLSearchParams({repo}),{signal:AbortSignal.any([lookup.signal,AbortSignal.timeout(20000)])});
        if(!active()||ticket!==version)return;
        catalog=data;optionMessage='';setPartitions(previous);
        if(defaultCores)f.cores.value=startingCores();
        if(document.activeElement===name)openList(false);
      }catch(e){
        if(!active()||ticket!==version)return;
        lookupFailed=true;optionMessage=e.message;f.partition.replaceChildren(new Option('分区不可用',''));
      }
      repaint();
    },220);
  }
  function historyMarkup(rows,states){
    if(!rows.length)return '<p class="nreg-empty">暂无提交记录。</p>';
    return '<div class="nreg-table"><table><thead><tr><th>提交时间（北京）</th><th>作业</th><th>执行命令</th><th>资源</th><th>状态 / 结果</th></tr></thead><tbody>'+
      rows.map(r=>{
        const data=states.get(r.request)||{},time=r.time?new Date(r.time*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';
        const label=r.job?'#'+escape(r.job):escape(r.message||'等待作业号');
        const link=r.job&&/^[a-f0-9]{32}$/.test(r.request)?'<a href="#/run/'+r.request+'">'+label+'</a>':label;
        return '<tr><td>'+escape(time)+'</td><td>'+link+'</td><td><code>'+escape(r.command)+'</code><small>'+escape(r.log||r.repo)+'</small></td><td>'+
          escape(r.partition||'compute')+' · '+escape(r.currentCores??r.cores)+' 核</td><td>'+escape([data.state,data.result].filter(Boolean).join(' · ')||'—')+'</td></tr>';
      }).join('')+'</tbody></table></div>';
  }
  async function history(){
    if(!personal||!active()||recentReading||document.hidden)return;
    recentReading=true;
    try{
      const [recent,states]=await Promise.all([read('/api/regressions'),read('/api/task-catalog').catch(()=>null)]);
      if(!active())return;
      find('.nreg-user').textContent=recent.user;
      find('.nreg-list').innerHTML=historyMarkup(recent.recent,new Map((states?.rows||[]).map(r=>[r.request,r])));
      recentKnown=true;
    }catch(e){if(active()&&!recentKnown)find('.nreg-list').textContent=e.message;}
    finally{recentReading=false;}
  }
  form.oninput=e=>{
    request='';accepted=false;submit.textContent='提交到 Fastone';message.replaceChildren();
    if(e.target===f.repo){name.value='';loadOptions();return;}
    if(e.target===f.mode){name.value='';closeList();if(catalog)setPartitions();if(defaultCores)f.cores.value=startingCores();}
    if(e.target===f.cores)defaultCores=false;
    if(e.target===name)openList(false);
    repaint();
  };
  form.onsubmit=async e=>{
    e.preventDefault();repaint();if(submit.disabled)return;
    const body=Object.fromEntries(new FormData(form));for(const k of ['name','repo','rsim'])body[k]=body[k].trim();
    if(!window.confirm('以 Fastone 账号 '+environment.binding.account+' 提交 '+(body.mode==='sim'?'Case':'Batch')+' '+body.name+'？\n工作区 '+body.repo+'\n分区 '+body.partition+' · '+body.cores+' 核'+(body.rsim?'\n仿真目录 '+body.rsim:'')))return;
    body.cores=Number(body.cores);body.uid=environment.binding.uid;
    try{await sim.ready;body.simulation=sim.value()}catch(e){message.textContent=e.message;return}
    request||=crypto.randomUUID().replaceAll('-','');body.request=request;
    busy=true;closeList();submitFields.forEach(el=>el.disabled=true);message.textContent='正在向 Slurm 提交…';
    try{
      const result=await read('/api/regressions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
      if(!active())return;
      accepted=true;submit.textContent='已提交';
      const a=document.createElement('a');a.href='#/run/'+request;a.textContent='查看作业详情';
      message.textContent='Slurm 已受理 #'+result.job+' · '+result.user+' · '+result.partition+' · '+result.cores+' 核。 ';
      message.append(a);
      if(result.log){const log=document.createElement('small');log.textContent=result.log;message.append(log);}
      history();
    }catch(err){
      if(active())message.textContent=err.message+' 可在计算节点核对；重试相同参数会复用本次提交编号。';
    }finally{
      if(active()){submitFields.forEach(el=>el.disabled=false);busy=false;repaint();}
    }
  };
  loadOptions();history();
  const refresh=setInterval(()=>{if(active()&&!document.hidden){if(lookupFailed)loadOptions();history();}},15000);
  stopFrame=()=>{clearTimeout(timer);clearInterval(refresh);controller.abort();lookup?.abort();};
}
