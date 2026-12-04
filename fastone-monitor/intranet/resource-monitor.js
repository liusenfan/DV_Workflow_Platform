function mountResourceMonitor(){
  const host=document.getElementById('resource-monitor');
  if(!host)return;
  const params=new URLSearchParams(location.hash.split('?')[1]);
  if(params.get('view')==='disk'){const disk=createStorageView(host,true);stopFrame=()=>disk.dispose();return;}
  const selected=params.get('node'),project=params.get('scope')==='project';
  const personal=document.body.dataset.executor==='ready'&&!project;
  const api=personal?'/api/':'/api/shared-nodes/';
  const cards=new Map(),requests=new Set();
  let active=true,sample=null,details=null,history={},historyFailed=false;
  let reading=false,readingHistory=false,historyAttempt=null,readAgain=false;
  const isActive=()=>active&&host.isConnected;
  const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const finite=Number.isFinite;
  const esc=escapeHtml;
  const gib=value=>finite(value)?(value/1048576).toFixed(1)+' GiB':'—';
  host.innerHTML='<div class="rn-toolbar">'+(selected?'<a class="rn-back" href="#/resources'+(project?'?scope=project':'')+'">‹ 节点概览</a>':'<h2>节点概览</h2>')+
    '<span class="rn-meta">正在读取采样…</span><p class="rn-error" role="status"></p></div>'+
    '<div class="'+(selected?'rn-current':'rn-grid')+'"></div><p class="rn-unavailable" hidden></p><div class="rn-workload" hidden></div>';
  const grid=host.querySelector('.rn-grid,.rn-current'),meta=host.querySelector('.rn-meta');
  const error=host.querySelector('.rn-error'),empty=host.querySelector('.rn-unavailable');
  let disk=null;
  if(!selected){const box=document.createElement('div');host.append(box);disk=createStorageView(box);}
  if(selected)details=createResourceDetails(host.querySelector('.rn-workload'),{personal,refresh:()=>refresh(true),isActive});

  function spark(points,now,limit,series,label){
    if(!finite(limit)||limit<=0||!finite(now))return '<p class="rn-unavailable">暂无趋势采样</p>';
    const lines=[];
    for(const [col,color] of series){
      let path='',previous=null,x,y;
      for(const p of points){
        if(!Array.isArray(p)||!finite(p[0])||p[0]<now-3600||p[0]>now)continue;
        if(!finite(p[col])){previous=null;continue;}
        x=(p[0]-now+3600)/10;
        y=38-36*Math.max(0,Math.min(1,p[col]/limit));
        path+=(previous!==null&&p[0]-previous<=25?'L':'M')+x.toFixed(1)+' '+y.toFixed(1)+' ';
        previous=p[0];
      }
      if(path)lines.push('<path d="'+path+'" stroke="var(--rn-'+color+')" fill="none" stroke-width="1.65" vector-effect="non-scaling-stroke"/>'+
        '<circle cx="'+x.toFixed(1)+'" cy="'+y.toFixed(1)+'" r="1.6" fill="var(--rn-'+color+')"/>');
    }
    return lines.length?'<svg class="rn-spark" viewBox="-1 0 362 40" preserveAspectRatio="none" role="img" aria-label="'+label+'">'+lines.join('')+'</svg>':
      '<p class="rn-unavailable">暂无趋势采样</p>';
  }
  function trends(n,now){
    const cpuSeries=n.role==='login'?[[2,'cpu']]:[[1,'allocation'],[2,'cpu']];
    const points=Array.isArray(n.trend)?n.trend:[];
    const legend='<span class="rn-legend"><span class="rn-cpu">实际用核</span>'+
      (n.role==='login'?'':'<span class="rn-allocation">已分配</span>')+'</span>';
    return '<div class="rn-trends"><h3>最近 1 小时</h3>'+
      '<div class="rn-trend"><div class="rn-trend-head">'+legend+'<span>0–'+esc(n.total??'—')+' 核</span></div>'+
      spark(points,now,n.total,cpuSeries,'最近一小时 CPU 核数趋势')+'</div>'+
      '<div class="rn-trend"><div class="rn-trend-head"><span class="rn-legend"><span class="rn-memory">可用内存</span></span><span>0–'+gib(n.memory)+'</span></div>'+
      spark(points,now,n.memory,[[3,'memory']],'最近一小时可用内存趋势')+'</div>'+
      '<div class="rn-axis"><span>−60 分钟</span><span>现在</span></div></div>';
  }
  function meter(label,value,fraction){
    const bar=finite(fraction)?'<progress max="100" value="'+Math.min(100,Math.max(0,fraction))+'" aria-label="'+label+'"></progress>':'';
    return '<div class="rn-meter"><span>'+label+'</span><strong>'+value+'</strong>'+bar+'</div>';
  }
  function cardContent(n,now){
    const login=n.role==='login',parts=n.partitions||[];
    const role=login?'登录节点':'计算节点'+(parts.length?' · '+parts.join('、'):'');
    const state=n.sample==='unavailable'?[n.state,'采样不可用'].filter(Boolean).join(' · '):n.state||(login?'在线':'调度状态未知');
    const used=finite(n.busy)?n.busy.toFixed(1)+'%':n.sample==='ok'?'采样中':'—';
    const available=finite(n.available)&&n.memory>0?100*n.available/n.memory:null;
    const facts=[['逻辑 CPU',finite(n.total)?n.total+' 核':'—'],['物理内存',gib(n.memory)],
      ['负载（1 / 5 / 15 分钟）',Array.isArray(n.load)?n.load.map(v=>finite(v)?v.toFixed(2):'—').join(' / '):'—']];
    if(!login)facts.push(['已分配 / 空闲 / 其他',[n.alloc,n.idle,n.other].map(v=>v??'—').join(' / ')+' 核']);
    return '<div class="rn-card-head"><div><small>'+esc(role)+'</small><h2>'+esc(n.name)+'</h2></div>'+
      '<span class="rn-state"'+(n.sample!=='ok'||/down|drain|fail|unknown/i.test(state)?' data-tone="warn"':'')+'>'+esc(state)+'</span></div>'+
      '<div class="rn-meters">'+meter('CPU 实际使用率',used,n.busy)+meter('可用内存',gib(n.available),available)+'</div>'+
      '<dl class="rn-facts">'+facts.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>'+trends(n,now);
  }
  function renderDetails(){
    const node=sample?.nodes.find(n=>n.name===selected);
    if(node)details.render(node,{owner:sample.owner,personal:sample.personal===true,history,historyFailed});
  }
  function paint(){
    const now=sample.time,stale=finite(now)&&Date.now()/1000-now>25;
    meta.textContent=[personal&&sample.owner?sample.owner:'',now?'采样 '+clock.format(now*1000):'等待采样','每 10 秒刷新'].filter(Boolean).join(' · ');
    error.textContent=[stale?'采样延迟，当前显示最近一次数据。':'',sample.status==='slurm-unavailable'?'Slurm 调度数据暂不可用。':''].filter(Boolean).join(' ');
    const nodes=selected?sample.nodes.filter(n=>n.name===selected):sample.nodes;
    const names=new Set(nodes.map(n=>n.name));
    for(const [name,el] of cards)if(!names.has(name)){el.remove();cards.delete(name);}
    empty.hidden=nodes.length>0;
    if(!nodes.length)empty.textContent=sample.status==='starting'?'正在采集节点状态…':selected?'当前采样中没有该节点。':'暂无节点采样。';
    for(const n of nodes){
      let card=cards.get(n.name);
      if(!card){
        card=document.createElement(selected?'section':'a');card.className='rn-card';
        if(!selected){
          card.href='#/resources?'+new URLSearchParams(project?{node:n.name,scope:'project'}:{node:n.name});
          card.setAttribute('aria-label','查看 '+n.name+' 节点详情');
        }
        grid.append(card);cards.set(n.name,card);
      }
      card.innerHTML=cardContent(n,now);
    }
    host.querySelector('.rn-workload').hidden=!selected||!nodes.length;
    if(selected&&nodes.length){
      renderDetails();
      if(nodes[0].role==='compute')readHistory();
    }
  }
  async function read(path){
    const ctl=new AbortController();requests.add(ctl);
    const timeout=setTimeout(()=>ctl.abort(),8000);
    try{
      const response=await fetch(api+path,{cache:'no-store',signal:ctl.signal});
      if(!response.ok)throw Error(response.status===401?'登录已过期，请重新登录工作台。':'采样接口返回 HTTP '+response.status+'。');
      return await response.json();
    }finally{clearTimeout(timeout);requests.delete(ctl);}
  }
  async function readHistory(){
    if(readingHistory||(historyAttempt!==null&&Date.now()-historyAttempt<60000))return;
    readingHistory=true;historyAttempt=Date.now();
    try{
      const data=await read('history');
      if(!isActive())return;
      history=data;historyFailed=false;
    }catch{historyFailed=true;}
    finally{readingHistory=false;if(isActive())renderDetails();}
  }
  async function refresh(afterAction=false){
    if(!isActive()||document.hidden)return;
    if(reading){if(afterAction)readAgain=true;return;}
    reading=true;
    try{
      const data=await read(selected?'status':'overview');
      if(!isActive())return;
      if(!Array.isArray(data.nodes))throw Error('节点采样格式无效。');
      sample=data;paint();
    }catch(err){
      if(isActive()){
        if(!sample)meta.textContent='每 10 秒刷新';
        error.textContent=(err.name==='AbortError'?'采样请求超时。':err.message)+' 下次刷新时重试。';
      }
    }finally{
      reading=false;
      if(readAgain&&isActive()){readAgain=false;refresh();}
    }
  }
  const onVisible=()=>{if(!document.hidden)refresh();};
  document.addEventListener('visibilitychange',onVisible);
  const timer=setInterval(()=>refresh(),10000);
  stopFrame=()=>{
    if(!active)return;
    active=false;clearInterval(timer);document.removeEventListener('visibilitychange',onVisible);
    for(const ctl of requests)ctl.abort();
    details?.dispose();
    disk?.dispose();
  };
  queueMicrotask(()=>refresh());
}
