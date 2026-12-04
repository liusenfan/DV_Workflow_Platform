// Resolve Git launch inputs from the authenticated user's saved environment.
export async function gitWorkspaceLaunch(actor,body,bindings,defaults,agent){
  const fail=(code,message)=>{throw Object.assign(Error(message),{code})};
  if(actor.role!=='admin')fail(403,'Git 回归需要管理员权限。');
  const uid=bindings()[actor.username];
  if(!Number.isSafeInteger(uid))fail(409,'请先在版本与配置中绑定本人的 Fastone 账号。');
  const saved=await defaults(actor.username,uid);
  const repo=saved?.repo||'~/proj_lsf/ai_core/dv_bachcore';
  if(body.workspace!==undefined&&body.workspace!==repo)fail(409,'个人工作区已变化，请重新打开 Git 回归并核对版本。');
  const health=await agent(actor.username,'/api/environment-health',undefined,uid);
  if(health.gitWorkspace!==1)fail(409,'请到版本与配置 → 个人配置更新执行端，以支持 Git 回归使用个人工作区。');
  const data=await agent(actor.username,'/api/git-launch',{...body,repo},uid);
  return {...data,workspace:repo};
}
