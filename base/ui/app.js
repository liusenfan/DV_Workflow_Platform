'use strict';
const $ = id => document.getElementById(id);
const shapes = {
  home:'M3 10l9-7 9 7 M5 9v11h5v-6h4v6h5V9', task:'M6 3h12v18H6z M9 8h6 M9 12h6 M9 16h4',
  plan:'M3 6h18v15H3z M7 3v6 M17 3v6 M3 11h18', report:'M5 3h10l4 4v14H5z M14 3v5h5 M8 16l3-3 2 1 3-4',
  data:'M3 6l9-4 9 4-9 5z M3 11l9 5 9-5 M3 16l9 5 9-5', settings:'M3 6h10m4 0h4 M3 12h3m4 0h11 M3 18h11m4 0h3 M13 4v4 M7 10v4 M15 16v4',
  design:'M9 3h6 M10 3v6L4 19q0 2 2 2h12q2 0 2-2l-6-10V3 M8 15h8', code:'M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16',
  play:'M8 4l12 8-12 8z', gap:'M20 12a8 8 0 1 1-7-8 M12 12l8-8 M16 4h4v4', history:'M3 10a9 9 0 1 1 1 7 M3 4v6h6 M12 7v6l4 2',
  list:'M8 6h13 M8 12h13 M8 18h13 M3 6h1 M3 12h1 M3 18h1', cpu:'M6 6h12v12H6z M9 9h6v6H9z M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3',
  search:'M16.5 16.5L21 21 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0', laptop:'M5 4h14v13H5z M2 20h20l-3-3H5z',
  branch:'M7 8v9 M17 8q0 6-10 6 M9 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M19 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M9 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0'
};
const icon = key => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+shapes[key]+'"/></svg>';
const groups = [
  ['验证工作流', [['w1','设计分析','design','W1'],['w2','TP 工程','code','W2'],['w3','回归覆盖','play','W3'],['w4','Gap 闭环','gap','W4']]],
  ['任务管理', [['mine','我的任务','task'],['tasks','任务列表','list'],['history','运行历史','history'],['plan','定时计划','plan'],['reports','报告中心','report']]],
  ['数据与资源', [['cases','Case 记录','code'],['bugs','Bug 记录','list'],['coverage','回归数据 (VDB/URG)','data'],['resources','仿真资源','cpu'],['config','版本与配置','settings']]]
];
const topItems = [['workbench','工作台','home'],['w3','任务','task'],['plan','计划','plan'],['reports','报告','report'],['data','数据','data'],['config','配置','settings']];
const pages = new Map([...topItems,...groups.flatMap(g=>g[1])].map(row=>[row[0],row]));
pages.set('local-regression',['local-regression','本地回归','laptop']);
const cards = [
  {name:'本地回归',kind:'可配置',icon:'laptop',description:'选择本地代码、仿真域和用例范围。'},
  {name:'日常 Git 回归',kind:'待接入',icon:'branch',description:'使用指定 Git 分支，执行每日增量回归。'},
  {name:'全量 Git 回归',kind:'待接入',icon:'data',description:'使用计划版本，覆盖全部仿真域和用例。'}
];
const catalogPages=new Set(['w3','mine','tasks','history','reports','plan']);
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let catalog=null;
const removedRecords=new Set();
const link = (id,label,cls='link')=>'<a class="'+cls+'" href="#/'+id+'">'+label+'</a>';
const title = row=>(row[3]?row[3]+' · ':'')+row[1];
const tiles = ids=>'<div class="tiles">'+ids.map(id=>link(id,icon(pages.get(id)[2])+title(pages.get(id)),'tile')).join('')+'</div>';
const primary = id=>['cases','bugs','coverage','resources','data'].includes(id)?'data':topItems.some(row=>row[0]===id)?id:'w3';
const personalSession = location.protocol==='http:' && /^fm-[a-f0-9]{32}\.localhost$/.test(location.hostname);
const hosted = location.origin==='https://bach-core-dv-workbench.famous-chick-8901.chatgpt.site';
const tabKey = 'fastone-inline-connection-'+document.body.dataset.session;
const hex = bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
async function invitation(){
  const proof=hex(crypto.getRandomValues(new Uint8Array(32)));
  const digest=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof))));
  const id=hex(crypto.getRandomValues(new Uint8Array(16)));
  const port=20000+crypto.getRandomValues(new Uint16Array(1))[0]%20000;
  return {proof,digest,id,port};
}
let saved=null, nextInvite=null, stopFrame=()=>{};
if(hosted){
  try{
    const data=JSON.parse(sessionStorage.getItem(tabKey));
    if(data && /^[a-f0-9]{32}$/.test(data.id) && /^[a-f0-9]{64}$/.test(data.proof)
        && Number.isInteger(data.port) && data.port>=20000 && data.port<40000)saved=data;
  }catch{}
  invitation().then(value=>{nextInvite=value});
}
function resourcePanel(fragment=''){
  const regression=fragment==='#/regression',sync=fragment==='#/catalog';
  const heading=sync?'个人回归记录':regression?'Fastone 本地回归':fragment==='#/case-history'?'Case 执行记录':fragment==='#/project-bugs'?'项目 Bug 库':fragment?'回归任务详情':'Fastone 节点监控';
  if(personalSession){
    if(sync)return '<div id="connect-status"><p role="status">正在读取 Fastone 记录…</p></div>';
    return '<iframe class="monitor-frame" src="/monitor'+fragment+'" title="'+heading+'"></iframe>';
  }
  if(!hosted)return section(heading,'cpu','<div class="connect-monitor"><a class="btn" href="https://bach-core-dv-workbench.famous-chick-8901.chatgpt.site/'+escapeHtml(location.hash||'#/w3')+'">进入私有工作台</a></div>');
  const setup='<details id="connector-setup"><summary>首次使用：安装 Windows 连接器</summary><ol>'+
    '<li>在这台电脑的 PowerShell 用自己的账号登录一次 Fastone。已有主机别名可用 <code>ssh fastone</code>；否则使用公司提供的 <code>ssh 用户名@登录主机</code>。</li>'+
    '<li><a class="link" href="/downloads/Fastone-Monitor-Windows.zip" download>下载 Windows 连接器（ZIP）</a>，解压后运行 <code>Install.cmd</code>。输入上一步成功使用的 SSH 目标（省略 ssh）。</li>'+
    '<li>安装后点击「连接 Fastone」。浏览器如有提示，请允许打开连接器以及访问本机网络。</li></ol></details>';
  return '<div class="connect-monitor" id="connect-status"><p role="status">'+(sync?'连接 Fastone 查看当前账号的真实记录。':regression?'连接个人 Fastone 账号后配置并提交回归。':'连接个人 Fastone 会话查看明细。')+'</p><button class="btn" id="connect-inline">连接 Fastone</button>'+setup+'</div><iframe id="inline-monitor" data-fragment="'+fragment+'" class="monitor-frame" hidden title="'+heading+'" referrerpolicy="no-referrer" allow="loopback-network; local-network-access"></iframe>';
}
function connectInline(){
  if(!nextInvite){
    const msg=$('connect-status')?.querySelector('p');
    if(msg)msg.textContent='连接尚未准备好，请稍后再点一次。';
    return;
  }
  catalog=null;paintCatalog();
  saved=nextInvite;nextInvite=null;
  invitation().then(value=>{nextInvite=value});
  try{sessionStorage.setItem(tabKey,JSON.stringify(saved))}catch{}
  location.assign('bach-dv-inline://connect/'+saved.port+'/'+saved.id+'/'+saved.digest);
  mountInline();
}
function mountInline(){
  stopFrame();
  const frame=$('inline-monitor'), status=$('connect-status');
  if(!frame || !saved)return;
  const connection=saved, origin='http://fm-'+connection.id+'.localhost:'+connection.port;
  const message=status.querySelector('p'), button=$('connect-inline');
  status.hidden=false;frame.hidden=true;button.hidden=true;
  message.textContent='正在连接个人监控。浏览器询问时，请允许连接本机。';
  let retry, deadline, attempts=0, reachedConnector=false;
  function receive(event){
    if(event.source!==frame.contentWindow || event.origin!==origin)return;
    if(event.data==='fastone-ready'){
      reachedConnector=true;
      message.textContent='已连到本机连接器，正在验证 Fastone 会话…';
      clearTimeout(retry);
      frame.contentWindow.postMessage({type:'fastone-auth',proof:connection.proof},origin);
    }
    if(frame.dataset.fragment==='#/catalog' && event.data?.type==='fastone-task-catalog'){
      acceptCatalog(event.data.catalog);return;
    }
    if(event.data==='fastone-connected' && frame.dataset.fragment){
      clearTimeout(deadline);stopFrame();frame.removeAttribute('src');
      message.textContent='个人会话需要更新，请重新连接 Fastone。';button.textContent='重新连接';button.hidden=false;
      return;
    }
    if(['fastone-connected','fastone-regression-connected','fastone-catalog-connected','fastone-detail-connected','fastone-report-connected','fastone-cases-connected','fastone-project-bugs-connected'].includes(event.data)){
      clearTimeout(deadline);
      message.textContent='Fastone 个人会话';button.textContent='重新连接';button.hidden=false;frame.hidden=frame.dataset.fragment==='#/catalog';
    }
  }
  function loadFrame(){
    frame.src=origin+'/embedded'+frame.dataset.fragment;
    retry=setTimeout(loadFrame,Math.min(1500*(++attempts),6000));
  }
  window.addEventListener('message',receive);
  stopFrame=()=>{clearTimeout(retry);clearTimeout(deadline);window.removeEventListener('message',receive)};
  deadline=setTimeout(()=>{
    stopFrame();frame.removeAttribute('src');
    message.textContent=reachedConnector?'已连到连接器，但会话验证未完成。请重新连接。':'浏览器尚未收到本机连接器的响应。请按下方步骤确认安装、SSH 登录和浏览器授权。';
    if(!reachedConnector)$('connector-setup').open=true;
    button.textContent='重新连接';button.hidden=false;
  },150000);
  loadFrame();
}
function section(name,symbol,body,extra=''){
  return '<section class="section"><div class="section-head"><h2>'+icon(symbol)+name+'</h2>'+extra+'</div>'+body+'</section>';
}
function hero(heading,description,actions=''){
  return '<div class="hero"><div><h1>'+heading+'</h1><p>'+description+'</p></div><div class="actions">'+actions+'</div></div>';
}
function planPanel(detail=false){
  const body=catalog?.plans.map(p=>'<article><strong>'+escapeHtml(p.command)+'</strong><p>'+escapeHtml(p.schedule)+' · '+escapeHtml(p.zone)+'</p></article>').join('');
  return section('定时回归计划','plan',body?'<div class="schedule">'+body+'</div>':empty(catalog?.planStatus==='unavailable'?'当前账号的 crontab 暂不可读。':'当前账号在 '+(catalog?.host||'Fastone')+' 的 crontab 中没有 CGen 回归排期。'),detail?'':link('plan','查看计划'));
}
function empty(text){
  return '<p class="empty">'+escapeHtml(!catalog?'等待 Fastone 个人会话。':text)+'</p>';
}
function jobProgress(r){
  const p=r.progress||{}, state=r.state;
  const exact=Number.isSafeInteger(p.done)&&Number.isSafeInteger(p.total)&&p.total>0&&p.done>=0&&p.done<=p.total;
  if(state==='RUNNING'&&!r.result){
    const label=escapeHtml(p.label||'运行中');
    if(exact){
      const percent=Math.floor(p.done*100/p.total);
      return '<div class="job-progress"><span>'+label+' · '+p.done+'/'+p.total+'（'+percent+'%）</span><progress aria-label="'+label+'" max="'+p.total+'" value="'+p.done+'"></progress></div>';
    }
    return '<div class="job-progress"><span>'+label+'</span><progress aria-label="'+label+'"></progress></div>';
  }
  if(r.result==='PASS'&&state==='COMPLETED')return '<div class="job-progress"><span>已完成 · 100%</span><progress aria-label="已完成" max="1" value="1"></progress></div>';
  if(r.finished)return '已结束';
  if(r.result)return '结果已生成';
  if(state==='PENDING')return '排队中';
  return state==='COMPLETING'?'收尾中':'—';
}
function runTable(name,rows,allowRemove=false){
  const headings=['Slurm ID','用例 / 批次','工作区','核数','Slurm 状态','执行进度','提交时间','CGen 结果',''];
  const body=rows.map(r=>{
    const state=r.job?r.state:r.message;
    const when=new Date(r.time*1000).toLocaleString('zh-CN',{hour12:false});
    const path=String(r.repo);
    const actions=[];
    if(r.job)actions.push(link('run/'+encodeURIComponent(r.request),'详情'));
    if(allowRemove && r.user===catalog?.user && /^[a-f0-9]{32}$/.test(r.request))
      actions.push('<button type="button" class="btn" data-remove-record="'+r.request+'">删除</button>');
    return '<tr><td class="mono">'+escapeHtml(r.job||'—')+'</td><td>'+escapeHtml(r.command)+'</td><td title="'+escapeHtml(path)+'">'+escapeHtml(path.split('/').slice(-2).join('/'))+'</td><td>'+escapeHtml(r.cores)+'</td><td>'+escapeHtml(state)+'</td><td>'+jobProgress(r)+'</td><td>'+escapeHtml(when)+'</td><td>'+escapeHtml(r.result||(r.finished?'无判定':'—'))+'</td><td>'+actions.join('　')+'</td></tr>';
  }).join('');
  return section(name,'list',body?'<div class="scroll"><table><thead><tr>'+headings.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>':empty('当前账号暂无符合条件的记录。'));
}
function paintCatalog(){
  const panel=$('catalog-panels');
  if(!panel)return;
  const page=panel.dataset.page, rows=catalog?.rows||[];
  if(page==='w3')panel.innerHTML=planPanel()+runTable('最近回归任务',rows.slice(0,10));
  else if(page==='plan')panel.innerHTML=planPanel(true);
  else if(page==='reports'){
    const archives=catalog?.archives||[];
    const table=archives.map(r=>'<tr><td>'+link('archive/'+encodeURIComponent(r.id),escapeHtml(r.title))+'</td><td class="mono">'+escapeHtml(r.run)+'</td><td>'+escapeHtml(r.verdict)+'</td><td>'+escapeHtml(r.total)+'</td><td>'+escapeHtml(r.passed)+' / '+escapeHtml(r.failed)+' / '+escapeHtml(r.unrun)+'</td><td>'+escapeHtml(r.rate||'—')+'</td></tr>').join('');
    const body=table?'<div class="scroll"><table><thead><tr><th>报告</th><th>CGen Run</th><th>判定</th><th>RTL 总数</th><th>通过 / 失败 / 未运行</th><th>通过率</th></tr></thead><tbody>'+table+'</tbody></table></div>':
      empty(catalog && !('archives' in catalog)?'请重新连接 Fastone 以加载报告归档。':'当前账号尚未归档 W3 HTML 报告。');
    panel.innerHTML=section('归档回归报告','report',body,link('report-import','导入 HTML 报告'))+runTable('工作台作业报告',rows.filter(r=>r.result));
  }
  else {
    const filtered=page==='history'?rows.filter(r=>r.finished):rows;
    panel.innerHTML=runTable(pages.get(page)[1],filtered,page==='tasks'||page==='mine');
  }
}
function acceptCatalog(value){
  const catalogError=!value||!Array.isArray(value.rows)||!Array.isArray(value.plans);
  if(!catalogError)catalog={...value,rows:value.rows.filter(r=>!removedRecords.has(value.user+'/'+r.request))};
  const msg=$('connect-status')?.querySelector('p');
  if(msg)msg.textContent=catalogError?(catalog?'同步失败，显示上次记录。':'暂时无法同步个人回归记录。'):
    catalog.user+' · 最近同步 '+new Date(catalog.time*1000).toLocaleTimeString('zh-CN')+' · 每 10 秒刷新';
  paintCatalog();
}
function mountCatalog(){
  if(!personalSession){if(hosted)mountInline();return}
  let cancelled=false;
  const sync=async()=>{
    let data=null;
    try{const r=await fetch('/api/task-catalog',{cache:'no-store',signal:AbortSignal.timeout(9500)});if(r.ok)data=await r.json()}catch{}
    if(!cancelled)acceptCatalog(data);
  };
  const ticker=setInterval(sync,10000);
  stopFrame=()=>{cancelled=true;clearInterval(ticker)};
  sync();
}
function regression(){
  const actions=[['plan','回归计划','plan'],['history','历史回归','history'],['cases','Case 记录','data']].map(([id,t,i])=>link(id,icon(i)+t,'btn')).join('');
  const body=cards.filter((_,i)=>i===0 || document.body.dataset.role==='admin').map((c,i)=>'<article class="launch-card"><div class="card-top"><span class="glyph">'+icon(c.icon)+'</span><span class="tag">'+c.kind+'</span></div><h3>'+c.name+'</h3><p>'+c.description+'</p><button class="action" data-launch="'+i+'">'+icon(i?'play':'settings')+(i?'一键启动':'配置并启动')+'</button></article>').join('');
  return hero('<span class="code">W3</span>回归覆盖<small>Regression / Coverage</small>','启动回归任务，跟踪执行进度，查看覆盖结果与验证证据。',actions)+'<section><h2 class="launch-title">'+icon('play')+'启动回归任务</h2><div class="launch-grid">'+body+'</div></section>';
}
const descriptions={workbench:'进入各阶段的验证工作流。',data:'浏览验证数据与仿真资源。',plan:'查看当前 Fastone 账号的 CGen 定时回归。',tasks:'查看当前账号通过工作台登记的全部回归提交。',history:'查看已结束的回归任务。',mine:'查看当前 Fastone 账号提交的回归。',w1:'设计文档、规格解读与模块分析。',w2:'验证测试点的提取、审查与维护。',w4:'跟踪覆盖缺口及其关闭状态。',reports:'查看已产生 CGen 最终判定的回归及作业日志。',cases:'连接自己的 Fastone 账号，查看单跑和批次回归的逐例执行记录。',coverage:'管理覆盖率数据库与 URG 结果。',resources:'查看仿真节点和计算资源。',config:'管理代码版本与仿真环境配置。'};
function mountBugs(){
  const list=$('bug-list'), notice=$('bug-message'), more=$('bug-more');
  let rows=[], next=null, seq=0;
  async function load(append=false){
    const request=++seq;
    notice.textContent='正在读取…';more.disabled=true;
    try{
      const response=await fetch('/api/bugs'+(append?'?before='+next:''),{cache:'no-store'});
      const data=await response.json();
      if(!response.ok)throw Error(data.message||'读取失败。');
      if(!list.isConnected||request!==seq)return;
      rows=append?rows.concat(data.rows):data.rows;next=data.next;
      list.innerHTML=rows.length?'<div class="scroll"><table><thead><tr><th>标题</th><th>case_name</th><th>状态</th><th>更新时间</th></tr></thead><tbody>'+
        rows.map(b=>'<tr><td><button class="link" data-bug="'+b.id+'">'+escapeHtml(b.title)+'</button></td><td>'+escapeHtml(b.case_name||'—')+
          '</td><td>'+(b.status==='resolved'?'已解决':'待解决')+'</td><td>'+escapeHtml(new Date(b.updated*1000).toLocaleString('zh-CN'))+'</td></tr>').join('')+'</tbody></table></div>':'';
      notice.textContent=rows.length?'':'还没有 Bug 记录。';more.hidden=!next;more.disabled=false;
    }catch(e){if(list.isConnected&&request===seq){notice.textContent=e.message;more.disabled=false}}
  }
  function openBug(row){
    const request=row?null:hex(crypto.getRandomValues(new Uint8Array(16)));
    dialog(row?'Bug #'+row.id:'登记 Bug','<form id="bug-form"><label>标题<input name="title" required maxlength="160"></label>'+
      '<label>关联 case_name（选填）<input name="case_name" maxlength="256"></label>'+
      '<label>问题描述（选填）<textarea name="description" rows="5" maxlength="4000"></textarea></label>'+
      '<label>状态<select name="status"><option value="open">待解决</option><option value="resolved">已解决</option></select></label>'+
      '<button class="btn" type="submit">保存</button><p id="bug-feedback" role="status"></p></form>');
    const form=$('bug-form'), fields=form.elements, feedback=$('bug-feedback');
    if(row)for(const key of ['title','case_name','description','status'])fields.namedItem(key).value=row[key];
    fields.namedItem('title').focus();
    form.onsubmit=async e=>{
      e.preventDefault();
      const button=form.querySelector('[type=submit]');button.disabled=true;feedback.textContent='正在保存…';
      try{
        const body=Object.fromEntries(new FormData(form));
        Object.assign(body,row?{id:row.id,revision:row.revision}:{request});
        const response=await fetch('/api/bugs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        const data=await response.json();if(!response.ok)throw Error(data.message||'保存失败。');
        if(form.isConnected&&$('modal').open)$('modal').close();
        if(list.isConnected)await load();
      }catch(error){feedback.textContent=error.message;button.disabled=false}
    };
  }
  $('bug-new').onclick=()=>openBug(null);
  list.onclick=e=>{const b=e.target.closest('[data-bug]');if(b)openBug(rows.find(r=>r.id===Number(b.dataset.bug)))};
  more.onclick=()=>load(true);
  load();
}
function render(){
  stopFrame();
  const id=location.hash.replace(/^#\//,'')||'w3';
  const detail=/^run\/[a-f0-9]{32}$/.test(id);
  const archive=/^archive\/[a-f0-9]{64}$/.test(id)||id==='report-import';
  const page=archive?[id,id==='report-import'?'导入回归报告':'归档回归报告','report']:detail?[id,'作业详情','task']:pages.get(id);
  if(!page){location.replace('#/w3');return}
  const category=archive?'reports':primary(id);
  $('topnav').innerHTML=topItems.map(([key,t,i])=>'<a href="#/'+key+'" '+(key===category?'aria-current="page"':'')+'>'+icon(i)+t+'</a>').join('');
  $('side').innerHTML=groups.map(([group,items])=>'<section class="nav-group"><header>'+group+'</header>'+items.map(([key,t,i,w])=>'<a href="#/'+key+'" '+(key===id?'aria-current="page"':'')+'>'+icon(i)+(w?'<span class="wf">'+w+'</span>':'')+t+'</a>').join('')+'</section>').join('');
  const parent=topItems.find(t=>t[0]===category)[1];
  $('crumb').innerHTML=parent+'<span>/</span>'+title(page);
  document.title=title(page)+' · Bach Core DV';
  let content=hero(title(page),descriptions[id]||'');
  if(id==='w3') content=regression();
  else if(id==='workbench'||id==='data')content+=tiles(groups[id==='data'?2:0][1].map(row=>row[0]));
  else if(id==='cases')content+=resourcePanel('#/case-history');
  else if(id==='bugs')content=hero('Bug 记录','连接 Fastone 后可查询项目 Bug，并向共享仓库提交变更。')+
    '<div class="project-bug-panel">'+resourcePanel('#/project-bugs')+'</div>'+
    section('我的草稿','list','<div id="bug-list"></div><p class="empty" id="bug-message" role="status"></p><button class="btn" id="bug-more" hidden>加载更多</button>','<button id="bug-new" class="btn">登记个人草稿</button>');
  else if(id==='resources') content+=resourcePanel();
  else if(id==='local-regression')content=hero('本地回归','使用 Fastone 工作区中的代码，以个人账号提交 Slurm 作业。',link('w3','返回回归覆盖','btn'))+resourcePanel('#/regression');
  else if(detail)content=hero('回归作业详情','查看本次提交的调度状态、CGen 判定和作业日志。',link('tasks','返回任务列表','btn'))+resourcePanel('#/'+id);
  else if(archive)content=hero(page[1],'当前 Fastone 账号的 W3 输出文档。',link('reports','返回报告中心','btn'))+resourcePanel('#/'+id);
  else if(!catalogPages.has(id))content+=section(page[1],page[2],'<p class="empty">此模块已预留，业务功能待接入。</p>');
  if(catalogPages.has(id))content+=resourcePanel('#/catalog')+'<div id="catalog-panels" data-page="'+id+'"></div>';
  $('view').innerHTML=content;
  if(id==='bugs')mountBugs();
  const live=id==='bugs'||id==='cases'||id==='resources'||id==='local-regression'||detail||archive||catalogPages.has(id);
  if(catalogPages.has(id)){paintCatalog();mountCatalog()}
  else if(live && hosted)mountInline();
  const env=document.querySelector('.environment div');
  if(id==='bugs')env.innerHTML='工作台<small>个人记录</small>';
  else if(live)env.innerHTML='Fastone<small>个人工作区</small>';
  else env.innerHTML='原型环境<small>本地示例数据</small>';
  document.body.classList.remove('menu-open');
  $('menu').setAttribute('aria-expanded','false');
  if($('modal').open)$('modal').close();
}
function dialog(heading,body){
  $('dialogTitle').textContent=heading;
  $('dialogBody').innerHTML=body;
  $('modal').showModal();
}
async function removeRecord(request){
  if(personalSession){
    const response=await fetch('/api/remove-task-record',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({request}),signal:AbortSignal.timeout(15000)});
    const data=await response.json();
    if(!response.ok||data.request!==request)throw Error(data.message||'删除未完成，请刷新后重试。');
    return;
  }
  const frame=$('inline-monitor');
  if(!hosted||!saved||frame?.dataset.fragment!=='#/catalog'||!frame.contentWindow)throw Error('请先连接 Fastone。');
  const origin='http://fm-'+saved.id+'.localhost:'+saved.port;
  const login=await fetch('/auth/me',{cache:'no-store',signal:AbortSignal.timeout(8000)});
  if(!login.ok || (await login.json()).sessionTag!==document.body.dataset.session)
    throw Error('工作台登录已失效，请刷新页面后重新登录。');
  if(frame!==$('inline-monitor') || !frame.contentWindow)throw Error('连接已变更，请重新选择任务。');
  await new Promise((resolve,reject)=>{
    const channel=new MessageChannel();
    const timeout=setTimeout(()=>{
      channel.port1.close();reject(Error('未收到个人会话回复，请重新连接 Fastone 后核对。'));
    },18000);
    channel.port1.onmessage=event=>{
      clearTimeout(timeout);channel.port1.close();
      if(event.data?.request===request)resolve();else reject(Error(event.data?.message||'删除未完成。'));
    };
    frame.contentWindow.postMessage({type:'fastone-remove-task-record',request},origin,[channel.port2]);
  });
}
function confirmRemoveRecord(request){
  const row=catalog?.rows.find(r=>r.request===request&&r.user===catalog.user);
  if(!row)return;
  const user=row.user,connection=saved;
  dialog('删除任务记录','<p><strong>'+escapeHtml(row.job?'#'+row.job:row.request)+'</strong> · '+escapeHtml(row.command)+'</p>'+
    '<p>从任务列表、最近回归和运行历史移除这条记录。作业继续按原状态执行，Case 执行记录、日志和报告会保留。</p>'+
    '<div class="actions"><button class="btn" id="keep-record">取消</button><button class="btn" id="confirm-remove">确认删除</button></div><p role="status" id="remove-status"></p>');
  $('keep-record').focus();
  $('keep-record').onclick=()=>$('modal').close();
  const button=$('confirm-remove'),status=$('remove-status');
  button.onclick=async()=>{
    if(catalog?.user!==user||saved!==connection){status.textContent='账号连接已变更，请重新选择任务。';return}
    button.disabled=true;status.textContent='正在删除…';
    try{
      await removeRecord(request);
      removedRecords.add(user+'/'+request);
      if(catalog?.user===user){catalog.rows=catalog.rows.filter(r=>r.request!==request);paintCatalog()}
      if(button.isConnected&&$('modal').open)$('modal').close();
    }catch(e){status.textContent=e.message||'删除未完成，请重试。';button.disabled=false}
  };
}
function openLaunch(i){
  if(i!==0 && document.body.dataset.role!=='admin')return;
  if(i===0){
    history.pushState(null,'','#/local-regression');
    render();
    if(hosted && !saved)connectInline();
    return;
  }
  dialog(cards[i].name,'<p>此入口待接入。已配置的 CGen 定时回归可在「定时计划」查看。</p>');
}
function search(){
  if($('modal').open)return;
  dialog('搜索工作台','<label>模块名称或任务 ID<input id="query" type="search" autocomplete="off"></label><div id="hits"></div>');
  const update=()=>{
    const q=$('query').value.trim().toLowerCase();
    const modules=[...pages.values()].filter(p=>title(p).toLowerCase().includes(q)).map(p=>link(p[0],title(p)));
    const tasks=q?(catalog?.rows||[]).filter(r=>r.job && (r.job+' '+r.command).toLowerCase().includes(q)).map(r=>link('run/'+encodeURIComponent(r.request),'#'+escapeHtml(r.job)+' · '+escapeHtml(r.command))):[];
    $('hits').innerHTML=[...modules,...tasks].join('')||'<p>没有匹配结果</p>';
  };
  $('query').oninput=update;update();$('query').focus();
}
document.addEventListener('click',e=>{
  const target=e.target.closest('button,a');
  if(!target)return;
  if(target.dataset.removeRecord){confirmRemoveRecord(target.dataset.removeRecord);return}
  if(target.id==='connect-inline'){connectInline();return}
  if(target.matches('a[href="#/resources"]') && hosted && !saved && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey){
    e.preventDefault();
    if(location.hash!=='#/resources')history.pushState(null,'','#/resources');
    render();
    connectInline();
    return;
  }
  if(target.dataset.launch!==undefined)openLaunch(Number(target.dataset.launch));
  if(target.matches('#hits a'))$('modal').close();
  if(target.closest('#side')||target.closest('#topnav'))document.body.classList.remove('menu-open');
});
$('search').onclick=search;
$('close').onclick=()=>$('modal').close();
$('menu').onclick=()=>{$('menu').setAttribute('aria-expanded',document.body.classList.toggle('menu-open'))};
document.addEventListener('keydown',e=>{if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!$('modal').open){e.preventDefault();search()}});
document.querySelector('[data-icon="search"]').innerHTML=icon('search');
window.addEventListener('hashchange',render);
async function start(){
  const grant=personalSession && /^#ssh=([a-f0-9]{64})$/.exec(location.hash);
  if(grant){
    history.replaceState(null,'','#/resources');
    try{
      const r=await fetch('/api/login',{method:'POST',headers:{Authorization:'Bearer '+grant[1]},cache:'no-store'});
      if(!r.ok && !(await fetch('/api/overview',{cache:'no-store'})).ok)throw Error();
    }catch{
      $('view').textContent='个人监控登录已失效，请重新打开 Fastone 节点监控快捷方式。';
      return;
    }
  }
  if(personalSession && /^#\/node\/(login-1|compute-1)$/.test(location.hash)){
    location.replace('/monitor'+location.hash);
    return;
  }
  render();
}
function leaveAccount(){
  stopFrame();
  sessionStorage.removeItem(tabKey);
  document.querySelectorAll('.monitor-frame').forEach(frame=>frame.remove());
  location.reload();
}
$('account-logout').onclick=async()=>{
  const r=await fetch('/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  if(r.ok)leaveAccount();
};
async function checkAccount(){
  try{
    const r=await fetch('/auth/me',{cache:'no-store'});
    if(!r.ok || (await r.json()).sessionTag!==document.body.dataset.session)leaveAccount();
  }catch{leaveAccount()}
}
window.addEventListener('pageshow',e=>{if(e.persisted)checkAccount()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkAccount()});
setInterval(checkAccount,30000);
start();
