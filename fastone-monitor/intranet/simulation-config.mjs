const keys=['wave','cov','maxQuit','verbosity','vcsLog','covDutPath'];
const bad=message=>Object.assign(Error(message),{code:400});
export function simulationPolicy(value={},source='本次提交'){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>![...keys,'proc','source'].includes(k)))throw bad('仿真配置字段无效。');
  const p=Object.fromEntries(keys.map(k=>[k,value[k]??null]));
  for(const k of ['wave','cov','vcsLog'])if(p[k]!==null&&![0,1].includes(p[k]))throw bad(k+' 必须为 0 或 1。');
  if(p.maxQuit!==null&&(!Number.isInteger(p.maxQuit)||p.maxQuit<0||p.maxQuit>1000000))throw bad('最大退出数须为 0–1000000 的整数。');
  if(p.verbosity!==null&&!['UVM_NONE','UVM_LOW','UVM_MEDIUM','UVM_HIGH','UVM_FULL','UVM_DEBUG'].includes(p.verbosity))throw bad('日志级别无效。');
  if(p.covDutPath!==null&&(typeof p.covDutPath!=='string'||p.covDutPath.length>240||!/^\w+(?:\.\w+)*$/.test(p.covDutPath)||!p.covDutPath.split('.').every(s=>/^[A-Za-z_]\w*$/.test(s))))throw bad('DUT 层次路径无效。');
  const proc=value.proc===undefined?'allocation':value.proc;
  if(proc!=='allocation'&&(!Number.isInteger(proc)||proc<1||proc>64))throw bad('PROC 须为 1–64 的整数，或跟随申请核数。');
  return {...p,proc,source};
}
export async function simulationConfig(db){
  const q=(s,...a)=>db.prepare(s).bind(...a);
  await q('CREATE TABLE IF NOT EXISTS simulation_defaults(owner TEXT,uid INTEGER,mode TEXT,policy TEXT,PRIMARY KEY(owner,uid,mode))').run();
  await q('CREATE TABLE IF NOT EXISTS simulation_submissions(owner TEXT,uid INTEGER,request TEXT,policy TEXT,PRIMARY KEY(owner,uid,request))').run();
  async function defaults(owner,uid,mode){
    const r=await q('SELECT policy FROM simulation_defaults WHERE owner=? AND uid=? AND mode=?',owner,uid,mode).first();
    return simulationPolicy(r?JSON.parse(r.policy):{},'个人默认');
  }
  async function save(owner,uid,mode,value){
    if(!['sim','sim_batch'].includes(mode))throw bad('请选择单跑或批量配置。');
    const p=simulationPolicy(value,'个人默认');
    await q('INSERT INTO simulation_defaults VALUES (?,?,?,?) ON CONFLICT(owner,uid,mode) DO UPDATE SET policy=excluded.policy',owner,uid,mode,JSON.stringify(p)).run();return p;
  }
  async function freeze(owner,uid,b,mode){
    if(!/^[a-f0-9]{32}$/.test(b.request||''))throw bad('提交编号无效。');
    const old=await q('SELECT policy FROM simulation_submissions WHERE owner=? AND uid=? AND request=?',owner,uid,b.request).first();
    const p=b.simulation===undefined?(old?JSON.parse(old.policy):await defaults(owner,uid,mode)):simulationPolicy(b.simulation,b.simulation.source==='计划快照'?'计划快照':'本次提交');
    if(mode==='sim_batch'&&Number.isInteger(b.cores)&&Number.isInteger(p.proc)&&p.proc>b.cores)throw bad('PROC 不能超过申请 CPU 核数，请减少并发数或增加核数。');
    if(old&&JSON.stringify(JSON.parse(old.policy))!==JSON.stringify(p))throw Object.assign(Error('提交编号已用于另一份仿真配置，请重新提交。'),{code:409});
    await q('INSERT OR IGNORE INTO simulation_submissions VALUES (?,?,?,?)',owner,uid,b.request,JSON.stringify(p)).run();
    const saved=await q('SELECT policy FROM simulation_submissions WHERE owner=? AND uid=? AND request=?',owner,uid,b.request).first();
    if(saved.policy!==JSON.stringify(p))throw Object.assign(Error('提交配置已变化，请重新提交。'),{code:409});
    return {...b,simulation:p};
  }
  return {defaults,save,freeze};
}
