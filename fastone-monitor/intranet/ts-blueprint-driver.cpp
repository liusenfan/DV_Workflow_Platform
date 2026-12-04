// Fixed pin-level laboratory for one NORMAL UID. No filesystem input from the web.
#include "Vts_lab.h"
#include <cstdio>

static void tick(Vts_lab& t) {
    t.clk=0; t.eval(); t.clk=1; t.eval(); t.clk=0; t.eval();
}
static bool write_apb(Vts_lab& t,unsigned addr,unsigned word) {
    t.psel=1; t.pwrite=1; t.paddr=addr; t.pwdata=word; t.penable=0; tick(t);
    t.penable=1; t.eval(); bool ok=t.pready && !t.pslverr; tick(t);
    t.psel=0; t.pwrite=0; t.penable=0; return ok;
}
#define SET_ACK(unit,id) \
    t.unit##core2ts_done_valid=(ack==1 && unit_id==id); \
    t.unit##core2ts_done_uid=uid; t.unit##core2ts_done_tid=tid; \
    t.unit##core2ts_done_pid=(id==0 && tid==ntask-1)?pid:0; \
    t.unit##2ts_done_valid=(ack==2 && unit_id==id); \
    t.unit##2ts_done_uid=uid; t.unit##2ts_done_tid=tid
#define ISSUE(unit) std::printf(" %x %x %x %x %x %x %x", \
    t.ts2##unit##core_task_valid,t.ts2##unit##core_task_tid,t.ts2##unit##core_task_uid, \
    t.ts2##unit##core_task_streamid,t.ts2##unit##core_task_pid,t.ts2##unit##core_task_pc,t.ts2##unit##core_task_vcid)

static unsigned unit_at(unsigned tid,unsigned ntask,unsigned chain) {
    if(tid==0 || tid==ntask-1) return 0;
    return chain==1 || tid==2 ? 2 : 1;
}
int main() {
    unsigned uid,pid,dir,vc,chain;
    if(std::scanf("%u %u %u %u %u",&uid,&pid,&dir,&vc,&chain)!=5) return 2;
    Verilated::randReset(0);
    Vts_lab t;
    t.clk=0; t.rst_n=1; t.eval(); t.rst_n=0; tick(t); tick(t); tick(t); t.rst_n=1; tick(t);
    unsigned ntask=chain==2?4:3;
    bool ok=write_apb(t,0x208,1) && write_apb(t,0x200,0x4000);
    for(unsigned i=0;i<ntask;++i) {
        unsigned unit=unit_at(i,ntask,chain);
        unsigned attr=0x80000000u | unit | (unit?8:4) | (i==ntask-1?((1u<<23)|(pid<<15)|(chain==3?48:16)):0);
        ok=ok && write_apb(t,i*8,(i+1)*0x1000) && write_apb(t,i*8+4,attr);
    }
    ok=ok && write_apb(t,0x400,16) && write_apb(t,0x400+4*pid,128+(vc<<5)+dir) && write_apb(t,0x214,1);
    if(!ok) return 3;
    tick(t);tick(t);tick(t);
    unsigned frame,cycle=0;
    while(std::scanf("%u",&frame)==1 && cycle<257) {
        unsigned tid=(frame>>4)&3,ack=(frame>>2)&3,unit_id=unit_at(tid,ntask,chain);
        t.r2t_trigger_valid=frame&1; t.r2t_trigger_uid=uid; t.r2t_trigger_pid=0;
        t.dtecore2ts_task_ready=t.mucore2ts_task_ready=t.vucore2ts_task_ready=(frame>>1)&1;
        t.r2ts_credit_ns_valid=(frame>>6)&1; t.r2ts_credit_w_valid=(frame>>7)&1; t.r2ts_credit_e_valid=(frame>>8)&1;
        t.r2ts_credit_ns_uid=t.r2ts_credit_w_uid=t.r2ts_credit_e_uid=uid;
        t.rmem2ts_credit_done_uid=uid;t.rmem2ts_credit_done_valid=(frame>>9)&1;
        SET_ACK(dte,0); SET_ACK(mu,1); SET_ACK(vu,2);
        t.dtecore2ts_done_dte_io_type=t.dte2ts_done_dte_io_type=(tid==ntask-1);
        t.dtecore2ts_done_vcid=t.dte2ts_done_vcid=(tid==ntask-1)?vc:0;
        t.eval();
        std::printf("T %u %x %x %x %x %x",++cycle,t.r2t_trigger_valid&t.r2t_trigger_ready,
                    t.t2r_credit_release_valid,t.ts2cs_except_valid,t.t2r_credit_release_uid,t.lab_grant);
        ISSUE(dte); ISSUE(mu); ISSUE(vu);
        unsigned low=t.lab_pulses;
        t.clk=1; t.eval(); unsigned high=t.lab_pulses;
        t.clk=0; t.eval();
        std::printf(" %x %x %x %x %x %x %x\n",t.lab_entries,t.lab_tid,t.lab_state,t.lab_done,t.lab_credit,low,high);
    }
    t.final();
}
