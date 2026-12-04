// Each mounted page owns its subscriptions until the next hash navigation.
let stopFrame=()=>{};

function render(){
  stopFrame();
  stopFrame=()=>{};
  const route=location.hash.slice(2).split('?')[0]||'w3';
  if(/^node\/(login-1|compute-1)$/.test(route)){
    location.replace('#/resources?node='+route.split('/')[1]);
    return;
  }
  const run=/^run\/[a-f0-9]{32}$/.test(route);
  const report=/^(?:project-)?archive\/[a-f0-9]{64}$/.test(route);
  const importing=route==='report-import';
  const runView=new URLSearchParams(location.hash.split('?')[1]).get('view');
  const runTitle={report:'作业报告',dv:'DV 代码差异',rtl:'RTL 代码差异'}[runView]||'作业详情';
  const page=run?[route,runTitle,'task']:report?[route,'归档回归报告','report']:
    importing?[route,'导入回归报告','report']:pages.get(route);
  if(!page){location.replace('#/w3');return}

  const category=report||importing?'reports':primary(route);
  $('topnav').innerHTML=topItems.map(([key,t,i])=>'<a href="#/'+key+'" '+(key===category?'aria-current="page"':'')+'>'+icon(i)+t+'</a>').join('');
  $('side').innerHTML=groups.map(([group,items])=>'<section class="nav-group"><header>'+group+'</header>'+
    items.map(([key,t,i,w])=>'<a href="#/'+key+'" '+(key===route?'aria-current="page"':'')+'>'+icon(i)+
      (w?'<span class="wf">'+w+'</span>':'')+t+'</a>').join('')+'</section>').join('');
  $('crumb').innerHTML=topItems.find(t=>t[0]===category)[1]+'<span>/</span>'+title(page);
  document.title=title(page)+' · Bach Core DV';

  let content=hero(title(page),descriptions[route]||'');
  let mount=()=>{};
  if(route==='workbench'||route==='data'){
    content+=tiles(groups[route==='data'?2:0][1].map(row=>row[0]));
  }else if(route==='w1'){
    content+='<div id="ts-blueprint"></div>';mount=mountTsBlueprint;
  }else if(route==='w5'){
    content=hero('W5 · 测试场景开发','按当前 CGen 能力组装场景，创建后以个人 Fastone 身份运行。')+'<div id="scene-development"></div>';mount=mountSceneDevelopment;
  }else if(route==='cgen-manual'){
    content='<div id="cgen-manual"></div>';mount=mountCgenManual;
  }else if(route==='cases'){
    content+='<div id="case-tree"></div>';mount=mountCaseTree;
  }else if(route==='bugs'){
    content=hero('Bug 记录','查看项目 Bug，使用个人 GitHub 权限提单和更新。')+'<div id="native-bugs"></div>'+
      section('我的草稿','list','<div id="bug-list"></div><p class="empty" id="bug-message" role="status"></p><button class="btn" id="bug-more" hidden>加载更多</button>',
        '<button id="bug-new" class="btn">登记个人草稿</button>');
    mount=()=>{mountBugs();mountNativeBugs()};
  }else if(route==='resources'){
    content+='<div id="resource-monitor"></div>';mount=mountResourceMonitor;
  }else if(route==='local-regression'){
    const fromConfig=new URLSearchParams(location.hash.split('?')[1]).get('from')==='config';
    content=hero('本地回归','使用 Fastone 工作区中的代码，以个人账号提交 Slurm 作业。',fromConfig?link('config','返回版本与配置','btn'):link('w3','返回回归覆盖','btn'))+
      '<div id="native-regression"></div>';
    mount=mountNativeRegression;
  }else if(run||report||importing){
    const fromMine=run&&new URLSearchParams(location.hash.split('?')[1]).get('from')==='mine';
    content=hero(page[1],run?'查看本次提交的调度状态、仿真结果和作业日志。':importing?'将 W3 HTML 报告导入个人报告库。':'查看本轮归档的回归结果。',
      run?(new URLSearchParams(location.hash.split('?')[1]).get('from')==='history'?link('history','返回运行历史','btn'):fromMine?link('mine','返回我的任务','btn'):link('tasks','返回任务列表','btn')):link('reports','返回报告中心','btn'))+'<div id="native-run"></div>';
    mount=()=>mountNativeRun(route);
  }else if(route==='mine'){
    content='<div class="hero"><h1>我的任务</h1></div><div id="catalog-panels"></div>';
    mount=mountMyTaskBoard;
  }else if(catalogPages.has(route)){
    if(route==='w3')content=regression();
    content+='<div id="catalog-panels"></div>';
    mount=route==='history'?mountRunHistory:route==='reports'?()=>mountReportScope(route):()=>mountOperations(route);
  }else if(route==='config'){
    const origin=environmentOrigin(),back=origin?'<a class="btn" href="'+escapeHtml(origin)+'">'+(origin.startsWith('#/cases')?'返回 Case 记录':'返回本地回归')+'</a>':'';
    content=hero(page[1],'绑定个人 Fastone 账号，设置工作区和提交参数。实际运行版本与环境请在作业详情查看。',back)+
      '<section class="env-personal-card"><header><h2>个人配置</h2><p>接入本人执行环境、检查项目依赖并更新执行程序。配置仅作用于当前账号。</p></header><div id="personal-environment"></div></section>';
    mount=()=>{mountEnvironment();};
  }else if(route==='coverage'){
    content+='<div id="project-extra"></div>';
    mount=()=>mountReportScope(route);
  }else{
    content+=section(page[1],page[2],'<p class="empty">此模块已预留，业务功能待接入。</p>');
  }
  if($('modal').open)$('modal').close();
  $('view').innerHTML=content;
  mount();
  document.querySelector('.environment div').innerHTML=route==='w1'?'Fastone<small>设计分析</small>':
    'Fastone<small>'+(document.body.dataset.executor==='ready'?'个人工作区':'项目工作区')+'</small>';
  document.body.classList.remove('menu-open');
  $('menu').setAttribute('aria-expanded','false');
}

document.addEventListener('click',event=>{
  const target=event.target.closest('a,button');
  if(!target)return;
  if(target.dataset.launch!==undefined){
    const i=Number(target.dataset.launch);
    if(i===0)location.hash='/local-regression';
    else if(document.body.dataset.role==='admin'&&(i===1||i===2))gitLaunchDialog(i===2);
  }
  if(target.matches('#hits a'))$('modal').close();
  if(target.closest('#side,#topnav'))document.body.classList.remove('menu-open');
});
function leaveAccount(){
  stopFrame();
  location.reload();
}
window.addEventListener('hashchange',render);
