import {groupScheduleRows} from './schedule-view.mjs';
import {storageService} from './storage.mjs';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import {readFileSync, lstatSync} from 'node:fs';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {webcrypto,createHash,timingSafeEqual} from 'node:crypto';
import {operations} from './operations.mjs';
import {runHistory} from './run-history.mjs';
import {executionRecords,taskData} from './task-data.mjs';
import {bugId} from './data-identity.mjs';
import {reportScopes} from './report-scopes.mjs';
import {weeklyJournal,caseTotals,bugCurves} from './report-hub.mjs';
import {caseIndex,runRef,scenePath,caseModule} from './case-tree.mjs';
import {workspaceCatalogs} from './workspace-catalogs.mjs';
import {caseStore} from './case-store.mjs';
import {replayTs} from './ts-blueprint.mjs';
import {openGitBindings} from './github-bindings.mjs';
import {buildNativeBugs} from './native-bugs.mjs';
import {pairingService,environmentConfig,executorManager} from './environment.mjs';
import {simulationConfig,simulationPolicy} from './simulation-config.mjs';
import {sceneDevelopment} from './scene-development.mjs';
import {gitWorkspaceLaunch} from './git-workspace.mjs';
import {regressionArchive} from './regression-archive.mjs';

const source = process.env.WORKBENCH_SOURCE;
const config = process.env.WORKBENCH_CONFIG;
const bindingDir=process.env.WORKBENCH_BINDING_DIR||join(homedir(),'.bach-dv-execution');
const host = process.env.WORKBENCH_HOST || '172.22.16.16';
const port = Number(process.env.WORKBENCH_PORT || 18444);
const origin = 'https://' + host + ':' + port;
globalThis.crypto ??= webcrypto;
globalThis.assets = Object.fromEntries(['index.html','app.js','style.css','account.css','account.js','login.html','members.html']
  .map(name => [name,readFileSync(source+'/ui/'+name,'utf8')]));
const assets = globalThis.assets;
const accountBar='<div class="account-bar"><!--account--></div>';
const avatar='<span class="avatar" aria-label="DV 工作区">DV</span>';
if(!assets['index.html'].includes(accountBar)||!assets['index.html'].includes(avatar))throw Error('Unexpected workbench account layout');
const themeSwitch=`<button type="button" id="theme-toggle" role="switch" aria-label="亮色模式" aria-checked="false" title="切换到亮色模式">
  <span class="theme-dark-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20.8 13.2A8.8 8.8 0 0 1 10.7 3.1 9.1 9.1 0 1 0 20.8 13.2Z"/></svg>暗色</span>
  <span class="theme-light-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></svg>亮色</span>
</button>`;
assets['index.html']=assets['index.html'].replace('name="color-scheme" content="dark"','name="color-scheme" content="dark light"').replace(accountBar,'').replace(avatar,themeSwitch+`<details id="account-menu">
  <summary class="avatar" aria-label="账号菜单" title="账号菜单">DV</summary>
  <div class="account-panel"><strong id="account-name"></strong><a class="btn" href="/password">修改密码</a><!--account--></div>
</details>`);
assets['style.css']+=`
#account-menu{position:relative;flex:none}
#account-menu>summary.avatar{display:grid;place-items:center;width:34px;height:34px;box-sizing:border-box;padding:0;cursor:pointer;list-style:none}
#account-menu>summary::-webkit-details-marker{display:none}
#account-menu[open]>summary,#account-menu>summary:hover{border-color:var(--blue)}
#account-menu>summary:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.account-panel{position:absolute;z-index:20;top:calc(100% + 8px);right:0;width:190px;max-width:calc(100vw - 20px);padding:6px;border:1px solid var(--line);border-radius:8px;background:var(--panel);box-shadow:0 8px 24px #0006}
.account-panel strong{display:block;margin:2px 4px 4px;padding:5px 6px 8px;border-bottom:1px solid var(--line);overflow-wrap:anywhere;color:var(--muted);font-size:13px}
.account-panel .btn{display:block;width:100%;box-sizing:border-box;text-align:left;padding:7px 10px;border:0;background:transparent;color:var(--ink)}
.account-panel .btn:hover,.account-panel .btn:focus-visible{background:#20334d}
`;
assets['members.html']=assets['members.html'].replace('返回工作台</a>','返回工作台</a> · <a href="/password">修改密码</a>');
assets['password.js']=readFileSync(new URL('./password-ui.js',import.meta.url),'utf8');
const passwordPage=readFileSync(new URL('./password.html',import.meta.url),'utf8');
assets['login.html'] = assets['login.html'].replace(/<a id="activate-link"[^>]*>.*?<\/a>/,'<span id="activate-link" hidden></span>');
assets['login.html']=assets['login.html'].replace('<div id="application"', '<label style="display:flex;align-items:center;gap:.5em"><input style="width:auto;margin:0" id="show-password" type="checkbox">显示密码</label><div id="application"');
assets['account.js']=assets['account.js'].replace("fields.password.minLength=mode==='login'?1:12;",
  "fields.password.minLength=3;fields.password.type='password';el('show-password').checked=false;el('show-password').onchange=()=>{fields.password.type=el('show-password').checked?'text':'password'};")
  .replace("  if(document.body.dataset.activate==='yes')","  choose('login');\n  if(document.body.dataset.activate==='yes')")
  .replaceAll('12–128','3–128')
  .replace('cell.colSpan=6','cell.colSpan=7')
  .replace("else button('启用','active');",`else button('启用','active');
      const remove=document.createElement('button');
      remove.type='button';remove.className='delete-member';remove.textContent='删除用户';actions.append(remove);
      remove.onclick=async()=>{
        if(!confirm('确认删除工作台用户 '+a.username+'？登录和 GitHub 绑定将失效，后续定时任务会取消。已提交的作业和项目记录将保留，用户名不可重新注册。'))return;
        remove.disabled=true;
        try{const result=await call('/auth/delete-member',{username:a.username,revision:a.revision});await reload();el('message').textContent=result.message}
        catch(err){el('message').textContent=err.message;remove.disabled=false}
      };`)
  .replace("cell(a.team||'—');", "const g=cell(a.github?.login||'未绑定');if(a.github){const s=document.createElement('small');s.textContent=a.github.authorized?'已绑定':'需更新令牌';g.append(s)}cell(a.team||'—');");
assets['members.html']=assets['members.html'].replace('<th>团队</th>','<th>个人 GitHub</th><th>团队</th>');
assets['account.css']+='\n.management .delete-member{color:#ffb3ad}';
// The shared UI also serves a desktop SSH connector. Assemble its reusable shell
// and controls here; the intranet gateway mounts its own same-document routes.
const baseUi=assets['app.js'];
function uiPart(first,next){
  const start=baseUi.indexOf(first),end=baseUi.indexOf(next,start+first.length);
  if(start<0||end<0)throw Error('Missing workbench UI boundary: '+first);
  return baseUi.slice(start,end);
}
assets['app.js']=[
  uiPart("'use strict';",'const personalSession =').replaceAll("kind:'待接入'","kind:'管理员'")
    .replace("['w4','Gap 闭环','gap','W4']", "['w4','Gap 闭环','gap','W4'],['w5','测试场景开发','code','W5']")+
    "\npages.set('cgen-manual',['cgen-manual','CGen 使用手册','report']);\n",
  uiPart('const hex =','async function invitation('),
  uiPart('function section(','function planPanel('),
  uiPart('function jobProgress(','function runTable(').replace('function jobProgress(','function legacyJobProgress('),
  uiPart('function regression(){','function render(){').replace('还没有 Bug 记录。','还没有个人草稿。'),
  uiPart('function dialog(','async function removeRecord('),
  uiPart('function search(){',"document.addEventListener('click'"),
  readFileSync(new URL('./native-navigation.js',import.meta.url),'utf8'),
  uiPart("$('search').onclick=search;","window.addEventListener('hashchange',render)"),
  uiPart("$('account-logout').onclick=",'start();')
].join('\n');
const accessSource=readFileSync(source+'/worker/access.js','utf8');
if(!accessSource.includes('pw.length<(creating?12:1)'))throw Error('Unexpected workbench password validator');
const reviewRoute="if(path==='/auth/review')";
if(!accessSource.includes(reviewRoute))throw Error('Unexpected workbench authentication router');
const authExtensions=['password-change.js','delete-member.js'].map(name=>readFileSync(new URL(name,import.meta.url),'utf8')).join('\n');
const authModule=authExtensions+'\n'+accessSource
  .replace('FROM accounts ORDER BY (status=',"FROM accounts WHERE status<>'deleted' ORDER BY (status=")
  .replace('WHERE username=? AND owner_identity IS NULL AND revision=?',"WHERE username=? AND status<>'deleted' AND owner_identity IS NULL AND revision=?")
  .replace(reviewRoute,"if(path==='/auth/change-password')return changePassword(req,db,b);\n    if(path==='/auth/delete-member')return deleteMember(req,db,b);\n    "+reviewRoute)
  .replace('pw.length<(creating?12:1)','Array.from(pw).length<3')
  .replace("creating?'请设置 12–128 位密码。':'请输入密码。'","'请输入 3–128 位密码。'");
const worker=(await import('data:text/javascript;base64,'+Buffer.from(authModule).toString('base64'))).default;
const browser = ['theme.js','browser.js'].map(name=>readFileSync(new URL(name,import.meta.url),'utf8')).join('\n');
const bridge = spawn(process.env.WORKBENCH_DB_PYTHON||'/usr/local/bin/python3.12',[fileURLToPath(new URL('./database.py',import.meta.url))],{stdio:['pipe','pipe','inherit']});
const pending = [];
createInterface({input:bridge.stdout}).on('line', line => {
  const result = JSON.parse(line), next = pending.shift();
  if(result.error) next.reject(Error('database request failed'));
  else next.resolve(result.rows);
});
bridge.on('exit',()=>process.exit(1));
function execute(queries) {
  return new Promise((resolve,reject)=>{
    pending.push({resolve,reject});
    bridge.stdin.write(JSON.stringify(queries.map(q=>[q.sql,q.args]))+'\n');
  });
}
function statement(sql,args=[]) {
  const ref={sql,args,bind:(...values)=>statement(sql,values),
    first:async()=> (await execute([ref]))[0][0] || null,
    all:async()=>({results:(await execute([ref]))[0]}),
    run:async()=>{await execute([ref]);return {success:true}}};
  return ref;
}
const env={DB:{prepare:statement,batch:execute},OWNER_EMAIL:'owner@workbench.invalid'};
assets['app.js']+='\n'+readFileSync(new URL('./project-extra.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./case-progress.js',import.meta.url),'utf8');
assets['app.js']+='\n'+groupScheduleRows.toString()+'\n'+readFileSync(new URL('./schedule-view-ui.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./operations-ui.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./my-task-board.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./run-history-ui.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./report-scope-ui.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./bug-curve-view.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./bug-curve-export.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./report-hub-ui.js',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./report-hub.css',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./schedule-view.css',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./account-menu.js',import.meta.url),'utf8');
assets['app.js']+='\n'+caseModule.toString()+'\n'+readFileSync(new URL('./case-tree-ui.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./environment-ui.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./simulation-ui.js',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./simulation-ui.css',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./scene-development-ui.js',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./scene-development.css',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./environment-ui.css',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./resource-details.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./resource-monitor.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./storage-ui.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./ts-blueprint-ui.js',import.meta.url),'utf8');
assets['app.js']+='\n'+readFileSync(new URL('./ts-whole-ui.js',import.meta.url),'utf8');
assets['app.js']+='\nconst regressionReportCss='+JSON.stringify(readFileSync(new URL('./regression-print.css',import.meta.url),'utf8'))+';\n';
for(const name of ['native-regression','native-run','regression-print']){
  assets['app.js']+='\n'+readFileSync(new URL('./'+name+'.js',import.meta.url),'utf8');
}
assets['style.css']+=readFileSync(new URL('./ts-blueprint.css',import.meta.url),'utf8');
assets['style.css']+=readFileSync(new URL('./case-tree.css',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./resource-monitor.css',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./storage.css',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./git-launch.css',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./my-task-board.css',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./run-history.css',import.meta.url),'utf8');
assets['style.css']+='\n'+readFileSync(new URL('./case-progress.css',import.meta.url),'utf8');
for(const name of ['native-bugs','native-regression','native-run','regression-print']){
  assets['style.css']+='\n'+readFileSync(new URL('./'+name+'.css',import.meta.url),'utf8');
}
assets['style.css']+='\n#ops-form label[hidden]{display:none!important}';
const themePalette=readFileSync(new URL('./theme-palette.css',import.meta.url),'utf8');
assets['style.css']+='\n'+themePalette;
for(const name of ['theme-shell','theme-data','theme-simulation']){
  assets['style.css']+='\n'+readFileSync(new URL('./'+name+'.css',import.meta.url),'utf8');
}
assets['account.css']+='\n'+themePalette+'\n'+readFileSync(new URL('./theme-account.css',import.meta.url),'utf8');
const pages=new Set(['/','/index.html','/admin','/password','/monitor','/activate','/shared-nodes','/shared-bugs','/project-view']);
const publicAssets={'/app.js':'text/javascript','/account.js':'text/javascript','/password.js':'text/javascript','/account.css':'text/css','/style.css':'text/css'};
const agentReads=/^\/api\/(?:overview|history|status|regression-options|regressions(?:\/[a-f0-9]{32})?|job-view\/[a-f0-9]{32}|w3-reports\/[a-f0-9]{64}|case-history|task-catalog|project-bugs)$/;
const agentWrites=new Set(['/api/w3-reports','/api/project-bugs','/api/regressions','/api/remove-task-record','/api/command','/api/increase-cpus','/api/cancel']);
const samplerDir=process.env.WORKBENCH_SAMPLER || '/var/tmp/fastone-monitor-2045';
const computeLink=html=>html.replace('href="#/node/compute-1">查看计算节点作业','target="_top" href="/#/resources?node=compute-1">查看计算节点作业');
const projectPage=computeLink(readFileSync(samplerDir+'/index.html','utf8'))
  .replace('function apiRead(url,options){return fetch(url,',"function apiRead(url,options){return fetch(url.replace('/api/','/api/project-view/'),")
  .replace('id="reg-log"','id="reg-log" hidden')
  .replace('<h2>我的最近提交</h2>','<h2>个人执行端未绑定</h2>');
const gitControls=`<section id="pb-git-box" hidden><form id="pb-git-form"><label>个人 GitHub 访问令牌 <input id="pb-git-token" type="password" autocomplete="off" required maxlength="260"></label>
  <p>选择 perfechpitch/bach_core_bug_sys，授予 Contents 读写权限。确认后，工作台加密保存令牌并长期绑定你的 GitHub 账号。令牌过期或撤销后可在此更新。管理员可查看绑定账号和状态。</p>
  <a target="_blank" rel="noopener noreferrer" href="https://github.com/settings/personal-access-tokens/new?target_name=perfechpitch&amp;contents=write">在 GitHub 创建令牌</a>
  <button type="submit">保存绑定</button> <button type="button" id="pb-git-disconnect" hidden>解除绑定</button>
  <p id="pb-git-msg" role="status"></p></form></section>`;
const gitUi=readFileSync(new URL('./bug-github-ui.js',import.meta.url),'utf8');
const sharedBugsPage=readFileSync(samplerDir+'/index.html','utf8')
  .replace('<button id="pb-refresh">','<button id="pb-git-toggle">授权个人 GitHub</button><button id="pb-refresh">')
  .replace('<p id="pb-notice"',gitControls+'<p id="pb-notice"')
  .replace("q('pb-refresh').onclick=",()=>gitUi+"\nq('pb-refresh').onclick=")
  .replace('pbData=data;', 'pbData=data;paintGit();')
  .replace("const scene=()=>field", "const manual=!!pbData.gitAccount||!pbData.writable;form.dataset.personalGit=manual?'yes':'no';const scene=()=>manual?field('rsim','仿真现场（填写本次 Case、rsim 路径或日志位置）'):field")
  .replace("disp.onchange=()=>{for(const", "const fix=manual?[field('fix_repo','修复仓库',['verify','design']),field('before_commit','发现版本（完整 Git 提交号）'),field('after_commit','修复版本（完整 Git 提交号）')]:[];disp.onchange=()=>{for(const x of fix){x.disabled=disp.value!=='fixed';x.parentNode.hidden=x.disabled}for(const")
  .replace("if(!confirm(pbNames[pbAction]", "if(form.dataset.personalGit==='yes'){body.personalGit=true;if(!pbData.gitLogin){askGit();return}}if(!confirm(pbNames[pbAction]")
  .replace("if(!r.ok)throw Error(d.message||'写入失败。');","if(!r.ok){if(d.gitAuth){pbData.gitLogin=null;paintGit();askGit()}throw Error(d.message||'写入失败。')}")
  .replace('<div class="pb-filters">','<div class="pb-filters" style="max-width:720px;grid-template-columns:repeat(auto-fit,minmax(min(100%,135px),1fr))"><label>按人名查找<input id="pb-person" type="search" list="pb-people" placeholder="创建人或参与人"><datalist id="pb-people"></datalist></label>')
  .replace('<th>模块</th><th>状态</th><th>Fail 现象</th>','<th>模块</th><th>状态</th><th>创建人</th><th>Fail 现象</th>')
  .replace("r.env===env&&(!status||r.status===status)","(person?r.people?.some(p=>p.toLowerCase().includes(person)):r.env===env)&&(!status||r.status===status)")
  .replace('const rows=pbData.rows.filter','const person=q("pb-person").value.trim().toLowerCase();const rows=pbData.rows.filter')
  .replace("reportElement('button',r.id);b.onclick=()=>pbOpen(env,r.id)","reportElement('button',person?r.env+' / '+r.id:r.id);b.onclick=()=>{q('pb-env').value=r.env;pbOpen(r.env,r.id)}")
  .replace('[r.module,r.status,r.issue]',"[r.module,r.status,r.creator||'未记录',r.issue]")
  .replace('pbRows();q(\'pb-create\').disabled=!sel.value;',`q('pb-people').replaceChildren(...Array.from(new Set(data.rows.flatMap(r=>r.people||[]))).sort().map(p=>new Option(p,p)));
    q('pb-person').oninput=()=>{pbClear();pbRows()};pbRows();q('pb-create').disabled=!sel.value;`)
  .replace('const bar=reportElement(\'div\');bar.className=\'pb-actions\';', "box.append(reportElement('p','创建人 · '+(item.creator||'未记录')));const bar=reportElement('div');bar.className='pb-actions';")
  .replace('正在使用当前 Fastone 账号读取项目库','正在读取项目 Bug 库')
  .replace("apiRead('/api/project-bugs?'", "apiRead('/api/shared-bugs?'")
  .replace("fetch('/api/project-bugs',{method:'POST'","fetch('/api/shared-bugs',{method:'POST'");
assets['app.js']+='\n'+buildNativeBugs(sharedBugsPage)+'\nrender();';
const executeFile=promisify(execFile);
await executeFile('/usr/bin/python3',['-EsB',fileURLToPath(new URL('./prepare_environment_state.py',import.meta.url)),
  '--legacy',config,'--config',bindingDir],{timeout:15000});
let previewOptionsPending,previewOptionsCache,previewOptionsAt=0;
async function projectRegressionOptions(){
  if(previewOptionsCache&&Date.now()-previewOptionsAt<15000)return previewOptionsCache;
  if(!previewOptionsPending)previewOptionsPending=executeFile('/usr/bin/python3',['-B',samplerDir+'/regression_options.py','--project'],
    {timeout:15000,maxBuffer:2*1024*1024}).then(({stdout})=>{
      previewOptionsCache=JSON.parse(stdout);previewOptionsAt=Date.now();return previewOptionsCache;
    }).finally(()=>{previewOptionsPending=null});
  return previewOptionsPending;
}
const gitBindings=await openGitBindings(env.DB,config);
function githubWorker(input){
  return new Promise((resolve,reject)=>{
    const child=execFile('/usr/bin/python3',['-B',fileURLToPath(new URL('./github_bugs.py',import.meta.url))],
      {timeout:150000,maxBuffer:65536},(error,stdout)=>{
        if(error)return reject(Error('GitHub worker unavailable'));
        try{resolve(JSON.parse(stdout))}catch{reject(Error('Invalid GitHub response'))}
      });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(input));
  });
}
const caseSourceScript=fileURLToPath(new URL('./case_sources.py',import.meta.url));
let sourceCatalog,sourceAt=0,sourcePending;
async function caseSources(){
  if(sourceCatalog&&Date.now()-sourceAt<60000)return sourceCatalog;
  if(!sourcePending)sourcePending=executeFile('/usr/bin/python3',['-B',caseSourceScript],
    {timeout:45000,maxBuffer:24*1024*1024}).then(({stdout})=>{
      sourceCatalog=JSON.parse(stdout);sourceAt=Date.now();return sourceCatalog;
    }).finally(()=>{sourcePending=null});
  return sourcePending;
}
async function caseDefinitionSource(revision,item){
  try{
    const {stdout}=await executeFile('/usr/bin/python3',['-B',caseSourceScript,'--source',revision,item.path,item.name],
      {timeout:15000,maxBuffer:24*1024*1024});
    return JSON.parse(stdout);
  }catch{
    console.error('Could not read Case source',revision,item.path,item.name);
    return null;
  }
}
async function treePage(user,query){
  const all=true,name=query.get('case'),path=query.get('file')||'';
  const project=query.get('catalog')==='all'||!Number.isSafeInteger(readBindings()[user.username]);
  const source=await catalogs.snapshot(user.username,project,query.get('refresh')==='1');
  if(project)for(const defs of Object.values(source.files))for(const d of defs)d.available=false;
  taskReader.tasks(user,true).catch(()=>{});
  const {rows,offline,syncedAt,updating}=await caseResults.results(user.username,all,true);
  const index=caseIndex(source,rows.map(runRef));
  for(const [key,item] of index.entries)if(item.historical&&!project)index.entries.delete(key);
  const catalogInfo={project,workspace:project?'项目共享目录（只读）':source.workspace||source.repo||'',branch:source.branch,dirty:source.dirty,at:source.at,stale:source.offline,message:project?'项目目录汇总已同步工作区和历史定义；运行请切换到我的工作区。':source.message,updating:source.updating||updating,resultsAt:syncedAt};
  if(!name)return {catalogInfo,revision:source.revision,offline,items:Array.from(index.entries.values()),unresolved:rows.filter(r=>!index.resolve(runRef(r))).map(r=>({name:r.case_name,owner:r.owner,job:r.job,result:r.result,caseRunId:r.caseRunId}))};
  const item=index.entries.get(JSON.stringify([path,name]));
  if(!item)return null;
  const filter=query.get('result')||'';
  const selected=rows.filter(r=>r.case_name===name&&index.resolve(runRef(r))===path);
  const caseRuns=selected.map(({request,...r})=>({...r,summaryOnly:true,...(r.owner===user.username?{request}:{})}));
  const matches=filter?caseRuns.filter(r=>r.result===filter):caseRuns;
  const page=Math.min(Math.max(1,parseInt(query.get('page'),10)||1),Math.max(1,Math.ceil(matches.length/50)));
  let definition=null;
  if(!item.historical){
    if(item.available){
      const saved=await environment.defaults(user.username,readBindings()[user.username]);
      try{definition=await callAgent(user.username,'/api/workspace-case-source?'+new URLSearchParams({repo:saved?.repo||'~/proj_lsf/ai_core/dv_bachcore',file:path,case:name}))}catch{}
    }
  }
  return {catalogInfo,item,offline,revision:source.revision,source:definition,total:matches.length,page,rows:matches.slice((page-1)*50,page*50)};
}
function casePage(cases,query){
  const search=(query.get('q')||'').toLowerCase(),name=query.get('case_name'),result=query.get('result');
  let rows;
  if(query.get('view')==='summary'){
    const counts=new Map();
    for(const r of cases)if(r.case_name.toLowerCase().includes(search))
      counts.set(r.case_name,(counts.get(r.case_name)||0)+runRef(r).count);
    rows=Array.from(counts,([case_name,run_count])=>({case_name,run_count})).sort((a,b)=>a.case_name.localeCompare(b.case_name));
  }else rows=cases.filter(r=>(!name||r.case_name===name)&&(!result||r.result===result)&&r.name.toLowerCase().includes(search));
  const page=Math.min(Math.max(1,parseInt(query.get('page'),10)||1),Math.max(1,Math.ceil(rows.length/50)));
  return {total:rows.length,page,rows:rows.slice((page-1)*50,page*50)};
}
let snapshotPromise, snapshotUntil=0, bugWriteVersion=0, snapshotVersion=0;
function bugSnapshot(){
  if(!snapshotPromise||snapshotVersion!==bugWriteVersion||Date.now()>=snapshotUntil){
    const version=bugWriteVersion, refresh=snapshotVersion!==version;
    snapshotVersion=version;
    snapshotUntil=Infinity;
    snapshotPromise=executeFile('/usr/bin/python3',['-B',fileURLToPath(new URL('./bug_snapshot.py',import.meta.url)),...(refresh?['--refresh']:[])],
      {timeout:90000,maxBuffer:16*1024*1024}).then(({stdout})=>{
        const data=JSON.parse(stdout);for(const r of data.records||[])r.bugId=bugId(r.env,r.id);if(snapshotVersion===version)snapshotUntil=Date.now()+60000;return data;
      }).catch(error=>{if(snapshotVersion===version){snapshotPromise=null;if(refresh)snapshotVersion--}throw error});
  }
  return snapshotPromise;
}
function weeklyStBugs(snapshot,now=Date.now()){
  const envs=['bach_dv','rvcore_dv'], day=86400000, week=7*day, offset=8*3600000;
  const missing=envs.filter(e=>!snapshot.envs.includes(e));
  if(missing.length)return {error:'缺少验证环境：'+missing.join('、')};
  // Use a UTC midnight timestamp to represent the Monday on the Shanghai calendar.
  const monday=t=>{const d=new Date(t+offset);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-(d.getUTCDay()+6)%7)};
  const date=t=>new Date(t).toISOString().slice(0,10);
  const current=monday(now),counts={bach_dv:0,rvcore_dv:0},buckets=new Map(),members={};
  let earliest=current,undated=0;
  for(const r of snapshot.records){
    if(!envs.includes(r.env))continue;
    counts[r.env]++;
    const member=members[r.env+'/'+r.id]={week:null,created:null};
    const raw=String(r.occurrences?.[0]?.date||'').trim().replace(' ','T');
    // Fastone Bug Tool writes offsetless UTC datetimes. Respect explicit offsets when present.
    const stamp=Date.parse(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw)?raw+'Z':raw);
    if(!Number.isFinite(stamp)||stamp>now||stamp<Date.UTC(1970,0,1)){undated++;continue}
    const start=monday(stamp);
    member.week=date(start);member.created=date(stamp+offset);
    earliest=Math.min(start,earliest);
    if(!buckets.has(start))buckets.set(start,{bach_dv:0,rvcore_dv:0,modules:new Map()});
    const b=buckets.get(start);b[r.env]++;
    const label=String(r.module||'').trim()||'未标注模块',key=label.toLowerCase();
    const item=b.modules.get(key)||{name:label,count:0};
    if(label===label.toUpperCase())item.name=label;
    item.count++;b.modules.set(key,item);
  }
  const weeks=[],totals={bach_dv:0,rvcore_dv:0};
  for(let start=earliest;start<=current;start+=week){
    const b=buckets.get(start);
    for(const env of envs)totals[env]+=b?.[env]||0;
    const byEnv=start===current?counts:{...totals};
    weeks.push({start:date(start),end:date(start+6*day),byEnv,total:byEnv.bach_dv+byEnv.rvcore_dv,
      added:(b?.bach_dv||0)+(b?.rvcore_dv||0),modules:[...(b?.modules.values()||[])].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh-CN'))});
  }
  return {weeks:weeks.reverse(),undated,members};
}
const sharedPage=readFileSync(samplerDir+'/index.html','utf8')
  .replace('function apiRead(url,options){return fetch(url,',"function apiRead(url,options){return fetch(url.replace('/api/','/api/shared-nodes/'),")
  .replace("if(scope===null)scope=selected.role==='login'?'all':'mine';","scope='all';q('scope').hidden=true;");
const selectFields=(row,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
function sharedSummary(data,route){
  if(route==='history'){
    return Object.fromEntries(Object.entries(data).map(([name,h])=>[name,{status:h.status,time:h.time,
      all:(h.all||[]).map(row=>selectFields(row,['user','id','name','end','state','exit','elapsed','alloc','avg','rss']))}]));
  }
  return {status:data.status,time:data.time,personal:false,nodes:data.nodes.map(node=>{
    const safe=selectFields(node,['name','role','partitions','sample','state','total','alloc','idle','other','busy','load','memory','available','trend']);
    if(route==='status'&&node.activity){
      const a=node.activity;
      safe.activity={kind:a.kind,status:a.status,rows:(a.rows||[]).map(row=>selectFields(row,
        node.role==='login'?['user','pid','name','cores']:['user','id','name','state','cores'])),
        queue:(a.queue||[]).map(row=>selectFields(row,['user','id','name','partition','requested','age','reason','state']))};
    }
    return safe;
  })};
}
function readShared(route){
  return new Promise((resolve,reject)=>{
    const socket=net.createConnection(samplerDir+'/feed.sock');
    const chunks=[];let size=0;
    socket.setTimeout(5000,()=>socket.destroy(Error('sampling timed out')));
    socket.on('connect',()=>socket.write(route+'\n'));
    socket.on('data',chunk=>{size+=chunk.length;if(size>16*1024*1024)socket.destroy(Error('oversized sample'));else chunks.push(chunk)});
    socket.on('error',reject);
    socket.on('end',()=>{try{resolve(sharedSummary(JSON.parse(Buffer.concat(chunks).toString()),route))}catch(error){reject(error)}});
  });
}
function agentPath(username,expectedUid){
  const map=readBindings();
  if(!Object.hasOwn(map,username))return null;
  const uid=map[username];
  if(expectedUid!==undefined&&expectedUid!==uid)return null;
  if(!Number.isSafeInteger(uid)||uid<1||Object.values(map).filter(v=>v===uid).length!==1)return null;
  const folder=(process.env.WORKBENCH_AGENT_DIR||'/tmp')+'/bach-dv-agent-'+uid;
  try{
    const dir=lstatSync(folder),sock=lstatSync(folder+'/web.sock');
    if(dir.uid===uid&&dir.isDirectory()&&!(dir.mode&0o022)&&sock.uid===uid&&sock.isSocket())return folder+'/web.sock';
  }catch{}
  return null;
}
function forward(socketPath,req,body){
  return new Promise((resolve,reject)=>{
    const health=req.url==='/api/environment-health';
    const upstream=http.request({socketPath,path:req.url,method:req.method,headers:{
      'Content-Type':req.headers['content-type']||'application/json','Content-Length':body.length}},r=>{
      const chunks=[];let bytes=0;
      r.on('data',chunk=>{
        bytes+=chunk.length;
        if(bytes>(health?4096:64*1024*1024))return r.destroy(Error('agent reply too large'));
        chunks.push(chunk);
      });r.on('error',reject);
      r.on('end',()=>resolve({status:r.statusCode,mime:r.headers['content-type'],data:Buffer.concat(chunks)}));
    });
    upstream.setTimeout(health?2500:180000,()=>upstream.destroy(Error('agent timeout')));
    upstream.on('error',reject);upstream.end(body);
  });
}
async function callAgent(owner,path,body,expectedUid){
  const socket=agentPath(owner,expectedUid);
  if(!socket)throw Object.assign(Error('个人 Fastone 执行端未连接。'),{code:409});
  if(body&&(path==='/api/regressions'||path==='/api/run-case'||path==='/api/w5'&&body.action==='run'||path==='/api/git-launch'&&body.action==='submit')){
    const capability=(await callAgent(owner,'/api/environment-health',undefined,expectedUid)).simulationConfig||0;
    if(capability<1)throw Object.assign(Error('请在环境配置中升级并重新连接个人执行端，当前版本尚不支持仿真配置。'),{code:409});
    body=await simulations.freeze(owner,readBindings()[owner],body,path==='/api/git-launch'?'sim_batch':body.mode||'sim');
    if(Number.isInteger(body.simulation.proc)&&capability<2)throw Object.assign(Error('请在环境配置中升级并重新连接个人执行端，以支持手动 PROC。'),{code:409});
  }
  let r;
  try{
    r=await forward(socket,{url:path,method:body?'POST':'GET',headers:{'content-type':'application/json'}},
      body?Buffer.from(JSON.stringify(body)):Buffer.alloc(0));
  }catch{throw Object.assign(Error('执行端暂不可用，请稍后重试。'),{code:503})}
  let data={};try{data=JSON.parse(r.data)}catch{}
  if(r.status<200||r.status>=300)throw Object.assign(Error(data.message||'执行端未完成操作，请刷新核对。'),{code:r.status});
  return data;
}
const readBindings=()=>JSON.parse(readFileSync(join(bindingDir,'bindings.json'),'utf8'));
const caseResults=await caseStore(env.DB,join(config,'case-results'));
const taskRecords=await executionRecords(env.DB,undefined,caseResults);taskRecords.shared=true;
const taskReader=taskData(readBindings,callAgent,taskRecords);
const ops=await operations(env.DB,readBindings,callAgent,taskReader);
const storage=storageService(env.DB,readBindings,taskReader,callAgent);
const regressionEvidence=await regressionArchive(env.DB,readBindings,taskReader,callAgent);
setInterval(()=>regressionEvidence.sync().catch(e=>console.error('Regression evidence sync failed',e.code||e.name)),60000).unref();
const runArchive=await runHistory(env.DB,readBindings,ops.tasks,callAgent,undefined,taskRecords,ops.scheduleProjection);
setInterval(()=>runArchive.sync().catch(e=>console.error('Run history sync failed',e.code||e.name)),60000).unref();
const simulations=await simulationConfig(env.DB);
const pairing=pairingService(samplerDir,bindingDir);
const environment=await environmentConfig(env.DB,pairing,callAgent,ops.pauseForUnbind,executorManager(samplerDir,process.env.WORKBENCH_AGENT_DIR||'/tmp'));
const catalogs=workspaceCatalogs(join(config,'workspace-catalogs'),readBindings,environment.defaults,callAgent);
const scenes=await sceneDevelopment(env.DB,readBindings,environment.defaults,callAgent,ops.tasks);
const reports=reportScopes(readBindings,callAgent,{...taskReader,tasks:ops.tasks});
const journal=await weeklyJournal(env.DB);
let countsCache,countsPending;
async function remoteCaseTotals(){
  if(countsCache&&Date.now()-countsCache.checked<60000)return countsCache;
  if(!countsPending)countsPending=executeFile('/usr/bin/python3',['-B',fileURLToPath(new URL('./case_sources.py',import.meta.url)),'--latest'],
    {timeout:90000,maxBuffer:24*1024*1024}).then(({stdout})=>countsCache=caseTotals(JSON.parse(stdout))).finally(()=>{countsPending=null});
  try{return await countsPending}catch{
    if(countsCache)return {...countsCache,stale:true};
    throw Object.assign(Error('暂时无法读取 DV Git 远端 HEAD，请稍后重试。'),{code:503});
  }
}
const loader='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bach Core DV 工作台</title><style>:root{color-scheme:dark;background:#0c1421}:root[data-theme=light]{color-scheme:light;background:#f2f3f1}</style><body><script src="/lan-auth.js" data-entry></script></body></html>';
function withAuth(html){
  return html.replace(/<meta charset="utf-8"\s*\/?>/i,'<meta charset="utf-8"><script src="/lan-auth.js"></script>');
}
const server=https.createServer({cert:readFileSync(config+'/tls/cert.pem'),key:readFileSync(config+'/tls/key.pem'),minVersion:'TLSv1.2'},async(req,res)=>{
  const send=(status,data,mime='application/json; charset=utf-8')=>{
    res.writeHead(status,{'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'X-Frame-Options':'SAMEORIGIN','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'self'"});
    res.end(typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data));
  };
  try{
    if(req.headers.host!==host+':'+port || !req.url.startsWith('/') || req.url.startsWith('//'))return send(400,{message:'访问地址无效。'});
    const path=new URL(req.url,origin).pathname, post=req.method==='POST';
    if(!post&&req.method!=='GET')return send(405,{message:'请求方式无效。'});
    if(post&&req.headers.origin!==origin)return send(403,{message:'请从工作台页面提交。'});
    if(!post&&path==='/lan-auth.js')return send(200,browser,'text/javascript; charset=utf-8');
    if(!post&&Object.hasOwn(publicAssets,path))return send(200,assets[path.slice(1)],publicAssets[path]+'; charset=utf-8');
    if(!post&&pages.has(path)&&req.headers['x-workbench-view']!=='1')return send(200,loader,'text/html; charset=utf-8');
    const bodyMax=path==='/api/w3-reports'?8*1024*1024:path==='/api/operations/git-launch'?524288:32768;
    if(Number(req.headers['content-length'])>bodyMax)return send(413,{message:'输入过长。'});
    const chunks=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>bodyMax)return send(413,{message:'输入过长。'});chunks.push(chunk);}
    let body=Buffer.concat(chunks);const headers={'CF-Connecting-IP':req.socket.remoteAddress};
    const token=req.headers['x-workbench-session'];
    const setup=req.headers['x-workbench-setup'];
    if(['/activate','/auth/activate'].includes(path)&&typeof setup==='string'&&/^[a-f0-9]{64}$/.test(setup)){
      const expected=readFileSync(config+'/activation.sha256','utf8').trim();
      if(timingSafeEqual(createHash('sha256').update(setup).digest(),Buffer.from(expected,'hex'))){
        headers['oai-authenticated-user-email']=env.OWNER_EMAIL;
        headers['oai-authenticated-user-id']='fastone-owner-2045';
      }
    }
    if(typeof token==='string'&&/^[a-f0-9]{64}$/.test(token))headers.Cookie='__Host-bach_dv='+token;
    if(post){headers.Origin=origin;headers['Content-Type']=req.headers['content-type']||'';}
    const current=async()=>{const r=await worker.fetch(new Request(origin+'/auth/me',{headers}),env);return r.ok?r.json():null;};
    if(path==='/api/w5'){
      const actor=await current();if(!actor)return send(401,{message:'请先登录工作台。'});
      if(post&&req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{message:'请提交 JSON 数据。'});
      let input;try{input=post?JSON.parse(body):Object.fromEntries(new URL(req.url,origin).searchParams)}catch{return send(400,{message:'场景配置格式无效。'})}
      if(!input||typeof input!=='object'||Array.isArray(input))return send(400,{message:'场景配置格式无效。'});
      try{return send(200,await scenes(actor,input,post))}catch(e){return send(Number.isInteger(e.code)?e.code:503,{message:e.code?e.message:'场景服务暂不可用，请稍后重试。'})}
    }
    if(path==='/api/simulation-config'){
      const actor=await current();if(!actor)return send(401,{message:'请先登录工作台。'});
      if(post&&req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{message:'请提交 JSON 数据。'});
      const uid=readBindings()[actor.username];
      try{
        if(post){
          if(!Number.isSafeInteger(uid))return send(409,{message:'请先绑定个人 Fastone 账号。'});
          const b=JSON.parse(body);if(b.uid!==uid)return send(409,{message:'执行账号已变化，请刷新。'});
          await simulations.save(actor.username,uid,b.mode,b.policy);
        }
        const policies={sim:await simulations.defaults(actor.username,uid??-1,'sim'),sim_batch:await simulations.defaults(actor.username,uid??-1,'sim_batch')};
        let project=null;
        if(Number.isSafeInteger(uid))try{const d=await environment.defaults(actor.username,uid);project=await callAgent(actor.username,'/api/simulation-baseline?'+new URLSearchParams({repo:d?.repo||'~/proj_lsf/ai_core/dv_bachcore'}))}catch{}
        return send(200,{uid,policies,project});
      }catch(e){return send(e.code||400,{message:e.message||'配置无效。'})}
    }
    if(path==='/api/environment'){
      const actor=await current();if(!actor)return send(401,{message:'请先登录工作台。'});
      if(post&&req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{message:'请提交 JSON 数据。'});
      let input={action:'status'};
      if(post){try{input=JSON.parse(body)}catch{return send(400,{message:'环境配置格式无效。'})}}
      if(!input||typeof input!=='object'||Array.isArray(input))return send(400,{message:'环境配置格式无效。'});
      try{
        const refresh=input.action==='refreshCatalog';
        const result=await environment.page(actor,token,refresh?{...input,action:'status'}:input);
        if(refresh){
          if(!result.binding||input.uid!==result.binding.uid)throw Object.assign(Error('请先绑定本人执行账号。'),{code:409});
          catalogs.personal(actor.username,true).catch(()=>{});result.notice='目录已开始后台刷新，执行历史保留。';
        }
        result.github=await gitBindings.info(actor.username);
        return send(200,result);
      }
      catch(e){if(Number.isInteger(e.code))return send(e.code,{message:e.message});throw e}
    }
    if(path==='/api/ts-blueprint'){
      const actor=await current();if(!actor)return send(401,{message:'请先登录工作台。'});
      if(!post)return send(405,{message:'请使用 POST。'});
      if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{message:'请提交 JSON。'});
      let input;try{input=JSON.parse(body)}catch{return send(400,{message:'无效的实验参数。'})}
      try{return send(200,await replayTs(actor.username,input))}catch(e){return send(typeof e.code==='number'?e.code:503,{message:e.message})}
    }
    if(path==='/api/run-case'){
      const user=await current();if(!user)return send(401,{message:'请先登录工作台。'});
      if(!post)return send(405,{message:'请使用 POST 提交。'});
      if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{message:'请输入 JSON 数据。'});
      let data;try{data=JSON.parse(body)}catch{return send(400,{message:'参数格式无效。'})}
      if(!data||typeof data.request!=='string'||!/^[a-f0-9]{32}$/.test(data.request)||!scenePath(data.file)||
        typeof data.name!=='string'||!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(data.name))return send(400,{message:'提交参数无效。'});
      try{
        const uid=readBindings()[user.username];
        if(!Number.isSafeInteger(uid))return send(409,{message:'请先到「环境配置」绑定本人的 Fastone 账号。'});
        if(data.uid!==undefined&&data.uid!==uid)return send(409,{message:'执行账号已变化，请刷新后重新确认。'});
        const saved=await environment.defaults(user.username,uid);
        const fresh=await catalogs.personal(user.username,true);
        if(fresh.offline)return send(503,{message:fresh.message});
        const def=fresh.files[data.file]?.find(d=>d.name===data.name);
        if(!def)return send(404,{message:'本人工作区中没有这个 Case，请刷新目录。'});
        if(data.sha&&data.sha!==def.sha)return send(409,{message:'定义文件已改变，请刷新目录后重新提交。'});
        const rec=await callAgent(user.username,'/api/run-case',{...saved,file:data.file,name:data.name,sha:def.sha,request:data.request},uid);
        if(rec.request!==data.request||!/^\d+$/.test(rec.job))return send(502,{message:'尚未确认 Slurm 作业号。'});
        return send(200,{request:rec.request,job:rec.job});
      }catch(e){return send(e.code||503,{message:e.message})}
    }
    if(path==='/api/case-tree'){
      const user=await current();if(!user)return send(401,{message:'请先登录工作台。'});
      if(post)return send(405,{message:'此接口只支持读取。'});
      const result=await treePage(user,new URL(req.url,origin).searchParams);
      return result?send(200,result):send(404,{message:'当前目录中未找到该 Case。'});
    }
    if(!post&&path==='/password'){
      const user=await current();
      const page=user?passwordPage.replace('{{USERNAME}}',user.username):assets['login.html'];
      return send(200,withAuth(page),'text/html; charset=utf-8');
    }
    if(path.startsWith('/api/operations/')||path==='/api/remove-task-record'){
      const actor=await current();if(!actor)return send(401,{message:'请先登录工作台。'});
      const q=new URL(req.url,origin).searchParams;
      let b={};if(post){
        if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(415,{message:'请输入 JSON 数据。'});
        try{b=JSON.parse(body);if(!b||typeof b!=='object'||Array.isArray(b))throw Error()}catch{return send(400,{message:'参数格式无效。'})}
      }
      try{
        if(!post&&path==='/api/operations/regression-archive')return send(200,await regressionEvidence.get(actor,q));
        if(post&&path==='/api/operations/git-launch'){
          return send(200,await gitWorkspaceLaunch(actor,b,readBindings,environment.defaults,callAgent));
        }
        if(post&&path==='/api/operations/adopt-job')return send(200,await callAgent(actor.username,'/api/adopt-job',{job:b.job}));
        if(post&&path==='/api/operations/failure-review'){
          if(!['get','queue','replay','evidence'].includes(b.action))return send(400,{message:'分析操作无效。'});
          return send(200,await ops.review(actor,b,b.action));
        }
        if(path==='/api/operations/weeklies')return send(200,post?await journal.save(actor,b):await journal.list(actor));
        if(!post&&path==='/api/operations/case-totals')return send(200,await remoteCaseTotals());
        if(!post&&path==='/api/operations/bug-curves')return send(200,bugCurves(await bugSnapshot()));
        if(!post&&path==='/api/operations/reports'){
          const all=actor.role==='admin'&&q.get('scope')==='all';
          if(q.get('view')==='coverage')return send(200,await reports.list(actor,all,false));
          return send(200,await reports.list(actor,all));
        }
        if(!post&&path==='/api/operations/shared-report'){
          const report=await reports.shared(actor,q.get('owner'),q.get('id'));
          return report?send(200,report):send(404,{message:'未找到该提交人关联的任务报告。'});
        }
        if(!post&&path==='/api/operations/schedule-overview')return send(200,await ops.board(actor,q.get('scope')==='all'));
        if(!post&&path==='/api/operations/storage')return send(200,await storage.snapshot(actor,q.get('details')==='1'));
        if(post&&path==='/api/operations/storage')return send(200,await storage.action(actor,b));
        if(!post&&path==='/api/operations/tasks')return send(200,await ops.tasks(actor,q.get('scope')==='all'));
        if(!post&&path==='/api/operations/my-task-board')return send(200,await ops.board(actor));
        if(!post&&path==='/api/operations/case-progress')return send(200,await ops.caseProgress(actor,q.get('owner'),q.get('request')));
        if(!post&&path==='/api/operations/history'){
          return send(200,await runArchive.list(actor,q));
        }
        if(post&&path==='/api/operations/history-save')return send(200,await runArchive.save(actor,b));
        if(!post&&path==='/api/operations/history-item')return send(200,await runArchive.item(actor,q));
        if(post&&path==='/api/operations/stop')return send(200,await ops.stop(actor,b));
        if(post&&path==='/api/remove-task-record')return send(200,await ops.stop(actor,{owner:actor.username,request:b.request,remove:true}));
        if(path==='/api/operations/plans'){
          if(post)b.simulation=simulationPolicy(b.simulation??await simulations.defaults(actor.username,readBindings()[actor.username]??-1,b.mode),'计划快照');
          return send(200,post?await ops.save(actor,b):await ops.plans(actor,q.get('scope')||'all'));
        }
        if(!post&&path==='/api/operations/plan-events')return send(200,await ops.events(actor,q.get('id')));
        if(post&&path==='/api/operations/plan-action')return send(200,await ops.change(actor,b));
        return send(405,{message:'请求方式无效。'});
      }catch(e){if(Number.isInteger(e.code))return send(e.code,{message:e.message});throw e}
    }
    if(path==='/project-view'||path.startsWith('/api/project-view/')){
      const user=await current();if(!user)return send(401,{message:'请先登录工作台。'});
      if(post)return send(405,{message:'项目视图只支持读取。'});
      if(path==='/project-view')return send(200,withAuth(projectPage),'text/html; charset=utf-8');
      const key=path.slice('/api/project-view/'.length),query=new URL(req.url,origin).searchParams;
      if(key==='regression-options'){
        const repo=query.get('repo'),standard='~/proj_lsf/ai_core/dv_bachcore';
        if(repo!==standard&&repo!==(process.env.WORKBENCH_SHARED_REPO||process.env.HOME+standard.slice(1)))
          return send(400,{message:'绑定个人执行端后可读取自定义工作区。项目配置预览请使用 '+standard+'。'});
        return send(200,await projectRegressionOptions());
      }
      if(key==='coverage')return send(200,(await reports.list(user,query.get('scope')==='all',false)).archives);
      // Compatibility routes use the same SQL projections and permissions.
      if(key==='case-history'){
        const data=await caseResults.results(user.username,true);
        return send(200,casePage(data.rows.map(r=>({...r,name:r.case_name})),query));
      }
      if(key==='config')return send(200,[]);
      const tasks=await taskReader.tasks(user,query.get('mine')!=='1');
      if(key==='catalog')return send(200,{...tasks,shared:true,user:user.username,time:tasks.syncedAt,plans:[],planStatus:'unavailable',archives:[]});
      const archive=/^w3-reports\/([a-f0-9]{64})$/.exec(key),run=/^regressions\/([a-f0-9]{32})$/.exec(key);
      if(run){const row=tasks.rows.find(r=>r.request===run[1]);if(row)return send(200,row)}
      if(archive){
        const task=tasks.rows.find(r=>r.report===archive[1]);
        if(task){const report=await reports.shared(user,task.owner,archive[1]);if(report)return send(200,report)}
      }
      return send(404,{message:'未找到该项目记录。'});
    }
    if(path==='/shared-bugs'||path==='/api/shared-bugs'||path==='/api/bug-github'){
      const user=await current();
      if(!user)return send(401,{message:'请先登录工作台。'});
      if(path==='/api/bug-github'){
        if(!post)return send(405,{message:'请求方式无效。'});
        let params;try{params=JSON.parse(body)}catch{return send(400,{message:'参数格式无效。'})}
        if(params?.disconnect===true){await gitBindings.disconnect(user.username);return send(200,{ok:true})}
        if(typeof params?.token!=='string'||!/^(?:github_pat_|ghp_)[A-Za-z0-9_]{20,240}$/.test(params.token))
          return send(400,{message:'请输入本人的 GitHub 个人访问令牌。'});
        const verified=await githubWorker({op:'connect',token:params.token});
        if(verified.status!==200)return send(verified.status,verified.data);
        if(!await gitBindings.bind(user.username,verified.data,params.token))
          return send(409,{message:'绑定冲突。每个工作台账号只能对应一个 GitHub 账号；更换账号前请先解除原绑定。'});
        return send(200,{login:verified.data.login});
      }
      const sock=agentPath(user.username);
      if(post){
        if(path!=='/api/shared-bugs')return send(405,{message:'请求方式无效。'});
        let form;try{form=JSON.parse(body);if(!form||typeof form!=='object'||Array.isArray(form))throw Error()}catch{return send(400,{message:'无效的 Bug 表单。'})}
        if(form.personalGit===true||!sock||await gitBindings.info(user.username)){
          const auth=await gitBindings.credential(user.username);
          if(!auth)return send(403,{gitAuth:true,message:'提交前请授权本人的 GitHub 账号。'});
          const result=await githubWorker({op:'write',actor:user.username,identity:auth.identity,token:auth.token,form});
          if(result.status===401){await gitBindings.invalidate(user.username,auth.revision);result.data.gitAuth=true}
          if(result.status===200)bugWriteVersion++;
          return send(result.status,result.data);
        }
        const result=await forward(sock,{url:'/api/project-bugs',method:'POST',headers:req.headers},body);
        if(result.status>=200&&result.status<300)bugWriteVersion++;
        return send(result.status,result.data,result.mime);
      }
      if(path==='/shared-bugs')return send(200,withAuth(sharedBugsPage),'text/html; charset=utf-8');
      const data=await bugSnapshot(),url=new URL(req.url,origin),query=url.searchParams;
      let own=null;
      if(sock){
        try{
          const r=await forward(sock,{url:'/api/project-bugs'+url.search,method:'GET',headers:{}},Buffer.alloc(0));
          if(r.status===200)own=JSON.parse(r.data);
        }catch{}
      }
      if(query.has('id')||query.has('env')){
        const row=data.records.find(r=>r.env===query.get('env')&&r.id===query.get('id'));
        if(own?.record)return send(200,{...own,bugId:row?.bugId,creator:own.record.occurrences?.[0]?.author||row?.creator||''});
        if(!row)return send(404,{message:'未找到该环境下的 Bug。'});
        return send(200,{record:{...row,bug_id:row.id},version:row.version,creator:row.creator,commit:data.commit});
      }
      const binding=await gitBindings.info(user.username);
      return send(200,{commit:data.commit,gitAccount:binding?.login||null,gitLogin:binding?.authorized?binding.login:null,writable:!!own,envs:own?.envs||Object.fromEntries(data.envs.map(n=>[n,[]])),
        weekly:weeklyStBugs(data),rows:data.records.map(r=>selectFields(r,['bugId','env','id','module','status','issue','creator','people']))});
    }
    const shared=/^\/api\/shared-nodes\/(overview|status|history)$/.exec(path);
    if(path==='/shared-nodes'||shared){
      if(post)return send(405,{message:'节点监控只支持读取。'});
      if(!await current())return send(401,{message:'请先登录工作台。'});
      if(shared)return send(200,await readShared(shared[1]));
      return send(200,withAuth(sharedPage),'text/html; charset=utf-8');
    }
    if(path==='/monitor'||(post?agentWrites.has(path):agentReads.test(path)||/^\/api\/run-artifacts\/[a-f0-9]{32}\/(?:report\.html|dv\.patch|rtl\.patch|scope-review\.json)$/.test(path))){
      const user=await current();if(!user)return send(401,{message:'请先登录工作台。'});
      let expectedUid=readBindings()[user.username];
      if(post&&path==='/api/regressions'){
        let args;try{args=JSON.parse(body)}catch{return send(400,{message:'提交参数格式无效。'})}
        if(!args||typeof args!=='object'||Array.isArray(args))return send(400,{message:'提交参数格式无效。'});
        expectedUid=args.uid;
      }
      const socketPath=agentPath(user.username,expectedUid);if(!socketPath)return send(409,{message:'个人执行端未连接或绑定已变化，请到「环境配置」核对。'});
      if(post&&path==='/api/regressions'){
        try{
          const capability=(await callAgent(user.username,'/api/environment-health',undefined,expectedUid)).simulationConfig||0;
          if(capability<1)throw Object.assign(Error('请升级并重新连接个人执行端后再提交仿真配置。'),{code:409});
          const input=JSON.parse(body),frozen=await simulations.freeze(user.username,readBindings()[user.username],input,input.mode);
          if(Number.isInteger(frozen.simulation.proc)&&capability<2)throw Object.assign(Error('请在环境配置中升级并重新连接个人执行端，以支持手动 PROC。'),{code:409});
          body=Buffer.from(JSON.stringify(frozen));
        }
        catch(e){return send(e.code||400,{message:e.message})}
      }
      const result=await forward(socketPath,req,body);
      if(!post&&/^\/api\/job-view\/[a-f0-9]{32}$/.test(path)&&result.status===200){
        const data=JSON.parse(result.data);if(data.detail?.request&&data.detail?.resultVersion)await taskReader.observe(user.username,expectedUid,data.detail);
      }
      return send(result.status,path==='/monitor'&&result.status===200?withAuth(computeLink(result.data.toString())):result.data,result.mime);
    }
    if(path==='/downloads/Fastone-Monitor-Windows.zip')return send(404,{message:'内网工作台使用本地登录。'});
    const response=await worker.fetch(new Request(origin+req.url,{method:req.method,headers,...(post?{body}:{})}),env);
    if(!post&&path==='/auth/members'&&response.ok){
      const members=await response.json(),github=await gitBindings.members();
      return send(200,members.map(m=>({...m,github:github.get(m.username)||null})));
    }
    if(post&&path==='/auth/login'&&response.ok){
      const match=response.headers.get('set-cookie')?.match(/__Host-bach_dv=([a-f0-9]{64});/);
      if(!match)throw Error('missing session');
      return send(200,{ok:true,session:match[1]});
    }
    const mime=response.headers.get('content-type'); let content=await response.text();
    if(mime.startsWith('text/html')){
      if(content.includes('data-session=')){
        const user=await current();if(!user)return send(401,{message:'会话已失效，请重新登录。'});
        const uid=readBindings()[user.username];
        content=content.replace('data-session=', 'data-case-owner="'+encodeURIComponent(user.username)+'" data-executor="'+(agentPath(user.username,uid)?'ready':'offline')+'"'+
          (Number.isSafeInteger(uid)?' data-fastone-uid="'+uid+'"':'')+' data-session=');
      }
      content=withAuth(content);
    }
    send(response.status,content,mime);
  }catch{if(!res.headersSent)send(503,{message:'服务暂不可用，请稍后刷新。'});else res.destroy();}
});
server.requestTimeout=30000;
server.headersTimeout=15000;
server.on('listening',()=>{
  pairing.start().catch(()=>console.error('Fastone pairing startup pending'));
  const poll=()=>ops.tick().catch(()=>console.error('scheduled regression check failed'));
  setInterval(poll,5000).unref();poll();
  const retain=()=>ops.retentionTick().catch(()=>console.error('scheduled storage archive pending'));
  setInterval(retain,60000).unref();retain();
});
server.listen(port,host);
