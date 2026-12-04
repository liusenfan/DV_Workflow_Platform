import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile),fail=(code,message)=>Object.assign(Error(message),{code});
export function storageService(db,bindings,reader,agent,probe=async()=>JSON.parse((await exec('/usr/bin/python3',['-B',fileURLToPath(new URL('./storage_probe.py',import.meta.url))],{timeout:5000,maxBuffer:1024*1024})).stdout)){
  let disk=null,pending=null,checked=0,scanning=null,usersAt=0;
  const users=new Map();
  async function capacity(){
    if(Date.now()-checked<9000&&disk)return disk;
    if(!pending)pending=probe().then(d=>{disk=d;checked=Date.now();return d}).finally(()=>pending=null);
    try{return await pending}catch(e){if(disk)return {...disk,stale:true};throw fail(503,'磁盘采样暂不可用。')}
  }
  function refreshUsers(){
    if(scanning||Date.now()-usersAt<10000)return;
    usersAt=Date.now();const accounts=Object.entries(bindings());
    scanning=(async()=>{
      for(let i=0;i<accounts.length;i+=4)await Promise.allSettled(accounts.slice(i,i+4).map(async([owner,uid])=>{
        try{const d=await agent(owner,'/api/storage-usage',undefined,uid);if(bindings()[owner]===uid&&d.uid===uid)users.set(owner,{...d,uid,offline:false})}
        catch{const old=users.get(owner);users.set(owner,{...(old?.uid===uid?old:{}),uid,offline:true})}
      }));
    })().finally(()=>scanning=null);
  }
  async function snapshot(actor,details=false){
    const d=await capacity();if(!details)return {...d,users:undefined};
    refreshUsers();const accounts=bindings();let own=null,message='';
    if(Number.isSafeInteger(accounts[actor.username])){
      try{own=await agent(actor.username,'/api/storage-usage?tasks=1',undefined,accounts[actor.username]);if(bindings()[actor.username]!==own.uid)throw Error('binding changed')}
      catch{message='个人执行端暂不可用或尚未支持磁盘管理，请在版本与配置中更新执行端。'}
    }else message='绑定个人 Fastone 执行端后，可查看和清理本人任务的运行文件。';
    const list=d.users.map(u=>{
      const matches=Object.entries(accounts).filter(([,uid])=>uid===u.uid);
      const cached=matches.length===1?users.get(matches[0][0]):null;
      const value=own?.uid===u.uid?own:cached?.uid===u.uid?cached:null;
      return {login:u.login,bytes:value?.home?.bytes??null,at:value?.home?.at||null,scanning:!!value?.scanningHome,offline:!!value?.offline,status:value?.home?.status||'unavailable',message:value?.home?.message||(matches.length?'等待个人执行端采样':'未连接执行端，无法读取私有目录')};
    }).sort((a,b)=>(b.bytes??-1)-(a.bytes??-1)||a.login.localeCompare(b.login));
    const data=await reader.tasks(actor,false);
    const saved=(await db.prepare('SELECT request,uid,saved,bug,baseline FROM run_history WHERE owner=?').bind(actor.username).all()).results;
    const protectedRuns=new Set(saved.filter(r=>r.saved||r.bug||r.baseline).map(r=>r.uid+'/'+r.request));
    return {...d,users:list,message,scanningTasks:!!own?.scanningTasks,tasks:data.rows.map(r=>{
      const current=r.executionUid===own?.uid,retained=protectedRuns.has(r.executionUid+'/'+r.request);
      return {request:r.request,job:r.job,command:r.command,state:r.state,result:r.result,finished:r.finished,time:r.time,owner:r.owner,
        bytes:current?own?.tasks?.[r.request]?.bytes??null:null,at:current?own?.tasks?.[r.request]?.at:null,
        cleanup:current?own?.cleanup?.[r.request]:null,retained,canClean:current&&r.finished&&!retained};
    })};
  }
  async function action(actor,b){
    if(!['preview','clean'].includes(b.action)||!/^[a-f0-9]{32}$/.test(b.request||'')||b.owner&&b.owner!==actor.username)throw fail(403,'只能清理本人任务的运行文件。');
    const row=(await reader.tasks(actor,false)).rows.find(r=>r.request===b.request&&r.owner===actor.username);
    const uid=bindings()[actor.username];
    if(!row||row.executionUid!==uid)throw fail(409,'任务原执行身份未连接，无法清理。');
    if(!row.finished)throw fail(409,'运行中或排队中的任务不能清理。');
    const saved=await db.prepare('SELECT saved,bug,baseline FROM run_history WHERE owner=? AND uid=? AND request=?').bind(actor.username,uid,b.request).first();
    if(saved&&(saved.saved||saved.bug||saved.baseline))throw fail(409,'该任务已长期保留或关联 Bug / 基线，不能直接清理。');
    const result=await agent(actor.username,'/api/storage-'+b.action,{request:b.request,...(b.action==='clean'?{token:b.token}:{})},uid);
    return result;
  }
  return {snapshot,action};
}
