"""Build a pin-level interactive driver against a pinned TS checkout and Icarus runtime."""
from pathlib import Path
import re
import json
import os
import subprocess
import sys

root=Path(sys.argv[1]).resolve()
groups=json.loads((Path(__file__).parent/'ts-wave-signals.json').read_text(encoding='utf-8'))
taps=['clk']+[signal for group in groups.values() for signal in group]
assert len(taps)<=32 and len(set(taps))==len(taps)
packed='{'+','.join('dut.'+s for s in reversed(taps))+'}'
rtl=root/'rtl/ai_core/rtl'
top=(rtl/'ts/src/task_scheduler_top.v').read_text().split('module task_scheduler_top #(',1)[1].split('\n);',1)[0]
ports=re.findall(r'^\s*(input|output)\s+wire\s+(?:(\[[^\n]+?\])\s*)?(\w+)\s*,?\s*(?://.*)?$',top,re.M)
assert len(ports)==len(re.findall(r'^\s*(?:input|output)\s',top,re.M))
bench=['`timescale 1ns/1ps','`include "ts_global_define.vh"','module bench;']
for io,width,name in ports:
    bench.append('{} {} {}{};'.format('reg' if io=='input' else 'wire',width,name,' = 0' if io=='input' else ''))
bench.append('task_scheduler_top dut ('+', '.join('.{0}({0})'.format(name) for _,_,name in ports)+');')
bench.append('wire [31:0] pulses='+packed+'; reg [31:0] low_sample,high_sample;')
bench.append("""
task tick; begin #4; clk=1; #4; clk=0; #2; end endtask
task wr(input integer addr,input reg [31:0] value); begin
 psel=1; pwrite=1; paddr=addr; pwdata=value; penable=0; tick;
 penable=1; #1; if(pready!==1 || pslverr!==0) $fatal(1,"APB"); tick;
 psel=0; pwrite=0; penable=0;
end endtask
integer fp,uid,pid,dir,vc,chain,ntask,i,unit_id,frame,ack,tid,cyc;
initial begin
 fp=32'h80000000;
 if ($fscanf(fp,"%d %d %d %d %d",uid,pid,dir,vc,chain)!=5) $fatal;
 rst_n=1; #1; rst_n=0; repeat(3) tick; rst_n=1; tick;
 ntask=chain==2?4:3;
 wr('h208,1); wr('h200,'h4000);
 for(i=0;i<ntask;i=i+1) begin
   unit_id=(i==0 || i==ntask-1)?0:((chain==1 || i==2)?2:1);
   wr(i*8,(i+1)*'h1000);
   wr(i*8+4,32'h80000000 | unit_id | (unit_id==0?4:8) |
       (i==ntask-1?((1<<23)|(pid<<15)|(chain==3?48:16)):0));
 end
 wr('h400,16); wr('h400+4*pid,128+(vc<<5)+dir); wr('h214,1); repeat(3) tick;
 cyc=0;
 while($fscanf(fp,"%d",frame)==1) begin
   cyc=cyc+1;
   r2t_trigger_valid=frame[0]; r2t_trigger_uid=uid; r2t_trigger_pid=0;
   dtecore2ts_task_ready=frame[1]; mucore2ts_task_ready=frame[1]; vucore2ts_task_ready=frame[1];
   tid=frame[5:4]; ack=frame[3:2];
   unit_id=(tid==0 || tid==ntask-1)?0:((chain==1 || tid==2)?2:1);
   r2ts_credit_ns_valid=frame[6]; r2ts_credit_w_valid=frame[7]; r2ts_credit_e_valid=frame[8];
   r2ts_credit_ns_uid=uid; r2ts_credit_w_uid=uid; r2ts_credit_e_uid=uid;
   rmem2ts_credit_done_uid=uid; rmem2ts_credit_done_valid=frame[9];
""")
for code,unit in enumerate(('dte','mu','vu')):
    for kind,prefix in ((1,unit+'core2ts_done'),(2,unit+'2ts_done')):
        bench.append(f'{prefix}_valid=(ack=={kind} && unit_id=={code}); {prefix}_tid=tid; {prefix}_uid=uid;')
        if kind==1:
            bench.append(f'{prefix}_pid=(unit_id==0 && tid==ntask-1)?pid:0;')
        if code==0:
            bench.append(f'{prefix}_dte_io_type=tid==ntask-1; {prefix}_vcid=tid==ntask-1?vc:0;')
bench.append("""
   #1;
   $write("T %0d %b %b %b %h %h",cyc,r2t_trigger_valid[0]&r2t_trigger_ready[0],t2r_credit_release_valid,ts2cs_except_valid,t2r_credit_release_uid,dut.credit_grant_valid);
""")
for unit in ('dte','mu','vu'):
    port='ts2'+unit+'core_task_'
    bench.append('$write(" %b %h %h %h %h %h %h",'+','.join(port+field for field in ('valid','tid','uid','streamid','pid','pc','vcid'))+');')
bench.append("""
   low_sample=pulses; #4; clk=1; #4; high_sample=pulses; clk=0; #2;
   $display(" %h %h %h %h %h %h %h",dut.map_entry_valid,dut.map_current_tid[5:0],dut.map_task_state[2:0],dut.map_completion_bitmap[3:0],dut.debug_direction_credit,low_sample,high_sample);
 end
 $finish;
end
endmodule
""")
tb=root/'ts_blueprint_tb.sv'
tb.write_text('\n'.join(bench))
files=[rtl/'ts'/s for s in (rtl/'ts/src/filelist.f').read_text().splitlines() if s.endswith('.v')]
files += [rtl.parent/'flist'/s for s in (rtl/'trace/trace_core.f').read_text().splitlines() if s.endswith('.v')]
files=[p.resolve() for p in files]
subprocess.run([str(root/'usr/bin/iverilog'),'-B',str(root/'usr/lib64/ivl'),'-g2012','-I',str(rtl/'ts/include'),
                '-s','bench','-o',str(root/'ts.vvp'),str(tb)]+list(map(str,files)),check=True)
observe={'entries':(16,'map_entry_valid'),'tid':(6,'map_current_tid[5:0]'),'state':(3,'map_task_state[2:0]'),
         'done':(4,'map_completion_bitmap[3:0]'),'credit':(15,'debug_direction_credit'),'grant':(16,'credit_grant_valid')}
decl=[f'{io} wire {width} {name}' for io,width,name in ports]
decl.extend(f'output wire [{w-1}:0] lab_{name}' for name,(w,_) in observe.items())
decl.append('output wire [31:0] lab_pulses')
wrapper=root/'ts_lab.v'
wrapper.write_text('`include "ts_global_define.vh"\nmodule ts_lab(\n'+',\n'.join(decl)+'\n);\ntask_scheduler_top dut ('+
                   ','.join('.{0}({0})'.format(name) for _,_,name in ports)+');\n'+
                   '\n'.join(f'assign lab_{name}=dut.{signal};' for name,(_,signal) in observe.items())+'\nassign lab_pulses='+packed+';\nendmodule\n')
env=dict(os.environ,VERILATOR_ROOT=str(root/'usr/share/verilator'))
# EPEL's Verilator predates the UNUSEDSIGNAL lint label. Only translate lint comments.
compat=root/'lint-compat'
compat.mkdir(exist_ok=True)
for i,path in enumerate(files):
    original=path.read_text()
    translated=re.sub(r'(/\*\s*verilator lint_(?:on|off) )UNUSEDSIGNAL(\s*\*/)',r'\1UNUSED\2',original)
    if translated!=original:
        files[i]=compat/path.name
        files[i].write_text(translated)
subprocess.run([str(root/'usr/bin/verilator_bin'),'--cc','--exe','--top-module','ts_lab','-Wno-fatal',
                '-I'+str(rtl/'ts/include'),str(wrapper)]+list(map(str,files))+[str(root/'ts-blueprint-driver.cpp')],
               cwd=root,env=env,check=True)
subprocess.run(['nice','-n','15','make','-C','obj_dir','-f','Vts_lab.mk','-j1','OPT_FAST=-O1','OPT_SLOW=-O0'],
               cwd=root,env=env,check=True)
