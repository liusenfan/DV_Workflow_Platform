import {mkdir,readFile,writeFile,rename,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
export function workspaceCatalogs(dir,bindings,defaults,agent){
  const pending=new Map(),recent=new Map();
  const key=(owner,uid,repo)=>createHash('sha256').update(JSON.stringify([owner,uid,repo])).digest('hex');
  async function personal(owner,force=false){
    const uid=bindings()[owner];
    if(!Number.isSafeInteger(uid))return {files:{},revision:'',offline:true,message:'请在环境配置中选择个人工作区'};
    const saved=await defaults(owner,uid),repo=saved?.repo||'~/proj_lsf/ai_core/dv_bachcore',id=key(owner,uid,repo);
    if(!force&&recent.has(id)&&Date.now()-recent.get(id).time<60000)return recent.get(id).data;
    if(pending.has(id))return pending.get(id);
    const task=(async()=>{
      await mkdir(dir,{recursive:true,mode:0o700});
      let data;
      try{
        data=await agent(owner,'/api/workspace-catalog?'+new URLSearchParams({repo}),undefined,uid);
        if(bindings()[owner]!==uid)throw Error('执行账号已变化');
        if(!data.files||typeof data.revision!=='string')throw Error('目录格式无效');
        data={...data,owner,uid,repo,offline:false};
        await writeFile(join(dir,id+'.tmp'),JSON.stringify(data),{mode:0o600});
        await rename(join(dir,id+'.tmp'),join(dir,id+'.json'));
      }catch(e){
        try{data=JSON.parse(await readFile(join(dir,id+'.json'),'utf8'))}catch{data={files:{},revision:'',owner,uid,repo}}
        data={...data,offline:true,message:'个人目录暂未同步，请检查执行端并更新到当前版本'};
      }
      recent.set(id,{time:Date.now(),data});return data;
    })().finally(()=>pending.delete(id));pending.set(id,task);return task;
  }
  async function catalog(owner,all=false,force=false){
    const mine=await personal(owner,force);
    if(!all)return {...mine,files:Object.fromEntries(Object.entries(mine.files).map(([p,defs])=>[p,defs.map(d=>({...d,available:!mine.offline}))]))};
    for(const member of Object.keys(bindings()))if(member!==owner)await personal(member);
    await mkdir(dir,{recursive:true,mode:0o700});
    const files={};
    for(const file of (await readdir(dir)).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).sort()){
      const snap=JSON.parse(await readFile(join(dir,file),'utf8'));
      for(const [path,defs] of Object.entries(snap.files)){
        files[path]||=[];
        for(const def of defs)if(!files[path].some(d=>d.name===def.name))files[path].push({...def,available:false});
      }
    }
    for(const [path,defs] of Object.entries(mine.files)){
      files[path]||=[];
      for(const def of defs){files[path]=files[path].filter(d=>d.name!==def.name);files[path].push({...def,available:!mine.offline})}
    }
    return {...mine,files};
  }
  async function snapshot(owner,all=false,force=false){
    await mkdir(dir,{recursive:true,mode:0o700});
    const accounts=bindings(),uid=accounts[owner],saved=Number.isSafeInteger(uid)?await defaults(owner,uid):null;
    const repo=saved?.repo||'~/proj_lsf/ai_core/dv_bachcore',id=key(owner,uid,repo);
    let mine={files:{},revision:'',owner,repo,offline:true};
    try{mine=JSON.parse(await readFile(join(dir,id+'.json'),'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
    // Network scans never hold up the cached page. Submission still calls personal(force).
    const owners=all?Object.keys(accounts):[owner];
    for(const member of owners)if(Number.isSafeInteger(accounts[member]))personal(member,force&&member===owner).catch(()=>{});
    const recentState=recent.get(id),updating=Number.isSafeInteger(uid)&&(!recentState||Date.now()-recentState.time>=60000||force||pending.has(id));
    const offline=recentState?.data.offline??!mine.at;
    const files={};
    if(all)for(const file of (await readdir(dir)).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).sort()){
      const snap=JSON.parse(await readFile(join(dir,file),'utf8'));
      for(const [path,defs] of Object.entries(snap.files)){
        files[path]||=[];
        for(const def of defs)if(!files[path].some(d=>d.name===def.name))files[path].push({...def,available:false});
      }
    }
    for(const [path,defs] of Object.entries(mine.files)){
      files[path]||=[];
      for(const def of defs){files[path]=files[path].filter(d=>d.name!==def.name);files[path].push({...def,available:!offline})}
    }
    return {...mine,files,offline,updating,message:updating?'后台同步中，先显示已收录目录':offline?'执行端暂不可用，显示上次目录':''};
  }
  return {catalog,personal,snapshot};
}
