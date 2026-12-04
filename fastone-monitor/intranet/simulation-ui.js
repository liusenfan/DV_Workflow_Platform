function simulationMarkup(){
  const toggle=(key,label)=>'<label>'+label+'<select data-sim="'+key+'"><option value="">继承项目</option><option value="1">开启</option><option value="0">关闭</option></select><small data-base="'+key+'"></small></label>';
  return '<details class="sim-more"><summary><strong>更多配置</strong><span class="sim-summary" data-sim-summary>正在读取…</span></summary>'+
    '<fieldset class="sim-settings" disabled><legend>仿真配置 · 本轮私有环境</legend><div class="sim-primary">'+
    '<label>PROC · 并发数<input type="number" data-sim="proc" min="1" max="64" step="1" placeholder="留空跟随申请核数"><small data-proc-note></small></label>'+
    '<label>最大错误退出计数<input type="number" data-sim="maxQuit" min="0" max="1000000" step="1" placeholder="继承项目"><small data-base="maxQuit"></small></label>'+
    toggle('wave','WAVE · 波形')+toggle('cov','COV · 覆盖率')+'</div>'+
    '<details class="sim-other"><summary>其他设置</summary><div class="sim-secondary"><label>UVM 日志级别<select data-sim="verbosity"><option value="">继承项目</option>'+['NONE','LOW','MEDIUM','HIGH','FULL','DEBUG'].map(v=>'<option>UVM_'+v+'</option>').join('')+'</select></label>'+toggle('vcsLog','VCS 日志')+
    '<label>DUT 覆盖率层次<input data-sim="covDutPath" placeholder="继承项目" maxlength="240" pattern="[A-Za-z_][A-Za-z0-9_]*(\u005c.[A-Za-z_][A-Za-z0-9_]*)*"></label></div><p class="sim-note">编译配置沿用所选项目版本，只读展示。</p><pre data-baseline></pre></details>'+
    '<p class="sim-priority">优先级：本次显式设置 ＞ 个人默认／计划快照 ＞ 项目配置与 Case 参数。继承项不覆盖。批量 PROC 不超过申请核数，Case 不足时减少实际并发。</p><p data-sim-note class="sim-note" role="status">正在读取个人配置…</p></fieldset></details>';
}
function simulationEditor(host,mode,cores,options={}){
  host.innerHTML=simulationMarkup();const more=host.querySelector('.sim-more'),fieldset=host.querySelector('fieldset'),note=host.querySelector('[data-sim-note]'),proc=host.querySelector('[data-sim=proc]');
  const summary=host.querySelector('[data-sim-summary]');
  const controls=[...host.querySelectorAll('[data-sim]')];let data=null,lastMode;
  const signal=options.signal;let pending=options.initial;
  function readValues(){
    return Object.fromEntries(controls.map(el=>[el.dataset.sim,el.value===''?(el===proc?'allocation':null):['proc','maxQuit','wave','cov','vcsLog'].includes(el.dataset.sim)?Number(el.value):el.value.trim()]));
  }
  function value(){
    if(!data)throw Error('仿真配置尚未读完，请稍后提交。');
    update();const invalid=controls.find(el=>!el.checkValidity());
    if(invalid){more.open=true;invalid.reportValidity();throw Error('请核对更多配置中的输入。')}
    return readValues();
  }
  function fill(p){for(const el of controls){const v=p?.[el.dataset.sim];el.value=v==='allocation'?'':v??''}}
  function update(){
    const kind=mode(),allocated=Number(cores()),known=Number.isInteger(allocated)&&allocated>0;
    if(!data)return;
    if(lastMode!==kind){lastMode=kind;fill(pending||data.policies[kind]);pending=null}
    proc.max=String(kind==='sim_batch'&&known?Math.min(allocated,64):64);
    proc.setCustomValidity(kind==='sim_batch'&&known&&proc.value!==''&&proc.valueAsNumber>allocated?'PROC 不能超过申请 CPU 核数，请减少并发数或增加核数。':'');
    host.querySelector('[data-proc-note]').textContent=kind==='sim_batch'?
      '留空'+(known?'为 '+allocated:'时跟随申请核数')+'；可手填 1～'+(known?Math.min(allocated,64):64)+'。GEN/REF 与 RTL 均按此并发。':
      '单跑仅执行 1 个 Case，实际 PROC 为 1；调大此值不会增加单 Case 线程数。';
    const base=data.project?.[kind]||{};
    const defaults={wave:base.WAVE,cov:base.COV,vcsLog:base.VCS_LOG,maxQuit:base.VCS_TB_ARGS?.match(/\+UVM_MAX_QUIT_COUNT=(\d+)/)?.[1]};
    for(const el of host.querySelectorAll('[data-base]'))el.textContent='项目参考：'+(defaults[el.dataset.base]??'待执行时确认')+(el.dataset.base==='maxQuit'?'（0 表示不限制退出计数）':'');
    host.querySelector('[data-baseline]').textContent=Object.entries(base).filter(([k])=>!['WAVE','COV','PROC','VCS_LOG','UVM_VERBOSITY','COV_DUT_PATH'].includes(k)).map(([k,v])=>k+' = '+v).join('\n')||'项目配置暂不可读；本轮实际值以作业详情为准。';
    const p=readValues(),invalid=!proc.validity.valid;
    const procText=kind==='sim_batch'?(invalid?'请核对':p.proc==='allocation'?(known?allocated+' · 随核数':'随申请核数'):String(p.proc)):
      '1 · 单跑'+(Number.isInteger(p.proc)&&p.proc!==1?'（设置 '+p.proc+'）':'');
    const describe=(key,flag=false)=>{
      const v=p[key]??defaults[key],label=v==null?'待确认':flag?(String(v)==='1'?'开启':'关闭'):String(v);
      return p[key]==null?'继承'+(v==null?'':' · '+label):label;
    };
    summary.replaceChildren(...[['PROC',procText],['最大退出数',describe('maxQuit')],['WAVE',describe('wave',true)],['COV',describe('cov',true)]].map(([k,v])=>{
      const span=document.createElement('span'),key=document.createElement('span'),val=document.createElement('b');
      key.textContent=k;val.textContent=v;span.append(key,val);return span;
    }));
    more.classList.toggle('sim-invalid',invalid);
  }
  host.addEventListener('input',update);host.addEventListener('change',update);
  fieldset.addEventListener('invalid',e=>{more.open=true;const other=e.target.closest('.sim-other');if(other)other.open=true},true);
  const ready=fetch('/api/simulation-config',{cache:'no-store',signal}).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.message||'读取仿真配置失败');data=d;fieldset.disabled=false;note.textContent='配置仅用于本轮私有环境，不改项目工作区、不提交 Git。继承项显示项目参考值，以本轮执行参数为准。';update();return d}).catch(e=>{summary.textContent='配置读取失败，展开查看';note.textContent=e.message;throw e});
  ready.catch(()=>{});update();
  return {ready,value,update,set:p=>{pending=p;lastMode=null;update()},get data(){return data}};
}
function mountSimulationDefaults(parent,signal){
  const section=document.createElement('section');section.className='env-card sim-defaults';
  section.innerHTML='<header><h2>个人仿真默认配置</h2></header><div class="sim-tabs"><button type="button" class="btn" data-mode="sim" aria-pressed="true">单跑</button><button type="button" class="btn" data-mode="sim_batch" aria-pressed="false">批量回归</button></div><div data-editor></div><button type="button" class="btn" data-save>保存本类默认配置</button><span class="sim-save-note" role="status"></span>';
  parent.append(section);let mode='sim';const editor=simulationEditor(section.querySelector('[data-editor]'),()=>mode,()=> '实际核数',{signal});
  section.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{mode=b.dataset.mode;section.querySelectorAll('[data-mode]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));editor.update()});
  section.querySelector('[data-save]').onclick=async e=>{
    const n=section.querySelector('.sim-save-note');e.target.disabled=true;
    try{await editor.ready;const policy=editor.value();
      const r=await fetch('/api/simulation-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid:editor.data.uid,mode,policy}),signal});
      const d=await r.json();if(!r.ok)throw Error(d.message);editor.data.policies[mode]=d.policies[mode];n.textContent='已保存，仅用于后续提交。';
    }catch(err){n.textContent=err.message}finally{e.target.disabled=false}
  };
}
function simulationEvidence(data){
  const d=document.createElement('details');d.className='nr-panel';const s=document.createElement('summary');s.textContent='本轮仿真配置 · 请求值 / 最终执行参数';d.append(s);
  const text=document.createElement('pre');const r=data?.requested;
  text.textContent=(r?'来源：'+r.source+'\n请求：PROC '+(Number.isInteger(r.proc)?r.proc:'跟随分配')+'；最大退出数 '+(r.maxQuit??'继承')+'；波形 '+(r.wave??'继承')+'；覆盖率 '+(r.cov??'继承'):'历史作业未保存工作台仿真配置。')+'\n'+(data?.note||'')+'\n'+(data?.groups||[]).map(g=>'覆盖 '+g.count+' 个执行实例：\n'+Object.entries(g.effective).map(([k,v])=>k+' = '+(v??'未记录')).join('\n')).join('\n\n');d.append(text);return d;
}
