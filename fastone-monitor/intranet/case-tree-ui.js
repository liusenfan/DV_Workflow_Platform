let caseTreeCache=null;
let caseEnvironmentOrigin=null;
const caseSubmissions=new Map();
function mountCaseTree(){
  const host=document.getElementById('case-tree');
  if(!host)return;
  const args=new URLSearchParams(location.hash.split('?')[1]||''),name=args.get('case'),file=args.get('file')||'';
  const scope='all',catalog=args.get('catalog')==='all'||!document.body.dataset.fastoneUid?'all':'mine';
  const definitions=new Map();
  const cacheKey=JSON.stringify([document.body.dataset.caseOwner,document.body.dataset.fastoneUid,scope,catalog]);
  const folder=path=>path.includes('/')?path.slice(0,path.lastIndexOf('/')):'';
  const rootPath='st';
  const esc=value=>escapeHtml(String(value??''));
  function url(params){const q=new URLSearchParams(Object.entries({scope:scope==='mine'?'mine':'',catalog:catalog==='all'?'all':'',...params}).filter(([,v])=>v!==null&&v!==undefined&&v!==''));return '#/cases'+(q.size?'?'+q:'')}
  const href=(params,label)=>'<a href="'+esc(url(params))+'">'+esc(label)+'</a>';
  const status=text=>'<p role="status" class="empty">'+esc(text)+'</p>';
  const pageSize=50, expanded=new Set();
  let query=args.get('q')||'',selected=args.get('dir')||rootPath;
  let listResult=['PASS','FAIL'].includes(args.get('listResult'))?args.get('listResult'):'';
  let moduleFilter=/^[a-zA-Z0-9_.-]+$/.test(args.get('module')||'')?args.get('module'):'';
  const moduleLabel=key=>({ts:'TS',dte:'DTE',mu:'MU',vu:'VU',rvcore:'RVCore',bach:'Bach 其他',other:'其他'}[key]||key);
  let backgroundPending=false,lastLoad=0,forceRefresh=args.get('refresh')==='1';
  let listPage=Math.max(1,parseInt(args.get('listPage'),10)||1),seq=0,busy=false;
  for(let dir=selected;dir&&dir!==rootPath;dir=folder(dir))expanded.add(dir);
  const pathLabel=path=>path||'来源待定位';
  const locationFor=a=>a.path+(a.line?' · 第 '+a.line+' 行':'');
  const listParams=()=>({dir:selected===rootPath?'':selected,q:query,module:moduleFilter,listResult,listPage:listPage>1?listPage:''});
  function scopeBar(data){
    const info=data.catalogInfo||{},date=value=>value?new Date(value*1000).toLocaleString('zh-CN'):'尚未同步';
    return '<div class="ct-visibility ct-fixed-scope"><a class="btn" href="#/cases?catalog=mine">我的工作区</a><a class="btn" href="#/cases?catalog=all">项目目录 · 只读</a><span>当前：<strong>'+ (info.project?'项目目录':'我的工作区')+'</strong></span><span>执行记录：<strong>项目全部</strong></span><button class="btn" data-refresh-catalog title="更新用例目录，历史结果保留">刷新目录</button></div>'+
      '<p class="ct-catalog-info">'+esc([info.workspace,info.branch,info.dirty?'有本地修改':''].filter(Boolean).join(' · '))+'</p>'+
      '<p class="ct-catalog-info ct-sync-info"><span>目录同步：'+esc(date(info.at))+'</span><span>项目结果最近同步：'+esc(date(info.resultsAt))+'</span>'+
      (info.updating?'<span role="status">后台更新中</span>':'')+'</p>'+
      (info.message?'<p class="ct-catalog-info" role="status">'+esc(info.message)+'</p>':'')+
      (data.offline?.length?'<p class="ct-catalog-info" role="status">'+esc(data.offline.join('、'))+' 暂未同步，显示已收录结果</p>':'');
  }
  function verdict(value){
    if(value==='PASS'||value==='FAIL')return '<span class="ct-verdict is-'+value.toLowerCase()+'">'+value+'</span>';
    const idle=value==='UNRUN',label=idle?'未运行':!value||value==='UNKNOWN'?'未判定':value;
    return '<span class="ct-verdict '+(idle?'is-idle':'is-unknown')+'">'+esc(label)+'</span>';
  }
  const keyFor=(path,name)=>{
    const {caseOwner,fastoneUid}=document.body.dataset;
    return 'case-submit:'+JSON.stringify(fastoneUid?[caseOwner,fastoneUid,path,name]:[caseOwner,path,name]);
  };
  function action(a){
    a=definitions.get(JSON.stringify([a.path,a.name]))||a;
    if(catalog==='all')return '<small>项目只读</small>';
    if(a.available===false||a.historical)return '<small>本工作区不可运行</small>';
    if(!a.path)return '<small>缺少定义路径</small>';
    const key=keyFor(a.path,a.name),s=caseSubmissions.get(key)||{};
    const origin=name?location.hash:url(listParams());
    const configLink='<a class="btn" href="'+esc(environmentHref(origin))+'" data-env-file="'+esc(a.path)+'" data-env-name="'+esc(a.name)+'">配置执行环境</a>';
    if(document.body.dataset.executor!=='ready')return configLink;
    const button='<button class="btn" type="button" data-case-file="'+esc(a.path)+'" data-case-name="'+esc(a.name)+'" '+
      (s.busy?'disabled ':'')+'title="用本人的 Fastone 工作区提交这一个 Case">'+(s.busy?'提交中…':s.job?'再次运行':'运行')+'</button>';
    return '<span class="case-action">'+button+(s.job?' <a href="#/run/'+esc(s.request)+'">作业 #'+esc(s.job)+'</a>':'')+
      (s.error?'<small role="status">'+esc(s.error)+'</small>':'')+(s.needsEnvironment?configLink:'')+'</span>';
  }
  host.onclick=async event=>{
    if(event.target.closest('[data-refresh-catalog]')){caseTreeCache=null;const q=new URLSearchParams(location.hash.split('?')[1]||'');q.set('refresh','1');q.set('t',Date.now());location.hash='#/cases?'+q;return;}
    const config=event.target.closest('a[data-env-file]');
    if(config){
      caseEnvironmentOrigin={hash:location.hash,file:config.dataset.envFile,name:config.dataset.envName};
      return;
    }
    const button=event.target.closest('button[data-case-file]');if(!button)return;
    const {caseFile:path,caseName:name}=button.dataset,key=keyFor(path,name);
    if(caseSubmissions.get(key)?.busy)return;
    const request=sessionStorage.getItem(key)||crypto.randomUUID().replaceAll('-','');
    const state={request,busy:true};caseSubmissions.set(key,state);sessionStorage.setItem(key,request);
    function paint(){
      for(const b of host.querySelectorAll('button[data-case-file]')){
        if(b.dataset.caseFile===path&&b.dataset.caseName===name)b.closest('.case-action').outerHTML=action({path,name});
      }
    }
    paint();
    try{
      const uid=document.body.dataset.fastoneUid;
      const r=await fetch('/api/run-case',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        request,file:path,name,sha:definitions.get(JSON.stringify([path,name]))?.sha,...(uid?{uid:Number(uid)}:{})
      })});
      const data=await r.json();
      if(r.status===422)sessionStorage.removeItem(key);
      if(r.status===409||r.status===503)state.needsEnvironment=true;
      if(!r.ok)throw Error(data.message||'提交未确认，请重试核对。');
      state.job=data.job;sessionStorage.removeItem(key);caseTreeCache=null;
    }catch(e){state.error=e.message}
    finally{state.busy=false;paint()}
  };
  function focusOrigin(){
    const origin=caseEnvironmentOrigin;
    if(!origin)return;
    caseEnvironmentOrigin=null;
    if(location.hash!==origin.hash)return;
    const target=[...host.querySelectorAll('[data-case-file],[data-env-file]')].find(el=>
      (el.dataset.caseFile??el.dataset.envFile)===origin.file&&(el.dataset.caseName??el.dataset.envName)===origin.name);
    if(target){target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'});}
  }
  function renderIndex(data){
    for(const item of data.items)definitions.set(JSON.stringify([item.path,item.name]),item);
    const makeFolder=(path,label)=>({path,label,items:[],dirs:new Map()});
    const root=makeFolder(rootPath,'全部用例'), nodes=new Map([[rootPath,root]]);
    const items=data.items.slice().sort((a,b)=>a.path.localeCompare(b.path)||(a.line||0)-(b.line||0)||a.name.localeCompare(b.name));
    for(const item of items){
      let node=root;
      node.items.push(item);
      for(const key of folder(item.path.slice(rootPath.length+1)).split('/').filter(Boolean)){
        if(!node.dirs.has(key)){
          const child=makeFolder(node.path+'/'+key,key);
          node.dirs.set(key,child);nodes.set(child.path,child);
        }
        node=node.dirs.get(key);node.items.push(item);
      }
      const filename=item.path.slice(item.path.lastIndexOf('/')+1);
      if(!node.dirs.has(filename)){
        const child={...makeFolder(item.path,filename),isFile:true};
        node.dirs.set(filename,child);nodes.set(child.path,child);
      }
      node.dirs.get(filename).items.push(item);
    }
    if(!nodes.has(selected))selected=rootPath;
    const relative=path=>path.slice(rootPath.length+1);
    const splitPath=path=>path.split('/').map(esc).join('/<wbr>');
    const caseName=s=>s.split('_').map(esc).join('_<wbr>');
    const folderIcon='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 5h6l2 2h8v9H2z"/></svg>';
    host.innerHTML=scopeBar(data)+'<section class="ct-browser" aria-label="用例目录"><div class="ct-bar">'+
      '<div class="ct-source">'+icon('branch')+'<code>'+rootPath+'/</code><small title="目录基线 Git 提交 '+esc(data.revision)+'">'+esc(data.revision.slice(0,10))+'</small></div>'+
      '<label class="ct-search">'+icon('search')+'<input type="search" id="case-source-query" aria-label="搜索 Case 名称或源码路径" maxlength="240"></label></div>'+
      '<div class="ct-columns"><nav class="ct-nav" aria-label="用例目录"><div class="ct-nav-head"><h2>目录</h2></div><div class="ct-nav-list"></div></nav>'+
      '<section class="ct-results" aria-label="Case 列表"><div class="ct-results-head"><label class="ct-mobile-dir">目录 <select aria-label="用例目录"></select></label>'+
      '<h2 class="ct-scope"></h2><span class="ct-total" role="status"></span>'+
      '<div class="ct-list-filters"><label class="ct-result-filter">模块 <select id="case-list-module" aria-label="筛选 Case 模块" title="按所属目录划分；RVCore 包含 pre_sim/test/rvcore 和 rvcore_dv 原生用例"><option value="">全部模块</option></select></label>'+
      '<label class="ct-result-filter">历史最近结果 <select id="case-list-result" aria-label="筛选 Case 历史最近结果"><option value="">全部</option><option value="PASS">PASS</option><option value="FAIL">FAIL</option></select></label></div></div>'+
      '<div id="case-tree-list"></div><div class="ct-pagination"></div></section></div></section>';
    if(data.unresolved?.length)host.insertAdjacentHTML('beforeend','<details class="nr-panel"><summary>来源待定位 · '+data.unresolved.length+' 条执行记录（已保留，未猜测源码归属）</summary><table><thead><tr><th>Case</th><th>提交人</th><th>作业</th><th>结果</th></tr></thead><tbody>'+data.unresolved.map(r=>'<tr><td>'+esc(r.name)+'</td><td>'+esc(r.owner)+'</td><td>#'+esc(r.job)+'</td><td>'+verdict(r.result)+'</td></tr>').join('')+'</tbody></table></details>');
    const find=s=>host.querySelector(s),box=find('#case-tree-list'),input=find('#case-source-query'),nav=find('.ct-nav-list');
    const mobile=find('.ct-mobile-dir select'),pager=find('.ct-pagination');
    input.value=query;
    const moduleSelect=find('#case-list-module');
    const modules=new Set(items.map(a=>caseModule(a.path)));
    if(moduleFilter)modules.add(moduleFilter);
    for(const key of [...modules].sort((a,b)=>moduleLabel(a).localeCompare(moduleLabel(b))))moduleSelect.add(new Option(moduleLabel(key),key));
    moduleSelect.value=moduleFilter;
    moduleSelect.onchange=()=>{moduleFilter=moduleSelect.value;choose(rootPath)};
    const resultSelect=find('#case-list-result');
    resultSelect.value=listResult;
    resultSelect.onchange=()=>{listResult=resultSelect.value;listPage=1;drawResults()};
    // The native select keeps the entire directory tree reachable on a small screen.
    for(const node of nodes.values()){
      mobile.add(new Option(node===root?node.label:relative(node.path),node.path));
    }
    function drawNav(){
      function row(node,depth){
        const path=esc(node.path),label=esc(node.label),open=expanded.has(node.path);
        const fold=node!==root&&node.dirs.size
          ?'<button class="ct-fold" type="button" data-fold="'+path+'" aria-expanded="'+open+'" aria-label="'+(open?'收起':'展开')+' '+label+'"></button>'
          :'<span class="ct-fold ct-leaf" aria-hidden="true"></span>';
        const html='<div class="ct-folder-row" style="--depth:'+depth+'">'+fold+
          '<button type="button" class="ct-dir" data-dir="'+path+'" aria-current="'+(node.path===selected)+'" title="'+path+'">'+
          (node===root?icon('data'):node.isFile?icon('report'):folderIcon)+'<span class="ct-name">'+label+'</span><span class="ct-count">'+node.items.length+'</span></button></div>';
        return html+(node===root||open?[...node.dirs.values()].map(c=>row(c,node===root?0:depth+1)).join(''):'');
      }
      nav.innerHTML=row(root,0);
      mobile.value=selected;
    }
    function table(slice){
      const cols=['name','result','count','count','count','source','duration','action'].map(k=>'<col class="ct-col-'+k+'">').join('');
      const labels=['Case 名称','历史最近 / 当前定义','运行次数','PASS','FAIL','定义位置','耗时参考','操作'];
      const rows=slice.map(a=>{
        const dest=url({file:a.path,case:a.name,...listParams(),dir:selected});
        const path=nodes.get(selected).isFile?nodes.get(selected).label:a.path.slice(selected.length+1);
        const source=splitPath(path)+(a.line?':'+esc(a.line):'')+(a.historical?' · 运行时定义':'');
        const timing=a.durationReference;
        const timingTip=timing?['最近一次有耗时记录的 PASS',timing.job?'作业 #'+timing.job:'',timing.owner,
          timing.at?new Date(timing.at*1000).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'',caseDurationScope].filter(Boolean).join(' · '):'暂无有逐例耗时记录的 PASS 样本';
        return '<tr><td><a class="ct-case" href="'+esc(dest)+'" title="'+esc(a.name)+'">'+caseName(a.name)+'</a></td>'+
          '<td>'+verdict(a.latestResult||(a.count?'UNKNOWN':'UNRUN'))+'<small title="按 Case、继承配置及可核验依赖匹配；DV/RTL 环境仍需查看运行详情">当前定义 '+(a.currentResult?esc(a.currentResult):(a.fingerprint?'暂无同定义记录':'依赖待核验'))+'</small></td><td>'+esc(a.count)+'</td><td>'+esc(a.pass||0)+'</td><td>'+esc(a.fail||0)+'</td><td><span class="ct-location" title="'+esc(locationFor(a))+'"><code>'+source+'</code></span></td>'+
          '<td class="ct-duration" title="'+esc(timingTip)+'">'+caseDuration(timing?.seconds)+(timing?'<small>最近 PASS</small>':'')+'</td><td>'+action(a)+'</td></tr>';
      });
      return '<div class="ct-table-scroll" role="region" aria-label="Case 列表，可横向滚动" tabindex="0"><table class="ct-table"><colgroup>'+cols+
        '</colgroup><thead><tr>'+labels.map(c=>'<th scope="col">'+c+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>';
    }
    function drawResults(){
      const scope=nodes.get(selected),q=query.trim().toLowerCase();
      const matches=scope.items.filter(a=>(!moduleFilter||caseModule(a.path)===moduleFilter)&&(!q||(a.name+' '+a.path).toLowerCase().includes(q))&&(!listResult||a.latestResult===listResult));
      listPage=Math.min(listPage,Math.max(1,Math.ceil(matches.length/pageSize)));
      const start=(listPage-1)*pageSize;
      input.placeholder=selected===rootPath?'搜索 Case 名称或源码路径':'在当前目录搜索 Case 或路径';
      find('.ct-scope').textContent=selected===rootPath?'全部用例':relative(selected);
      find('.ct-total').textContent=matches.length+' 个 Case';
      const groups=new Map();
      for(const item of matches.slice(start,start+pageSize)){
        if(!groups.has(item.path))groups.set(item.path,[]);
        groups.get(item.path).push(item);
      }
      box.innerHTML=matches.length?[...groups].map(([path,rows])=>
        '<section class="ct-file-group" aria-label="'+esc(path)+'">'+
        (scope.isFile?'':'<h3 class="ct-file-heading">'+href({...listParams(),dir:path,listPage:''},path.slice(selected.length+1))+'</h3>')+
        table(rows)+'</section>').join(''):status(q||listResult||moduleFilter?'当前筛选条件下没有匹配的 Case。':'当前范围暂无 Case。');
      pager.hidden=matches.length<=pageSize;
      pager.innerHTML=pager.hidden?'':'<span>'+String(start+1)+'–'+Math.min(start+pageSize,matches.length)+' / '+matches.length+'</span>'+
        '<button type="button" class="btn" data-page="-1" '+(start===0?'disabled':'')+'>上一页</button>'+
        '<button type="button" class="btn" data-page="1" '+(start+pageSize>=matches.length?'disabled':'')+'>下一页</button>';
      const next=url(listParams());
      if(location.hash!==next)history.replaceState(history.state,'',next);
    }
    function choose(path){
      selected=path;listPage=1;
      for(let p=path;p&&p!==rootPath;p=folder(p))expanded.add(p);
      drawNav();drawResults();
    }
    nav.onclick=e=>{
      const button=e.target.closest('button');if(!button)return;
      if(button.hasAttribute('data-fold')){
        const path=button.dataset.fold;
        if(expanded.has(path))expanded.delete(path);else expanded.add(path);
        drawNav();nav.querySelector('[data-fold="'+CSS.escape(path)+'"]')?.focus({preventScroll:true});
      }else{
        choose(button.dataset.dir);nav.querySelector('[aria-current="true"]')?.focus({preventScroll:true});
      }
    };
    mobile.onchange=()=>choose(mobile.value);
    // A slash typed in a source path belongs to this input, not the shell search shortcut.
    input.onkeydown=e=>{if(e.key==='/')e.stopPropagation()};
    input.oninput=()=>{query=input.value;listPage=1;drawResults()};
    pager.onclick=e=>{
      const b=e.target.closest('button[data-page]');if(!b||b.disabled)return;
      listPage+=Number(b.dataset.page);drawResults();
      box.querySelector('.ct-table-scroll')?.focus({preventScroll:true});
      find('.ct-results-head').scrollIntoView({block:'nearest'});
    };
    drawNav();drawResults();focusOrigin();
  }
  function renderDetail(data){
    const a=data.item;definitions.set(JSON.stringify([a.path,a.name]),a);const origin=args.get('dir')||a.path||rootPath;
    const back=url({...listParams(),dir:origin===rootPath?'':origin});
    const detailParams={...listParams(),dir:origin,file,case:name};
    const result=args.get('result')||'',pages=Math.ceil(data.total/pageSize);
    const options=[['','全部结果'],['PASS','PASS'],['FAIL','FAIL'],['UNRUN','未运行'],['UNKNOWN','未判定']]
      .map(([v,label])=>'<option value="'+v+'"'+(v===result?' selected':'')+'>'+label+'</option>').join('');
    const stamp=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',
      minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZone:'Asia/Shanghai'});
    const breakCode=value=>String(value).split(/(?<=[/_-])/).map(esc).join('<wbr>');
    function sceneSource(source){
      const fromRun=source?.origin==='run';
      if(!source?.blocks?.length)return '<p class="cd-source-note">'+
        (a.historical||fromRun?'暂未取得可核验的运行时 Scene 源码。':'当前目录版本的 Scene 源码暂不可用。')+'</p>';
      const labels={base:'基础 Scene',subscene:'Subscene',scene:'Scene',native:'Case'};
      const blocks=source.blocks.map(block=>{
        const {startLine,endLine,text}=block;
        const lines=Array.from({length:endLine-startLine+1},(_,i)=>startLine+i).join('\n');
        const range='第 '+startLine+(endLine===startLine?'':'–'+endLine)+' 行';
        const filename=a.path.split('/').pop();
        return '<figure class="cd-code-block"><figcaption><span>'+esc(labels[block.kind]||'Scene')+'</span>'+
          '<span>'+esc(filename)+' · '+esc(range)+'</span></figcaption>'+
          '<div class="cd-code-scroll" tabindex="0" role="region" aria-label="'+esc(filename+' '+range)+'">'+
          '<pre class="cd-code-gutter" aria-hidden="true">'+lines+'</pre><pre class="cd-code-text"><code>'+esc(text)+
          '</code></pre></div></figure>';
      }).join('');
      const origin=fromRun?(source.job?'作业 #'+esc(source.job):'运行时定义'):
        '<code title="Git 提交 '+esc(source.revision)+'">'+esc(source.revision.slice(0,12))+'</code>';
      return '<section class="cd-code"><header><h2>Scene 源码</h2><span>'+origin+'</span></header>'+blocks+'</section>';
    }
    function stage(d){
      if(!d.stage&&!d.dut)return '';
      return '<div class="cd-stage">'+(d.stage?'<span>'+esc(d.stage)+'</span>':'')+
        (d.dut?'<small>DUT '+esc(d.dut)+'</small>':'')+'</div>';
    }
    function evidence(r){
      const scene=r.scene||{},d=r.diagnosis||{},reason=d.reason||r.reason;
      const fields=[
        ['运行实例',r.name],['激励',d.stimulus],['RTL 版本',r.rtl],['平台版本',r.verify],
        ['仿真环境',[r.env,r.rsim].filter(Boolean).join(' / ')],['节点',r.node],
        ['场景 / 子场景',[scene.base,scene.sub].filter(Boolean).join(' / ')],
        ['模式',[scene.mode,scene.sceneMode].filter(Boolean).join(' / ')],
        ['工作区',r.workspace,true],['当次 Scene',scene.path,true],['Scene SHA-256',scene.sha,true],
        ['执行命令',r.command,true],['提交命令',r.runCommand!==r.command?r.runCommand:'',true]
      ].filter(([,v])=>v!==undefined&&v!==null&&v!=='');
      const hasDiagnosis=Boolean(d.stage||d.dut||reason||d.analysis?.finding);
      const diagnosis=hasDiagnosis?'<section class="cd-analysis"><h3>运行诊断</h3>'+stage(d)+
        (reason?'<p class="cd-full-reason">'+esc(reason)+'</p>':'')+initialAnalysis(d.analysis)+'</section>':'';
      const env=fields.map(([k,v,wide])=>'<div'+(wide?' class="cd-wide"':'')+'><dt>'+k+
        '</dt><dd><code>'+breakCode(v)+'</code></dd></div>').join('');
      return '<div class="cd-evidence">'+diagnosis+'<section class="cd-scene"><h3>当次 Scene 与环境</h3>'+
        (scene.description?'<p class="cd-scene-desc">'+esc(scene.description)+'</p>':'')+
        (env?'<dl class="cd-fields">'+env+'</dl>':(!scene.description?'<p class="cd-scene-desc">当次环境未留存。</p>':''))+
        '</section></div>';
    }
    function runRow(r,i){
      const d=r.diagnosis||{},reason=d.reason||r.reason;
      const dt=r.at?new Date(Number(r.at)*1000):null;
      const time=dt&&Number.isFinite(dt.getTime())?'<time datetime="'+dt.toISOString()+'">'+esc(stamp.format(dt))+'</time>':'未记录';
      const job=r.job?'#'+esc(r.job):(r.request?'任务详情':'未分配作业号');
      const jobLink=/^[a-f0-9]{32}$/.test(r.request||'')?link('run/'+r.request,job):job;
      const diag=stage(d)+(reason?'<span class="cd-reason">'+esc(reason)+'</span>':'');
      const id='cd-evidence-'+i;
      return '<tr class="cd-run"><td class="cd-time">'+time+(r.timeType?'<small>'+esc(r.timeType)+'</small>':'')+'</td>'+
        '<td class="cd-job">'+jobLink+'<small>'+esc([r.owner,r.kind].filter(Boolean).join(' · '))+'</small></td><td class="cd-result">'+verdict(r.result)+
        (Number.isFinite(r.durationSeconds)?'<small class="cd-duration" title="'+esc(caseDurationScope)+'">'+caseDuration(r.durationSeconds)+'</small>':'')+'</td>'+
        '<td class="cd-diagnosis'+(diag?'':' is-empty')+'">'+(diag||'<span class="cd-no-diagnosis">—</span>')+'</td><td class="cd-more">'+
        (r.summaryOnly?(r.request&&r.kind==='批次'?link('run/'+r.request+'?view=export','回归证据'):''):'<button type="button" class="cd-toggle" data-cd-index="'+i+'" aria-expanded="false" aria-controls="'+id+
        '" aria-label="'+esc(r.job?'作业 '+r.job:'本次运行')+'详情"><span aria-hidden="true">›</span> 详情</button>')+'</td></tr>'+
        '<tr class="cd-expanded" id="'+id+'" hidden><td colspan="5"></td></tr>';
    }
    const latest=a.latestResult||(a.count?'UNKNOWN':'UNRUN');
    const loc=a.path?breakCode(a.path)+(a.line?':'+esc(a.line):''):esc(pathLabel(''));
    const desc='<details class="cd-description"><summary><span class="cd-description-label">源码描述</span>'+
      (a.description?'<span class="cd-description-preview">'+esc(a.description)+'</span>':'')+'</summary>'+
      (a.description?'<p>'+esc(a.description)+'</p>':'')+sceneSource(data.source)+'</details>';
    const cols=['time','job','result','diagnosis','more'].map(k=>'<col class="cd-col-'+k+'">').join('');
    const heads=['时间（北京）','作业 / 执行人','结果','运行诊断','操作'].map(s=>'<th scope="col">'+s+'</th>').join('');
    const prev=data.page>1?href({...detailParams,result,page:data.page-1},'上一页'):'';
    const next=data.page<pages?href({...detailParams,result,page:data.page+1},'下一页'):'';
    const nav=pages>1?'<nav class="cd-pages" aria-label="运行记录翻页">'+prev+'<span>'+data.page+' / '+pages+'</span>'+next+'</nav>':'';
    host.innerHTML=scopeBar(data)+'<article class="cd-detail'+(scope==='all'?' cd-project':'')+'"><header class="cd-header"><div class="cd-heading">'+
      '<a class="cd-back" href="'+esc(back)+'">‹ 返回用例目录</a><h1 class="cd-name">'+breakCode(a.name)+'</h1>'+action(a)+'</div>'+
      '<div class="cd-meta"><span class="cd-source">'+(a.historical?'运行时定义':'定义')+' <code>'+loc+'</code></span>'+
      '<span class="cd-latest">最近结果 '+verdict(latest)+'</span><span class="cd-runs">运行 '+esc(a.count)+' 次</span></div>'+desc+'</header>'+
      '<section class="cd-log"><div class="cd-toolbar"><h2>运行记录</h2><span class="cd-total">'+esc(data.total)+' 条</span>'+
      '<label class="cd-filter">结果 <select id="case-run-result">'+options+'</select></label></div>'+
      (data.rows.length?'<div class="cd-table-scroll"><table class="cd-table"><colgroup>'+cols+'</colgroup><thead><tr>'+heads+
        '</tr></thead><tbody>'+data.rows.map(runRow).join('')+'</tbody></table></div>':status(result?'没有符合条件的运行记录。':'暂无运行记录。'))+nav+'</section></article>';
    host.querySelector('#case-run-result').onchange=e=>{location.hash=url({...detailParams,result:e.target.value})};
    focusOrigin();
    const tbody=host.querySelector('.cd-table tbody');
    if(tbody)tbody.onclick=e=>{
      const button=e.target.closest('button[data-cd-index]');if(!button)return;
      const row=host.querySelector('#'+button.getAttribute('aria-controls')),opening=row.hidden;
      if(opening&&!row.cells[0].firstChild)row.cells[0].innerHTML=evidence(data.rows[Number(button.dataset.cdIndex)]);
      row.hidden=!opening;
      button.setAttribute('aria-expanded',String(opening));
    };
  }
  async function load(){
    if(busy)return;
    const n=++seq;busy=true;
    try{
      if(!name&&!forceRefresh&&!backgroundPending&&caseTreeCache?.key===cacheKey&&Date.now()-caseTreeCache.time<20000){backgroundPending=!!caseTreeCache.data.catalogInfo?.updating;lastLoad=caseTreeCache.time;renderIndex(caseTreeCache.data);return}
      const queryString='?'+new URLSearchParams({scope,catalog,refresh:forceRefresh?'1':'',...(name?{file,case:name,result:args.get('result')||'',page:args.get('page')||'1'}:{})});
      const r=await fetch('/api/case-tree'+queryString,{cache:'no-store'}),data=await r.json();
      if(!host.isConnected||n!==seq)return;
      if(!r.ok)throw Error(data.message||'读取 Case 记录失败。');
      forceRefresh=false;backgroundPending=!!data.catalogInfo?.updating;lastLoad=Date.now();if(name)renderDetail(data);else{caseTreeCache={key:cacheKey,data,time:Date.now()};renderIndex(data)}
    }catch(e){if(host.isConnected&&seq===n)host.innerHTML=href({},'用例目录')+status(e.message)}
    finally{busy=false}
  }
  host.innerHTML=status('正在读取用例目录…');queueMicrotask(load);
  const timer=setInterval(()=>{
      if(!host.isConnected||document.hidden||host.contains(document.activeElement)||host.querySelector('.cd-detail details[open],.cd-toggle[aria-expanded=true]'))return;
    if(backgroundPending||Date.now()-lastLoad>=60000)load();
  },10000);
  stopFrame=()=>{++seq;clearInterval(timer)};
}
