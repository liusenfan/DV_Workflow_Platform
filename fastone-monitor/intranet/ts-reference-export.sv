// Offline fixture for the fixed single-stream NORMAL experiments. The functions
// under test are imported from the verification repository without modification.
`include "ts_common_pkg.sv"
`include "apb_if.sv"
`include "dte_if.sv"
`include "mu_if.sv"
`include "vu_if.sv"
`include "router_if.sv"
`include "router_pkg.sv"
`include "apb_pkg.sv"
`include "dte_pkg.sv"
`include "mu_pkg.sv"
`include "vu_pkg.sv"
`include "reg_pkg.sv"
`include "ts_ref_pkg.sv"
module ref_export;
    import uvm_pkg::*;
    import ts_common_pkg::*;
    import ts_ref_pkg::*;
    ts_reference m;
    ts_case_view view;
    ts_stream_state s;
    ts_task_cfg_t task_cfg;
    ts_event e;
    int fd, n, count;
    initial begin
        m=new("ref",null); view=new("cfg"); m.cfg=view; s=new;
        if(!m.printer.open_log(-1)) $fatal(1,"ref logs");
        m.stream_table.push_back(s);
        fd=$fopen("oracle.tsv","w");
        if(!fd) $fatal;
        for(int d=0;d<32;d++)
            $fdisplay(fd,"D %0d %0d",d,route_credit_directions(d));
        for(int chain=0;chain<4;chain++)begin
            n=chain==2?4:3;
            view.scenario_cfg.task_num=n; view.scenario_cfg.stream_num=1;
            view.scenario_cfg.tasks.delete();
            for(int t=0;t<n;t++)begin
                task_cfg='0; task_cfg.valid=1; task_cfg.pc=(t+1)*4096; task_cfg.last=t==n-1;
                task_cfg.send_unit=(t==0||t==n-1)?0:((chain==1||t==2)?2:1);
                task_cfg.recv_unit=task_cfg.send_unit==0?TS_DSA_ONLY:TS_CORE_AND_DSA;
                task_cfg.dte_op=t==n-1?(chain==3?3:1):0;
                view.scenario_cfg.tasks.push_back(task_cfg);
            end
            for(int pid=1;pid<=63;pid++)for(int vc=0;vc<4;vc++)begin
                view.scenario_cfg.routes[0].valid=1;view.scenario_cfg.routes[pid].valid=1;
                view.scenario_cfg.routes[pid].vcid=vc;s.path_id[n-1]=pid;
                for(int t=0;t<n;t++)begin
                    s.uid=(pid*821+vc*17+t);s.sid=0;s.bound=1;
                    if(t!=n-1)s.path_id[t]=0;
                    e=m.expected_task(s,t);
                    if(e==null||e.uid!=s.uid||e.sid!=s.sid||!e.uid_valid) $fatal(1,"ref identity");
                    $fdisplay(fd,"T %0d %0d %0d %0d %0d %0d %0d %0d %0d %0d %0d %0d",chain,pid,vc,e.tid,e.unit_id,e.pc,e.pid,e.vcid,e.pid_valid,e.vcid_valid,view.scenario_cfg.tasks[t].recv_unit,task_is_reduce(view.scenario_cfg.tasks[t]));
                    count++;
                end
            end
            for(int t=0;t<n;t++)for(int order=0;order<2;order++)begin
                automatic int seen=0;
                s.accepted[t]=1;s.accepted_cfg[t]=view.scenario_cfg.tasks[t];
                s.core_seen[t]=0;s.dsa_seen[t]=0;s.complete[t]=0;
                e=m.expected_task(s,t);
                m.profiler_issues[m.profiler_key(e)]=e.copy_event();
                for(int k=0;k<2;k++)begin
                    automatic bit core=(order==k);
                    if(core&&s.accepted_cfg[t].recv_unit==TS_DSA_ONLY) continue;
                    e.kind=core?EV_CORE:EV_DSA;e.err=0;e.cycle=k+1;e.sample_time=k+1;
                    m.observe_done(e);seen|=core?1:2;
                    $fdisplay(fd,"A %0d %0d %0d %0d",chain,t,seen,s.complete[t]);
                end
                s.accepted[t]=0;
            end
            for(int t=0;t<=n;t++)for(int returns=0;returns<=1;returns++)begin
                s.bound=1;s.current_tid=t;s.reduce_total=(chain==3);s.reduce_issued=(chain==3);
                s.reduce_completed=(chain==3&&returns);
                $fdisplay(fd,"R %0d %0d %0d %0d",chain,t,returns,m.release_eligible(s));
            end
        end
        if(m.errors) $fatal(1,"unexpected reference errors %d",m.errors);
        $fclose(fd);
        $display("TS_REF_EXPORT_OK %0d",count);$finish;
    end
endmodule
