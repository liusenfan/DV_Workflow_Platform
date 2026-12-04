function myTaskStage(progress,state='RUNNING'){
  const p=progress||{};
  const stages={CGEN:'CGen 生成',REF:'REF 参考模型',DUT:'DUT 仿真',BUILD:'RTL 准备 / 编译',PREP:'准备环境'};
  if(state==='SUSPENDED'||state==='STOPPED')return '调度已暂停';
  if(state==='COMPLETING'||state==='STAGE_OUT')return '作业收尾';
  if(state==='CONFIGURING')return '配置资源';
  if(p.stage==='BUILD'&&p.label==='RTL 用例调度')return p.label;
  if(p.stage==='DUT'&&p.label==='DUT 批次收尾')return p.label;
  if(p.stage)return stages[p.stage]||'阶段待确认';
  // Legacy executors may still supply one of these explicit observed milestones.
  if(p.label==='GEN 生成')return stages.CGEN;
  if(p.label==='REF 参考模型')return stages.REF;
  if(p.label==='RTL · 已退休 UID')return stages.DUT;
  return '阶段待确认';
}
function myTaskElapsed(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return '运行时长待确认';
  return seconds<60?'已运行 < 1 分钟':'已运行 '+Math.floor(seconds/60)+' 分钟';
}

function myTaskQueueReason(value){
  const reasons={Dependency:'等待前置作业',Resources:'等待可用资源',Priority:'等待调度优先级',
    JobHeldUser:'用户挂起',JobHeldAdmin:'管理员挂起'};
  const reason=String(value||'').replace(/^\((.*)\)$/,'$1');
  return reason&&reason!=='None'&&reason!=='null'?reasons[reason]||reason:'';
}

function mountMyTaskBoard(){
  const host=document.getElementById('catalog-panels');
  if(!host)return;
  const lanes=[['queued','排队中'],['running','运行中'],['scheduled','定时任务'],['complete','已完成']];
  const groupLabels={fail:'FAIL',pass:'PASS',other:'其他已结束',unknown:'调度状态待确认'};
  const endStates=new Set(['COMPLETED','FAILED','CANCELLED','TIMEOUT','OUT_OF_MEMORY','NODE_FAIL',
    'BOOT_FAIL','DEADLINE','PREEMPTED','REVOKED','SPECIAL_EXIT','SUBMIT_FAILED']);
  const waiting=new Set(['PENDING','REQUEUED','REQUEUE_FED','REQUEUE_HOLD','RESV_DEL_HOLD']);
  const activeStates=new Set(['CONFIGURING','RUNNING','COMPLETING','SUSPENDED','STOPPED','SIGNALING','STAGE_OUT','RESIZING']);
  const otherStates={CANCELLED:'已取消',PREEMPTED:'已抢占',REVOKED:'已撤销',COMPLETED:'无仿真判定',UNKNOWN:'状态待确认',RECEIVED:'等待调度回执'};
  const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const limits={scheduled:6,fail:3,pass:3,other:3,unknown:6};
  const nodes=new Map(),groups=new Map(),counts=new Map(),laneNodes=new Map();
  let rows=new Map(),buckets={scheduled:[],queued:[],running:[],fail:[],pass:[],other:[],unknown:[]},pending=null,stopping='',timer;
  const board=document.createElement('section');board.id='my-task-board';board.setAttribute('aria-label','我的任务看板');
  host.replaceChildren(board);
  function el(tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!=null)node.textContent=text;
    return node;
  }
  const grid=el('div','mt-columns'),notice=el('p','mt-notice'),feedback=el('p','mt-notice');
  for(const note of [notice,feedback])note.setAttribute('role','status');
  notice.textContent='正在读取任务…';board.append(notice,feedback,grid);grid.hidden=true;
  const toolbar=el('div','mt-toolbar'),create=el('button','btn','新建定时任务'),manage=el('a','mt-more','管理定时任务');
  create.type='button';manage.href='#/plan';toolbar.append(create,manage);board.insertBefore(toolbar,notice);
  create.onclick=()=>scheduleDialog(document.body.dataset.role==='admin',refresh);
  const executionColumn=el('div','mt-execution-column');
  function addGroup(parent,id){
    const folded=id==='other'||id==='unknown';
    const box=el(folded?'details':'div','mt-group');
    box.dataset.group=id;
    const count=el('span','mt-count');
    if(groupLabels[id]){
      const heading=el(folded?'summary':'h3','mt-group-heading');
      heading.append(el('span','mt-group-title',groupLabels[id]),count);box.append(heading);
    }
    const cards=el('ul','mt-stack'),empty=el('p','mt-empty',id==='queued'?'暂无排队任务':id==='running'?'暂无运行任务':'暂无记录');
    const more=el('button','mt-more');more.type='button';more.hidden=true;
    more.onclick=()=>{limits[id]+=6;paint()};
    box.append(cards,empty,more);parent.append(box);
    groups.set(id,{box,cards,count,empty,more});
    if(folded)box.hidden=true;
  }
  for(const [id,label] of lanes){
    const lane=el('section','mt-lane');lane.dataset.lane=id;
    const head=el('h2','mt-lane-head'),count=el('span','mt-count','0');
    head.append(el('span','mt-lane-dot'),document.createTextNode(label),count);lane.append(head);
    counts.set(id,count);laneNodes.set(id,lane);
    if(id==='running'){grid.append(executionColumn);executionColumn.append(lane)}
    else if(id==='scheduled')executionColumn.append(lane);
    else grid.append(lane);
    for(const sub of id==='complete'?['fail','pass','other']:[id])addGroup(lane,sub);
  }
  addGroup(board,'unknown');
  function category(r){
    if(r.finished||endStates.has(r.state)){
      if(r.result==='FAIL')return 'fail';
      if(r.result==='PASS')return 'pass';
      return 'other';
    }
    if(waiting.has(r.state))return 'queued';
    if(activeStates.has(r.state))return 'running';
    return 'unknown';
  }
  function taskName(command){
    const words=String(command||'').trim().split(/\s+/);
    if(words[2]&&words[0]==='cgen'&&['sim','sim_batch','sim_only','run','gen','run_batch'].includes(words[1])){
      return {name:words[2],kind:words[1].endsWith('_batch')?'Batch':'Case'};
    }
    if(words[2]&&words[0]==='case-run'&&words[1]==='single')return {name:words[2],kind:'Case'};
    if(words[0]==='Slurm'&&words[1]==='作业')return {name:words.slice(2).join(' ')||'Slurm 作业',kind:''};
    return {name:command||'未记录任务名',kind:''};
  }
  function setText(node,value){if(node.textContent!==value)node.textContent=value}
  const planStates={draft:'草稿',waiting:'待执行',dispatching:'正在提交',running:'本轮运行中',blocked:'未执行 / 待处理',paused:'已暂停后续轮次',finished:'已完成',cancelled:'已停止后续轮次'};
  function planRule(r){
    return r.repeat==='always'?'Always online':r.repeat==='rounds'?'连续 '+r.limit_count+' 轮':r.repeat==='once'?'仅一次':r.repeat==='count'?'每日 · 共 '+r.limit_count+' 次':'每日 · 至 '+r.until_day;
  }
  function planJobs(r){return [...rows.values()].filter(j=>j.schedule?.id===r.id).sort((a,b)=>Number(!!a.finished)-Number(!!b.finished)||(b.schedule.ordinal||0)-(a.schedule.ordinal||0)||(b.time||0)-(a.time||0))}
  function jobLabel(j){return j.finished?(j.result||otherStates[j.state]||j.state):waiting.has(j.state)?'排队中'+(myTaskQueueReason(j.queueReason)?' · '+myTaskQueueReason(j.queueReason):''):activeStates.has(j.state)?myTaskStage(j.progress,j.state):'状态待确认'}
  async function planDetail(r){
    dialog(r.spec.title||r.spec.name||'定时任务','<dl class="mt-plan-detail">'+[
      ['Batch / Case',r.spec.name],['状态',planStates[r.status]||r.status],['策略',planRule(r)],
      [['rounds','always'].includes(r.repeat)?'已完成轮数':'已提交次数',r.done],['计划时间（北京）',opsTime(r.due)],
      ['代码来源',r.spec.source==='git'?'Git 双仓最新版本':'个人工作区'],['工作区',r.spec.repo],
      ['核数',r.spec.cores],['最近作业',r.job?'#'+r.job:'尚未提交'],['说明',r.message||'—']
    ].map(([k,v])=>'<dt>'+escapeHtml(k)+'</dt><dd>'+escapeHtml(String(v??'—'))+'</dd>').join('')+'</dl>'+
      '<h3>当前 / 最近作业</h3>'+planJobs(r).filter((j,i)=>!j.finished||i===0).map(j=>'<p>'+link('run/'+j.request+'?from=mine','#'+j.job)+' · '+escapeHtml(jobLabel(j))+'</p>').join('')+
      scheduleStorageHtml(planJobs(r))+'<details><summary>历史轮次与执行记录</summary><div id="mt-plan-events" role="status">正在读取…</div></details><p>'+link('plan','管理定时任务')+'</p>');
    const target=document.getElementById('mt-plan-events');
    const modal=target.closest('dialog'),navigate=e=>{if(e.target.closest('a[href^="#/"]'))modal.close()};
    modal?.addEventListener('click',navigate);
    modal?.addEventListener('close',()=>modal.removeEventListener('click',navigate),{once:true});
    try{
      const data=await opsRequest('plan-events?id='+encodeURIComponent(r.id));
      if(!target.isConnected)return;
      target.innerHTML=data.length?opsTable(['窗口 / 轮次','事件','说明','作业 / 结果'],data.map(x=>[
        x.kind.startsWith('轮次')?'第 '+x.due+' 轮':opsTime(x.due),x.kind,x.detail
      ].map(escapeHtml).concat(x.request?link('run/'+x.request+(x.kind==='轮次完成'?'?view=export&owner='+encodeURIComponent(r.owner):'?from=mine'),'#'+x.job)+' · '+escapeHtml(x.result||x.state||'待同步'):escapeHtml(x.job||'—')))):'<p>尚无执行记录。</p>';
    }catch(e){if(target.isConnected)target.textContent=e.message||'执行记录暂不可用。'}
  }
  function planCard(r){
    const key='plan:'+r.id;let c=nodes.get(key);
    if(!c){
      const entry=el('li','mt-card'),state=el('span','mt-card-state'),title=el('button','mt-title'),meta=el('div','mt-meta'),progress=el('div','mt-info'),time=el('div','mt-info'),message=el('div','mt-plan-message');
      title.type='button';entry.dataset.plan=r.id;entry.dataset.status='scheduled';entry.append(state,title,meta,progress,time,message);
      const current=el('div','mt-info'),cases=el('div','mt-case-progress');entry.insertBefore(current,message);entry.insertBefore(cases,message);
      c={entry,state,title,meta,progress,time,message,current,cases};nodes.set(key,c);
    }
    setText(c.state,planStates[r.status]||r.status);setText(c.title,r.spec.title||r.spec.name||'定时任务');
    c.title.onclick=()=>planDetail(r);
    setText(c.meta,[r.spec.name,planRule(r),r.spec.cores+' 核'].join(' · '));
    setText(c.progress,['rounds','always'].includes(r.repeat)?'已完成 '+r.done+(r.repeat==='rounds'?' / '+r.limit_count:'')+' 轮':'已提交 '+r.done+' 次');
    setText(c.time,r.status==='waiting'?'计划于 '+opsTime(r.due):r.job?'最近作业 #'+r.job:'首次计划 '+opsTime(r.first));
    const jobs=planJobs(r),job=jobs[0],active=jobs.filter(j=>!j.finished).length;
    if(active&&r.status==='finished')setText(c.state,'计划已提交 · 作业未结束');
    setText(c.current,job?[(job.schedule.ordinal?'第 '+job.schedule.ordinal+' 轮 · ':'')+'#'+job.job,jobLabel(job),!job.finished&&activeStates.has(job.state)?myTaskElapsed(job.elapsedSeconds):'',active>1?'另有 '+(active-1)+' 笔未结束作业':''].filter(Boolean).join(' · '):r.job?'作业进度待同步':'尚未提交作业');
    const progressHtml=caseProgressMini(job?.caseProgress);if(c.cases.innerHTML!==progressHtml)c.cases.innerHTML=progressHtml;
    setText(c.message,r.message||'');c.message.title=r.message||'';c.message.hidden=!r.message;
    return c.entry;
  }
  function card(r,id){
    const key=r.request;
    let c=nodes.get(key);
    if(!c){
      const entry=el('li','mt-card'),title=el('a','mt-title'),meta=el('div','mt-meta'),stateLabel=el('span','mt-card-state');
      const stage=el('div','mt-current'),tag=el('b','mt-stage'),elapsed=el('span','mt-time'),evidence=el('small','mt-progress');
      const bottom=el('div','mt-bottom'),info=el('span','mt-info'),action=el('button','mt-action');
      action.type='button';title.href='#/run/'+key+'?from=mine';entry.dataset.request=key;
      stage.append(tag,elapsed,evidence);bottom.append(info,action);entry.append(stateLabel,title,meta,stage,bottom);
      const cases=el('div','mt-case-progress');entry.insertBefore(cases,bottom);
      c={entry,title,meta,stage,tag,elapsed,evidence,bottom,info,action,cases,stateLabel};nodes.set(key,c);
    }
    const {name,kind}=taskName(r.command);
    c.entry.dataset.status=id;
    setText(c.stateLabel,({queued:'排队中',running:'运行中',fail:'FAIL',pass:'PASS',other:'已结束',unknown:'待确认'})[id]);
    const caseHtml=caseProgressMini(r.caseProgress);if(c.cases.innerHTML!==caseHtml)c.cases.innerHTML=caseHtml;
    setText(c.title,name);c.title.title=r.command||name;
    setText(c.meta,[r.job?'#'+r.job:'未分配作业号',kind,r.cores>0?r.cores+' 核':''].filter(Boolean).join(' · '));
    c.stage.hidden=id!=='running';
    if(id==='running'){
      setText(c.tag,myTaskStage(r.progress,r.state));
      setText(c.elapsed,myTaskElapsed(r.elapsedSeconds));
      const p=r.progress||{},numeric=Number.isSafeInteger(p.done)&&Number.isSafeInteger(p.total)&&p.total>0&&p.done>=0&&p.done<=p.total;
      setText(c.evidence,numeric?[p.done+' / '+p.total,p.label?.includes('UID')?'UID 已退休':p.label?.includes('用例')?'个用例完成':'已完成'].join(' '):'');
    }
    let info='';
    if(id==='queued'){
      info=myTaskQueueReason(r.queueReason)||(r.time>0?clock.format(r.time*1000)+' 提交':'');
    }
    if(id==='fail')info=r.diagnosis?.stage||'';
    if(id==='other'||id==='unknown')info=otherStates[r.state]||r.state||'状态待确认';
    setText(c.info,info);
    const action=(r.manage&&r.job&&!r.finished&&!endStates.has(r.state))?'stop':id==='fail'?'review':'';
    c.action.hidden=!action;c.action.dataset.action=action;c.action.disabled=stopping===key;
    setText(c.action,action==='stop'?(stopping===key?'停止中…':'停止'):action==='review'?'失败分析':'');
    c.action.setAttribute('aria-label',c.action.textContent+' '+name+(r.job?' #'+r.job:''));
    c.bottom.hidden=!action&&!info;
    return c.entry;
  }
  function paint(){
    if(!buckets)return;
    const focus=document.activeElement,focusedCard=focus?.closest('#my-task-board .mt-card');
    for(const [id,group] of groups){
      const all=buckets[id],visible=all.slice(0,limits[id]??all.length);
      group.count.textContent=String(all.length);
      group.box.hidden=!all.length;
      group.empty.hidden=Boolean(all.length);
      let position=0;
      for(const row of visible){
        const li=id==='scheduled'?planCard(row):card(row,id),next=group.cards.children[position++];
        if(next!==li)group.cards.insertBefore(li,next||null);
      }
      while(group.cards.children.length>position)group.cards.lastElementChild.remove();
      group.more.hidden=visible.length===all.length;
      if(!group.more.hidden)setText(group.more,'显示更多（剩余 '+(all.length-visible.length)+'）');
    }
    for(const key of nodes.keys())if(key.startsWith('plan:')?!buckets.scheduled.some(r=>'plan:'+r.id===key):!rows.has(key))nodes.delete(key);
    counts.get('scheduled').textContent=String(buckets.scheduled.length);
    counts.get('queued').textContent=String(buckets.queued.length);
    counts.get('running').textContent=String(buckets.running.length);
    counts.get('complete').textContent=String(buckets.fail.length+buckets.pass.length+buckets.other.length);
    for(const [id,lane] of laneNodes){
      lane.hidden=Number(counts.get(id).textContent)===0;
    }
    executionColumn.hidden=laneNodes.get('running').hidden&&laneNodes.get('scheduled').hidden;
    const visibleLanes=[laneNodes.get('queued'),executionColumn,laneNodes.get('complete')].filter(n=>!n.hidden).length;
    grid.hidden=!visibleLanes;
    grid.dataset.lanes=String(visibleLanes);
    grid.style.setProperty('--mt-columns',String(Math.max(1,visibleLanes)));
    if(focusedCard&&document.activeElement!==focus&&focusedCard.isConnected){
      const target=focus.isConnected&&!focus.hidden?focus:focusedCard.querySelector('a');
      target?.focus({preventScroll:true});
    }
  }
  async function refresh(){
    if(pending||!board.isConnected||document.hidden)return pending;
    pending=(async()=>{
      try{
        const data=await opsRequest('my-task-board');
        if(!board.isConnected)return;
        if(!(data.offline?.length&&!data.rows.length))rows=new Map(data.rows.filter(r=>r.mine&&/^[a-f0-9]{32}$/.test(r.request)).map(r=>[r.request,r]));
        const rank={running:0,dispatching:1,blocked:2,waiting:3,paused:4,draft:5,finished:6,cancelled:7};
        const plans=data.plans.sort((a,b)=>(rank[a.status]??8)-(rank[b.status]??8)||(a.status==='waiting'?a.due-b.due:b.due-a.due));
        buckets={scheduled:plans,queued:[],running:[],fail:[],pass:[],other:[],unknown:[]};
        for(const r of rows.values())if(!r.schedule||!plans.some(p=>p.id===r.schedule.id))buckets[category(r)].push(r);
        notice.textContent=data.offline?.length?'执行端暂时不可用，显示已同步快照。':data.updating?'正在后台更新任务，先显示已同步快照。':!rows.size?(plans.length?'暂无已提交作业。计划执行后将在对应卡片中显示进度。':document.body.dataset.executor==='offline'?'个人执行端未连接，暂无可读取的个人任务。':'暂无任务。提交后会自动显示在这里。'):'';
        paint();
      }catch(error){if(board.isConnected)notice.textContent=(error.message||'任务暂时无法读取。')+(buckets?' 显示上次读取的任务。':'')}
    })();
    try{await pending}finally{pending=null}
  }
  board.addEventListener('click',async event=>{
    const button=event.target.closest('.mt-action');
    if(!button||button.hidden)return;
    const row=rows.get(button.closest('.mt-card').dataset.request);
    if(!row)return;
    if(button.dataset.action==='review'){failureDialog(row);return}
    if(stopping||!row.manage||row.finished||!row.job||!confirm('停止作业 #'+row.job+'（'+taskName(row.command).name+'）？'))return;
    stopping=row.request;button.disabled=true;setText(button,'停止中…');
    try{
      const res=await opsRequest('stop',{request:row.request,owner:row.owner,remove:false});
      if(board.isConnected){feedback.textContent=res.message||'已请求停止作业 #'+row.job;await pending;await refresh()}
    }catch(error){if(board.isConnected)feedback.textContent=error.message||'停止作业失败。'}
    finally{stopping='';if(board.isConnected)paint()}
  });
  const poll=()=>{if(!stopping)refresh()};
  timer=setInterval(poll,10000);
  document.addEventListener('visibilitychange',poll);
  stopFrame=()=>{clearInterval(timer);document.removeEventListener('visibilitychange',poll)};
  poll();
}
