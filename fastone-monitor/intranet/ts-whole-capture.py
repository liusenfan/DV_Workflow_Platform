"""Capture and check directed TS branches using the pinned full-module RTL bench."""
import json
import subprocess
import sys
from pathlib import Path

build, out = (Path(p).resolve() for p in sys.argv[1:])
rtl = build / 'rtl/ai_core/rtl'
fields = {}


def group(module, prefix, rows):
    for row in rows.strip().splitlines():
        key, label, signal = row.split()
        fields[key] = dict(module=module, label=label, signal=prefix+signal)


group('fifo','dut.u_datain_channels.','''
enqueue 入队 enqueue[0]
dequeue 出队 dequeue[0]
depth VC0占用项数 g_channel[0].queued_r
rd 读指针 g_channel[0].read_ptr_r
wr 写指针 g_channel[0].write_ptr_r
inCredit VC0入口额度 g_channel[0].credit_r
headWord 当前读地址的载荷 g_channel[0].payload_r[dut.u_datain_channels.g_channel[0].read_ptr_r]
''')
group('input','dut.u_datain.','''
capture 接受入口 normal_capture_fire
pending Pending有效 datain_pending_valid_d
pendingUid Pending的UID datain_pending_uid_d
prepare Prepare有效 datain_prepare_valid_d
hit 已有UID匹配 datain_prepare_hit_d
commit Prepare提交 normal_commit_fire
create 创建槽位 datain_create_valid
cand DataIn候选有效 datain_candidate_valid_r
''')
group('map','dut.u_stream_map.','''
live SID0有效 entry_valid_r[0]
uid 槽位UID uid_r[0]
tid 当前TID current_tid_r[0]
state 任务状态 task_state_r[0]
mapPid 当前PID pid_r[0]
mapVc 当前VCID task_vcid_d[0]
doneMap 完成位图 completion_bitmap_r[0]
owned 已占方向 drct_used_r[0]
''')
group('lut','dut.u_task_lut.','''
flow PID15原始方向 router_flow_dir_r[15]
enabled PID15启用额度 router_credit_en_r[15]
routeVc PID15的VCID router_vcid_r[15]
staticPid 末任务路径PID task_path_id_r[ntask-1]
cached 末任务方向缓存 static_credit_drct_d[ntask-1]
pc 末任务PC task_pc_r[ntask-1]
''')
group('tg','dut.u_task_ctrl.g_task_generator[0].u_task_generator.','''
read TG查表有效 tg_lut_req_valid
target 目标TID tg_target_tid_d
inherit 继承PID tg_inherit_pid
finalPid 选定PID tg_selected_pid
needs 需新方向 tg_needs_credit
install 提交后继 tg_update_valid
''')
group('order','dut.u_issue_order.','''
head 队首SID head_ptr
older 阻塞本槽的老槽位 g_candidate[0].block_mask
allow 本槽允许下发 issue_allow[0]
''')
group('credit','dut.u_credit_ctrl.','''
wait 方向请求 map_credit_wait_valid[0]
need 所缺方向 map_credit_need_drct[2:0]
available 可用方向 credit_direction_available
eligible 具备授权资格 credit_eligible[0]
grant 本槽授权 credit_grant_valid[0]
right 右向余额 credit_count_r[2]
''')
for unit in ('dte','mu','vu'):
    group(unit,'dut.u_'+unit+'_arbiter.',f'''
{unit}Cand 本槽候选 {unit}_{'stream_' if unit=='dte' else ''}candidate_bitmap[0]
{unit}Load 命令装载 {unit}_task_hold_load
{unit}Hold HOLD状态 {unit}_arb_state_r
{unit}Valid 输出有效 ts2{unit}core_task_valid
{unit}Ready 执行端就绪 {unit}core2ts_task_ready
{unit}Fire 握手条件 {unit}_raw_accept
{unit}Uid 命令UID ts2{unit}core_task_uid
{unit}Tid 命令TID ts2{unit}core_task_tid
{unit}Pc 命令PC ts2{unit}core_task_pc
''')
td='dut.u_task_ctrl.u_task_done.'
for idx, unit in enumerate(('mu','vu')):
    group('ack',td+f'gen_td_ack_pair[{idx}].',f'''
{unit}CoreN {unit.upper()}的Core队列占用 u_core_ack_fifo.count_r
{unit}DsaN {unit.upper()}的DSA队列占用 u_dsa_ack_fifo.count_r
{unit}Core {unit.upper()}的Core队首有效 core_head_valid
{unit}Dsa {unit.upper()}的DSA队首有效 dsa_head_valid
{unit}Pair {unit.upper()}配对出队 pair_fire
''')
group('ack',td,'''
acks 到达的主任务ACK ack_main_valid
completions 按通道提交完成 td_completion_valid
''')
group('rmem','dut.u_stream_map.','''
remaining 待还RMEM数量 reduce_remaining_r[0]
rmemOK RMEM已全部归还 map_rmem_complete[0]
rmemReturn UID匹配的归还 td2sm_rmem_return_valid
''')
group('retire','dut.u_stream_map.','''
endDone 到末任务均已完成 head_through_end_complete
pinned 入口占用队首 datain_head_pinned
canRetire 队首可退休 head_retire_eligible
retLoad 装载退休寄存器 retire_hold_load
retValid 退休寄存器有效 retire_hold_valid_r
retUid 退休寄存器UID retire_hold_uid_r
routerReady Router就绪 router2sm_retire_ready
retFire 退休握手 retire_fire
''')
group('observe','dut.','''
debugStop 调试停机 debug_stop
exception 异常上报 ts2cs_except_valid
traceEvents 原始Trace事件位图 trace_event_valid
traceOut Trace出口有效 ts2tracecrossbar_atvalid_o
hist 延迟直方图增量 profile_hist_inc
''')
group('input','dut.','''
p2p 命中P2P datain_lut_rsp_is_p2p
bcast 命中Broadcast datain_lut_rsp_is_broadcast
reissue Pending的Reissue u_datain.datain_pending_reissue_d
skip 写Skip位图 datain2td_skip_valid
skipMask Skip的TID位图 datain2td_task_skip_mask
refund 跳过IN归还入口额度 datain_skip_credit_valid
candidateLoad 装入DataIn候选 u_datain.candidate_load
bypass 独立旁路候选 datain2dte_cand_bypass
specialTrigger 独立触发被接受 datain_special_trigger_valid
''')
group('fifo','dut.','''
enqueues 四路同时入队位图 u_datain_channels.enqueue
lane 当前出队VC ingress_vcid
skipLane 出队来自专用Skip入口 ingress_is_skip_lane
''')
group('lut','dut.','''
mode 生效模式 u_task_lut.runtime_mode_r
weight 装权触发握手 u_task_lut.weight_load_trigger_fire
weightReq 已锁存的装权请求 weight_load_req_valid
''')
group('map','dut.u_stream_map.','''
open 特殊模式开槽 special_open_event
rebirth 特殊队首重生 special_rebirth_event
bound UID已绑定 uid_valid_r[0]
pendingPid 新PID待继承 pid_pending_r[0]
entries 所有槽位有效位图 map_entry_valid
''')
group('dte','dut.','''
pickBypass 选中独立候选 u_dte_arbiter.dte_select_bypass
pickWeight 选中装权 u_dte_arbiter.dte_select_weight_load
independent 独立命令标志 ts2dtecore_task_chain_type
outPid 实际下发PID ts2dtecore_task_pid
outVc 实际下发VCID ts2dtecore_task_vcid
''')
group('ack','dut.','''
brPair B/R按身份配对 br_pair_valid
weightPair 非B/R独立回执配对 td_independent_credit_return
ingressReturn 按VC的入口返还 td_ingress_credit_return
''')
group('credit','dut.u_credit_ctrl.','''
creditRx 方向归还输入 credit_return_valid
rightMatch 右向归还匹配 g_credit_counter[2].direction_return
left 左向余额 credit_count_r[1]
ns 南北共享余额 credit_count_r[0]
''')
group('observe','dut.','''
pidFault PID未匹配 u_exception.pid_mismatch
faultLatch 致命异常锁存 local_fatal_stop
halt 外部停止 cs_halt
release 恢复脉冲 cs_release
timeout 超时触发 u_exception.timeout_valid
breakHit 断点命中 u_debug_ctrl.breakpoint_hit
repeatAck ACK重复位图 u_exception.ack_repetition
''')
bench=(build/'ts_blueprint_tb.sv').read_text()
bench=bench.replace('integer fp,','integer feature; integer fp,')
bench=bench.replace('%d %d %d %d %d",uid,pid,dir,vc,chain)!=5','%d %d %d %d %d %d",uid,pid,dir,vc,chain,feature)!=6')
bench=bench.replace("wr('h208,1)", "wr('h208,feature==8?4:1)")
bench=bench.replace('wr(i*8+4,', '''if(feature==6 && i==0) wr(i*8+4,32'h80800001);
   else if(feature==6) wr(i*8+4,0);
   else if(feature==17 && (i==1 || i==2)) wr(i*8+4,32'h80000034 | (pid<<15) | ((i==2)?(1<<23):0));
   else if(feature==9 && i==1) wr(i*8+4,32'h80004001);
   else if(feature>=1 && feature<=5 && i==0)
     wr(i*8+4,32'h80000004 | (15<<15) | (2<<8) | ((feature==3 || feature==4)?64:128));
   else wr(i*8+4,''')
bench=bench.replace("wr('h214,1)", """wr('h400+4*17,128+(1<<5)+4);
 if(feature==13) begin
   wr('h1000,32'h00100008); wr('h1004,32'h00400020);
   wr('h2000,'h7fff); cs2ts_trace_en=1; tracecrossbar2ts_atready_i=15;
 end
 if(feature==14) begin wr('h3008,0); wr('h3000,1); end
 if(feature==15) begin wr('ha00,3); wr('h900,1); end
 wr('h214,feature==6?2:(feature==7?3:1))""")
bench=bench.replace('tid=frame[5:4];','''r2t_trigger_reissue=(feature==2 || feature==4);
   if(feature>=1 && feature<=5) r2t_trigger_pid=15;
   if(feature==5) begin r2t_skip_valid=frame[0]; r2t_trigger_valid=0; r2t_skip_uid=uid; r2t_skip_pid=15; end
   if(feature==8) begin r2t_trigger_valid=frame[0]?15:0; r2t_trigger_uid={16'd46,16'd45,16'd44,16'd43}; end
   if(feature==10) r2t_trigger_pid=9;
   if(feature==11) cs_halt=frame[10];
   tid=frame[5:4];''')
bench=bench.replace('   #1;\n   $write("T ','''   if(feature==6 || feature==7) begin
     dtecore2ts_done_chain_type=1; dte2ts_done_chain_type=1;
     if(feature==6 && frame[11]) begin mucore2ts_done_valid=1; mucore2ts_done_tid=0; mucore2ts_done_uid=55; end
   end
   if(feature==9) mucore2ts_done_pid=17;
   if(feature==12 && frame[10]) r2ts_credit_e_uid=17;
   if(feature==17 && tid==1 && ack==2) begin
     mu2ts_done_valid=0; dte2ts_done_valid=1; dte2ts_done_dte_io_type=1; dte2ts_done_vcid=vc;
   end
   #1;
   $write("T ''')
exprs=[f['signal'] for f in fields.values()]
def display(tag,fmt,expressions):
    return '$display("'+tag+' '+' '.join([fmt]*len(expressions))+'",'+','.join(expressions)+');'
bench=bench.replace('initial begin\n fp=', 'task snap; begin '+display('S','%h',exprs)+' end endtask\ninitial begin\n '+display('W','%d',['$bits('+e+')' for e in exprs])+'\n fp=')
start=bench.index('   #1;\n   $write("T ')
bench=bench[:start]+'   #1; snap; #4; clk=1; #4; snap; clk=0; #2;\n end\n $finish;\nend\nendmodule\n'
tb=out/'whole_capture.sv'
tb.write_text(bench)
files=[rtl/'ts'/s for s in (rtl/'ts/src/filelist.f').read_text().splitlines() if s.endswith('.v')]
files += [rtl.parent/'flist'/s for s in (rtl/'trace/trace_core.f').read_text().splitlines() if s.endswith('.v')]
program=out/'whole_capture.vvp'
subprocess.run([str(build/'usr/bin/iverilog'),'-B',str(build/'usr/lib64/ivl'),'-g2012','-I',str(rtl/'ts/include'),
                '-s','bench','-o',str(program),str(tb),*(str(p.resolve()) for p in files)],check=True)
scenarios=[]
feature_names=['DataOut','Reduce','P2P · Reissue=0','P2P · Reissue=1','Broadcast · Reissue=0','Broadcast · Reissue=1',
               '专用 Skip 入口','Self-start · 独立 DataIn','Weights · 装权','四 VC 并发入口','Core ACK 更新 PID','PID 失配异常','外部 Halt / Resume','跨方向授权与 UID 归还',
               'Trace 出口与延迟分桶','主链下发断点','任务等待超时','重复 DTE 回执','多笔 Reduce 与方向复用']
for ordinal,name in enumerate(feature_names):
    feature=max(0,ordinal-1)
    chain=2 if ordinal==0 else 3 if ordinal==1 else 0
    last=3 if chain==2 else 2
    # Backpressure during DataIn. MU receives Core then DSA, VU in reverse order.
    frames=[1]+[0]*6+[2]*12
    for tid in range(last+1):
        if tid in (0,last):
            frames.append(2|8|(tid<<4))
        else:
            first,second=(4,8) if tid==1 else (8,4)
            frames += [2|first|(tid<<4),2,2,2|second|(tid<<4)]
        frames += [2]*12
    if chain==3: frames += [514]+[2]*10
    if 1<=feature<=5 or feature in (8,10):frames=[3]+[2]*20
    if feature in (6,7):frames=[3]+[2]*14+[6,2,10]+[2]*5+([2050]+[2]*5 if feature==6 else [])
    if feature==9:frames=[3]+[2]*14+[10]+[2]*14+[22]+[2]*15
    if feature==11:frames=[3]+[0]*7+[1024]*5+[0,2]+[2]*6
    if feature==12:frames += [1282,258,258,194,2,2]
    if feature in (14,15):frames=[3]+[2]*22
    if feature==16:frames=[3]+[2]*14+[10,2,10]+[2]*8
    if feature==17:frames=[3]+[2]*14+[10]+[2]*14+[26]+[2]*14+[42]+[2]*6+[514,2,514]+[2]*8
    direction=13 if feature==12 else 8
    stimulus=f'43 15 {direction} 2 {chain} {feature}\n'+'\n'.join(map(str,frames))+'\n'
    lines=subprocess.check_output([str(build/'usr/bin/vvp'),'-M',str(build/'usr/lib64/ivl'),str(program)],input=stimulus,text=True).splitlines()
    widths=list(map(int,next(l for l in lines if l.startswith('W ')).split()[1:]))
    assert len(widths)==len(fields) and all(widths)
    for f,w in zip(fields.values(),widths):f['width']=w
    samples=[]
    for line in lines:
        if line.startswith('S '):
            words=line.split()[1:]
            assert len(words)==len(fields)
            values=[None if any(c in v for c in 'xz') else int(v,16) for v in words]
            assert all(n is None or n<2**53 for n in values)
            samples.append(values)
    assert len(samples)==2*len(frames)
    rows=[dict(zip(fields,v)) for v in samples]
    if feature:
        pre=rows[::2]
        anyval=lambda k: any(s[k] for s in pre)
        if 1<=feature<=5:
            assert anyval('p2p' if feature in (1,2,5) else 'bcast'),name
            assert anyval('reissue')==(feature in (2,4)),name
            expected={1:5,2:0,3:4,4:0,5:5}[feature]
            assert {s['skipMask'] for s in pre if s['skip']}==({expected} if expected else set()),name
            assert anyval('candidateLoad')==(feature in (2,3,4)) and anyval('refund')==(feature==1),name
            assert anyval('dteFire')==(feature in (2,3,4)) and anyval('skipLane')==(feature==5),name
        elif feature in (6,7):
            assert any(s['independent'] and s['dteFire'] and s['dtePc']==0x4000 for s in pre),name
            if feature==6:assert anyval('open') and anyval('pickBypass') and anyval('brPair') and anyval('rebirth'),name
            else:assert anyval('weight') and anyval('pickWeight') and anyval('weightPair') and not anyval('create'),name
        elif feature==8:assert any(s['enqueues']==15 for s in pre) and {s['lane'] for s in pre if s['capture']}=={0,1,2,3},name
        elif feature==9:assert any(s['inherit'] and s['read'] and s['finalPid']==17 for s in pre) and any(s['dteFire'] and s['outPid']==17 and s['outVc']==1 for s in pre),name
        elif feature==10:assert anyval('pidFault') and anyval('faultLatch'),name
        elif feature==11:assert anyval('debugStop') and anyval('release') and anyval('dteFire'),name
        elif feature==12:assert any(s['grant'] and s['need']==7 for s in pre) and [s['rightMatch'] for s in pre if s['creditRx']==4]==[0,1,0],name
        elif feature==13:assert any(s['traceOut'] & 1 for s in pre) and anyval('hist'),name
        elif feature==14:assert anyval('breakHit') and anyval('debugStop'),name
        elif feature==15:assert anyval('timeout') and anyval('faultLatch'),name
        elif feature==16:assert anyval('repeatAck') and anyval('faultLatch'),name
        elif feature==17:
            assert max(s['remaining'] for s in pre)==2 and sum(s['rmemReturn'] for s in pre)==2 and anyval('retFire'),name
            assert sum(s['grant'] for s in pre)==1 and sum(s['dteFire'] for s in pre)==3,name
        assert feature in (10,15,16) or not anyval('faultLatch'),name
        scenarios.append(dict(name=name,samples=samples))
        print(name,'verified',len(frames),'cycles',flush=True)
        continue
    fired=[(u,row[u+'Tid']) for row in rows[::2] for u in ('dte','mu','vu') if row[u+'Fire'] and row[u+'Uid']==43]
    assert fired==([('dte',0),('mu',1),('vu',2),('dte',3)] if chain==2 else [('dte',0),('mu',1),('dte',2)]),fired
    assert all(any(s[k] for s in rows) for k in ['enqueue','dequeue','create','install','muCoreN','muPair','grant','retLoad'])
    assert any(s['dteValid'] and not s['dteReady'] for s in rows)
    if chain==2:assert any(s['vuDsaN'] for s in rows) and any(s['vuPair'] for s in rows)
    else:assert any(s['endDone'] and not s['rmemOK'] for s in rows) and any(s['rmemReturn'] for s in rows)
    retirees=[i for i,s in enumerate(rows) if not i%2 and s['retFire']]
    assert len(retirees)==1 and rows[retirees[0]]['retUid']==43 and not rows[retirees[0]+1]['live']
    scenarios.append(dict(name=name,samples=samples[:retirees[0]+2]))
    print(name,'retires at cycle',retirees[0]//2+1,'issues',fired)
doc=dict(revision='4dacda33f0649f8694ad226a887def8c79920ed2',fields=fields,scenarios=scenarios)
(out/'ts-whole.json').write_text(json.dumps(doc,ensure_ascii=False,separators=(',',':')))
