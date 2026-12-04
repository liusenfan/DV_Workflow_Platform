import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';

const bad=(code,message)=>Object.assign(Error(message),{code});
const id=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
export async function sceneDevelopment(db,bindings,defaults,agent,tasks){
  const q=(sql,...args)=>db.prepare(sql).bind(...args);
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS w5_documents (version TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS w5_scenes (id TEXT PRIMARY KEY,owner TEXT NOT NULL,uid INTEGER NOT NULL,name TEXT NOT NULL,repo TEXT NOT NULL,config TEXT NOT NULL,source TEXT NOT NULL,metadata TEXT NOT NULL,created INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS w5_runs (request TEXT PRIMARY KEY,scene_id TEXT NOT NULL,owner TEXT NOT NULL,settings TEXT NOT NULL,job TEXT,created INTEGER NOT NULL)'),
  ]);
  const body=readFileSync(new URL('./cgen-manual.md',import.meta.url),'utf8');
  const version=createHash('sha256').update(body).digest('hex');
  await q('INSERT OR IGNORE INTO w5_documents VALUES (?,?,?,?)',version,'Bach Core CGen 使用手册',body,Date.now()).run();
  const running=new Map();
  async function identity(actor){
    const uid=bindings()[actor.username];
    if(!Number.isSafeInteger(uid))throw bad(409,'请先在「版本与配置 → 环境配置」绑定个人 Fastone 账号，再读取配置或运行场景。');
    return {uid,...(await defaults(actor.username,uid)||{})};
  }
  async function invoke(actor,uid,data){
    try{return await agent(actor.username,'/api/w5',data,uid)}
    catch(e){if([404,405].includes(e.code))throw bad(409,'个人执行端版本尚未支持 W5。请在 login-1 用本人账号执行 /var/tmp/fastone-monitor-2045/fastone-bind --upgrade --reconnect，然后刷新此页。');throw e}
  }
  async function own(actor,value){
    if(!id(value))throw bad(400,'场景编号无效。');
    const row=await q('SELECT * FROM w5_scenes WHERE id=? AND owner=?',value,actor.username).first();
    if(!row)throw bad(404,'没有找到本人的场景。');
    return row;
  }
  return async(actor,input,post)=>{
    const action=input.action||'list';
    if(!post&&action==='manual')return {title:'Bach Core CGen 使用手册',version,body};
    if(!post&&action==='list'){
      const scenes=(await q('SELECT id,name,created,metadata FROM w5_scenes WHERE owner=? ORDER BY created DESC LIMIT 200',actor.username).all()).results;
      const runs=(await q('SELECT request,scene_id,job,created FROM w5_runs WHERE owner=? ORDER BY created DESC LIMIT 500',actor.username).all()).results;
      return {scenes:scenes.map(r=>({...r,metadata:JSON.parse(r.metadata)})),runs};
    }
    if(!post&&action==='scene')return own(actor,input.id);
    if(!post&&action==='status')return tasks(actor,false);
    if(!post&&action==='options'){
      const {uid,...settings}=await identity(actor);
      return {...await invoke(actor,uid,{...settings,action:'options'}),uid,settings};
    }
    if(!post||!['create','run'].includes(action))throw bad(405,'场景操作无效。');
    const {uid,...settings}=await identity(actor);
    if(action==='create'){
      if(!input.config||typeof input.config!=='object'||Array.isArray(input.config))throw bad(400,'请填写场景配置。');
      const ident=randomBytes(16).toString('hex');
      const checked=await invoke(actor,uid,{...settings,action:'create',id:ident,config:input.config});
      if(bindings()[actor.username]!==uid)throw bad(409,'执行账号已变化，请刷新。');
      await q('INSERT INTO w5_scenes VALUES (?,?,?,?,?,?,?,?,?)',ident,actor.username,uid,checked.name,checked.repo,JSON.stringify(input.config),checked.source,JSON.stringify(checked),Date.now()).run();
      return {id:ident,...checked};
    }
    const scene=await own(actor,input.id);
    if(scene.uid!==uid)throw bad(409,'此场景属于原绑定的 Fastone 账号，请恢复该绑定后运行。');
    if(!id(input.request))throw bad(400,'提交编号无效。');
    const key=actor.username+':'+input.request;
    if(running.has(key)){
      const active=running.get(key);
      if(active.scene!==scene.id)throw bad(409,'提交编号已用于其他场景。');
      return active.promise;
    }
    const submit=(async()=>{
      const saved=await q('SELECT * FROM w5_runs WHERE request=?',input.request).first();
      if(saved&&(saved.owner!==actor.username||saved.scene_id!==scene.id))throw bad(409,'提交编号已用于其他场景。');
      const frozen=saved?JSON.parse(saved.settings):{...settings,repo:scene.repo};
      if(!saved)await q('INSERT INTO w5_runs VALUES (?,?,?,?,?,?)',input.request,scene.id,actor.username,JSON.stringify(frozen),null,Date.now()).run();
      const rec=await invoke(actor,uid,{...frozen,action:'run',id:scene.id,config:JSON.parse(scene.config),request:input.request});
      if(rec.request!==input.request||!/^\d+$/.test(String(rec.job)))throw bad(502,'尚未确认 Slurm 作业号，请重试同一笔提交。');
      await q('UPDATE w5_runs SET job=? WHERE request=?',String(rec.job),input.request).run();
      return {request:rec.request,job:String(rec.job)};
    })();
    running.set(key,{scene:scene.id,promise:submit});
    try{return await submit}finally{running.delete(key)}
  };
}
