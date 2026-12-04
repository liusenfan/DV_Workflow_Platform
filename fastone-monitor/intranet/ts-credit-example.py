"""Capture the W1 two-UID DataOut example from the pinned TS blueprint bench."""
import json
import subprocess
import sys
from pathlib import Path

build, out = (Path(p).resolve() for p in sys.argv[1:])
rtl = build / 'rtl/ai_core/rtl'
lut = 'dut.u_task_lut.'
sm = 'dut.u_stream_map.'
credit = 'dut.u_credit_ctrl.'
arb = 'dut.u_dte_arbiter.'
tg = 'dut.u_task_ctrl.g_task_generator[k].u_task_generator.'
right = credit + 'g_credit_counter[2].'
fields = {}


def probe(key, width, expr):
    fields[key] = (width, expr)


probe('flow', 5, lut+'router_flow_dir_r[15]')
probe('enable', 1, lut+'router_credit_en_r[15]')
probe('routeVc', 2, lut+'router_vcid_r[15]')
probe('cached', 3, lut+'static_credit_drct_d[2]')
probe('attrPid', 8, lut+'task_path_id_r[2]')
lane = {'lookup': (1, 'tg_lut_req_valid'), 'target': (6, 'tg_target_tid_d'),
        'inherited': (1, 'tg_inherit_pid'), 'finalPid': (8, 'tg_selected_pid'),
        'route': (3, 'tg_credit_drct'), 'needs': (1, 'tg_needs_credit')}
declarations = []
for key, (width, signal) in lane.items():
    declarations.append(f'wire [{width-1}:0] obs_{key}[0:15];')
    probe(key, width, f'obs_{key}[slot]')
declarations.append('genvar k; for(k=0;k<16;k=k+1) begin: obs_lane')
for key, (_, signal) in lane.items():
    declarations.append(f'assign obs_{key}[k]={tg}{signal};')
declarations.append('end')
for key, width, signal in [('live',1,'entry_valid_r'),('uid',16,'uid_r'),('tid',6,'current_tid_r'),
                           ('pid',8,'pid_r'),('state',3,'task_state_r'),('vc',2,'task_vcid_d'),
                           ('used',3,'drct_used_r'),('wanted',3,'credit_drct_r'),('unit',2,'task_send_unit_r')]:
    probe(key,width,sm+signal+'[slot]')
probe('sid',4,'slot[3:0]')
probe('order',1,'dut.map_issue_order_allow[slot]')
probe('need',3,'dut.map_credit_need_drct[slot*3+:3]')
probe('request',1,credit+'map_credit_wait_valid[slot]')
probe('active',1,credit+'allocation_active')
probe('available',3,credit+'credit_direction_available')
probe('eligible',1,credit+'credit_eligible[slot]')
probe('grant',1,'dut.credit_grant_valid[slot]')
probe('balance',5,credit+'credit_count_r[2]')
probe('debtValid',1,right+'g_credit_uid[0].valid_r')
probe('debtUid',16,right+'g_credit_uid[0].uid_r')
probe('returned',1,right+'direction_return')
probe('debited',1,right+'direction_debit')
probe('candidate',1,arb+'dte_stream_candidate_bitmap[slot]')
probe('load',1,arb+'dte_task_hold_load')
probe('hold',1,arb+'dte_arb_state_r')
for key,width,signal in [('valid',1,'valid'),('cmdUid',16,'uid'),('cmdTid',6,'tid'),('cmdSid',4,'streamid'),
                         ('cmdPid',8,'pid'),('cmdVc',2,'vcid'),('pc',32,'pc')]:
    probe(key,width,'ts2dtecore_task_'+signal)
probe('ready',1,'dtecore2ts_task_ready')
probe('fire',1,arb+'dte_raw_accept')
declarations += ['integer slot, ix;', 'task snap(input integer phase); begin',
                 'slot=0; for(ix=0;ix<16;ix=ix+1) if(dut.map_entry_valid[ix] && dut.u_stream_map.uid_r[ix]==43) slot=ix;',
                 '$display("S %0d %0d '+' '.join(['%h']*len(fields))+'",cyc,phase,'+
                 ','.join(expr for _,expr in fields.values())+'); end endtask']
bench=(build/'ts_blueprint_tb.sv').read_text()
bench=bench.replace('initial begin\n fp=', '\n'.join(declarations)+'\ninitial begin\n fp=')
bench=bench.replace('$fscanf(fp,"%d",frame)==1','$fscanf(fp,"%d %d",frame,uid)==2')
bench=bench.replace('r2ts_credit_e_uid=uid;', 'r2ts_credit_e_uid=42;')
start=bench.index('   #1;\n   $write("T ')
bench=bench[:start]+'   #1; snap(0); #4; clk=1; #4; snap(1); clk=0; #2;\n end\n $finish;\nend\nendmodule\n'
tb=out/'dataout_sample.sv'
tb.write_text(bench)
files=[rtl/'ts'/s for s in (rtl/'ts/src/filelist.f').read_text().splitlines() if s.endswith('.v')]
files += [rtl.parent/'flist'/s for s in (rtl/'trace/trace_core.f').read_text().splitlines() if s.endswith('.v')]
program=out/'dataout_sample.vvp'
subprocess.run([str(build/'usr/bin/iverilog'),'-B',str(build/'usr/lib64/ivl'),'-g2012','-I',str(rtl/'ts/include'),
                '-s','bench','-o',str(program),str(tb),*(str(p.resolve()) for p in files)],check=True)
first=[3]+[2]*20+[10]+[2]*14+[26,2,22]+[2]*14+[42]+[2]*15
second=[3]+[2]*20+[10]+[2]*14+[26,2,20]+[0]*12+[256]+[0]*8+[2]*4
stimulus='42 15 8 2 0\n'+''.join(f'{f} {u}\n' for u,seq in [(42,first),(43,second)] for f in seq)
output=subprocess.check_output([str(build/'usr/bin/vvp'),'-M',str(build/'usr/lib64/ivl'),str(program)],input=stimulus,text=True)
samples=[]
for line in output.splitlines():
    if not line.startswith('S '):continue
    _,cycle,phase,*words=line.split()
    assert len(words)==len(fields)
    samples.append(dict(cycle=int(cycle),phase=int(phase),**dict(zip(fields,[None if any(c in w for c in 'xz') else int(w,16) for w in words]))))
start=next(i for i,s in enumerate(samples) if s['uid']==43 and s['live'] and s['lookup'] and s['target']==2)
fire=next(i for i,s in enumerate(samples) if s['cmdUid']==43 and s['cmdTid']==2 and s['fire'] and s['phase']==0)
samples=samples[start:fire+2]
assert any(s['request'] and not s['eligible'] and s['balance']==0 and s['debtValid'] and s['debtUid']==42 for s in samples)
assert any(s['returned'] for s in samples)
assert any(s['grant'] and s['need']==4 and s['balance']==1 for s in samples)
assert any(s['valid'] and not s['ready'] and s['cmdUid']==43 and s['cmdTid']==2 for s in samples)
assert samples[-1]['state']==2 and samples[-1]['used']==4 and samples[-1]['debtUid']==43
doc={'revision':'4dacda33f0649f8694ad226a887def8c79920ed2','probes':{key:{'width':width,'signal':tg.replace('[k]','[SID]')+lane[key][1] if key in lane else expr} for key,(width,expr) in fields.items()},'samples':samples}
(out/'ts-credit-example.json').write_text(json.dumps(doc,separators=(',',':')))
print('Verified half-cycle samples:',len(samples),'cycles',samples[0]['cycle'],samples[-1]['cycle'],'SID',samples[-1]['sid'])
