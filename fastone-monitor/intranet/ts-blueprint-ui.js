function mountCreditPath(panel){
  const blocks=[
    ['配置表 → 方向缓存','Router Table / Task LUT','task_lut.v · 575–586、675–703','PID 选 Router 表项。配置写入后，Task LUT 为每个 TID 缓存启用的方向。运行时 TG 读取该任务行。','attrPid flow enable routeVc cached'],
    ['组合判断','TG 选后继任务','task_generator.v · 141–161、214–229','读请求有效时，选静态或继承 PID，再计算这笔任务还需哪些方向。','lookup target inherited finalPid route used needs'],
    ['槽位寄存器 / FSM','Stream Map','stream_map.v · 850–890、955–975、997–1018、1137–1142','SID 索引槽位。TG 安装 TID 和方向；授权沿更新已占方向并进入 READY，DTE 接收后进入 INFLY。','sid live uid tid pid state vc wanted used need order request'],
    ['组合仲裁 + 计数器','Credit Ctrl','credit_ctrl.v · 74–108、123–180','各所需方向均有余额才可参与仲裁。匹配旧 UID 的归还先写计数器，后续授权沿扣额度并登记新 UID。','active request need available eligible grant balance debtValid debtUid returned debited'],
    ['候选判断 / FSM','DTE Arbiter','dte_arbiter.v · 131–138、237–267、275–297','槽位有效、顺序允许、状态 READY 且执行单元为 DTE，形成候选。仲裁选中后在时钟沿装入 Hold。','live order state unit candidate load hold'],
    ['命令寄存器 → 接口','DTE 命令 Hold','dte_arbiter.v · 314–325、352–379','Hold 保存 UID、SID、TID、PID、PC 和 VCID。valid 与 ready 同时为 1 的上升沿，DTE 接收这笔任务。','hold cmdUid cmdSid cmdTid cmdPid cmdVc pc valid ready fire']
  ];
  const names={attrPid:'任务行 PID',flow:'原始方向',enable:'启用方向 credit',routeVc:'表项 VCID',cached:'TID 方向缓存',lookup:'TG 读请求有效',target:'目标 TID',inherited:'继承 PID',finalPid:'选出的 PID',route:'选出的方向',used:'已占方向',needs:'需要新额度',sid:'槽位 SID',live:'槽位有效',uid:'槽位 UID',tid:'当前 TID',pid:'当前 PID',state:'任务状态',vc:'槽位 VCID',wanted:'任务所需方向',need:'尚缺方向',order:'顺序允许',request:'可仲裁的请求',active:'额度分配已启用',available:'有余额的方向',eligible:'本槽有资格',grant:'本槽获得授权',balance:'右向余额',debtValid:'右向占用记录有效',debtUid:'占用记录 UID',returned:'匹配归还',debited:'右向扣减',unit:'执行单元',candidate:'本槽候选',load:'装载 Hold',hold:'仲裁器状态',cmdUid:'命令 UID',cmdSid:'命令 SID',cmdTid:'命令 TID',cmdPid:'命令 PID',cmdVc:'命令 VCID',pc:'命令 PC',valid:'输出 valid',ready:'DTE ready',fire:'握手条件'};
  const states=['WAIT','READY','INFLY','WAIT_CREDIT','FINISH','REDUCE_WAIT'];
  const direction=n=>n===0?'无':[n&4?'右':'',n&2?'左':'',n&1?'南北':''].filter(Boolean).join('+');
  function fmt(k,s){
    const n=s[k];if(n==null)return '未知';
    if(k==='state')return states[n]||String(n);
    if(k==='hold')return n?'HOLD':'IDLE';
    if(k==='unit'&&n===0)return 'DTE (0)';
    if(k==='flow')return '0b'+n.toString(2).padStart(5,'0')+(n===8?' · 右':'');
    if(['route','used','cached','available','wanted','need'].includes(k))return n.toString(2).padStart(3,'0')+' · '+direction(n);
    if(k==='pc')return '0x'+n.toString(16);
    if(k==='debtUid'&&!s.debtValid)return n+'（无效）';
    return String(n);
  }
  const steps=[
    ['选出方向',s=>s.lookup&&s.target===2,1],['等右向额度',s=>s.request&&!s.eligible,3],
    ['旧 UID 归还',s=>s.returned,3],['授权提交',(s,p)=>s.phase&&p?.grant,2],
    ['等 DTE ready',s=>s.valid&&s.cmdUid===43&&s.cmdTid===2&&!s.ready,5],
    ['DTE 接收',(s,p)=>s.phase&&p?.fire&&p.cmdUid===43&&p.cmdTid===2,5]
  ];
  const node=(i)=>'<button type="button" data-path-node="'+i+'"><small>'+blocks[i][0]+'</small><strong>'+blocks[i][1]+'</strong><span></span></button>';
  panel.innerHTML='<header><div><small>实测样板 · DataOut</small><h3>一笔任务为什么还没发给 DTE？</h3></div><span data-path-clock></span></header>'+
    '<p>UID 43 的末任务使用 PID 15、右向、VC2。前一笔 UID 42 已退休，右向额度仍待归还。</p>'+
    '<div class="ts-path-board">'+node(0)+'<i>方向缓存 →</i>'+node(1)+'<i>安装后继 →</i>'+node(2)+
    '<b class="ts-path-turn">缺少方向 ↓</b>'+node(5)+'<i>← 锁存命令</i>'+node(4)+'<i>← 授权后 READY</i>'+node(3)+'</div>'+
    '<div class="ts-path-summary" data-path-why></div><div class="ts-path-nav"></div>'+
    '<div class="ts-transport"><button type="button" class="btn" data-path-play disabled>播放样板</button><button type="button" class="btn" data-path-prev>‹ 半拍</button><input type="range" aria-label="样板的半拍游标" data-path-slider min="0" value="0"><button type="button" class="btn" data-path-next>半拍 ›</button></div>'+
    '<section class="ts-path-detail"></section>';
  const find=q=>panel.querySelector(q),nodes=[...panel.querySelectorAll('[data-path-node]')].sort((a,b)=>+a.dataset.pathNode-+b.dataset.pathNode);
  const slider=find('[data-path-slider]'),play=find('[data-path-play]'),nav=find('.ts-path-nav'),detail=find('.ts-path-detail');
  let trace,index=0,chosen=3,playing=false,timer=null,marks=[];
  function pause(){playing=false;clearTimeout(timer)}
  function go(n){pause();index=Math.max(0,Math.min(n,trace.samples.length-1));draw()}
  function draw(){
    const s=trace.samples[index],prev=trace.samples[index-1],accepted=s.phase&&prev?.fire&&prev.cmdUid===43&&prev.cmdTid===2;
    const stalled=s.valid&&s.cmdUid===43&&s.cmdTid===2&&!s.ready,empty=s.request&&!s.eligible&&s.balance===0;
    let active=1,why='TG 读到 TID 2 的静态方向缓存。右向尚未占用，Stream Map 将为它等待额度。';
    if(accepted){active=5;why='该上升沿 DTE 接收 UID 43 / TID 2，Stream Map 已进入 INFLY。'}
    else if(s.fire&&s.cmdUid===43&&s.cmdTid===2){active=5;why='valid 和 ready 均为 1。命令稳定，等待这个上升沿采样。'}
    else if(stalled){active=5;why='右向额度已经拿到。命令在 Hold 中保持，当前挡住下发的是 DTE ready = 0。'}
    else if(s.phase&&prev?.grant){active=2;why='授权已在本沿提交。右向余额从 1 变为 0，已占方向写入右，任务从 WAIT_CREDIT 进入 READY。'}
    else if(s.candidate||s.load){active=4;why='槽位已经 READY。DTE 仲裁器选择候选，准备把命令锁存到 Hold。'}
    else if(s.grant){active=3;why='右向余额已变为 1，本槽获得组合授权；到授权沿才扣额度并更新 Stream Map。'}
    else if(s.returned){active=3;why='Router 归还 UID 42 的右向额度，与占用记录匹配。余额将在本沿更新。'}
    else if(empty){active=3;why='右向余额为 0，UID 42 的占用记录仍有效。UID 43 留在 WAIT_CREDIT，无法参与授权。'}
    const briefs=['PID 15 → 右 · VC'+s.routeVc,s.lookup?'目标 TID '+s.target+' · 新方向 '+direction(s.route):'读请求无效','SID '+s.sid+' · '+states[s.state],
      '右向余额 '+s.balance+' · grant '+s.grant,'候选 '+s.candidate+' · load '+s.load,s.hold?'valid '+s.valid+' · ready '+s.ready:'IDLE'];
    nodes.forEach((b,i)=>{b.lastElementChild.textContent=briefs[i];b.dataset.activity=i===active?(stalled||empty?'wait':'active'):'idle';b.setAttribute('aria-pressed',String(i===chosen))});
    find('[data-path-why]').textContent=why;
    find('[data-path-clock]').textContent='SID '+s.sid+' · TID 2　|　第 '+s.cycle+' 拍 · 上升沿'+(s.phase?'后':'前');
    play.textContent=playing?'暂停':'播放样板';play.disabled=false;slider.value=index;
    find('[data-path-prev]').disabled=index===0;find('[data-path-next]').disabled=index===trace.samples.length-1;
    for(const b of nav.children)b.setAttribute('aria-current',String(+b.dataset.pos===index));
    const [kind,title,source,note,fieldList]=blocks[chosen];
    const changed=k=>s.phase&&prev?.cycle===s.cycle&&prev[k]!==s[k];
    const rows=fieldList.split(' ').map(k=>{const meta=trace.probes[k];return '<tr><td>'+names[k]+'</td><td>'+meta.width+' bit</td><td>'+ (changed(k)?fmt(k,prev)+' → ':'')+fmt(k,s)+'</td><td><code>'+escapeHtml(meta.signal)+'</code></td></tr>'}).join('');
    const open=detail.querySelector('details')?.open;
    const summaryKeys=['flow enable routeVc cached','lookup target inherited needs','tid state wanted used','request need balance eligible grant','live order candidate load','hold cmdTid valid ready fire'][chosen].split(' ');
    const chips=summaryKeys.map(k=>'<span>'+names[k]+' <b>'+fmt(k,s)+'</b></span>').join('');
    const allAvailable=(s.need&s.available)===s.need;
    const logic=[
      [['PID 索引寄存器组','PID '+s.attrPid+' · '+fmt('flow',s)],['启用后折叠方向','右 / 左 / 上下'],['配置捕获沿 → 每 TID 缓存','TID 2 · '+fmt('cached',s)]],
      [['后继任务查表',s.lookup?'TID '+s.target:'无有效读请求'],['PID 路径选择',s.lookup?(s.inherited?'继承':'静态'):'—'],['方向 AND 未占掩码',s.lookup?'需要新额度 = '+s.needs:'—']],
      [['槽位保存的方向',fmt('wanted',s)],['排除已占方向',fmt('need',s)],['有效行处于等待且允许请求','wait_valid = '+s.request],['授权沿更新状态',fmt('state',s)]],
      [['逐方向比较','(need & available) = need → '+Number(allAvailable)],['请求 AND 分配启用 AND 比较通过',s.request+' ∧ '+s.active+' ∧ '+Number(allAvailable)+' = '+s.eligible],['由 Head 起选首个合格槽位','本槽 grant = '+s.grant],['授权沿扣减并登记 UID','右向余额 '+s.balance+' · '+(s.debtValid?'UID '+s.debtUid:'无占用')]],
      [['有效 ∧ 有序 ∧ READY ∧ DTE',[s.live,s.order,Number(s.state===1),Number(s.unit===0)].join(' ∧ ')],['候选位图','本槽 = '+s.candidate],['仲裁 → 装载使能','load = '+s.load],['时钟沿锁存',fmt('hold',s)]],
      [['命令 Hold 寄存器',s.hold?'UID '+s.cmdUid+' · TID '+s.cmdTid:'IDLE'],['接口握手条件','valid '+s.valid+' ∧ ready '+s.ready+' = '+s.fire],['上升沿采样',accepted?'DTE 已接收':s.fire?'等待上升沿':'未接收']]
    ][chosen];
    const gates=logic.map(([label,v])=>'<div><small>'+label+'</small><b>'+v+'</b></div>').join('<i aria-hidden="true">→</i>');
    detail.innerHTML='<strong>'+title+'</strong> · '+kind+'<p>'+note+'</p><div class="ts-path-gates">'+gates+'</div><div class="ts-path-values">'+chips+'</div><details'+(open?' open':'')+'><summary>查看字段、位宽和沿前后变化</summary><div><table><thead><tr><th>字段</th><th>位宽</th><th>本半拍</th><th>RTL 信号</th></tr></thead><tbody>'+rows+'</tbody></table></div></details><small>'+source+' · RTL '+trace.revision.slice(0,12)+'</small>';
  }
  function tick(){timer=setTimeout(()=>{if(!panel.isConnected){pause();return}index++;if(index===trace.samples.length-1)pause();draw();if(playing)tick()},360)}
  play.onclick=()=>{if(playing)pause();else{if(index===trace.samples.length-1)index=0;playing=true;tick()}draw()};
  nodes.forEach((b,i)=>b.onclick=()=>{if(trace){chosen=i;go(index);detail.querySelector('details').open=true}});
  nav.onclick=e=>{const b=e.target.closest('[data-pos]');if(b){chosen=+b.dataset.node;go(+b.dataset.pos)}};
  slider.oninput=()=>go(+slider.value);
  find('[data-path-prev]').onclick=()=>go(index-1);find('[data-path-next]').onclick=()=>go(index+1);
  async function load(){
    for(const c of panel.querySelectorAll('button,input'))c.disabled=true;
    try{
      const res=await fetch('/api/ts-blueprint',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({example:'dataout-credit'})});
      if(!res.ok)throw Error('样板采样读取失败（HTTP '+res.status+'）');
      trace=await res.json();
      marks=steps.map(([label,test,node])=>({label,node,pos:trace.samples.findIndex((s,i)=>test(s,trace.samples[i-1]))}));
      if(marks.some(m=>m.pos<0))throw Error('样板关键事件不完整');
      slider.max=trace.samples.length-1;
      nav.innerHTML=marks.map(m=>'<button type="button" class="btn" data-pos="'+m.pos+'" data-node="'+m.node+'">'+m.label+'</button>').join('');
      for(const c of panel.querySelectorAll('button,input'))c.disabled=false;
      index=marks[1].pos;draw();
    }catch(e){find('[data-path-why]').textContent=e.message+' ';const retry=document.createElement('button');retry.textContent='重试';retry.onclick=load;find('[data-path-why]').append(retry)}
  }
  load();
}

function mountTsMovie(panel,actions){
  const nodes=[
    ['input',12,55,130,74,'Router','触发 UID'],['in',192,55,138,74,'DataIn','解析入口任务'],
    ['map',399,55,140,74,'Stream Map','保存 Stream 状态'],['arb',615,55,130,74,'Arbiter','选择下发单元'],
    ['exec',860,55,130,74,'DTE / MU / VU','执行任务'],['credit',160,206,140,68,'Credit Ctrl','分配方向额度'],
    ['hold',399,213,140,64,'Retire Hold','锁存待退休 UID'],['done',615,206,135,68,'Task Ctrl','完成与后继更新'],
    ['out',399,319,140,52,'Router','接收退休 UID']
  ];
  // Each drawn connection names its actual probe. Boxes group instances and omit intermediate logic.
  const links=[
    ['input','in','触发','r2t_trigger_valid[0]','M142 91H192',166,80,'r2t_trigger_ready[0]'],
    ['in','map','建槽','datain_create_valid','M330 91H399',364,80],
    ['in','arb','DataIn 候选','datain2dte_cand_valid','M260 55V20H681V55',467,15],
    ['map','arb','槽位有效','map_entry_valid[0]','M539 92H615',577,81],
    ['arb','exec','DTE','ts2dtecore_task_valid','M745 71H860',802,66,'dtecore2ts_task_ready'],
    ['arb','exec','MU','ts2mucore_task_valid','M745 93H860',802,88,'mucore2ts_task_ready'],
    ['arb','exec','VU','ts2vucore_task_valid','M745 115H860',802,110,'vucore2ts_task_ready'],
    ['map','credit','等额度','map_credit_wait_valid[0]','M413 129V160H327V226H300',366,153],
    ['credit','map','授权','credit_grant_valid[0]','M300 253H347V185H440V129',388,180],
    ['map','hold','Head 可退休','u_stream_map.head_retire_eligible','M487 129V213',534,177],
    ['hold','out','释放 UID','t2r_credit_release_valid','M469 277V319',512,302],
    ['exec','done','完成 ACK',['dte2ts_done_valid','mucore2ts_done_valid','mu2ts_done_valid','vucore2ts_done_valid','vu2ts_done_valid'],'M922 129V239H750',840,232],
    ['done','map','更新','tg_update_valid[0]','M648 206V155H519V129',592,149],
    ['done','map','归还 RMEM','td2sm_rmem_return_valid','M615 248H571V199H535V129',616,193]
  ];
  const svgNodes=nodes.map(([id,x,y,w,h,title,detail])=>'<g data-block="'+id+'" transform="translate('+x+' '+y+')"><rect width="'+w+'" height="'+h+'" rx="9"/><text x="'+w/2+'" y="'+(h/2-3)+'">'+title+'</text><text class="ts-sub" x="'+w/2+'" y="'+(h/2+16)+'">'+detail+'</text></g>').join('');
  const svgLinks=links.map(([, ,label,pins,path,x,y],i)=>'<g role="button" tabindex="0" data-link="'+i+'" aria-label="'+label+'"><title>'+[pins].flat().join(' / ')+'</title><path class="ts-hit" d="'+path+'"/><path class="ts-wire" d="'+path+'"/><text x="'+x+'" y="'+y+'">'+label+'</text></g>').join('');
  const colors={idle:'#60778c',high:'#71bcff',wait:'#ffc570',fire:'#79e2ba'};
  const markers=Object.entries(colors).map(([id,color])=>'<marker id="ts-tip-'+id+'" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path fill="'+color+'" d="M0 0 8 4 0 8z"/></marker>').join('');
  panel.innerHTML='<header><h3>TS 任务流动图</h3><span data-phase></span></header>'+
    '<div class="ts-legend"><span>— 低电平</span><span>━ 高电平</span><span>┄ 等 ready</span><span>◆ 本沿握手</span></div>'+
    '<div class="ts-schematic"><svg viewBox="0 0 1002 381" aria-label="TS 任务、方向额度和退休信号路径" role="group"><defs>'+markers+'</defs>'+svgLinks+svgNodes+'</svg></div>'+
    '<p class="ts-caption" data-caption></p><div class="ts-transport"><button class="btn" type="button" data-play disabled>播放任务流</button>'+
    '<button class="btn" type="button" data-back aria-label="上半拍">‹ 半拍</button><button class="btn" type="button" data-forward aria-label="下半拍">半拍 ›</button>'+
    '<input data-scrub type="range" min="0" max="1" value="0" aria-label="任务流回放位置"><select data-speed aria-label="播放速度"><option value="650">慢速</option><option value="300" selected>正常</option><option value="110">快速</option></select></div>'+
    '<div class="ts-event-jumps" aria-label="跳转到 RTL 事务"></div><small data-inspect></small>';
  const find=q=>panel.querySelector(q),scrub=find('[data-scrub]'),play=find('[data-play]'),jumps=find('.ts-event-jumps');
  const wires=[...panel.querySelectorAll('[data-link]')],blocks=[...panel.querySelectorAll('[data-block]')];
  let lastData=null,pinStages={},bits={},raw=0,locked=false,focused=-1;
  const level=(word,pin)=>(word>>>bits[pin])&1;
  function pick(i){
    if(!lastData||locked)return;
    const pins=[links[i][3]].flat(),pin=pins.find(p=>level(raw,p))||pins[0];
    focused=i;actions.pick(pinStages[pin],pin);
  }
  wires.forEach((wire,i)=>{
    wire.onclick=()=>pick(i);
    wire.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pick(i)}};
  });
  play.onclick=actions.play;
  scrub.oninput=()=>actions.seek(+scrub.value);
  find('[data-back]').onclick=()=>actions.seek(Math.max(0,+scrub.value-1));
  find('[data-forward]').onclick=()=>actions.seek(Math.min(+scrub.max,+scrub.value+1));
  jumps.onclick=e=>{const b=e.target.closest('[data-at]');if(b&&!locked)actions.seek(+b.dataset.at)};
  function loading(){locked=true;for(const c of panel.querySelectorAll('button,input,select'))c.disabled=true;play.textContent='计算中…'}
  return {loading,delay:()=>Number(find('[data-speed]').value),update(d,cfg,pos,playing,busy,selectedPin){
    if(lastData!==d){
      lastData=d;const pins=['clk',...Object.values(d.probes).flat()];bits=Object.fromEntries(pins.map((p,i)=>[p,i]));
      pinStages=Object.fromEntries(Object.entries(d.probes).flatMap(([stage,list])=>list.map(p=>[p,stage])));
      jumps.innerHTML=d.rtl.events.map(e=>'<button type="button" class="btn" data-at="'+(2*e.cycle+1)+'">第 '+e.cycle+' 拍 · '+(e.type==='下发'?e.unit+' T'+e.tid:e.type)+'</button>').join('');
    }
    locked=busy;
    const cycle=pos>>1,post=pos%2,s=cycle?d.rtl.states[cycle-1]:d.initial;
    raw=post?s.high:s.low;
    const active=new Set(),notes=[];
    wires.forEach((wire,i)=>{
      const [from,to,label,signal,,,,ready]=links[i],pins=[signal].flat();
      const high=pins.some(p=>level(raw,p));
      const fire=post&&ready&&level(s.low,pins[0])&&level(s.low,ready);
      const wait=ready&&high&&!level(raw,ready);
      const state=fire?'fire':wait?'wait':high?'high':'idle';
      wire.dataset.state=state;wire.setAttribute('aria-pressed',String(focused===i&&pins.includes(selectedPin)));
      wire.querySelector('.ts-wire').setAttribute('marker-end','url(#ts-tip-'+state+')');
      if(state!=='idle'){active.add(from);active.add(to)}
      if(wait&&!fire)notes.push(label+' 等待 ready');
      else if(fire)notes.push(label+' 已握手');
      else if(high&&label!=='槽位有效')notes.push(label==='完成 ACK'?pins.filter(p=>level(raw,p)).map(p=>p.split('2ts_')[0]+' ACK').join('、'):label);
    });
    for(const b of blocks)b.classList.toggle('ts-lit',active.has(b.dataset.block));
    const events=post?d.rtl.events.filter(e=>e.cycle===cycle):[];
    const action=events.map(e=>e.type==='下发'?e.unit+' 接收 TID '+e.tid:e.type==='退休'?'Router 接收退休 UID '+e.uid:'TS 接收 UID '+e.uid);
    find('[data-caption]').textContent=action.concat(notes).join(' · ')||(cycle===0?'准备就绪，等待 Router 触发。':'本半拍无新接口活动。');
    find('[data-phase]').textContent='UID '+cfg.uid+'　·　第 '+cycle+' 拍　'+(post?'上升沿后':'上升沿前');
    find('[data-inspect]').textContent=focused>=0&&[links[focused][3]].flat().includes(selectedPin)?
      [links[focused][3],links[focused][7]].flat().filter(Boolean).map(p=>p+' = '+level(raw,p)).join('　'):'点选连线可查看信号值，并定位下方波形。';
    scrub.max=d.rtl.states.length*2+1;scrub.value=pos;
    scrub.disabled=busy;play.disabled=busy;find('[data-speed]').disabled=busy;
    find('[data-back]').disabled=busy||pos===0;find('[data-forward]').disabled=busy||pos===+scrub.max;
    play.textContent=playing?'暂停':!d.rtl.states.length?'运行并播放':pos===+scrub.max?'从头播放':'播放';
    for(const b of jumps.children){b.disabled=busy;b.setAttribute('aria-current',String(+b.dataset.at===pos))}
  }};
}

function mountTsBlueprint(){
  const host=document.getElementById('ts-blueprint');
  if(!host)return;
  const esc=x=>escapeHtml(String(x??'—')),hex=n=>'0x'+n.toString(16);
  const select=(id,label,opts)=>'<label>'+label+'<select id="ts-'+id+'">'+opts.map(([v,t])=>'<option value="'+v+'">'+t+'</option>').join('')+'</select></label>';
  const button=(id,title)=>'<button type="button" class="btn" data-act="'+id+'">'+title+'</button>';
  host.innerHTML=section('TS 三蓝图','design',
    '<p>普通模式 · 单个 Stream 从 Router 触发到退休。对照文档预期、RTL 实测和 TS 单元 Ref 的事务判定。</p>'+
    '<div class="ts-whole"></div><details class="ts-zoom-credit"><summary>展开 DataOut 方向 credit 专题</summary><div class="ts-credit-path"></div></details><div class="ts-movie"></div><details class="ts-manual"><summary>场景配置与手动激励</summary><div class="ts-settings"><label>UID<input id="ts-uid" type="number" value="42" min="0" max="65535"></label>'+
    select('chain','任务链',[[0,'DataIn → MU → DataOut'],[1,'DataIn → VU → DataOut'],[2,'DataIn → MU → VU → DataOut'],[3,'DataIn → MU → Reduce']])+
    '<label>末任务 PID<input id="ts-pid" type="number" value="15" min="1" max="63"></label>'+
    select('dir','PID 对应方向',[[8,'右'],[4,'左'],[1,'上'],[2,'下'],[12,'左 + 右'],[5,'上 + 左'],[16,'本地']])+
    select('vc','VCID',[[2,'VC2'],[0,'VC0'],[1,'VC1'],[3,'VC3']])+button('reset','应用配置并复位')+'</div>'+
    '<div class="ts-controls">'+button('enter','送入 UID')+button('step','下一拍')+button('next','下个 RTL 事件')+
    button('auto','运行至退休或分歧')+button('undo','撤回上一拍')+'</div>'+
    '<div class="ts-controls"><label><input type="checkbox" id="ts-ready" checked> 执行单元 ready</label>'+
    button('core','归还 Core ACK')+button('dsa','归还 DSA ACK')+button('return','归还所选方向 credit')+button('rmem','归还 RMEM')+'</div></details>'+
    '<p id="ts-status" role="status" aria-live="polite"></p><div class="ts-pair"></div>'+
    '<div class="ts-evidence"></div><div class="ts-wave"></div><div class="ts-timeline"></div>');
  const el=id=>host.querySelector('#ts-'+id),pair=host.querySelector('.ts-pair'),evidence=host.querySelector('.ts-evidence'),timeline=host.querySelector('.ts-timeline');
  let cfg,frames=[],data,busy=false,selected='入口',notice='';
  const stages=['入口','Stream Map','任务下发','完成回执','退休'];
  const rtlBlocks=['DataIn','Map / TG','Arbiter','Task Done','Retire Hold'];
  const refBlocks=['Trigger','Stream','expected_task','observe_done','release_eligible'];
  const connections={
    '入口':[['DataIn','datain_create_valid','Stream Map'],['DataIn','datain2dte_cand_valid','DTE Arbiter']],
    'Stream Map':[['Task Ctrl','tg_lut_req_valid[0]','Task LUT'],['Task LUT','tg_lut_rsp_valid[0]','Task Ctrl'],['Stream Map','map_credit_wait_valid[0]','Credit Ctrl（!ts_stop）'],['Credit Ctrl','credit_grant_valid[0]','Stream Map']],
    '任务下发':[['DTE Arbiter','ts2dtecore_task_valid','DTE Core'],['DTE Core','dtecore2ts_task_ready','DTE Arbiter'],['MU Arbiter','ts2mucore_task_valid','MU Core'],['VU Arbiter','ts2vucore_task_valid','VU Core']],
    '完成回执':[['DTE','dte2ts_done_valid','Task Ctrl'],['MU Core','mucore2ts_done_valid','Task Ctrl'],['MU DSA','mu2ts_done_valid','Task Ctrl'],['VU Core','vucore2ts_done_valid','Task Ctrl'],['VU DSA','vu2ts_done_valid','Task Ctrl'],['Task Ctrl','td2sm_rmem_return_valid','Stream Map']],
    '退休':[['Head 退休条件','u_stream_map.head_retire_eligible','Hold 装载条件'],['Hold 装载条件','u_stream_map.retire_hold_load','Hold 有效位寄存器'],['Hold 有效位寄存器','u_stream_map.retire_hold_valid_r','退休输出（!stop）'],['TS 退休输出','t2r_credit_release_valid','Router']]
  };
  let cursor=null,windowSize=16,selectedSignal='';
  const wave=host.querySelector('.ts-wave');
  let timer=null,playing=false;
  const movie=mountTsMovie(host.querySelector('.ts-movie'),{
    seek(pos){stopMovie();cursor=pos;drawWave()},
    pick(stage,pin){stopMovie();selected=stage;selectedSignal=pin;draw()},
    async play(){
      if(busy||!data)return;
      if(playing){stopMovie();drawWave();return}
      if(!frames.length){
        await perform('auto');
        if(!frames.length||!host.isConnected)return;
        cursor=0;
      }
      const last=frames.length*2+1;
      if(cursor===null||cursor>=last)cursor=0;
      playing=true;drawWave();schedule();
    }
  });
  function stopMovie(){clearTimeout(timer);playing=false}
  function schedule(){
    timer=setTimeout(()=>{
      if(!host.isConnected||!playing){stopMovie();return}
      cursor++;
      if(cursor>=frames.length*2+1)stopMovie();
      drawWave();if(playing)schedule();
    },movie.delay());
  }
  function drawWave(){
    const samples=[data.initial,...data.rtl.states],end=samples.length-1;
    const pos=cursor===null?2*end+1:Math.min(cursor,2*end+1),cycle=Math.floor(pos/2),high=pos%2;
    const first=Math.max(0,Math.min(end-windowSize+1,cycle-Math.floor(windowSize/2)));
    const count=Math.min(windowSize,end-first+1),width=count*32;
    const all=['clk',...Object.values(data.probes).flat()];
    const labels=['clk',...data.probes[selected]];
    if(!labels.includes(selectedSignal))selectedSignal=connections[selected][0][1];
    const value=(sample,phase,bit)=>((phase?sample.high:sample.low)>>>bit)&1;
    movie.update(data,cfg,pos,playing,busy,selectedSignal);
    drawCards(Math.max(0,cycle-(high?0:1)));
    const grid=Array.from({length:count},(_,i)=>'<path class="ts-grid" d="M'+(32*i+16)+' 0v24"/>').join('');
    const mark='<path class="ts-marker" d="M'+((cycle-first)*32+(high?24:8))+' 0v24"/>';
    const svg=body=>'<svg data-waveplot viewBox="0 0 '+width+' 24" preserveAspectRatio="none" aria-hidden="true">'+body+'</svg>';
    const rows=labels.map(label=>{
      const bit=all.indexOf(label),v=value(samples[cycle],high,bit);let path='';
      for(let j=0;j<count*2;j++){
        const y=value(samples[first+(j>>1)],j%2,bit)?4:19;
        path+=(j?'V':'M0 ')+y+'H'+(j+1)*16;
      }
      return '<tr class="'+(label===selectedSignal?'ts-picked':'')+'"><th scope="row"><button type="button" data-pin="'+esc(label)+'">'+esc(label)+'</button></th><td>'+v+'</td><td>'+svg(grid+'<path class="ts-trace" d="'+path+'"/>'+mark)+'</td></tr>';
    }).join('');
    wave.innerHTML='<h3>内部电路时序</h3><div class="ts-flow">'+stages.map((s,i)=>'<button type="button" data-stage="'+s+'" aria-pressed="'+(s===selected)+'" class="'+(s===selected?'selected':'')+'">'+rtlBlocks[i]+'</button>').join('')+'</div>'+
      '<div class="ts-wires">'+connections[selected].map(([a,p,b])=>'<div><span>'+esc(a)+'</span> → <button type="button" data-pin="'+esc(p)+'" aria-pressed="'+(p===selectedSignal)+'">'+esc(p)+' = '+value(samples[cycle],high,all.indexOf(p))+'</button> → <span>'+esc(b)+'</span></div>').join('')+'</div>'+
      '<div class="ts-controls"><label>视窗 <select data-window>'+[8,16,32].map(v=>'<option '+(v===windowSize?'selected':'')+'>'+v+'</option>').join('')+'</select> 拍</label>'+
      '<label>游标 <input aria-label="波形半拍游标" data-cursor type="range" min="0" max="'+(end*2+1)+'" value="'+pos+'"></label>'+
      '<button type="button" class="btn" data-follow>跟随最新</button><span>第 '+cycle+' 拍 · 上升沿'+(high?'后':'前')+'</span></div>'+
      '<div class="ts-wave-scroll"><table><thead><tr><th>RTL 信号</th><th>值</th><th><div class="ts-ticks">'+Array.from({length:count},(_,i)=>'<span>'+(i+first)+'</span>').join('')+'</div></th></tr></thead><tbody>'+rows+'</tbody></table></div>'+
      '<small>每拍采两次稳定电平，竖线标记上升沿。点击波形或移动游标可读数；采样精度为半拍。</small>';
    wave.querySelector('[data-window]').onchange=e=>{windowSize=+e.target.value;drawWave()};
    wave.querySelector('[data-cursor]').onchange=e=>{stopMovie();cursor=+e.target.value;drawWave();wave.querySelector('[data-cursor]').focus()};
    for(const pin of wave.querySelectorAll('[data-pin]'))pin.onclick=()=>{stopMovie();selectedSignal=pin.dataset.pin;drawWave()};
    wave.querySelector('[data-follow]').onclick=()=>{stopMovie();cursor=null;drawWave()};
    for(const graph of wave.querySelectorAll('[data-waveplot]'))graph.onclick=e=>{
      const box=graph.getBoundingClientRect();
      stopMovie();cursor=first*2+Math.max(0,Math.min(count*2-1,Math.floor((e.clientX-box.left)/box.width*count*2)));drawWave();
    };
  }
  const stateNames=['WAIT','READY','INFLY','WAIT_CREDIT','FINISH','REDUCE_WAIT'];
  const read=()=>Object.fromEntries(['uid','pid','vc','dir','chain'].map(k=>[k,el(k).value===''?NaN:Number(el(k).value)]));
  function outstanding(){
    let x=null,bits=0;
    for(let i=0;i<frames.length;i++){
      const f=frames[i],ack=(f>>2)&3;
      if(x&&((f>>4)&3)===x.tid){bits|=ack;if((bits&(x.unit==='DTE'?2:3))===(x.unit==='DTE'?2:3))x=null}
      for(const v of data.rtl.states[i].valids)if(f&2){x=v;bits=0}
    }
    return {x,bits};
  }
  async function request(c,f){
    const res=await fetch('/api/ts-blueprint',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({config:c,frames:f})});
    const d=await res.json();if(!res.ok)throw Error(d.message||'仿真请求失败。');return d;
  }
  function describe(e){
    if(!e)return '—';
    return e.type==='下发'?`${e.unit} · TID${e.tid} · PID${e.pid} · VC${e.vc} · PC ${hex(e.pc)}`:e.type+' UID '+e.uid;
  }
  function drawCards(n){
    const d=data.design.states[n-1],r=data.rtl.states[n-1]||data.initial;
    const ds=d?.phase||'空闲',ret=data.rtl.events.some(e=>e.type==='退休'&&e.cycle<=n);
    const rs=ret?'已退休':r.entries?(stateNames[r.state]||String(r.state)):data.rtl.events.some(e=>e.cycle<=n)?'入口已握手':'空闲';
    const dsStage=['已退休','等待退休'].includes(ds)?'退休':ds==='等待完成'?'完成回执':ds==='等待下发'?'任务下发':'入口';
    const rsStage=ret?'退休':rs==='INFLY'?'完成回执':rs==='READY'||r?.valids.length?'任务下发':r?.entries?'Stream Map':'入口';
    function card(title,stage,phase,tid,bitmap,bal,caption){
      return '<article><header><strong>'+title+'</strong><span>'+caption+'</span></header><div class="ts-flow">'+
        stages.map((s,i)=>'<button type="button" data-stage="'+s+'" class="'+(s===stage?'active ':'')+(s===selected?'selected':'')+'">'+(caption==='事务级'?s:caption==='ts_reference'?refBlocks[i]:rtlBlocks[i])+'</button>').join('<i>›</i>')+
        '</div><dl>'+[['状态',phase],['当前 TID',tid],['完成位图',hex(bitmap)],['方向余额（南北 / 左 / 右）',bal.join(' / ')]].map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl></article>';
    }
    const ref=data.ref.states[n-1];
    const refStage=ref?.phase==='等待完成'?'完成回执':ref?.phase==='等待下发'?'任务下发':ref?.phase.includes('退休')||ref?.phase==='等待 RMEM'?'退休':'入口';
    pair.innerHTML=card('设计文档模型',dsStage,ds,d?.tid??'—',d?.completed||0,d?.balances||[1,1,1],'事务级')+
      card('RTL 模型',rsStage,rs,r?.entries||ret?r.tid:'—',r?.completed||0,r?.balances||[1,1,1],'task_scheduler_top')+
      card('TS 单元 Ref',refStage,ref?.phase||'等待 Trigger',ref?.tid??'—',ref?.completed||0,ref?.balances||[1,1,1],'ts_reference');
  }
  function draw(){
    if(!data)return;
    const n=frames.length,r=data.rtl.states.at(-1)||data.initial,ret=data.rtl.events.some(e=>e.type==='退休');
    const both=ret&&!data.mismatch&&data.design.events.length===data.rtl.events.length;
    const source=data.references[selected];
    const f=frames.at(-1)||0,observed={
      '入口':'Trigger valid '+(f&1)+' · 本拍接受 '+Number(data.rtl.events.some(e=>e.cycle===n&&e.type==='进入')),
      'Stream Map':'有效槽位 '+hex(r.entries)+' · 方向 grant '+hex(r.grant)+' · 当前 TID '+r.tid,
      '任务下发':'ready '+Number(!!(f&2))+' · valid '+(r.valids.map(v=>v.unit+' TID'+v.tid+' PC '+hex(v.pc)).join('、')||'无'),
      '完成回执':'本拍 ACK '+(['无','Core','DSA'][(f>>2)&3])+' · 完成位图 '+hex(r.completed)+' · RMEM Done '+Number(!!(f&512)),
      '退休':'本拍释放 '+(data.rtl.events.find(e=>e.cycle===n&&e.type==='退休')?.uid??'无')+' · 异常 valid '+r.exception
    }[selected];
    evidence.innerHTML='<strong>'+esc(selected)+'</strong> · '+esc(source[0])+'<p>仿真末拍 · 第 '+n+' 拍 · '+esc(observed)+'</p><small>观测 '+esc(source[1])+' · '+esc(source[2])+'</small><small>'+esc(source[3])+'</small>';
    const rows=data.design.events.map((e,i)=>[i+1,esc(describe(e)),data.rtl.events[i]?'第 '+data.rtl.events[i].cycle+' 拍 · '+esc(describe(data.rtl.events[i])):'待观测']);
    for(let i=rows.length;i<data.rtl.events.length;i++)rows.push([i+1,'—',esc(describe(data.rtl.events[i]))]);
    data.ref.events.forEach((e,i)=>{if(!rows[i])rows[i]=[i+1,'—','待观测'];rows[i][3]=esc(describe(e))});
    for(const row of rows)row[3]??='待判定';
    drawWave();
    timeline.innerHTML=(rows.length?opsTable(['序号','文档预期事件','RTL 实际事件','Ref 预期事务'],rows):'')+
      '<details><summary>TS 单元 Ref 的来源</summary><p>bt/ts/uvm_tb/ref/ts_ref.sv · '+esc(data.ref.revision.slice(0,12))+'。VCS 运行原生 expected_task、observe_done、release_eligible 导出规则表。此页按握手、ACK 和资源归还回放单 Stream NORMAL 场景；Ref 下发列是该次握手应有的字段，退休预期在条件满足时出现。</p></details>'+
      '<details><summary>模型依据与比较口径</summary><p>PowerContext《TS 详设更新》v0.85（快照 ed6c827af370）与 TS MAS rev23051。旧详设描述 Reduce 仅使用 RMEM；本模型按后续 MAS 的 REDUCE_WAIT 规则处理所需方向。RTL 基线 '+esc(data.revision.slice(0,12))+'，Fastone 编译完整 task_scheduler_top。</p><p>第 0 拍为 APB 初始化后的采样。文档模型按事务条件推进，RTL 按时钟推进。比较入口、下发与退休的顺序、身份字段和末任务下发时的方向余额。</p></details>';
    el('status').textContent='仿真末拍 · 第 '+n+' 拍 · '+(data.mismatch?'第 '+data.mismatch.index+' 个事件出现分歧（'+data.mismatch.reason+'）':both?'已退休，事件及字段一致':'已对齐 '+data.rtl.events.length+' 个事件')+(notice?' · '+notice:'');
    if(data.ref.error)el('status').textContent='Ref 在第 '+data.ref.error.cycle+' 拍发现分歧 · '+data.ref.error.reason;
    const {x,bits}=outstanding(),entered=data.rtl.events.some(e=>e.type==='进入');
    for(const b of host.querySelectorAll('[data-act]')){
      const k=b.dataset.act;b.disabled=busy||(k==='enter'&&frames.some(f=>f&1))||(k==='undo'&&!n)||
        (k==='core'&&(!x||x.unit==='DTE'||(bits&1)))||(k==='dsa'&&(!x||(bits&2)))||
        (k==='return'&&!r?.balances.some(v=>v===0))||(k==='rmem'&&(cfg.chain!==3||!data.rtl.events.some(e=>e.type==='下发'&&e.tid===2)||frames.some(f=>f&512)))||(k==='auto'&&(ret||!!data.mismatch))||
        (k==='next'&&!entered&&!frames.some(f=>f&1))||(n>=256&&!['undo','reset'].includes(k));
    }
  }
  async function advance(extra,stopEarly=false){
    if(frames.length>=256)throw Error('已到 256 拍，请复位或撤回。');
    const all=frames.concat(extra).slice(0,256),d=await request(cfg,all);
    let keep=all.length;
    if(stopEarly){
      const next=d.rtl.events.find(e=>e.cycle>frames.length);
      if(next)keep=next.cycle;
    }
    const shown=keep===all.length?d:await request(cfg,all.slice(0,keep));
    frames=all.slice(0,keep);data=shown;return keep;
  }
  async function act(k){
    notice='';const ready=()=>el('ready').checked?2:0;
    if(k==='reset'){
      const conf=read(),d=await request(conf,[]);cfg=conf;frames=[];data=d;cursor=null;return;
    }
    if(!data)throw Error('请先应用配置。');
    if(k==='undo'){const f=frames.slice(0,-1),d=await request(cfg,f);frames=f;data=d;return}
    if(k==='auto'){
      if(!el('ready').checked){notice='执行单元处于反压，请单步观察或打开 ready。';return}
      if(!frames.some(f=>f&1))await advance([ready()|1]);
      for(let j=0;j<20&&!data.mismatch&&!data.ref.error&&!data.rtl.events.some(e=>e.type==='退休');j++){
        const {x,bits}=outstanding();
        if(x){const ack=x.unit!=='DTE'&&!(bits&1)?1:2;await advance([ready()|(ack<<2)|(x.tid<<4)])}
        else if(cfg.chain===3&&data.design.states.at(-1)?.phase==='等待退休'&&!frames.some(f=>f&512))await advance([ready()|512]);
        else{
          const count=data.rtl.events.length;await advance(Array(24).fill(ready()),true);
          if(data.rtl.events.length===count){notice='24 拍内没有新接口事件，可检查状态或继续单步。';break}
        }
      }
      return;
    }
    if(k==='next'){await advance(Array(16).fill(ready()),true);return}
    let f=ready();
    if(k==='enter')f|=1;
    else if(k==='rmem')f|=512;
    else if(k==='core'||k==='dsa'){const {x}=outstanding();if(!x)return;f|=((k==='core'?1:2)<<2)|(x.tid<<4)}
    else if(k==='return')f|=((cfg.dir&3?1:0)|(cfg.dir&4?2:0)|(cfg.dir&8?4:0))<<6;
    await advance([f]);
  }
  async function perform(k){
    if(busy)return;stopMovie();cursor=null;busy=true;movie.loading();el('status').textContent='正在计算…';
    host.querySelectorAll('[data-act]').forEach(b=>b.disabled=true);
    try{await act(k)}catch(e){notice=e.message}
    finally{busy=false;if(host.isConnected){if(data)draw();else{el('status').textContent=notice;host.querySelector('[data-act=reset]').disabled=false}}}
  }
  host.onclick=e=>{const b=e.target.closest('button');if(b?.dataset.act)perform(b.dataset.act);if(b?.dataset.stage){stopMovie();selected=b.dataset.stage;draw()}};
  mountCreditPath(host.querySelector('.ts-credit-path'));
  mountWholeTs(host.querySelector('.ts-whole'));
  perform('reset');
}
