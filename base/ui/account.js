'use strict';
const el=id=>document.getElementById(id);
async function call(path,body){
  const opts=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  const r=await fetch(path,{...opts,cache:'no-store'});
  const data=await r.json();
  if(!r.ok)throw Error(data.message||'请求未完成。');
  return data;
}
if(document.body.dataset.page==='login'){
  const form=el('entry'), fields=form.elements, submit=form.querySelector('[type=submit]');
  let mode='login';
  function choose(next){
    mode=next;
    el('login-tab').setAttribute('aria-pressed',String(mode==='login'));el('apply-tab').setAttribute('aria-pressed',String(mode==='apply'));
    el('application').hidden=mode!=='apply';
    fields.display.required=fields.team.required=mode==='apply';
    fields.password.autocomplete=mode==='login'?'current-password':'new-password';
    fields.password.minLength=mode==='login'?1:12;
    fields.password.value='';
    fields.username.readOnly=mode==='activate';
    if(mode==='activate')fields.username.value='senfan.liu';
    el('hint').textContent=mode==='apply'?'设置 12–128 位独立密码。申请需由管理员审批。':mode==='activate'?'已验证站点所有者身份。请为管理员账号设置独立密码。':'使用已获批准的工作台账号登录。';
    submit.textContent=mode==='apply'?'提交申请':mode==='activate'?'启用管理员账号':'登录';
    el('message').textContent='';
  }
  el('login-tab').onclick=()=>choose('login');el('apply-tab').onclick=()=>choose('apply');
  if(document.body.dataset.activate==='yes'){choose('activate');el('activate-link').hidden=true}
  else if(location.pathname==='/activate')el('message').textContent='只有尚未启用的站点所有者可以在这里设置首个管理员密码。已启用的账号请直接登录。';
  form.onsubmit=async e=>{
    e.preventDefault();submit.disabled=true;
    try{
      const data=await call('/auth/'+mode,Object.fromEntries(new FormData(form)));
      if(mode==='login'){if(location.pathname==='/activate')location.replace('/');else location.reload();return}
      choose('login');el('message').textContent=data.message;fields.password.focus();
    }catch(err){el('message').textContent=err.message}finally{submit.disabled=false}
  };
}
if(document.body.dataset.page==='admin'){
  let current,accounts=[];
  const states={pending:'待审批',active:'已批准',disabled:'已停用',rejected:'已拒绝'};
  async function reload(){
    [current,accounts]=await Promise.all([call('/auth/me'),call('/auth/members')]);
    paint();
  }
  function paint(){
    const body=el('rows');body.replaceChildren();
    const rows=accounts.filter(x=>el('scope').value==='all'||x.status==='pending');
    if(!rows.length){const cell=body.insertRow().insertCell();cell.colSpan=6;cell.textContent='没有符合条件的账号。';return}
    for(const a of rows){
      const row=body.insertRow();
      const cell=text=>{const c=row.insertCell();c.textContent=text;return c};
      const name=cell(a.username),full=document.createElement('small');full.textContent=a.display;name.append(full);
      cell(a.team||'—');cell(new Date(a.created*1000).toLocaleString('zh-CN'));cell(states[a.status]);
      const role=cell(''),actions=cell('');
      if(a.owner||a.username===current.username){role.textContent=a.role==='admin'?'管理员':'普通用户';actions.textContent=a.owner?'站点所有者':'当前账号';continue}
      const s=document.createElement('select');s.setAttribute('aria-label',a.username+' 的角色');
      for(const [v,label] of [['member','普通用户'],['admin','管理员']])s.add(new Option(label,v));
      s.value=a.role;role.append(s);
      const button=(label,status)=>{
        const b=document.createElement('button');b.textContent=label;actions.append(b);
        b.onclick=async()=>{
          if(!confirm('确认对 '+a.username+' 执行「'+label+'」？'))return;
          b.disabled=true;
          try{await call('/auth/review',{username:a.username,status,role:s.value,revision:a.revision});await reload();el('message').textContent='已更新 '+a.username+'。'}
          catch(err){el('message').textContent=err.message;b.disabled=false}
        };
      };
      if(a.status==='pending'){button('批准','active');button('拒绝','rejected')}
      else if(a.status==='active'){button('保存角色','active');button('停用','disabled')}
      else button('启用','active');
    }
  }
  el('scope').onchange=paint;
  el('refresh').onclick=()=>reload().catch(e=>{el('message').textContent=e.message});
  el('refresh').click();
}
