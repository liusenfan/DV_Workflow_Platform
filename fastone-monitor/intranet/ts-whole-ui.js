function mountWholeTs(panel){
  const units=['dte','mu','vu'];
  // Each entry is a source-checked branch. A replay exists only when a measured
  // sample satisfies its witness in the named fixture.
  const features=[
    ['fifo','四 VC 接收、逐路额度与轮询','VC0–3 同拍接收 → 各自两项 FIFO → 逐路出队，记录出队 VC。','datain_channels.v · 57–98、115–183','四 VC 并发入口',s=>s.enqueues===15],
    ['input','普通 UID 命中与同拍转发','同 UID 在 Pending 时反压；Prepare 提交新槽的同拍，可把 SID 转发给随后一次命中。','datain.v · 197–208、395–405'],
    ['input','P2P · 首发','LUT 命中 P2P 且 Reissue=0 → 无 DTE 候选 → Skip 当前 IN 与配对 OUT。','datain.v · 216–244、415–425','P2P · Reissue=0',s=>s.skip&&s.skipMask===5],
    ['input','P2P · Reissue','相同 PID、任务表和配对 TID；Reissue=1 → 生成 DataIn 候选，Skip 位图为零。','datain.v · 216–244','P2P · Reissue=1',s=>s.candidateLoad&&!s.skip],
    ['input','Broadcast · 首发','同一提交沿既向 DTE 装载 IN 候选，也向 Task Done 发送配对 OUT 的 Skip。','datain.v · 216–244、415–425','Broadcast · Reissue=0',s=>s.candidateLoad&&s.skip],
    ['input','Broadcast · Reissue','Reissue=1 → 生成候选，本次提交不跳过 OUT。','datain.v · 216–244','Broadcast · Reissue=1',s=>s.candidateLoad&&!s.skip],
    ['fifo','第五路 Skip 与入口额度','专用 Skip 通道参加入口仲裁。其 IN 被跳过时没有原 VC 扣账，所以不产生一次多余的入口额度返还。','datain_channels.v · 57–110；datain.v · 417–425','专用 Skip 入口',s=>s.skip&&!s.refund],
    ['input','独立 DataIn 旁路','Self-start 下 Router 触发 → Bypass Candidate → DTE 仲裁，独立命令使用 DataIn-chain PC。','datain.v · 350–369、415–429；dte_arbiter.v · 198–267','Self-start · 独立 DataIn',s=>s.pickBypass],
    ['map','自启动开槽、UID 绑定与重生','首个触发启动开槽；主链 Task0 完成时绑定 UID。Head 完成且 RMEM 条件满足后，在本地重生。','stream_map.v · 326–336、745–753','Self-start · 独立 DataIn',s=>s.rebirth],
    ['lut','权重加载','Weights 模式截获入口 → PC / VC 请求寄存器 → DTE 的 Weight 来源。','task_scheduler_top.v · 439–445；task_lut.v · 417–441','Weights · 装权',s=>s.pickWeight],
    ['ack','独立链回执与额度','B/R 用 UID、VC 对齐两份回执；Weights 用每 VC 的 Core / DSA 计数配对。','ts_debug_independent.v · 20–136；task_done.v · 515–569','Self-start · 独立 DataIn',s=>s.brPair],
    ['ack','装权回执配对','独立链 Core 和 DSA 均到达，逐 VC 独立配对并产生归还。','task_done.v · 515–569','Weights · 装权',s=>s.weightPair],
    ['dte','DTE 三来源仲裁','装权、Bypass、普通候选进入选择器；普通来源包含 DataIn 与 Stream，选中后进入共用 Hold。','dte_arbiter.v · 131–166、225–308','Weights · 装权',s=>s.pickWeight],
    ['dte','Bypass 与普通候选竞争','装权优先；Bypass 与普通候选同时有效时，按轮询偏好选择并更新偏好寄存器。','dte_arbiter.v · 225–308'],
    ['dte','DTE Fire Hold 与反压','候选已锁存在输出 Hold。ready 为零时保留载荷，等待后续握手。','dte_arbiter.v · 314–379','DataOut',s=>s.dteValid&&!s.dteReady],
    ['mu','MU 命令下发','有序候选进入 Hold；MU 就绪后握手提交 T1，在 Task Done 等待其两份回执。','mu_arbiter.v；task_done.v · 584–654','DataOut',s=>s.muFire&&s.muTid===1],
    ['vu','VU 命令下发','候选进入 VU Hold；T2 握手后，此场景中 DSA 回执先于 Core 到达。','vu_arbiter.v；task_done.v · 584–654','DataOut',s=>s.vuFire&&s.vuTid===2],
    ['tg','Core 返回新 PID 与后继继承','允许更新 PID 的 Current 收到匹配 Core 完成 → 新 PID 写入槽位 → 紧邻后继使用继承路由与 VCID。','stream_map.v · 735–745、885–897；task_generator.v · 126–160','Core ACK 更新 PID',s=>s.inherit&&s.read],
    ['tg','Future DataIn、提前完成与后继搜索','提前 DataIn 的完成位参与搜索掩码，TG 在 Current 后选择下一未完成的有效 TID。','stream_map.v · 652–731；task_generator.v · 102–110、195–218'],
    ['map','已跳过 OUT 的延后处理','保存待跳 OUT 位图；轮到该 TID 时按已有方向、所缺方向及授权条件处理完成。','stream_map.v · 652–665、722–734、1072–1081'],
    ['order','跨用户同 TID 保序与队首绕回','结合 Head、SID、Current TID 和 INFLY / FINISH 判断较老槽位是否阻塞；MU、VU、DTE 各自选择候选。','ts_issue_order.v · 17–36；stream_map.v · 312–324'],
    ['credit','三个方向联合授权与 UID 归还','上下共享一个计数器，左、右独立。所缺方向全部可用才发 grant；UID 匹配的归还才补余额，重复归还被过滤。','credit_ctrl.v · 82–108、123–180','跨方向授权与 UID 归还',s=>s.grant&&s.need===7],
    ['credit','同 UID 复用已占方向','当前任务方向与该槽位已占方向求差；已占用的方向不重复申请。','task_generator.v · 148–153；stream_map.v · 997–1018、1137–1143','多笔 Reduce 与方向复用',s=>s.read&&s.target===2&&s.owned===4&&!s.needs],
    ['ack','单回执与双回执','RECV 区分 Core-only、DSA-only 和双回执。双回执走 MU/VU 各自的有序配对 FIFO。','task_done.v · 214–295、584–654','DataOut',s=>s.muPair],
    ['rmem','Reduce 与 RMEM 退休条件','完成位齐全仍要等 RMEM；匹配 UID 的返回更新槽位剩余计数。','task_done.v · 296–311；stream_map.v · 975–988','Reduce',s=>s.endDone&&!s.rmemOK],
    ['rmem','多笔 Reduce 与剩余计数','新生命周期装载配置的 Reduce 总数，匹配的 RMEM 返回逐笔扣减；剩余为零才满足退休条件。','stream_map.v · 975–988、1117','多笔 Reduce 与方向复用',s=>s.rmemReturn&&s.remaining===2],
    ['retire','普通 Head 退休和新查找互锁','活动 UID、through-End、RMEM、DataIn 固定状态共同决定装入 Hold；等待退休的 Head 受保护。','stream_map.v · 339–355、496–517','DataOut',s=>s.retFire],
    ['lut','APB 配置与模式切换','MODE 区分 CFG、Normal、Self-start、Weights；任务与路由写入刷新缓存，业务模式切换发布配置。','task_lut.v · 255–295、365–415、741–769'],
    ['observe','PID 失配与致命停机','入口 PID 查找失配 → 异常原因和上下文 → fatal 锁存、停止调度。','ts_exception.v · 83–123；task_scheduler_top.v · 937','PID 失配异常',s=>s.faultLatch],
    ['observe','外部 Halt / Resume','CS 请求停机；解除时产生 release，恢复允许后继续任务。','ts_debug_ctrl.v · 98–104、183–231','外部 Halt / Resume',s=>s.release],
    ['observe','重复回执与异常上下文','重复 ACK 产生原因位，锁存致命异常和对应上下文。','ts_exception.v · 83–123；ts_exception_regs.v','重复 DTE 回执',s=>s.repeatAck],
    ['observe','可配置超时','ER_CTRL 允许记录且计数达到阈值时，异常路径记录超时上下文。','ts_exception_regs.v · 50–67；ts_exception_timers.v · 124、236','任务等待超时',s=>s.timeout],
    ['observe','主链下发断点','按配置的主链 TID 匹配 issue，断点请求进入调试停机控制。','ts_debug_ctrl.v · 117–152、203–246；ts_debug_csr.v','主链下发断点',s=>s.breakHit],
    ['observe','独立链断点、用户与任务单步','独立链按 GID 和阶段匹配；用户步进与任务步进有各自的目标和停止条件。','ts_debug_ctrl.v · 123–152、203–246'],
    ['observe','Trace 出口','打开事件使能与出口 ready，观察通道 0 的实际传输。','ts_trace_regs.v · 32–59；task_scheduler_top.v · 1132–1155','Trace 出口与延迟分桶',s=>s.traceOut&1],
    ['observe','Profiler 延迟分桶','配置四个区间，观察真实下发到有效完成的时长产生直方图增量。','ts_profiler_latency.v · 226–273','Trace 出口与延迟分桶',s=>s.hist],
    ['observe','Trace 的 UID / 时间过滤','事件使能、过滤模式、UID 和时间窗口共同配置 Trace；出口支持反压和 Flush。','task_scheduler_top.v · 1132–1155；ts_trace_regs.v · 32–59'],
    ['map','满槽、队首固定与环形复用','可用槽位受配置上限限制。分配看 Tail、退休看 Head；查找和 Prepare 会预留或固定生命周期。','stream_map.v · 312–356、1193–1213'],
    ['ack','并行完成、标签及接收来源过滤','完成按通道并行产生；按 SID/TID、任务 RECV 和已见记录过滤后才更新完成位。','task_done.v · 322–445、460–511、584–684'],
    ['observe','RMEM 重复归还','没有对应待还资源的归还可进入重复异常路径。','stream_map.v · 1178–1186；ts_exception.v · 83–105']
  ];
  const blocks={
    fifo:[14,48,'Router 入口','4 × VC FIFO / Skip','datain_channels.v · 115–183','每个 VC 独立排队。入队写入 GID、UID、PID 和 reissue，轮询选中且下级接受后，读指针前移。','enqueue depth dequeue'],
    input:[210,48,'DataIn','普通 / P2P / Broadcast','datain.v · 180–244、299–345、395–429','Pending 保存入口查询，Prepare 保存 UID 命中结果。普通模式依据 LUT 子类型与 Reissue 生成候选和 Skip 位图。','capture pending prepare create'],
    map:[406,48,'Stream Map','SID 索引 · 槽位寄存器','stream_map.v · 850–890、955–1018','一行保存 UID、当前 TID、状态、PID、VCID、完成位图和已占方向。TG、下发握手、ACK 和退休分别更新不同字段。','live tid state doneMap'],
    order:[602,48,'Issue Order','槽位年龄与 TID 比较','ts_issue_order.v · 17–36','从队首判断相对年龄。较老槽位的任务进度可能阻塞当前 SID；没有阻塞位且槽位有效时放行。','head older allow'],
    lut:[14,175,'Task / Router LUT','任务行与 PID 路由行','task_lut.v · 575–586、675–726','配置阶段按 PID 写方向和 VCID，按 TID 保存末任务的静态方向缓存与 PC。运行阶段 TG 读取任务行。','staticPid flow routeVc cached'],
    tg:[210,175,'Task Generator','目标 TID → 后继状态','task_generator.v · 110–160、214–229','有效 token 选择后继 TID。根据静态或继承 PID 选路，判断是否需要新额度，向 Stream Map 提交后继。','read target needs install'],
    credit:[406,175,'Credit Ctrl','方向余额与授权','credit_ctrl.v · 74–108、123–180','所有缺少的方向均有余额，槽位才能参与仲裁。授权沿扣减余额并写入该 UID 已占的方向。','need right eligible grant'],
    ack:[602,175,'Task Done','ACK 过滤与配对 FIFO','task_done.v · 248–295、375–445、584–654','MU、VU 各有 Core 和 DSA 两条 ACK FIFO。双回执任务在两个队首有效时配对，DTE 按其接收配置提交完成。','acks muCoreN vuDsaN completions'],
    rmem:[210,291,'Reduce / RMEM','UID 匹配与待还计数','task_done.v · 296–311、656；stream_map.v · 985–987、1117','Reduce 完成和 RMEM 归还是独立事件。匹配 UID 的归还更新待还计数，计数归零解除退休条件。','remaining rmemReturn rmemOK'],
    retire:[406,291,'Retire Hold','队首判定 → Router','stream_map.v · 339–350、496–517','队首已绑定、到末任务均完成、RMEM 满足且入口未固定队首，才能装入退休 Hold。Router 接收沿清除槽位。','endDone rmemOK retValid retFire'],
    observe:[656,291,'调试 / 异常 / Trace','旁路观测与停机','task_scheduler_top.v · 951–1155','旁路同时观测任务事件、异常输出和 profiler 增量。调试停机可影响调度；原始 Trace 事件与 Trace 出口有效分别采样。','debugStop exception traceEvents hist']
  };
  units.forEach((u,i)=>{blocks[u]=[837,10+82*i,u.toUpperCase()+' Arbiter','IDLE / HOLD · 命令寄存器',
    u+'_arbiter.v'+(u==='dte'?' · 131–144、237–297、314–379':' · 候选选择、Hold 装载与输出握手'),
    '选中候选后，在装载沿把 UID、TID 与 PC 锁存到 Hold。输出 valid 和执行端 ready 同时为 1 的上升沿提交任务。',
    [u+'Load',u+'Hold',u+'Tid',u+'Fire'].join(' ')]});
  const edges=[
    ['M164 78H210','dequeue'],['M360 78H406','create'],['M556 78H602','allow'],
    ['M752 75H783V40H837','dteCand'],['M752 78H791V122H837','muCand'],['M752 81H799V204H837','vuCand'],
    ['M285 48V13H811V28H837','normalCand'],['M164 205H210','read'],['M335 175V139H447V108','install'],
    ['M465 108V175','wait'],['M502 175V108','grant'],['M602 205H577V139H525V108','completions'],
    ['M987 40H1002V253H698V235','dteAck'],['M987 122H996V247H683V235','muAck'],['M912 234V241H669V235','vuAck'],
    ['M660 235V267H285V291','rmemReturn'],['M360 320H406','rmemOK'],['M406 91H386V303H406','canRetire'],
    ['M556 320H603','retFire'],
    ['M250 48V-16H880V10','bypassPath','独立 DataIn'],['M34 175H5V-35H950V10','weightReq','Weight Load'],
    ['M316 108V153H628V175','skip','Skip TID'],['M669 175V154H545V108','pidWrite','PID 回写']
  ];
  const svg=Object.entries(blocks).map(([id,[x,y,title,sub]])=>'<g data-whole-node="'+id+'" tabindex="0" role="button" aria-label="'+title+'" transform="translate('+x+' '+y+')"><rect width="150" height="60" rx="8"/><text x="10" y="22">'+title+'</text><text class="ts-whole-sub" x="10" y="39">'+sub+'</text><text class="ts-whole-val" x="10" y="54"></text></g>').join('');
  panel.innerHTML='<header><div><small>设计分析 / TS</small><h3>TS 整模块通路</h3></div><label>RTL 实测场景 <select data-chain></select></label></header>'+
    '<div class="ts-whole-meta"><b data-context></b><span data-clock></span><span>● 本半拍活动　 ◇ 等待　 ▢ 选中节点</span></div>'+
    '<div class="ts-whole-canvas"><svg viewBox="0 -49 1012 410" role="group" aria-label="TS 整模块 RTL 通路图"><defs><marker id="ts-whole-tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="4" markerHeight="4" orient="auto"><path fill="#7395ad" d="M0 0 8 4 0 8z"/></marker></defs>'+
    edges.map(([d,k,label])=>'<path class="ts-whole-edge" data-wire="'+k+'" d="'+d+'" marker-end="url(#ts-whole-tip)">'+(label?'<title>'+label+'</title>':'')+'</path>').join('')+svg+'<g class="ts-feature-wires"><circle cx="284" cy="24" r="4" data-candidate-pulse/><text x="295" y="28">候选写入</text></g>'+
    '<g class="ts-feature-wires"><text x="550" y="-38">装权请求 → 独立命令</text><text x="550" y="-19">Self-start → Bypass Candidate</text><text x="442" y="10">DataIn 候选</text><text x="328" y="150">IN / OUT Skip</text><text x="610" y="151">PID 回写</text></g><text x="587" y="310" class="ts-whole-router">Router</text></svg></div>'+
    '<p data-story role="status"></p><div class="ts-transport"><button type="button" class="btn" data-run disabled>播放</button><button type="button" class="btn" data-prev>‹ 半拍</button><input type="range" aria-label="TS 整模块时序游标" min="0" value="0" data-pos><button type="button" class="btn" data-next>半拍 ›</button><select data-speed aria-label="整模块播放速度"><option value="350">正常</option><option value="120">快速</option></select></div>'+
    '<div class="ts-whole-events" aria-label="按事务跳转"></div><section class="ts-whole-detail"></section><details class="ts-feature-index"><summary>功能分支与采样状态</summary><p>依据 PowerContext《TS MAS》rev23051、四路入口专题 rev1022、PID 讨论及当前 RTL。每行对应一条行为分支；点击已采样分支可跳到信号有效的半拍。</p><div data-index></div></details>';
  const get=s=>panel.querySelector(s),controls=panel.querySelectorAll('button,input,select'),slider=get('[data-pos]'),events=get('.ts-whole-events'),detail=get('.ts-whole-detail');
  const nodes=[...panel.querySelectorAll('[data-whole-node]')],wires=[...panel.querySelectorAll('[data-wire]')];
  const stateNames=['WAIT','READY','INFLY','WAIT_CREDIT','FINISH','REDUCE_WAIT'];
  const fmt=(k,v)=>v==null?'X':k==='state'?stateNames[v]:['doneMap','traceEvents','hist','headWord','pc','dtePc','muPc','vuPc','completions','older','acks'].includes(k)?'0x'+v.toString(16):String(v);
  let trace,rows=[],pos=0,selected='fifo',follow=true,timer=null,playing=false,marks=[];
  let recordings=[],catalog=[],focus=-1;
  function showIndex(){
    const index=get('[data-index]');
    index.innerHTML='<label>选择模块 <select data-feature-filter><option value="">全部模块</option>'+Object.entries(blocks).filter(([id])=>features.some(f=>f[0]===id)).map(([id,b])=>'<option value="'+id+'">'+b[2]+'</option>').join('')+'</select></label><span data-count></span><div data-feature-list></div>';
    const filter=get('[data-feature-filter]'),list=get('[data-feature-list]');
    const render=()=>{
      const visible=catalog.filter(c=>!filter.value||c.id===filter.value);
      get('[data-count]').textContent=visible.length+' 个分支 · '+visible.filter(c=>c.sample>=0).length+' 个可定位实测';
      list.innerHTML=visible.map(c=>'<article><div><strong>'+escapeHtml(c.label)+'</strong><small>'+blocks[c.id][2]+' · '+escapeHtml(c.source)+'</small></div><p>'+escapeHtml(c.description)+'</p><button class="btn" data-feature="'+c.n+'">'+(c.sample>=0?'定位实测':'查看结构')+'</button></article>').join('');
    };
    filter.onchange=render;render();
    list.onclick=e=>{const button=e.target.closest('[data-feature]');if(!button)return;
      const c=catalog[+button.dataset.feature];
      if(c.sample>=0){get('[data-chain]').value=c.fixture;change()}
      stop();follow=false;selected=c.id;focus=c.n;if(c.sample>=0)pos=c.sample;draw();
      get('.ts-whole-canvas').scrollIntoView({block:'center'});
    };
  }
  function stop(){clearTimeout(timer);playing=false}
  function choose(id){stop();follow=false;focus=-1;selected=id;draw();detail.querySelector('details').open=true}
  function at(i){stop();pos=Math.max(0,Math.min(i,rows.length-1));draw()}
  function signals(s){
    const activity={fifo:s.enqueues||s.capture,input:s.capture||s.pending||s.prepare||s.commit||s.skip||s.specialTrigger,map:s.create||s.open||s.rebirth||s.install||s.grant||s.completions||s.retFire,
      lut:s.read||s.weightReq,tg:s.read||s.install,order:units.some(u=>s[u+'Cand']),credit:s.wait||s.grant||s.creditRx,ack:s.acks||s.completions||s.skip||s.brPair||s.weightPair,
      rmem:s.rmemReturn,retire:s.canRetire||s.retValid,observe:s.debugStop||s.exception||s.traceEvents||s.hist};
    const waits={rmem:s.endDone&&!s.rmemOK,credit:s.wait&&!s.eligible,ack:(s.muCore!==s.muDsa)||(s.vuCore!==s.vuDsa)};
    for(const u of units){activity[u]=s[u+'Load']||s[u+'Valid'];waits[u]=s[u+'Valid']&&!s[u+'Ready']}
    return {activity,waits};
  }
  function brief(id,s){
    if(id==='dte'&&(s.pickBypass||s.pickWeight))return s.pickWeight?'选中 Weight Load':'选中独立 DataIn';
    if(id==='input'&&(s.skip||s.candidateLoad))return '候选 '+s.candidateLoad+' · Skip 0x'+s.skipMask.toString(16);
    if(id==='lut'&&s.mode===3)return 'Weights · 请求 '+s.weightReq;
    if(units.includes(id))return s[id+'Hold']?'HOLD · T'+s[id+'Tid']+' · ready '+s[id+'Ready']:'IDLE';
    return {fifo:'VC0 · '+s.depth+'/2 项',input:'Pending '+s.pending+' · Prepare '+s.prepare,map:s.live?'T'+s.tid+' · '+stateNames[s.state]:'槽位空闲',
      lut:'PID 15 · VC'+s.routeVc,tg:s.read?'查 TID '+s.target:'无有效查表',order:'允许 '+s.allow,credit:'右向 '+s.right+' · grant '+s.grant,
      ack:'完成 '+fmt('completions',s.completions),rmem:'待还 '+s.remaining,retire:'Hold '+s.retValid+' · 握手 '+s.retFire,observe:'事件 '+fmt('traceEvents',s.traceEvents)}[id];
  }
  function buildMarks(){
    const result=[];const add=(i,node,label)=>result.push({i,node,label});
    for(let i=0;i<rows.length-1;i+=2){
      const s=rows[i],after=i+1;
      const first=(condition,node,label)=>{if(condition&&!result.some(m=>m.label===label))add(i,node,label)};
      first(s.enqueues===15,'fifo','四 VC 同时入队');first(s.skipLane&&s.capture,'fifo','专用 Skip 被接收');
      if(s.skip)first(true,'input',(s.candidateLoad?'候选 + ':'')+'Skip 0x'+s.skipMask.toString(16));
      first(s.candidateLoad&&(s.p2p||s.bcast)&&s.reissue,'input','Reissue 发出候选');
      first(s.pickBypass,'dte','独立 DataIn 仲裁');first(s.open,'map','自启动开槽');first(s.rebirth,'map','槽位重生');
      first(s.pickWeight,'dte','选中装权');first(s.brPair,'ack','B/R 回执配对');first(s.weightPair,'ack','独立额度返还');
      first(s.pendingPid&&s.inherit&&s.read,'tg','继承新 PID');first(s.creditRx&&s.rightMatch,'credit','UID 归还匹配');
      first(s.pidFault,'observe','PID 失配');first(s.timeout,'observe','超时');first(s.breakHit,'observe','断点命中');
      first(s.repeatAck,'observe','重复 ACK');first(s.release,'observe','恢复');first(s.hist,'observe','延迟分桶');
      first(s.traceOut&1,'observe','Trace 通道 0 有效');
      if(s.enqueue)add(after,'fifo','Trigger 入队');
      if(s.dequeue)add(after,'input','入口出队');
      if(s.create)add(after,'map','UID 建槽');
      if(s.install)add(after,'tg','安装 T'+s.target);
      if(s.grant)add(after,'credit','方向授权');
      for(const u of units)if(s[u+'Fire'])add(after,u,u.toUpperCase()+' 接收 T'+s[u+'Tid']);
      if(s.muCoreN&&!result.some(m=>m.label==='MU 等 DSA'))add(i,'ack','MU 等 DSA');
      if(s.vuDsaN&&!result.some(m=>m.label==='VU 等 Core'))add(i,'ack','VU 等 Core');
      if(s.muPair||s.vuPair)add(after,'ack',(s.muPair?'MU':'VU')+' 双 ACK 配对');
      if(s.endDone&&!s.rmemOK&&!result.some(m=>m.label==='等待 RMEM'))add(i,'rmem','等待 RMEM');
      if(s.rmemReturn)add(after,'rmem','RMEM 归还');
      if(s.retLoad)add(after,'retire','锁存退休 UID');
      if(s.retFire)add(after,'retire','Router 接收退休');
    }
    return result.sort((a,b)=>a.i-b.i);
  }
  function describe(id,s){
    if(id==='input'&&s.skip)return '本沿写入 Skip 位图 0x'+s.skipMask.toString(16)+'。DTE DataIn 候选装载 = '+s.candidateLoad+'，入口额度返还 = '+s.refund+'。';
    if(id==='input'&&s.mode===2)return 'Self-start 使用独立 DataIn 候选送往 DTE 仲裁。主链槽位的 UID 和独立命令可分别跟踪。';
    if(units.includes(id))return s[id+'Valid']&&!s[id+'Ready']?'命令已锁存，执行端 ready 为 0，Hold 保持载荷。':blocks[id][5];
    if(id==='ack'&&s.muCoreN&&!s.muDsa)return 'MU 的 Core 回执已进入 FIFO，DSA 队首尚未有效，当前不能配对。';
    if(id==='ack'&&s.vuDsaN&&!s.vuCore)return 'VU 的 DSA 回执已进入 FIFO，Core 队首尚未有效，当前不能配对。';
    if(id==='rmem'&&s.endDone&&!s.rmemOK)return '任务完成位已经齐全；RMEM 仍有待还计数，队首不能装入退休 Hold。';
    return blocks[id][5];
  }
  function circuit(id,s){
    if(id==='dte'&&(s.mode===2||s.mode===3))return [['旁路 / 装权选中',s.pickBypass+' / '+s.pickWeight],['独立链 / PC',s.independent+' / '+fmt('pc',s.dtePc)],['valid / ready',s.dteValid+' / '+s.dteReady]];
    if(id==='input'&&s.mode===2)return [['独立触发',s.specialTrigger],['候选有效 / 旁路',s.cand+' / '+s.bypass],['DTE 选中旁路',s.pickBypass]];
    if(id==='input'&&(s.p2p||s.bcast||s.skip))return [['本半拍 LUT 解码',s.p2p?'P2P':s.bcast?'Broadcast':'—'],['Pending Reissue / 新候选',s.reissue+' / '+s.candidateLoad],['Skip TID 位图','0x'+s.skipMask.toString(16)],['返还入口额度',s.refund]];
    if(id==='lut'&&s.mode===3)return [['运行模式','Weights'],['入口握手',s.weight],['请求有效',s.weightReq]];
    if(id==='ack'&&(s.mode===2||s.mode===3))return [['B/R 对齐',s.brPair],['独立额度返还',s.weightPair],['入口归还位图',s.ingressReturn]];
    if(units.includes(id))return [['装载命令',s[id+'Load']],['保持寄存器',s[id+'Hold']?'HOLD':'IDLE'],['接口采样',s[id+'Valid']+' ∧ '+s[id+'Ready']+' = '+s[id+'Fire']]];
    switch(id){
      case 'fifo':return [['入队 / 出队',s.enqueue+' / '+s.dequeue],['双项存储','读 @'+s.rd+' · 写 @'+s.wr],['沿后更新依据','占用 '+s.depth+'，净变化 '+(s.enqueue-s.dequeue)]];
      case 'input':return [['捕获到 Pending',s.capture+' / '+s.pending],['Prepare 有效 / 命中',s.prepare+' / '+s.hit],['提交且未命中',s.commit+' ∧ '+(1-s.hit)+' = '+s.create]];
      case 'map':return [['定位槽位','SID 0 · '+(s.live?'UID '+s.uid:'无效')],['当前任务','T'+s.tid+' · '+stateNames[s.state]],['已完成 TID 位图',fmt('doneMap',s.doneMap)]];
      case 'lut':return [['末任务行','PID '+s.staticPid],['按 PID 选路','使能 '+s.enabled+' · 方向 '+s.flow],['配置捕获后的方向缓存',s.cached+' · VC'+s.routeVc]];
      case 'tg':return [['有效 token 查表',s.read?'T'+s.target:'无有效读'],['PID / 新额度',s.read?s.finalPid+' / '+s.needs:'—'],['提交到槽位',s.install]];
      case 'order':return [['队首 / 本槽有效',s.head+' / '+s.live],['较老阻塞位图',fmt('older',s.older)],['本槽放行',s.allow]];
      case 'credit':return [['仍需方向 ∩ 可用方向',s.need+' & '+s.available],['本槽请求 / 资格',s.wait+' / '+s.eligible],['单槽授权',s.grant],['右向计数器',s.right]];
      case 'ack':return [['Core / DSA 队首','MU '+s.muCore+'/'+s.muDsa+' · VU '+s.vuCore+'/'+s.vuDsa],['配对出队','MU '+s.muPair+' · VU '+s.vuPair],['提交给 Stream Map',fmt('completions',s.completions)]];
      case 'rmem':return [['匹配的归还',s.rmemReturn],['槽位待还计数',s.remaining],['退休条件就绪',s.rmemOK]];
      case 'retire':return [['到 End / RMEM 就绪',s.endDone+' / '+s.rmemOK],['Head 合格 / 装载',s.canRetire+' / '+s.retLoad],['Hold / Router 就绪',s.retValid+' / '+s.routerReady],['本沿握手条件',s.retFire]];
      default:return [['原始事件',fmt('traceEvents',s.traceEvents)],['Trace 出口',s.traceOut],['调试停机 / 异常',s.debugStop+' / '+s.exception]];
    }
  }
  function draw(){
    const s=rows[pos],pre=pos%2?rows[pos-1]:null,{activity,waits}=signals(s);
    const now=marks.filter(m=>m.i===pos);
    const likely=now.at(-1)?.node||Object.keys(waits).find(k=>waits[k])||
      ['retire','credit','ack','dte','mu','vu','tg','map','input','fifo'].find(k=>activity[k])||(s.live?'map':'fifo');
    if(follow)selected=likely;
    for(const g of nodes){const id=g.dataset.wholeNode;g.dataset.activity=waits[id]?'wait':activity[id]||now.some(m=>m.node===id)?'active':'idle';g.setAttribute('aria-pressed',String(id===selected));g.lastElementChild.textContent=brief(id,s)}
    const levels={...s,rmemOK:s.live&&s.endDone&&s.rmemOK,normalCand:s.cand&&!s.bypass,bypassPath:s.cand&&s.bypass,pidWrite:s.pendingPid&&!rows[Math.max(0,pos-1)].pendingPid,dequeue:s.capture||s.specialTrigger||s.weight,dteAck:s.acks&3,muAck:s.acks&12,vuAck:s.acks&48};
    get('[data-candidate-pulse]').classList.toggle('on',Boolean(s.candidateLoad));
    for(const w of wires)w.classList.toggle('on',Boolean(levels[w.dataset.wire]));
    get('[data-clock]').textContent='第 '+((pos>>1)+1)+' 拍 · 上升沿'+(pos%2?'后':'前');
    const located=catalog[focus];
    get('[data-story]').textContent=located&&located.sample===pos?'分支采样 · '+located.label:now.length?now.map(m=>m.label).join(' · '):blocks[likely][2]+'　'+brief(likely,s);
    get('[data-run]').textContent=playing?'暂停':pos===rows.length-1?'从头播放':'播放';slider.value=pos;
    get('[data-prev]').disabled=!pos;get('[data-next]').disabled=pos===rows.length-1;
    for(const b of events.children)b.setAttribute('aria-current',String(+b.dataset.jump===pos));
    const [, ,title,sub,source,,keys]=blocks[selected],opened=detail.querySelector('details')?.open;
    const value=k=>pre&&pre[k]!==s[k]?fmt(k,pre[k])+' → '+fmt(k,s[k]):fmt(k,s[k]);
    const inspect=Object.entries(trace.fields).filter(([,f])=>f.module===selected);
    const flow=circuit(selected,s).map(([label,v])=>'<span>'+label+'<b>'+v+'</b></span>').join(selected==='observe'?'':'<i>→</i>');
    const branch=catalog[focus];
    detail.innerHTML='<header><strong>'+title+' · '+sub+'</strong><button type="button" class="btn" data-follow-node>'+ (follow?'正在跟随任务':'恢复跟随任务')+'</button></header>'+(branch?'<p class="ts-branch-note"><b>'+branch.label+'</b> · '+(branch.sample>=0?'已采样':'结构已核对，当前场景的波形仅供参照')+'<br>'+branch.description+'</p>':'')+'<p>'+describe(selected,s)+'</p><div class="ts-whole-logic">'+flow+'</div>'+
      '<details'+(opened?' open':'')+'><summary>字段、位宽与 RTL 位置</summary><div><table><thead><tr><th>字段</th><th>位宽</th><th>当前值 / 沿前 → 沿后</th><th>探针</th></tr></thead><tbody>'+inspect.map(([k,f])=>'<tr><td>'+f.label+'</td><td>'+f.width+'</td><td>'+value(k)+'</td><td><code>'+escapeHtml(f.signal)+'</code></td></tr>').join('')+'</tbody></table></div></details><small>'+source+' · RTL '+trace.revision.slice(0,12)+'</small>';
    detail.querySelector('button').onclick=()=>{follow=true;focus=-1;draw()};
  }
  function change(){
    stop();focus=-1;const index=+get('[data-chain]').value,scenario=trace.scenarios[index];
    rows=recordings[index];
    get('[data-context]').textContent=(scenario.name.includes('Self-start')?'独立 UID 43 · 主链回执 UID 55':scenario.name.includes('四 VC')?'入口 UID 43–46':scenario.name.includes('Weights')?'Weights · 入口 VC0':'激励 UID 43')+' · 槽位探针 SID 0 · '+(index<2?'全链至退休':'定向功能片段');
    marks=buildMarks();pos=0;follow=true;slider.max=rows.length-1;
    events.innerHTML=marks.map(m=>'<button type="button" class="btn" data-jump="'+m.i+'" data-target="'+m.node+'">'+m.label+'</button>').join('');draw();
  }
  function tick(){timer=setTimeout(()=>{if(!panel.isConnected){stop();return}pos++;if(pos===rows.length-1)stop();draw();if(playing)tick()},+get('[data-speed]').value)}
  get('[data-run]').onclick=()=>{if(playing)stop();else{if(pos===rows.length-1)pos=0;playing=true;tick()}draw()};
  get('[data-prev]').onclick=()=>at(pos-1);get('[data-next]').onclick=()=>at(pos+1);slider.oninput=()=>at(+slider.value);
  events.onclick=e=>{const b=e.target.closest('[data-jump]');if(b){focus=-1;follow=false;selected=b.dataset.target;at(+b.dataset.jump)}};
  for(const g of nodes){g.onclick=()=>{if(rows.length)choose(g.dataset.wholeNode)};g.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();g.onclick()}}}
  get('[data-chain]').onchange=change;
  async function load(){
    controls.forEach(c=>c.disabled=true);
    try{const res=await fetch('/api/ts-blueprint',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({example:'ts-whole'})});
      if(!res.ok)throw Error('载入失败（HTTP '+res.status+'）');trace=await res.json();
      const keys=Object.keys(trace.fields);
      recordings=trace.scenarios.map(sc=>sc.samples.map(values=>Object.fromEntries(keys.map((k,i)=>[k,values[i]]))));
      catalog=features.map(([id,label,description,source,name,witness],n)=>{
        const fixture=trace.scenarios.findIndex(sc=>sc.name===name);
        const sample=fixture<0?-1:recordings[fixture].findIndex(witness);
        return {id,label,description,source,n,fixture,sample};
      });
      get('[data-chain]').innerHTML=trace.scenarios.map((sc,i)=>'<option value="'+i+'">'+escapeHtml(sc.name)+'</option>').join('');
      showIndex();controls.forEach(c=>c.disabled=false);change()}
    catch(e){get('[data-story]').textContent=e.message+' ';const retry=document.createElement('button');retry.textContent='重试';retry.onclick=load;get('[data-story]').append(retry)}
  }
  load();
}
