function createResourceDetails(container,{personal,refresh,isActive}){
  const root=document.createElement('div');
  root.className='rn-details';
  container.replaceChildren(root);
  const make=(tag,parent,cls,text)=>{
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(text!==undefined&&text!==null)el.textContent=String(text);
    parent.append(el);
    return el;
  };
  const button=(parent,text,act,cls='rn-btn')=>{
    const btn=make('button',parent,cls,text);
    btn.type='button';btn.onclick=act;
    return btn;
  };
  const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const formatTime=stamp=>Number.isFinite(stamp)?date.format(stamp*1000):'—';
  const duration=s=>s==null?'—':s>=3600?Math.floor(s/3600)+' 小时 '+Math.floor(s%3600/60)+' 分':
    s>=60?Math.floor(s/60)+' 分 '+Math.floor(s%60)+' 秒':s+' 秒';
  const reasons={Dependency:'等待前置作业',DependencyNeverSatisfied:'前置依赖无法满足',Resources:'等待可用资源',Priority:'等待更高优先级作业',JobHeldUser:'用户挂起'};
  const switcher=make('div',root,'rn-scope');
  switcher.setAttribute('role','group');switcher.setAttribute('aria-label','查看范围');
  const mineButton=button(switcher,'我的作业',()=>choose('mine'));
  const everyoneButton=button(switcher,'所有用户',()=>choose('all'));
  const notice=make('p',root,'rn-note');notice.setAttribute('role','status');notice.hidden=true;
  const panels=make('div',root,'rn-detail-panels');
  let node=null,payload=null,scope='all',active=true,displayedDialog=null;
  const live=()=>active&&isActive();
  const hasOwner=()=>personal&&payload?.personal===true&&Boolean(payload.owner);
  const own=row=>hasOwner()&&row.user===payload.owner;
  const visible=row=>scope==='all'||own(row);
  function focusAction(key){
    if(!key)return;
    const button=[...panels.querySelectorAll('[data-rn-action]')].find(b=>b.dataset.rnAction===key);
    button?.focus({preventScroll:true});
  }
  function choose(next){
    if(!node||next===scope)return;
    scope=next;paint();
  }
  function section(title,amount,description){
    const el=make('section',panels,'rn-section');
    const head=make('div',el,'rn-section-head');make('h3',head,'',title);
    if(amount!=null)make('span',head,'rn-detail-count',amount);
    if(description)make('p',el,'rn-note',description);
    return el;
  }
  function table(parent,headers){
    const scroll=make('div',parent,'rn-scroll');
    const tab=make('table',scroll,'rn-table'),head=tab.createTHead().insertRow();
    tab.setAttribute('aria-label',parent.querySelector('h3').textContent);
    for(const [label,cls] of headers){const th=make('th',head,cls,label);th.scope='col';}
    return tab;
  }
  const cell=(row,value,cls='')=>make('td',row,cls,value??'—');
  function actionDialog(kind,job){
    if(!own(job)||displayedDialog||!live())return;
    const nodeAtOpen=node;
    const dialog=make('dialog',root,'rn-dialog');displayedDialog=dialog;
    const title={command:'作业命令',cores:'修改核数',cancel:'取消 Slurm 作业'};
    dialog.setAttribute('aria-label',title[kind]);
    const form=make('form',dialog,'rn-dialog-body');make('h2',form,'',title[kind]);
    make('p',form,'rn-note',[nodeAtOpen.name,'作业 '+job.id,job.name,job.user].join(' · '));
    let input,output;
    if(kind==='cores'){
      make('p',form,'','当前申请 '+job.requested+' 核，节点空闲 '+(nodeAtOpen.idle??'—')+' / '+nodeAtOpen.total+' 核。');
      const label=make('label',form,'','目标总核数 ');
      input=make('input',label);input.type='number';input.required=true;input.min='1';input.max=String(nodeAtOpen.total);input.step='1';input.value=job.requested;
    }else if(kind==='command'){
      output=make('pre',form,'rn-command','正在查询提交命令…');
    }else{
      make('p',form,'','确认后将向 Slurm 发送该作业的取消请求。');
    }
    const error=make('p',form,'rn-error');error.setAttribute('role','alert');error.hidden=true;
    const bar=make('div',form,'rn-actions');
    const close=button(bar,kind==='command'?'关闭':'返回',()=>dialog.close());
    const submit=kind==='command'?null:make('button',bar,kind==='cancel'?'rn-btn rn-danger':'rn-btn',kind==='cancel'?'确认取消作业':'确认修改');
    if(submit)submit.type='submit';
    let sending=false;
    dialog.oncancel=e=>{if(sending)e.preventDefault()};
    dialog.onclose=()=>{
      dialog.remove();
      if(displayedDialog===dialog)displayedDialog=null;
      if(live()&&node.name===nodeAtOpen.name)focusAction(kind+'/'+job.id);
    };
    const dialogLive=()=>live()&&displayedDialog===dialog&&dialog.open;
    const showError=msg=>{if(dialogLive()){error.hidden=false;error.textContent=msg}};
    async function post(endpoint,body,timeout){
      const r=await fetch('/api/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
      const data=await r.json();
      if(!r.ok)throw Error(data.message||'作业请求失败，请刷新核对。');
      return data;
    }
    form.onsubmit=async e=>{
      e.preventDefault();if(!submit||sending||!dialogLive())return;
      const req={job:job.id,node:nodeAtOpen.name,submitted:job.submitted};
      if(kind==='cores'){req.previous=job.requested;req.target=input.valueAsNumber;}
      sending=true;submit.disabled=close.disabled=true;error.hidden=true;
      try{
        const result=await post(kind==='cores'?'increase-cpus':'cancel',req,18000);
        if(!dialogLive())return;
        notice.textContent='作业 '+job.id+' · '+(result.message||'请求已受理')+'。状态随节点采样更新。';
        notice.hidden=false;dialog.close();refresh();
      }catch(err){showError(err.name==='TimeoutError'?'暂未收到回执，请刷新核对作业状态。':err.message);}
      finally{sending=false;submit.disabled=close.disabled=false}
    };
    dialog.showModal();
    if(input){input.focus();input.select();}else close.focus();
    if(kind==='command'){
      post('command',{job:job.id},12000).then(data=>{
        if(dialogLive())output.textContent=['提交命令\n'+(data.command||'提交时未记录原始参数'),
          data.execution?'Slurm 执行命令\n'+data.execution:'',data.cwd?'工作目录\n'+data.cwd:''].filter(Boolean).join('\n\n');
      }).catch(err=>{if(dialogLive()){output.textContent='';showError(err.message)}});
    }
  }
  function actions(tr,job,ended=false){
    const td=cell(tr,'');
    if(!own(job)){td.textContent='—';return;}
    const box=make('div',td,'rn-actions');
    function jobButton(kind,label,cls){
      button(box,label,()=>actionDialog(kind,job),cls).dataset.rnAction=kind+'/'+job.id;
    }
    jobButton('command','查看命令');
    if(ended||!job.cancellable)return;
    if(job.state==='PENDING'&&node.total>0)jobButton('cores','修改核数');
    jobButton('cancel','取消作业','rn-btn rn-danger');
  }
  function activity(data,login){
    const groups=new Map();
    for(const row of data.rows||[]){
      if(!visible(row))continue;
      if(!groups.has(row.user))groups.set(row.user,{name:row.user,rows:[],total:0,unknown:false});
      const g=groups.get(row.user);g.rows.push(row);g.total+=row.cores??0;g.unknown||=row.cores==null;
    }
    const grouped=[...groups.values()].sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name));
    const count=grouped.reduce((sum,g)=>sum+g.rows.length,0);
    const panel=section(login?'活跃进程':'已调度作业',groups.size+' 位用户 · '+count+(login?' 个进程':' 个作业'));
    if(grouped.length){
      const headers=login?[['用户'],['用户用核','rn-num'],['PID'],['进程名'],['实际用核','rn-num']]:
        [['用户'],['用户分配核数','rn-num'],['作业 ID'],['作业名'],['状态'],['分配核数','rn-num']];
      if(!login&&hasOwner())headers.push(['操作']);
      const t=table(panel,headers);
      const cores=x=>x==null?'待确认':!login?x:x>0&&x<.01?'<0.01':x.toFixed(2);
      for(const g of grouped){
        const body=t.createTBody();
        g.rows.sort((a,b)=>(b.cores??0)-(a.cores??0)).forEach((r,i)=>{
          const tr=body.insertRow();
          if(i===0){
            const u=make('th',tr,'',g.name);u.scope='rowgroup';u.rowSpan=g.rows.length;
            const used=cell(tr,cores(g.total)+(g.unknown?' + 待确认':''),'rn-num');used.rowSpan=g.rows.length;
          }
          cell(tr,login?r.pid:r.id);
          cell(tr,r.name,'rn-wrap');
          if(!login)cell(tr,r.state);
          cell(tr,cores(r.cores),'rn-num');
          if(!login&&hasOwner())actions(tr,r);
        });
      }
    }
    const notes=[];
    if(data.status==='warming')notes.push('等待第二次 CPU 采样。');
    else if(data.status!=='ok')notes.push('本轮节点活动数据不可用。');
    else if(!count)notes.push(login?'当前范围暂无活跃进程。':'当前范围暂无已调度作业。');
    if(login)notes.push('实际用核按相邻采样间的 CPU 时间折算，1.00 表示平均用满一个逻辑核。');
    else if(data.status==='ok'&&node.alloc!=null){
      const listed=(data.rows||[]).reduce((sum,row)=>sum+(row.cores??0),0);
      notes.push('节点已分配 '+node.alloc+' 核，所有可见作业已确认 '+listed+' 核。'+(listed!==node.alloc?'两项独立采样，差额归属待确认。':''));
    }
    if(notes.length)make('p',panel,'rn-note',notes.join(' '));
  }
  function queue(data){
    const jobs=(data.queue||[]).filter(visible);
    const panel=section('排队中',jobs.length+' 个作业');
    if(!jobs.length){make('p',panel,'rn-note',data.status==='ok'?'当前范围暂无排队作业。':'本轮排队信息不可用。');return;}
    const heads=[['用户'],['作业 ID'],['作业名'],['分区'],['申请核','rn-num'],['提交至今'],['排队原因 / 依赖']];
    if(hasOwner())heads.push(['操作']);
    const body=table(panel,heads).createTBody();
    for(const r of jobs){
      const tr=body.insertRow();
      cell(tr,r.user);cell(tr,r.id);cell(tr,r.name,'rn-wrap');cell(tr,r.partition);cell(tr,r.requested,'rn-num');cell(tr,duration(r.age));
      const dependency=['(null)','N/A','None'].includes(r.dependency)?'':r.dependency;
      cell(tr,[reasons[r.reason],r.reason,dependency].filter(Boolean).join(' · ')||'—','rn-wrap');
      if(hasOwner())actions(tr,r);
    }
  }
  function finished(){
    const h=payload.history?.[node.name],rows=(h?.[scope]||[]).filter(visible);
    const panel=section('最近结束',rows.length+' 个作业','近 24 小时，最多显示 50 笔。');
    if(rows.length){
      const heads=[['用户'],['作业 ID'],['作业名'],['结束时间（北京）'],['状态 / 退出码'],['时长'],['分配核','rn-num'],['平均用核','rn-num'],['步骤峰值内存','rn-num']];
      if(hasOwner())heads.push(['操作']);
      const body=table(panel,heads).createTBody();
      for(const r of rows){
        const tr=body.insertRow();
        cell(tr,r.user);cell(tr,r.id);cell(tr,r.name,'rn-wrap');cell(tr,formatTime(r.end));cell(tr,[r.state,r.exit].filter(x=>x!=null).join(' / '));
        cell(tr,duration(r.elapsed));cell(tr,r.alloc,'rn-num');cell(tr,r.avg==null?'—':r.avg.toFixed(2),'rn-num');
        cell(tr,r.rss==null?'未上报':(r.rss/1024).toFixed(1)+' MiB','rn-num');
        if(hasOwner())actions(tr,r,true);
      }
      make('p',panel,'rn-note','平均用核按总 CPU 时间除以运行时长计算。内存取已上报步骤中最大的单任务 MaxRSS。');
    }else if(!h)make('p',panel,'rn-note','等待历史记录。');
    else if(h.status==='ok')make('p',panel,'rn-note','当前范围在近 24 小时内没有已结束作业。');
    const note=[payload.historyFailed||h?.status==='unavailable'?'历史读取失败':'',h?.time?'记账更新 '+formatTime(h.time):'','每分钟更新'].filter(Boolean);
    make('p',panel,'rn-note',note.join(' · '));
  }
  function paint(){
    if(!live()||!node)return;
    const login=node.role==='login';
    switcher.hidden=!hasOwner();
    mineButton.textContent=login?'我的进程':'我的作业';
    mineButton.setAttribute('aria-pressed',String(scope==='mine'));everyoneButton.setAttribute('aria-pressed',String(scope==='all'));
    const positions=[...panels.querySelectorAll('.rn-scroll')].map(el=>el.scrollLeft);
    const focused=panels.contains(document.activeElement)?document.activeElement.dataset.rnAction:null;
    panels.replaceChildren();
    if(!node.activity){make('p',panels,'rn-note','等待节点活动数据。');return;}
    activity(node.activity,login);
    if(!login){queue(node.activity);finished();}
    panels.querySelectorAll('.rn-scroll').forEach((el,i)=>{el.scrollLeft=positions[i]||0});
    focusAction(focused);
  }
  return {
    render(next,data){
      if(!active)return;
      const changed=node?.name!==next.name||payload?.owner!==data.owner;
      node=next;payload=data;
      if(changed){
        displayedDialog?.close();
        notice.hidden=true;
        scope=hasOwner()&&node.role==='compute'?'mine':'all';
      }
      if(!hasOwner())scope='all';
      paint();
    },
    dispose(){
      active=false;displayedDialog?.close();root.remove();
    }
  };
}
