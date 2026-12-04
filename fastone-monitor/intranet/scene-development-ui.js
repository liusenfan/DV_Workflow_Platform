async function w5Request(action,body){
  const response=await fetch('/api/w5'+(body?'':'?'+new URLSearchParams({action})),body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...body})}:{cache:'no-store'});
  const data=await response.json();if(!response.ok)throw Error(data.message||'W5 请求失败');return data;
}
async function mountSceneDevelopment(){
  const root=$('scene-development'),esc=escapeHtml;
  let live=true,timer,options,savedId=null,submitting=false;
  stopFrame=()=>{live=false;clearInterval(timer)};
  root.innerHTML='<div class="w5"><div class="w5-toolbar"><span>选择配置 → 校验并创建 → 启动仿真 → 查看结果</span><a class="btn" href="#/cgen-manual">CGen 使用手册</a><a class="btn" href="#/config">环境配置</a></div><p class="w5-status" role="status">正在读取当前工作区的 CGen 配置…</p><div class="w5-builder"></div><section class="w5-panel"><div class="w5-heading"><h2>我的场景</h2><button class="btn" type="button" data-refresh>刷新</button></div><div class="w5-library"></div></section></div>';
  const status=root.querySelector('.w5-status'),builder=root.querySelector('.w5-builder'),library=root.querySelector('.w5-library');
  const input=(name,value='',extra='')=>'<input name="'+name+'" value="'+esc(value)+'" '+extra+'>';
  const select=(name,values,value)=>'<select name="'+name+'">'+values.map(v=>'<option '+(String(v)===String(value)?'selected':'')+' value="'+esc(v)+'">'+esc(v===''?'默认':v)+'</option>').join('')+'</select>';
  const field=(title,html)=>'<label>'+title+html+'</label>';
  let catalog={scenes:[],runs:[]},states=new Map();
  function paintLibrary(){
    library.innerHTML=catalog.scenes.length?'<div class="w5-table"><table><thead><tr><th>场景 / 创建时间</th><th>Task</th><th>最新作业 / 结果</th><th>操作</th></tr></thead><tbody>'+catalog.scenes.map(row=>{
      const runs=catalog.runs.filter(r=>r.scene_id===row.id),last=runs[0],task=last&&states.get(last.request),result=task?.result||task?.state||(last?.job?'状态待刷新':'尚未运行');
      return '<tr><td><strong>'+esc(row.name)+'</strong><small>'+esc(new Date(row.created).toLocaleString('zh-CN',{hour12:false}))+'</small></td><td>'+row.metadata.tasks+'</td><td class="w5-result" data-result="'+esc(task?.result||'')+'">'+(last?'<a href="#/run/'+last.request+'">'+(last.job?'#'+esc(last.job):'提交待确认')+'</a> · ':'')+esc(result)+(task?.progress?.stage?' · '+esc(myTaskStage(task.progress,task.state)):'')+'</td><td><div class="w5-actions"><button class="btn" data-show="'+row.id+'">源码与记录</button><button class="btn" data-copy="'+row.id+'">载入配置</button><button class="btn" data-run="'+row.id+'" '+(submitting?'disabled':'')+'>运行</button></div></td></tr>';
    }).join('')+'</tbody></table></div>':'<p class="w5-empty">还没有创建场景。配置保存后会出现在这里。</p>';
  }
  async function refresh(){
    try{const [list,current]=await Promise.all([w5Request('list'),w5Request('status').catch(()=>({rows:[]}))]);if(!live)return;catalog=list;states=new Map(current.rows.map(r=>[r.request,r]));paintLibrary()}
    catch(e){if(live)status.textContent=e.message}
  }
  async function run(id){
    if(submitting)return;submitting=true;paintLibrary();status.textContent='正在重新校验场景并向 Slurm 提交…';
    const key='w5-submit-'+id;let request=sessionStorage.getItem(key);
    if(!request){request=hex(crypto.getRandomValues(new Uint8Array(16)));sessionStorage.setItem(key,request)}
    try{const result=await w5Request('run',{id,request});sessionStorage.removeItem(key);if(live){status.innerHTML='已提交作业 <a href="#/run/'+result.request+'">#'+esc(result.job)+' · 查看状态与结果</a>';await refresh()}}
    catch(e){if(live)status.textContent=e.message+' 再次点击会重试同一笔提交。'}
    finally{submitting=false;if(live)paintLibrary()}
  }
  root.onclick=async event=>{
    const target=event.target.closest('button');if(!target)return;
    if(target.hasAttribute('data-refresh'))return refresh();
    if(target.dataset.run)return run(target.dataset.run);
    if(target.dataset.show||target.dataset.copy){
      try{const r=await fetch('/api/w5?'+new URLSearchParams({action:'scene',id:target.dataset.show||target.dataset.copy}));const row=await r.json();if(!r.ok)throw Error(row.message);if(!live)return;
        if(target.dataset.copy){if(!options)throw Error('个人执行端尚未就绪。');draw(JSON.parse(row.config));status.textContent='已载入配置。修改后另存为新场景版本。';builder.scrollIntoView({behavior:'smooth',block:'start'});return}
        const runs=catalog.runs.filter(r=>r.scene_id===row.id);
        dialog(row.name,'<div class="w5"><p>已保存的 scene.lst · '+esc(JSON.parse(row.metadata).file)+'</p><pre class="w5-source">'+esc(row.source)+'</pre><h3>运行记录</h3>'+(runs.length?runs.map(r=>'<p><a href="#/run/'+r.request+'">'+(r.job?'#'+esc(r.job):'待确认')+'</a> · '+esc(new Date(r.created).toLocaleString('zh-CN'))+' · '+esc(states.get(r.request)?.result||states.get(r.request)?.state||'状态待刷新')+'</p>').join(''):'<p>尚未运行</p>')+'</div>');
      }catch(e){if(live)status.textContent=e.message}
    }
  };
  function draw(initial){
    const data=initial||{name:'w5_scene_'+new Date().toISOString().replace(/[-:TZ.]/g,'').slice(0,14),description:'单用户 DataIn → DataOut，西向 credit',scene:{execution_mode:'full',scene_mode:'normal',credit_en:'1',max_usr_num:'16'},tasks:[{unit:'dte',task_type:'dte_datain',pid:'1',vcid:'0',start_pc:'auto',program:'ts/base/ts_min_datain.S'},{unit:'dte',task_type:'dte_dataout',pid:'10',vcid:'0',start_pc:'auto',directions:'W',program:'ts/base/ts_min_dataout.S'}],usr_msg_cfg:{usr_num:'1',msg_num:'1',err_msg_num:'0',usr_interleave_en:'0',single_usr_datain_out_of_order_en:'0'},usr_base_msg:{pid:'1',reissue:'0',payload_size:'256B',header:'auto',payload:'auto'},extra:[]};
    savedId=null;
    builder.innerHTML='<form class="w5-form"><section class="w5-panel"><div class="w5-heading"><h2>场景配置</h2><small>DV '+esc(options.dv.slice(0,12))+' · '+esc(options.programs.length)+' 个 Program</small></div><div class="w5-grid">'+
      field('场景名称',input('name',data.name,'required pattern="[A-Za-z][A-Za-z0-9_]{0,95}" maxlength="96"'))+field('场景描述',input('description',data.description,'required maxlength="1000"'))+
      field('执行模式',select('execution_mode',options.execution_modes,data.scene.execution_mode))+field('TS 场景模式',select('scene_mode',options.modes,data.scene.scene_mode))+
      field('方向 Credit',select('credit_en',['auto','0','1'],data.scene.credit_en))+field('最大 Stream 数',select('max_usr_num',['auto',...Array.from({length:16},(_,i)=>String(i+1))],data.scene.max_usr_num))+
      field('共享初始化（可选）',input('scene_init',data.scene.scene_init||'','list="w5-programs"'))+field('Core Mem 大小（可选）',input('cmem_size',data.scene.cmem_size||''))+
      field('Core Mem 分区（可选）',input('cmem_split',data.scene.cmem_split||''))+'</div></section>'+
      '<section class="w5-panel"><div class="w5-heading"><h2>Task 编排</h2><button type="button" class="btn" data-add-task>添加 Task</button></div><p class="w5-hint">Task 按序编号；Program 候选来自当前工作区。跨任务 PID、VCID 和方向关系由 CGen 校验。</p><div class="w5-tasks"></div></section>'+
      '<section class="w5-panel"><div class="w5-heading"><h2>Router 输入消息</h2><label class="w5-inline"><input type="checkbox" name="messages" '+(data.usr_msg_cfg?'checked':'')+'> 生成用户消息</label></div><div class="w5-grid w5-messages">'+
      field('用户数',input('usr_num',data.usr_msg_cfg?.usr_num||'1','list="w5-user-count"'))+field('每用户消息数',input('msg_num',data.usr_msg_cfg?.msg_num||'1','type="number" min="1" max="256"'))+
      field('错误包数量',input('err_msg_num',data.usr_msg_cfg?.err_msg_num??'0'))+field('输入 PID',input('message_pid',data.usr_base_msg?.pid||'1'))+
      field('Payload 大小',input('payload_size',data.usr_base_msg?.payload_size||'256B'))+field('Reissue',select('reissue',['0','1'],data.usr_base_msg?.reissue||'0'))+
      field('用户交织',select('usr_interleave_en',['auto','0','1'],data.usr_msg_cfg?.usr_interleave_en||'0'))+field('同用户乱序',select('single_usr_datain_out_of_order_en',['auto','0','1'],data.usr_msg_cfg?.single_usr_datain_out_of_order_en||'0'))+
      field('Flit 仲裁',select('msg_flit_arb',['','auto','packet_atomic','round_robin','vc_greedy','random'],data.usr_msg_cfg?.msg_flit_arb||''))+field('Flit 延迟模式',select('flit_delay_mode',['','range','zero','short','long','mixed'],data.usr_msg_cfg?.flit_delay_mode||''))+
      field('Header',input('header',data.usr_base_msg?.header||'auto'))+field('Payload',input('payload',data.usr_base_msg?.payload||'auto'))+
      '</div><details><summary>消息触发与延迟（可选）</summary><div class="w5-grid">'+['uid','trigger_ch','trigger_gid','p2p_skip','launch_delay_cycles','trigger_delay_cycles','packet_delay_cycles'].map(k=>field(k,input('message_'+k,data.usr_base_msg?.[k]??''))).join('')+'</div></details></section>'+
      '<section class="w5-panel"><details '+(data.extra?.length?'open':'')+'><summary>高级配置 · 参数、独立 DataIn、消息覆盖与 TB 事件</summary><p class="w5-hint">按 CGen 字段名添加配置，值使用 CGen 原生语法。当前编辑器以 Task / Program 编排为主，创建时会显示解析器的具体错误。</p><div class="w5-extra"></div><button type="button" class="btn" data-add-extra>添加字段</button></details></section>'+
      '<section class="w5-panel"><div class="w5-heading"><h2>scene.lst 预览</h2><span>保存后固定为一个版本</span></div><pre class="w5-source w5-preview"></pre><div class="w5-actions"><button class="btn" type="submit">校验并创建场景</button><button class="btn" type="button" data-run-created disabled>启动此场景仿真</button></div><p class="w5-save-status" role="status"></p></section></form>'+
      '<datalist id="w5-programs">'+options.programs.map(p=>'<option value="'+esc(p)+'">').join('')+'</datalist><datalist id="w5-user-count"><option value="LOW"><option value="MIDDLE"><option value="HIGH"></datalist><datalist id="w5-field-keys">'+options.advanced_fields.map(k=>'<option value="'+esc(k)+'">').join('')+'</datalist>';
    const form=builder.querySelector('form'),v=form.elements,taskRoot=form.querySelector('.w5-tasks'),extraRoot=form.querySelector('.w5-extra');
    function addTask(t={unit:'dte',pid:'auto',vcid:'auto',start_pc:'auto'}){
      const box=document.createElement('article');box.className='w5-task';box.innerHTML='<div class="w5-heading"><h3></h3><button type="button" class="btn" data-remove-task>移除</button></div><div class="w5-grid">'+
        field('执行单元',select('unit',options.units,t.unit))+field('DTE 任务类型',select('task_type',['',...options.task_types],t.task_type||''))+
        field('Program',input('program',t.program||'','list="w5-programs" required'))+field('PID',input('pid',t.pid||'auto'))+
        field('VCID',input('vcid',t.vcid||'auto'))+field('方向',select('directions',['','auto','NONE','NS',...Array.from({length:15},(_,i)=>['N','S','W','E'].filter((_,j)=>(i+1)&(1<<j)).join('|'))],t.directions||''))+'</div>'+
        '<details><summary>更多 Task 配置</summary><div class="w5-grid">'+field('启动 PC',input('start_pc',t.start_pc||'auto'))+field('接收单元',select('recv_unit',['','core','dsa','core_and_dsa'],t.recv_unit||''))+
        field('配对 DataOut TID',input('paired_dataout_tid',t.paired_dataout_tid??''))+field('允许更新 PID',select('path_id_mutable',['0','1'],t.path_id_mutable||'0'))+
        field('DSA dist 策略',input('safe_custom_dsa_dist',t.safe_custom_dsa_dist||''))+'</div></details>';taskRoot.append(box);
    }
    function addExtra(row={key:'scene.params',value:''}){const box=document.createElement('div');box.className='w5-extra-row';box.innerHTML=input('extra_key',row.key,'list="w5-field-keys" aria-label="CGen 字段名称" required')+input('extra_value',row.value,'aria-label="CGen 字段值" required')+'<button class="btn" type="button" data-remove-extra>移除</button>';extraRoot.append(box)}
    data.tasks.forEach(addTask);(data.extra||[]).forEach(addExtra);
    function collect(){
      const value=n=>v.namedItem(n)?.value||'';
      const scene=Object.fromEntries(['execution_mode','scene_mode','credit_en','max_usr_num','scene_init','cmem_split','cmem_size'].map(k=>[k,value(k)]).filter(([,val])=>val!==''));
      const tasks=[...taskRoot.children].map(box=>Object.fromEntries([...box.querySelectorAll('input,select')].filter(e=>e.value!=='').map(e=>[e.name,e.value])));
      const cfg={name:value('name'),description:value('description'),scene,tasks,extra:[...extraRoot.children].map(box=>({key:box.querySelector('[name=extra_key]').value,value:box.querySelector('[name=extra_value]').value}))};
      if(v.messages.checked){cfg.usr_msg_cfg=Object.fromEntries(['usr_num','msg_num','err_msg_num','usr_interleave_en','single_usr_datain_out_of_order_en','msg_flit_arb','flit_delay_mode'].map(k=>[k,value(k)]).filter(([,x])=>x!==''));cfg.usr_base_msg={pid:value('message_pid'),...Object.fromEntries(['reissue','payload_size','header','payload'].map(k=>[k,value(k)])),...Object.fromEntries(['uid','trigger_ch','trigger_gid','p2p_skip','launch_delay_cycles','trigger_delay_cycles','packet_delay_cycles'].map(k=>[k,value('message_'+k)]).filter(([,x])=>x!==''))}}
      return cfg;
    }
    function changed(){
      savedId=null;form.querySelector('[data-run-created]').disabled=true;form.querySelector('.w5-save-status').textContent='';
      [...taskRoot.children].forEach((box,i)=>box.querySelector('h3').textContent='Task '+i);
      form.querySelector('.w5-messages').hidden=!v.messages.checked;
      const c=collect(),named=o=>Object.entries(o).map(([k,val])=>k+'='+val).join(', '),rows=[['scene',c.name],['description',c.description],['scene_cfg',named({...c.scene,task_num:c.tasks.length})],...c.tasks.map((t,i)=>['task.'+i,named(t)])];
      if(c.usr_msg_cfg)rows.push(['usr_msg_cfg',named(c.usr_msg_cfg)],['usr_base_msg',named(c.usr_base_msg)]);rows.push(...c.extra.map(r=>[r.key,r.value]));
      const width=Math.max(...rows.map(r=>r[0].length));form.querySelector('.w5-preview').textContent=rows.map(([k,val],i)=>(i?'  ':'- ')+k.padEnd(width)+' = '+val).join('\n');
    }
    form.oninput=changed;form.onchange=changed;
    form.onclick=e=>{const b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-add-task')){addTask();changed()}if(b.hasAttribute('data-remove-task')){b.closest('.w5-task').remove();changed()}if(b.hasAttribute('data-add-extra')){addExtra();changed()}if(b.hasAttribute('data-remove-extra')){b.closest('.w5-extra-row').remove();changed()}if(b.hasAttribute('data-run-created')&&savedId)run(savedId)};
    form.onsubmit=async e=>{e.preventDefault();const b=form.querySelector('[type=submit]'),msg=form.querySelector('.w5-save-status');b.disabled=true;msg.textContent='正在使用当前 CGen 校验配置…';
      const cfg=collect(),snapshot=JSON.stringify(cfg);
      try{const row=await w5Request('create',{config:cfg});if(!live)return;
        if(JSON.stringify(collect())===snapshot){savedId=row.id;form.querySelector('[data-run-created]').disabled=false;form.querySelector('.w5-preview').textContent=row.source}
        msg.textContent='已创建 '+row.name+' · CGen 解析通过，尚未运行仿真。';await refresh();
      }catch(err){if(live)msg.textContent=err.message}finally{b.disabled=false}};
    changed();
  }
  await refresh();if(!live)return;
  try{options=await w5Request('options');if(!live)return;draw();status.textContent='个人工作区 '+options.repo+' · 提交使用环境配置中的分区和核数。'}
  catch(e){if(live){status.textContent=e.message;builder.innerHTML='<p class="w5-empty">手册和已保存场景仍可查看。绑定执行端后刷新此页，即可创建和运行。</p>'}}
  if(live)timer=setInterval(refresh,10000);
}

async function mountCgenManual(){
  const root=$('cgen-manual');let live=true;stopFrame=()=>{live=false};root.innerHTML='<p role="status">正在读取数据库中的手册…</p>';
  try{const doc=await w5Request('manual');if(!live)return;
    // Escape every source line. No HTML, scripts or external links execute from a document.
    let code=false;const out=[];
    for(const line of doc.body.split('\n')){
      if(line.startsWith('```')){out.push(code?'</code></pre>':'<pre><code>');code=!code;continue}
      if(code){out.push(escapeHtml(line)+'\n');continue}
      const heading=/^(#{1,4}) (.*)/.exec(line);
      if(heading){out.push('<h'+heading[1].length+'>'+escapeHtml(heading[2])+'</h'+heading[1].length+'>');continue}
      if(line.trim())out.push('<p>'+escapeHtml(line).replace(/`([^`]+)`/g,'<code>$1</code>')+'</p>');
    }
    if(code)out.push('</code></pre>');
    root.innerHTML='<div class="w5"><div class="w5-toolbar"><a class="btn" href="#/w5">返回测试场景开发</a><span>数据库归档版本 '+doc.version.slice(0,12)+'</span></div><article class="w5-manual">'+out.join('')+'</article></div>';
  }catch(e){if(live)root.textContent=e.message}
}
