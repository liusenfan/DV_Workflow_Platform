const OWNER = 'senfan.liu';
const COOKIE = '__Host-bach_dv';
const encoder = new TextEncoder();
const now = () => Math.floor(Date.now()/1000);
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
const random = size => hex(crypto.getRandomValues(new Uint8Array(size)));
const sha = async value => hex(await crypto.subtle.digest('SHA-256',encoder.encode(value)));
const q = (db,sql,...args) => db.prepare(sql).bind(...args);
const namePattern = /^[a-z0-9][a-z0-9._-]{2,39}$/;
class Problem extends Error {
  constructor(status,message){super(message);this.status=status}
}
const fail = (status,message) => {throw new Problem(status,message)};
function reply(body,type='application/json',status=200,extra={}) {
  return new Response(type==='application/json'?JSON.stringify(body):body,{status,headers:{
    'Content-Type':type+'; charset=utf-8','Cache-Control':'private, no-store, max-age=0',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','X-Frame-Options':'DENY',
    ...extra
  }});
}
const html = (body,status=200) => reply(body,'text/html',status);
const escape = value => String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
function readCookie(request) {
  const value=(request.headers.get('Cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
  return /^[a-f0-9]{64}$/.test(value||'')?value:null;
}
const cookie = (token,ttl) => COOKIE+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+ttl;
async function identity(request,db) {
  const token=readCookie(request);
  if(!token)return null;
  return q(db,`SELECT a.username,a.role,a.owner_identity IS NOT NULL AS owner,s.token
    FROM sessions s JOIN accounts a ON a.username=s.username
    WHERE s.token=? AND s.expires>? AND a.status='active' AND a.revision=s.revision`,await sha(token),now()).first();
}
function ownerProof(request,env) {
  const email=request.headers.get('oai-authenticated-user-email');
  const id=request.headers.get('oai-authenticated-user-id');
  return id && email && env.OWNER_EMAIL && email.trim().toLowerCase()===env.OWNER_EMAIL.trim().toLowerCase()?id:null;
}
async function passwordHash(value,salt) {
  // Two salted WebCrypto derivations keep each invocation within the Workers iteration limit.
  let key=await crypto.subtle.importKey('raw',encoder.encode(value),'PBKDF2',false,['deriveBits']);
  for(const step of ['bach-dv-pw-v1','bach-dv-pw-v1-final']){
    const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-512',salt:encoder.encode(step+':'+salt),iterations:100000},key,256);
    if(step.endsWith('final'))return hex(bits);
    key=await crypto.subtle.importKey('raw',bits,'PBKDF2',false,['deriveBits']);
  }
}
function same(a,b) {
  if(a.length!==b.length)return false;
  let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
async function limit(db,key,max,seconds) {
  const t=now(), bucket=await sha(key+':'+Math.floor(t/seconds));
  const row=await q(db,`INSERT INTO auth_limits(bucket,count,expires) VALUES(?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET count=count+1 RETURNING count`,bucket,t+seconds).first();
  if(row.count>max)fail(429,'尝试次数较多，请稍后再试。');
}
async function input(request,maxBytes=4096){
  if(request.headers.get('Origin')!==new URL(request.url).origin)fail(403,'请从工作台页面提交。');
  if(request.headers.get('Content-Type')?.split(';')[0]!=='application/json')fail(415,'请求格式无效。');
  const reader=request.body?.getReader();if(!reader)fail(400,'请求内容为空。');
  const pieces=[];let n=0;
  while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>maxBytes){await reader.cancel();fail(413,'输入过长。')}pieces.push(value)}
  const buf=new Uint8Array(n);let offset=0;for(const p of pieces){buf.set(p,offset);offset+=p.length}
  let body;try{body=JSON.parse(new TextDecoder().decode(buf))}catch{fail(400,'请求格式无效。')}
  if(!body||Array.isArray(body)||typeof body!=='object')fail(400,'请求格式无效。');
  return body;
}
function credentials(body,creating){
  const name=typeof body.username==='string'?body.username.trim().toLowerCase():'';
  if(!namePattern.test(name))fail(400,'用户名为 3–40 位，可使用小写字母、数字、点、下划线和短横线。');
  const pw=body.password;
  if(typeof pw!=='string'||pw.length>128||pw.length<(creating?12:1))fail(400,creating?'请设置 12–128 位密码。':'请输入密码。');
  return [name,pw];
}
async function register(request,env,db,b,activate) {
  const [name,pw]=credentials(b,true);
  const owner=activate?ownerProof(request,env):null;
  if(activate && (!owner||name!==OWNER))fail(403,'请先用站点所有者身份验证。');
  if(!activate && name===OWNER)fail(400,'该用户名不可用于申请。');
  const display=typeof b.display==='string'?b.display.trim():'',team=typeof b.team==='string'?b.team.trim():'';
  if(!activate&&(!display||display.length>64||!team||team.length>140))fail(400,'请填写姓名及所属团队。');
  await limit(db,'apply:'+ip(request),10,3600);
  const salt=random(16),digest=await passwordHash(pw,salt),t=now();
  const row=await q(db,`INSERT INTO accounts(username,display,team,salt,digest,status,role,created,updated,owner_identity)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(username) DO NOTHING RETURNING username`,
    name,activate?OWNER:display,activate?'':team,salt,digest,activate?'active':'pending',activate?'admin':'member',t,t,owner).first();
  if(!row)fail(409,'该用户名已申请或已启用。');
  return reply({message:activate?'管理员账号已启用，请用刚设置的密码登录。':'申请已提交。管理员批准后即可用该用户名和密码登录。'});
}
const ip = req => req.headers.get('CF-Connecting-IP') || 'unknown';
async function login(request,db,b) {
  const [name,pw]=credentials(b,false);
  await limit(db,'login-ip:'+ip(request),60,900);
  await limit(db,'login-name:'+name,20,900);
  const user=await q(db,'SELECT username,salt,digest,status,revision FROM accounts WHERE username=?',name).first();
  const candidate=await passwordHash(pw,user?.salt||'00000000000000000000000000000000');
  if(!same(candidate,user?.digest||'0'.repeat(64))||!user)fail(401,'用户名或密码不正确。');
  if(user.status!=='active')fail(403,({pending:'申请正在等待管理员审批。',rejected:'申请已被拒绝，请联系管理员。',disabled:'账号已停用，请联系管理员。'})[user.status]||'账号不可用。');
  const token=random(32),ttl=8*3600,t=now();
  await db.batch([q(db,'DELETE FROM sessions WHERE expires<=?',t),q(db,'DELETE FROM auth_limits WHERE expires<=?',t),
    q(db,'INSERT INTO sessions(token,username,expires,revision) VALUES(?,?,?,?)',await sha(token),name,t+ttl,user.revision)]);
  return reply({ok:true},'application/json',200,{'Set-Cookie':cookie(token,ttl)});
}
async function review(db,actor,b){
  if(!actor||actor.role!=='admin')fail(403,'需要管理员权限。');
  if(typeof b.username!=='string'||!namePattern.test(b.username)||b.username===actor.username||b.username===OWNER)fail(400,'无法修改该账号。');
  if(!['active','disabled','rejected'].includes(b.status)||!['admin','member'].includes(b.role)||!Number.isSafeInteger(b.revision))fail(400,'审批参数无效。');
  const row=await q(db,`UPDATE accounts SET status=?,role=?,revision=revision+1,updated=?,reviewer=?
    WHERE username=? AND owner_identity IS NULL AND revision=?
    AND (?!='rejected' OR status='pending')
    AND EXISTS(SELECT 1 FROM accounts a JOIN sessions s ON s.username=a.username AND s.revision=a.revision
      WHERE s.token=? AND s.expires>? AND a.status='active' AND a.role='admin')
    RETURNING username`,b.status,b.role,now(),actor.username,b.username,b.revision,b.status,actor.token,now()).first();
  if(!row)fail(409,'账号或审批权限已变更，请刷新后重试。');
  return reply({ok:true});
}
async function bugRecords(req,db,url){
  const user=await identity(req,db);
  if(!user)fail(401,'请先登录工作台。');
  const owner=user.username;
  if(req.method==='GET'){
    const before=Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER);
    if(!Number.isSafeInteger(before)||before<=0)fail(400,'页码无效。');
    const {results}=await q(db,`SELECT id,title,case_name,description,status,created,updated,revision FROM bugs
      WHERE owner=? AND id<? ORDER BY id DESC LIMIT 51`,owner,before).all();
    return reply({rows:results.slice(0,50),next:results.length>50?results[49].id:null});
  }
  if(req.method!=='POST')fail(405,'请求方式无效。');
  const b=await input(req,32768),t=now();
  for(const [key,max] of [['title',160],['case_name',256],['description',4000]]){
    if(typeof b[key]!=='string'||b[key].length>max)fail(400,'请核对字段长度。');
    b[key]=b[key].trim();
  }
  if(!b.title||!['open','resolved'].includes(b.status))fail(400,'请填写标题并选择状态。');
  if(b.id===undefined){
    if(typeof b.request!=='string'||!/^[a-f0-9]{32}$/.test(b.request))fail(400,'登记编号无效。');
    await q(db,`INSERT INTO bugs(owner,request,title,case_name,description,status,created,updated)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(owner,request) DO NOTHING`,owner,b.request,b.title,b.case_name,b.description,b.status,t,t).run();
    return reply({ok:true});
  }
  if(!Number.isSafeInteger(b.id)||!Number.isSafeInteger(b.revision))fail(400,'记录编号无效。');
  const changed=await q(db,`UPDATE bugs SET title=?,case_name=?,description=?,status=?,updated=?,revision=revision+1
    WHERE owner=? AND id=? AND revision=? RETURNING id`,b.title,b.case_name,b.description,b.status,t,owner,b.id,b.revision).first();
  if(!changed)fail(409,'记录已变化或不可访问，请重新打开后编辑。');
  return reply({ok:true});
}

async function handle(req,env) {
  const url=new URL(req.url),path=url.pathname,db=env.DB;
  if(path==='/api/bugs')return bugRecords(req,db,url);
  if(req.method==='POST'){
    const b=await input(req);
    if(path==='/auth/apply'||path==='/auth/activate')return register(req,env,db,b,path==='/auth/activate');
    if(path==='/auth/login')return login(req,db,b);
    if(path==='/auth/logout'){
      const token=readCookie(req);if(token)await q(db,'DELETE FROM sessions WHERE token=?',await sha(token)).run();
      return reply({ok:true},'application/json',200,{'Set-Cookie':cookie('',0)});
    }
    if(path==='/auth/review')return review(db,await identity(req,db),b);
    fail(404,'找不到此操作。');
  }
  if(req.method!=='GET')fail(405,'请求方式无效。');
  if(path==='/account.css')return reply(assets['account.css'],'text/css');
  if(path==='/account.js')return reply(assets['account.js'],'text/javascript');
  if(path==='/style.css')return reply(assets['style.css'],'text/css');
  const user=await identity(req,db);
  if(path==='/downloads/Fastone-Monitor-Windows.zip'){
    if(!user)fail(401,'请先登录工作台，再下载连接器。');
    const archive=Uint8Array.from(atob(assets.windowsConnector),c=>c.charCodeAt(0));
    return new Response(archive,{headers:{'Content-Type':'application/zip',
      'Content-Disposition':'attachment; filename="Fastone-Monitor-Windows.zip"',
      'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  }
  if(path==='/auth/me'){
    if(!user)fail(401,'请先登录。');
    return reply({username:user.username,role:user.role,owner:!!user.owner,sessionTag:user.token.slice(0,16)});
  }
  if(path==='/auth/members'){
    if(user?.role!=='admin')fail(403,'需要管理员权限。');
    const rows=await db.prepare(`SELECT username,display,team,status,role,created,updated,revision,reviewer,owner_identity IS NOT NULL AS owner
      FROM accounts ORDER BY (status='pending') DESC,created DESC,username`).all();
    return reply(rows.results);
  }
  if(path==='/'||path==='/admin'||path==='/index.html'||path==='/activate'){
    if(!user||path==='/activate'){
      const canActivate=path==='/activate' && ownerProof(req,env) && !await q(db,'SELECT username FROM accounts WHERE username=?',OWNER).first();
      return html(assets['login.html'].replace('data-activate="no"',canActivate?'data-activate="yes"':'data-activate="no"'));
    }
    if(path==='/admin'&&user.role!=='admin')fail(403,'需要管理员权限。');
    if(path==='/admin')return html(assets['members.html']);
    return html(assets['index.html'].replace('data-role=""','data-role="'+user.role+'" data-session="'+user.token.slice(0,16)+'"').replace('<!--account-->',(user.role==='admin'?'<a class="btn" href="/admin">账号审批</a>':'')+'<button class="btn" id="account-logout" title="退出登录">'+escape(user.username)+' · 退出</button>'));
  }
  if(path==='/app.js'){if(!user)fail(401,'请先登录。');return reply(assets['app.js'],'text/javascript');}
  fail(404,'找不到页面。');
}
export default {async fetch(request,env){
  try{return await handle(request,env)}catch(e){
    if(e instanceof Problem)return reply({message:e.message},'application/json',e.status);
    console.error('workbench request failed',e.name,String(e.message).replace(/[^\w :_-]/g,'').slice(0,160));
    return reply({message:'工作台暂时不可用，请稍后重试。'},'application/json',503);
  }
}};
