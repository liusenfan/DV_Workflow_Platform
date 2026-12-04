import net from 'node:net';
import {execFile,spawn} from 'node:child_process';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const exec=promisify(execFile);
const fallback={repo:'~/proj_lsf/ai_core/dv_bachcore',partition:'compute',cores:1};
const problem=(code,message)=>Object.assign(new Error(message),{code});

export function pairingService(publicDir,config){
  const uid=process.getuid(),socketPath=join(publicDir,'environment.sock');
  if(!/^\/[a-zA-Z0-9_./-]+$/.test(publicDir))throw Error('Invalid public helper directory');
  const helper=join(publicDir,'fastone-bind');
  const command=arg=>`/bin/sh -c 'test "$(/usr/bin/stat -c %u:%a ${publicDir})" = ${uid}:755 && exec ${helper}${arg}'`;
  let child,pending;
  function ready(){
    try{
      const dir=lstatSync(publicDir),s=lstatSync(socketPath);
      return dir.isDirectory()&&dir.uid===uid&&!(dir.mode&0o022)&&s.isSocket()&&s.uid===uid;
    }catch{return false}
  }
  async function start(){
    if(child&&child.exitCode===null&&child.signalCode===null&&ready())return;
    if(!pending)pending=(async()=>{
      const args=['-EsB',fileURLToPath(new URL('./publish_environment_agent.py',import.meta.url)),'--core',
        process.env.WORKBENCH_AGENT_CORE||join(homedir(),'.local/share/fastone-monitor'),'--public',publicDir];
      await exec('/usr/bin/python3',args,{timeout:20000,maxBuffer:32768});
      if(!child||child.exitCode!==null||child.signalCode!==null){
        const p=spawn('/usr/bin/python3',['-EsB',fileURLToPath(new URL('./environment_pair.py',import.meta.url)),
          '--config',config,'--socket',socketPath,'--parent-pid',String(process.pid)],{stdio:['ignore','ignore','inherit']});
        p.once('error',()=>{if(child===p)child=null});
        child=p;
      }
      for(let i=0;i<60;i++){
        if(!child||child.exitCode!==null||child.signalCode!==null)break;
        if(ready())return;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw Error('Pairing service unavailable');
    })().finally(()=>{pending=null});
    return pending;
  }
  async function request(data){
    try{await start()}catch{throw problem(503,'Fastone 配对服务暂不可用。')}
    return new Promise((resolve,reject)=>{
      const s=net.createConnection({path:socketPath});
      const unavailable=()=>reject(problem(503,'Fastone 配对服务暂不可用。'));
      let raw='';
      s.setEncoding('utf8');
      s.on('connect',()=>s.write(JSON.stringify(data)+'\n'));
      s.on('error',unavailable);
      s.setTimeout(10000,()=>s.destroy(Error('timeout')));
      s.on('data',chunk=>{raw+=chunk;if(raw.length>16384)s.destroy(Error('reply too large'))});
      s.on('end',()=>{
        let result;try{result=JSON.parse(raw)}catch{return unavailable()}
        if(result?.ok===true)return resolve(result);
        if(Number.isInteger(result?.status))return reject(problem(result.status,result.message));
        unavailable();
      });
    });
  }
  return {start,request,helper:command(''),reconnect:command(' --reconnect'),upgrade:command(' --reconnect --upgrade')};
}

export function executorManager(publicDir,runtimeBase='/tmp'){
  return async(uid,action='status',target)=>{
    if(!Number.isSafeInteger(uid)||uid<1)throw problem(409,'执行身份无效。');
    let latest=null,notes=[];
    try{
      const release=join(realpathSync(join(publicDir,'fastone-bind')),'..'),manifest=JSON.parse(readFileSync(join(release,'manifest.json'),'utf8'));
      latest=manifest.release;notes=manifest.notes||[];
    }catch{}
    const folder=join(runtimeBase,'bach-dv-agent-'+uid),path=join(folder,'manager.sock');
    try{
      const dir=lstatSync(folder),sock=lstatSync(path);
      if(!dir.isDirectory()||dir.uid!==uid||(dir.mode&0o022)||!sock.isSocket()||sock.uid!==uid)throw Error('unsafe manager');
    }catch{
      if(action!=='status')throw problem(409,'请先运行一次个人执行端接入命令，之后可在网页更新。');
      return {installed:false,latest,notes};
    }
    try{
      const data=await new Promise((resolve,reject)=>{
        const s=net.createConnection({path});let raw='';s.setEncoding('utf8');
        s.setTimeout(12000,()=>s.destroy(Error('管理服务超时')));s.on('error',reject);
        s.on('connect',()=>s.write(JSON.stringify({uid,action,target})+'\n'));
        s.on('data',chunk=>{raw+=chunk;if(raw.length>32768)s.destroy(Error('响应过长'))});
        s.on('end',()=>{try{const r=JSON.parse(raw);if(!r.ok)throw problem(r.status||409,r.message);if(r.data.uid!==uid)throw Error('管理身份不匹配');resolve(r.data)}catch(e){reject(e)}});
      });
      return {...data,installed:true,notes};
    }catch(e){
      if(action!=='status')throw problem(e.code||503,e.message||'管理服务不可用。');
      return {installed:false,latest,notes,message:'管理服务离线，请运行重连命令。'};
    }
  };
}

export async function environmentConfig(db,broker,agentCall,pause,manager=null){
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  await query(`CREATE TABLE IF NOT EXISTS environment_defaults (
    owner TEXT NOT NULL,uid INTEGER NOT NULL,repo TEXT NOT NULL,partition TEXT NOT NULL,cores INTEGER NOT NULL,
    PRIMARY KEY(owner,uid))`).run();
  await query('CREATE TABLE IF NOT EXISTS environment_checks(owner TEXT,uid INTEGER,repo TEXT,data TEXT NOT NULL,PRIMARY KEY(owner,uid,repo))').run();
  async function defaults(owner,uid){
    if(!Number.isSafeInteger(uid))return null;
    return query('SELECT repo,partition,cores FROM environment_defaults WHERE owner=? AND uid=?',owner,uid).first();
  }
  async function page(actor,token,input){
    const owner=actor.username;
    if(!/^[a-f0-9]{64}$/.test(token||''))throw problem(401,'请重新登录工作台。');
    const session=createHash('sha256').update(token).digest('hex');
    const invoke=(action,extra={})=>broker.request({action,owner,session,...extra});
    const action=input.action;
    let state,verification=null,runtime=null;
    if(input.owner!==undefined||input.username!==undefined)throw problem(400,'环境配置仅适用于当前登录人。');
    if(action==='issue'||action==='status')state=await invoke(action);
    else if(action==='confirm'||action==='cancel')state=await invoke(action,{challenge:input.challenge});
    else if(action==='unbind'){
      if(!Number.isSafeInteger(input.uid))throw problem(400,'请核对要解绑的账号。');
      const old=await invoke('status');
      if(old.state!=='bound'||old.uid!==input.uid)throw problem(409,'绑定已变化，请刷新。');
      await pause(owner,old.uid);
      state=await invoke('unbind',{uid:old.uid});
    }else if(action==='update'||action==='restart'){
      state=await invoke('status');
      if(state.state!=='bound'||input.uid!==state.uid)throw problem(409,'执行身份已变化，请刷新后重试。');
      if(!manager)throw problem(503,'执行端管理服务未启用。');
      runtime=await manager(state.uid,action,input.target);
      const confirmed=await invoke('status');
      if(confirmed.state!=='bound'||confirmed.uid!==state.uid)throw problem(409,'绑定已变化，请重新核对。');
    }else if(action==='defaults'||action==='verify'){
      state=await invoke('status');
      if(state.state!=='bound')throw problem(409,'请先绑定本人的 Fastone 账号。');
      if(input.uid!==undefined&&input.uid!==state.uid)throw problem(409,'执行账号已变化，请刷新后重新确认。');
      const saved=await defaults(owner,state.uid);
      const repo=typeof input.repo==='string'?input.repo.trim():(saved||fallback).repo;
      if(repo.length>400||! /^(?:~\/|\/)[A-Za-z0-9_./-]*dv_bachcore$/.test(repo))
        throw problem(400,'请填写本人 dv_bachcore 工作区的路径。');
      if(action==='defaults'){
        const {partition,cores}=input;
        if(typeof partition!=='string'||!Number.isSafeInteger(cores)||cores<1||cores>64)throw problem(400,'请核对分区和核数。');
        const available=await agentCall(owner,'/api/regression-options?'+new URLSearchParams({repo}),undefined,state.uid);
        const p=available.partitions?.find(row=>row.name===partition);
        if(!p||cores>p.maxCores)throw problem(400,'所选分区或核数超出当前账号可用范围。');
        await query(`INSERT INTO environment_defaults VALUES (?,?,?,?,?)
          ON CONFLICT(owner,uid) DO UPDATE SET repo=excluded.repo,partition=excluded.partition,cores=excluded.cores`,
          owner,state.uid,repo,partition,cores).run();
      }else{
        const checked=await agentCall(owner,'/api/environment-check?'+new URLSearchParams({repo,remote:'1'}),undefined,state.uid);
        if(checked.uid!==state.uid||checked.login!==state.login)
          throw problem(409,'执行端身份校验失败，请重新连接。');
        const again=await invoke('status');if(again.state!=='bound'||again.uid!==state.uid)throw problem(409,'绑定已变化，检查结果未保存。');
        await query('INSERT INTO environment_checks VALUES(?,?,?,?) ON CONFLICT(owner,uid,repo) DO UPDATE SET data=excluded.data',owner,state.uid,repo,JSON.stringify(checked)).run();
        verification={ok:checked.capabilities?.submit===true,message:checked.checks?'检查完成；请查看逐项结果，未运行仿真。':'当前执行端仅支持基础检查，请先升级。'};
      }
      state=await invoke('status');
    }else throw problem(400,'环境操作无效。');
    let binding=null,pairing=null,settings=null;
    if(state.state==='bound'){
      let online=false,info=null;
      try{
        info=await agentCall(owner,'/api/environment-health',undefined,state.uid);
        online=info.protocol===1&&info.uid===state.uid&&info.gatewayUid===process.getuid()&&info.login===state.login;
      }catch{}
      binding={uid:state.uid,account:state.login,online,release:info?.release||null};
      if(manager&&!runtime)runtime=await manager(state.uid);
      settings=await defaults(owner,state.uid);
      if(action==='confirm'){
        try{
          const path='/api/environment-check?'+new URLSearchParams({repo:(settings||fallback).repo});
          const checked=await agentCall(owner,path,undefined,state.uid);
          if(checked.uid!==state.uid||checked.login!==state.login||!Number.isSafeInteger(checked.jobs))throw Error();
          verification={ok:true,message:`绑定已生效，工作区可读，Slurm 当前有 ${checked.jobs} 个本人作业。`};
        }catch{
          verification={ok:false,message:'账号已绑定。请核对工作区路径与 Slurm 访问权限，然后检查连接。'};
        }
      }
    }else if(['waiting','claimed'].includes(state.state)){
      pairing={status:state.state,challenge:state.challenge,expires:state.expiresAt,account:state.login};
    }
    const checkRepo=action==='verify'?input.repo?.trim()||settings?.repo||fallback.repo:settings?.repo||fallback.repo;
    const check=binding?await query('SELECT data FROM environment_checks WHERE owner=? AND uid=? AND repo=?',owner,binding.uid,checkRepo).first():null;
    return {username:owner,role:actor.role,binding,pairing,defaults:settings||{...fallback},runtime,check:check?JSON.parse(check.data):null,
      helper:broker.helper,reconnect:broker.reconnect,upgrade:broker.upgrade,...(state.code?{code:state.code}:{}),...(verification?{verification}:{})};
  }
  return {page,defaults};
}
