function environmentHref(origin){
  return '#/config?'+new URLSearchParams({returnTo:origin});
}

function environmentOrigin(){
  const origin=new URLSearchParams(location.hash.split('?')[1]).get('returnTo')||'';
  return /^#\/(cases|local-regression)(?:\?[^#]*)?$/.test(origin)?origin:'';
}

async function readWorkbenchEnvironment(body,signal){
  const options={cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(body?45000:20000)])};
  if(body)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const response=await fetch('/api/environment',options);
  const data=await response.json().catch(()=>null);
  if(!response.ok||!data)throw Error(data?.message||'读取个人环境失败（HTTP '+response.status+'）。');
  return data;
}

function updateExecutorState(env){
  document.body.dataset.executor=env.binding?.online?'ready':'offline';
  if(env.binding)document.body.dataset.fastoneUid=String(env.binding.uid);
  else delete document.body.dataset.fastoneUid;
}

function mountEnvironment(){
  const host=document.getElementById('personal-environment');
  if(!host)return;
  const controller=new AbortController(),active=()=>host.isConnected&&!controller.signal.aborted;
  host.innerHTML=`
    <section class="env-card" aria-labelledby="env-account-title">
      <header><h2 id="env-account-title">Fastone 执行身份</h2></header>
      <div class="env-identity" aria-live="polite"></div>
      <div class="env-pairing"></div>
      <div class="env-actions" data-account-actions></div>
      <p class="env-feedback" data-account-note role="status">正在读取个人环境…</p>
    </section>
    <div class="env-grid" hidden>
      <section class="env-card" aria-labelledby="env-default-title">
        <header><h2 id="env-default-title">默认提交参数</h2></header>
        <form class="env-defaults">
          <label class="env-wide">DV 工作区<input name="repo" required maxlength="400" placeholder="~/proj_lsf/ai_core/dv_bachcore" spellcheck="false"><small>~ 按已绑定 Fastone 账号的主目录解析；RTL 按现有链路使用 DV 同级 ai_core_50p_temp。</small></label>
          <label>Slurm 分区<input name="partition" list="env-partitions" required maxlength="64" placeholder="compute" spellcheck="false"><datalist id="env-partitions"></datalist></label>
          <label>CPU 核数<input name="cores" type="number" min="1" max="64" step="1" required></label>
          <div class="env-wide env-actions"><button class="btn" type="submit">保存默认参数</button><span class="env-feedback" data-defaults-note role="status"></span></div>
        </form>
      </section>
      <section class="env-card" aria-labelledby="env-task-title">
        <header><h2 id="env-task-title">提交任务</h2></header>
        <div class="env-launch"></div>
      </section>
    </div>
    <section class="env-card env-runtime"><header><h2>执行程序</h2><small>只更新工作台执行端，不拉取或修改 DV / RTL</small></header><div data-runtime></div></section>
    <section class="env-card env-preflight"><header><h2>环境与 Git 检查</h2><div class="env-actions"><button class="btn" data-env-action="verify">检查环境与远端版本</button><button class="btn" data-env-action="refreshCatalog">刷新 Case 目录</button></div></header><div data-check></div></section>
    <section class="env-card"><header><h2>Bug 仓库 · 个人 GitHub</h2><span data-github-state></span></header>
      <p>用于 Bug 仓库的读写；DV / RTL 远端检查使用本人 Fastone 上的 Git 凭据。</p>
      <details class="env-github"><summary>绑定或更新 GitHub 授权</summary><form data-github-form>
        <label>个人访问令牌<input type="password" name="token" required maxlength="260" autocomplete="off" placeholder="github_pat_…"></label>
        <p>选择 perfechpitch/bach_core_bug_sys 并授予 Contents 读写。令牌加密保存，不向管理员显示。</p>
        <div class="env-actions"><button class="btn" type="submit">验证并保存</button><button class="btn" type="button" data-github-disconnect>解除授权</button><a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener noreferrer">管理 GitHub 令牌 ↗</a></div>
      </form><p data-github-note role="status"></p></details>
    </section>`;
  const select=selector=>host.querySelector(selector);
  const account=select('.env-identity'),pair=select('.env-pairing'),actions=select('[data-account-actions]');
  const note=select('[data-account-note]'),defaultsNote=select('[data-defaults-note]'),form=select('.env-defaults');
  const fields=form.elements;
  mountSimulationDefaults(host,controller.signal);
  let state=null,pollTimer,secret=null,dirty=false,working=false,version=0;
  const markup=new Map();
  const esc=escapeHtml;
  const button=(action,label)=>'<button class="btn" type="button" data-env-action="'+action+'">'+label+'</button>';
  const copyButton=(id,label)=>'<button class="btn" type="button" data-env-copy="'+label+'" aria-controls="'+id+'" aria-label="复制'+label+'">复制</button>';
  const command=(text,label)=>text?'<div class="env-command-row"><pre class="env-command"><code id="env-copy-command">'+esc(text)+'</code></pre>'+
    copyButton('env-copy-command',label)+'</div>':'<p>终端命令暂不可用，请刷新状态。</p>';
  function replaceIfChanged(element,html){
    if(markup.get(element)!==html){element.innerHTML=html;markup.set(element,html);}
  }
  function paint(data){
    const binding=data.binding,online=Boolean(binding?.online);
    const pending=data.pairing?.expires>Date.now()/1000?data.pairing:null;
    if(!pending||pending.status!=='waiting'||pending.challenge!==secret?.challenge)secret=null;
    const item=(label,value)=>'<div><dt>'+label+'</dt><dd>'+value+'</dd></div>';
    const facts='<dl>'+item('工作台账号',esc(data.username))+item('已绑定 Fastone 账号',binding?esc(binding.account):'未绑定')+
      item('执行端状态',binding?'<span class="env-state" data-online="'+online+'">'+(online?'在线':'离线')+'</span>':'待绑定')+'</dl>';
    replaceIfChanged(account,facts);
    let detail='',buttons='';
    if(binding){
      if(!online)detail='<p>请以 <strong>'+esc(binding.account)+'</strong> 登录 Fastone 登录节点，运行以下命令恢复执行端，再刷新状态。</p>'+command(data.reconnect,'重连命令');
      buttons=button('refresh','刷新状态')+button('unbind','解除绑定');
    }else if(pending){
      const expiry=new Date(pending.expires*1000).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
      if(pending.status==='claimed'){
        detail='<p>终端已验证 Fastone 账号 <strong>'+esc(pending.account)+'</strong>。请核对账号，并在北京时间 '+esc(expiry)+' 前确认绑定。</p>';
        buttons=button('confirm','确认绑定 '+esc(pending.account))+button('cancel','取消配对');
      }else{
        detail='<p>以本人的账号登录 Fastone 登录节点，运行命令，在终端提示时输入配对码。</p>'+command(data.helper,'配对命令')+
          (secret?'<p class="env-code-line">配对码 <strong id="env-copy-code">'+esc(secret.code)+'</strong>'+copyButton('env-copy-code','配对码')+'<span>北京时间 '+esc(expiry)+' 前有效</span></p>':
            '<p>配对码仅在生成时显示。如需新码，请取消本次配对后重新生成。</p>')+
          '<p class="env-wait" role="status">等待终端验证…</p>';
        buttons=button('refresh','刷新状态')+button('cancel','取消配对');
      }
    }else{
      detail='<p>生成配对码，然后在本人的 Fastone 终端验证账号。</p>';
      buttons=button('issue','生成配对码');
    }
    // Polls must preserve focus and the selection when copying the terminal command.
    replaceIfChanged(pair,detail?detail+'<p class="env-feedback" data-copy-note role="status"></p>':'');
    replaceIfChanged(actions,buttons);
    const runtime=data.runtime||{},short=v=>v?v.replace(/^agent-/,'').slice(0,12):'未识别';
    let runtimeHtml='<p>绑定 Fastone 后可管理本人的执行程序。</p>';
    if(binding){
      runtimeHtml='<dl>'+item('当前版本',esc(short(runtime.current||binding.release)))+item('可用版本',esc(short(runtime.latest)))+
        item('管理服务',runtime.installed?'已接入':'待接入')+'</dl>';
      if(runtime.installed){
        runtimeHtml+='<p role="status">'+esc(runtime.message||'执行端已就绪')+'</p><div class="env-actions">'+
          '<button class="btn" data-env-action="update" data-runtime-disabled="'+Boolean(runtime.busy||!runtime.updatable)+'">'+(runtime.busy?'处理中…':runtime.updatable?'更新执行端':'已是最新版本')+'</button>'+
          '<button class="btn" data-env-action="restart" data-runtime-disabled="'+Boolean(runtime.busy)+'">重新连接执行端</button></div>'+
          '<p class="env-help">更新会等待正在处理的请求结束；已提交的 Slurm 作业继续运行。失败会尝试恢复上一版本。</p>';
      }else{
        runtimeHtml+='<p>旧执行端首次接入需要在 login-1 用本人账号执行一次下方命令；之后可在网页更新和恢复连接。</p>'+
          '<pre class="env-command" data-bootstrap>'+esc(data.upgrade||data.reconnect)+'</pre><button class="btn" data-copy-bootstrap>复制接入命令</button>';
      }
      if(runtime.notes?.length)runtimeHtml+='<details><summary>当前发布说明</summary><ul>'+runtime.notes.map(n=>'<li>'+esc(n)+'</li>').join('')+'</ul></details>';
      runtimeHtml+='<p class="env-help">服务器重启或管理服务本身退出后，可能需要再次运行重连命令；当前未配置系统开机自启。</p>';
    }
    replaceIfChanged(select('[data-runtime]'),runtimeHtml);
    const check=data.check;
    let checkHtml='<p>点击检查，核对工作区、调度权限、工具和远端版本。检查不会提交仿真或修改项目文件。</p>';
    if(check){
      const label={ok:'通过',warning:'待确认',blocked:'阻塞',unknown:'未检查'};
      checkHtml='<p class="env-check-stamp">检查时间：'+esc(new Date(check.checkedAt*1000).toLocaleString('zh-CN'))+' · '+esc(check.repo||fields.repo.value)+'</p>'+
        '<div class="env-checks">'+(check.checks||[]).map(c=>'<div class="env-check-item"><div><strong>'+esc(c.label)+'</strong><span data-check-status="'+esc(c.status)+'">'+esc(label[c.status]||c.status)+'</span></div><p>'+esc(c.detail)+'</p></div>').join('')+'</div>';
      checkHtml+='<div class="env-git-grid">'+Object.entries(check.git||{}).map(([key,g])=>'<section><h3>'+esc(key.toUpperCase())+' 仓库</h3><dl>'+item('本地分支',esc(g.branch||'未确认'))+item('本地提交',esc(g.commit?.slice(0,12)||'未确认'))+
        item('本地修改',g.dirty===undefined?'未确认':g.dirty?'有已跟踪文件修改':'未检测到已跟踪修改')+item('远端读取',g.remoteStatus==='ok'?'可访问':g.remoteStatus==='unchecked'?'未检查':'未通过')+
        item('远端提交',esc(g.remoteCommit?.slice(0,12)||'未确认'))+item('版本关系',g.remoteStatus==='ok'?(g.latest?'与跟踪分支一致':'与跟踪分支不同'):'待确认')+'</dl>'+(g.message?'<p>'+esc(g.message)+'</p>':'')+'</section>').join('')+'</div>';
      const cap=check.capabilities||{};
      checkHtml+='<p class="env-capabilities">本人目录：'+(cap.cases?'可读取':'待检查')+' · 提交配置：'+(cap.submit?'预检通过':'存在阻塞 / 待检查')+' · 远端版本：'+(cap.git?'已确认':'待确认')+'</p><p>'+esc(check.note||'旧执行端仅提供基础检查，请先升级。')+'</p>';
      replaceIfChanged(select('#env-partitions'),(check.partitions||[]).map(p=>'<option value="'+esc(p.name)+'">上限 '+esc(p.maxCores)+' 核</option>').join(''));
    }
    replaceIfChanged(select('[data-check]'),checkHtml);
    replaceIfChanged(select('[data-github-state]'),data.github?esc(data.github.login)+' · '+(data.github.authorized?'已保存授权（有效性以 GitHub 校验为准）':'需要更新令牌'):'未绑定');
    if(!dirty){
      fields.repo.value=data.defaults.repo;
      fields.partition.value=data.defaults.partition;
      fields.cores.value=data.defaults.cores;
    }
    const launch=select('.env-launch'),admin=data.role==='admin';
    const target='#/local-regression?from=config';
    const local=online?'<p>使用个人工作区运行单个 Case 或命名 Batch。</p><a class="btn" href="'+target+'">配置并提交回归</a>':
      '<p>'+(binding?'恢复执行端连接':'完成账号绑定并连接执行端')+'后，可提交单个 Case 或命名 Batch。</p>';
    const extras='<div class="env-task-links">'+(admin?button('daily','日常 Git 回归')+button('full','全量 Git 回归'):'')+
      '<a class="btn" href="#/plan">'+(admin?'定时计划':'一次性计划')+'</a></div>';
    replaceIfChanged(launch,local+extras);
    select('.env-grid').hidden=false;
    updateExecutorState(data);
    const rail=document.querySelector('.environment small');
    if(rail)rail.textContent=online?'个人工作区':'项目工作区';
  }
  function schedule(){
    clearTimeout(pollTimer);
    if(active())pollTimer=setTimeout(()=>{if(document.hidden)schedule();else refresh();},state?.pairing||state?.runtime?.busy?2500:15000);
  }
  function controls(disabled){
    for(const el of host.querySelectorAll('button,input'))el.disabled=disabled||el.dataset.runtimeDisabled==='true';
    for(const el of fields)el.disabled=disabled||!state?.binding?.online;
    for(const el of host.querySelectorAll('[data-env-action="verify"],[data-env-action="refreshCatalog"]'))el.disabled=disabled||!state?.binding?.online;
  }
  async function refresh(payload,feedback){
    if(working||!active())return;
    const ticket=++version;
    clearTimeout(pollTimer);
    if(payload){working=true;controls(true);}
    try{
      const next=await readWorkbenchEnvironment(payload,controller.signal);
      if(!active()||version!==ticket)return;
      if(next.code&&next.pairing)secret={challenge:next.pairing.challenge,code:next.code};
      const old=state;state=next;
      if(old?.binding?.uid!==next.binding?.uid){dirty=false;defaultsNote.textContent='';}
      if(payload?.action==='defaults')dirty=false;
      paint(next);
      if(payload?.action==='defaults'){defaultsNote.textContent='已保存';}
      else if(payload?.action==='verify')note.textContent=next.verification?.message||'未取得验证结果，请刷新状态。';
      else if(payload?.action==='confirm')note.textContent=[feedback,next.verification?.message].filter(Boolean).join(' ');
      else if(feedback||payload)note.textContent=next.notice||feedback||'';
      else if(!old||old.pairing&&!next.pairing&&!next.binding)note.textContent=old?.pairing?'配对已结束，可重新生成配对码。':'';
      else if(note.dataset.failed)note.textContent='';
      if(!next.binding?.online)defaultsNote.textContent='执行端在线后可保存默认参数。';
      else if(!old?.binding?.online&&payload?.action!=='defaults')defaultsNote.textContent='';
      delete note.dataset.failed;
    }catch(error){
      if(!active()||version!==ticket)return;
      const output=payload?.action==='defaults'?defaultsNote:note;
      output.textContent=error.message;
      if(state?.pairing&&state.pairing.expires<=Date.now()/1000)paint(state);
      if(output===note)note.dataset.failed='yes';
      if(!state)actions.innerHTML=button('refresh','重试');
    }finally{
      if(active()&&version===ticket){working=false;controls(false);schedule();}
    }
  }
  pair.addEventListener('click',async event=>{
    const button=event.target.closest('[data-env-copy]');
    if(!button)return;
    if(!state.binding&&state.pairing?.expires<=Date.now()/1000){
      paint(state);note.textContent='配对码已过期，请重新生成。';return;
    }
    const value=document.getElementById(button.getAttribute('aria-controls')),label=button.dataset.envCopy;
    const feedback=pair.querySelector('[data-copy-note]');
    try{
      await navigator.clipboard.writeText(value.textContent);
      if(button.isConnected)feedback.textContent='已复制'+label+'。';
    }catch{
      if(!button.isConnected)return;
      const range=document.createRange(),selection=window.getSelection();
      range.selectNodeContents(value);selection.removeAllRanges();selection.addRange(range);
      feedback.textContent='已选中'+label+'，请使用系统复制操作。';
    }
  });
  host.addEventListener('click',event=>{
    const el=event.target.closest('[data-env-action]');
    if(!el||working)return;
    const action=el.dataset.envAction,binding=state?.binding,pending=state?.pairing;
    if(action==='refresh'){refresh(null,'已刷新状态。');return;}
    if(action==='daily'||action==='full'){if(state?.role==='admin')gitLaunchDialog(action==='full');return;}
    if(action==='unbind'&&(!binding||!window.confirm('确认解除工作台账号 '+state.username+' 与 Fastone 账号 '+binding.account+' 的绑定？此账号等待执行或待处理的计划将暂停。')))return;
    if(action==='confirm'&&pending?.status!=='claimed')return;
    const payload={action};
    if(['unbind','verify','update','restart','refreshCatalog'].includes(action)){if(!binding)return;payload.uid=binding.uid;}
    if(action==='update')payload.target=state.runtime?.latest;
    if(action==='verify')payload.repo=fields.repo.value.trim();
    if(action==='confirm'||action==='cancel')payload.challenge=pending.challenge;
    const messages={confirm:'已确认绑定。',cancel:'已取消配对。',unbind:'已解除绑定。'};
    note.textContent='处理中…';
    refresh(payload,messages[action]||'');
  });
  form.oninput=()=>{dirty=true;defaultsNote.textContent='';};
  form.onkeydown=e=>{if(e.key==='/')e.stopPropagation();};
  form.onsubmit=event=>{
    event.preventDefault();if(working||!state?.binding?.online||!form.reportValidity())return;
    defaultsNote.textContent='保存中…';
    refresh({action:'defaults',uid:state.binding.uid,repo:fields.repo.value.trim(),partition:fields.partition.value.trim(),cores:fields.cores.valueAsNumber});
  };
  host.addEventListener('click',async e=>{
    if(e.target.closest('[data-copy-bootstrap]')){
      const text=select('[data-bootstrap]')?.textContent;if(!text)return;
      try{await navigator.clipboard.writeText(text);note.textContent='已复制接入命令。'}catch{note.textContent='请选中接入命令并复制。'}
    }
  });
  async function githubAction(body){
    const output=select('[data-github-note]');output.textContent='正在核对个人授权…';
    try{
      const r=await fetch('/api/bug-github',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(160000)])});
      const d=await r.json();if(!r.ok)throw Error(d.message||'授权未通过');
      select('[name=token]').value='';output.textContent=body.disconnect?'已解除授权。':'已验证并加密保存。';refresh();
    }catch(e){output.textContent=e.message}
  }
  select('[data-github-form]').onsubmit=e=>{e.preventDefault();const input=select('[name=token]');if(input.reportValidity())githubAction({token:input.value.trim()})};
  select('[data-github-disconnect]').onclick=()=>{if(window.confirm('解除本人 GitHub 授权？不会改变 Fastone 绑定或已有 Bug。'))githubAction({disconnect:true})};
  refresh();
  stopFrame=()=>{++version;secret=null;controller.abort();clearTimeout(pollTimer);};
}
