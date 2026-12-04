const gitBox=q('pb-git-box'),gitForm=q('pb-git-form'),gitInput=q('pb-git-token'),gitMessage=q('pb-git-msg');
function paintGit(){
  const account=pbData?.gitAccount;
  q('pb-git-toggle').textContent=account?'GitHub · '+account+(pbData.gitLogin?'':'（需更新令牌）'):'绑定个人 GitHub';
  q('pb-git-disconnect').hidden=!account;
}
function askGit(){
  gitBox.hidden=false;gitInput.focus();gitBox.scrollIntoView({block:'nearest'});
}
q('pb-git-toggle').onclick=()=>{if(gitBox.hidden)askGit();else gitBox.hidden=true};
async function gitAction(body){
  const r=await fetch('/api/bug-github',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const d=await r.json();if(!r.ok)throw Error(d.message||'授权未完成。');return d;
}
gitForm.onsubmit=async e=>{
  e.preventDefault();if(!pbData)return;
  const button=gitForm.querySelector('[type=submit]');button.disabled=true;
  gitMessage.textContent='正在向 GitHub 核对账号和仓库权限…';
  const value=gitInput.value.trim();gitInput.value='';
  try{
    const d=await gitAction({token:value});
    pbData.gitAccount=pbData.gitLogin=d.login;paintGit();gitBox.hidden=true;
    q('pb-write-status').textContent='已绑定 '+d.login+'。下次登录可直接提交。';
    gitMessage.textContent='';
  }catch(err){gitMessage.textContent=err.message}finally{button.disabled=false}
};
q('pb-git-disconnect').onclick=async()=>{
  try{await gitAction({disconnect:true});pbData.gitAccount=pbData.gitLogin=null;paintGit();gitBox.hidden=true;pbClear();q('pb-write-status').textContent='已解除个人 GitHub 绑定。'}
  catch(err){gitMessage.textContent=err.message}
};
