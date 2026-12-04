import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
// Reference exports are generated privately; load only when replay is requested.
const probes=JSON.parse(readFileSync(new URL('./ts-wave-signals.json',import.meta.url),'utf8'));

const binary=fileURLToPath(new URL('./ts-blueprint-sim',import.meta.url));
const units=['DTE','MU','VU'];
const references={
  '入口':['DataIn 接收 Router 请求，按 UID 建槽并提供 DTE 候选。','r2t_trigger_valid / ready','datain_channels.v、datain.v','PowerContext《TS 详设更新》DataIn；task_scheduler_top.v 第 457、677 行'],
  'Stream Map':['TG 安装后继。DataOut 需要新方向额度时等待授权；新版 MAS 的 REDUCE_WAIT 也要求满足新方向额度。','map_entry_valid、map_current_tid、credit_grant_valid','stream_map.v、task_lut.v、task_generator.v、credit_ctrl.v','PowerContext：TS MAS rev23051 的 REDUCE_WAIT（art_28d0632e1ca84a82939038dc58dc825b）；TS 详设 1495–1524、1638–1659 行；task_lut.v 第 575–586 行'],
  '任务下发':['执行单元接受任务时记录一次下发。反压时等待 ready。','ts2{dte,mu,vu}core_task_valid / ready、UID、TID、PC、PID、VCID','dte_arbiter.v、mu_arbiter.v、vu_arbiter.v','PowerContext 原文 1439–1494、1648–1655 行；task_scheduler_top.v 第 820 行'],
  '完成回执':['按配置的 RECV 计入完成。本场景的计算任务需要 Core 和 DSA 两份回执。','Core 和 DSA 的 done_valid、map_completion_bitmap','task_done.v、stream_map.v','PowerContext 原文 1638–1645、1658–1662 行；task_scheduler_top.v 的 task_ctrl'],
  '退休':['有效 Head 的任务链完成且资源条件满足后向 Router 释放 UID。Reduce 的完成 ACK 与 RMEM 归还是两个独立条件。','t2r_credit_release_valid / uid、rmem2ts_credit_done_valid','stream_map.v、task_scheduler_top.v','PowerContext 原文 1655–1665 行；task_scheduler_top.v 的 sm2router_retire_valid']
};
const limit=256;
const fault=(code,message)=>Object.assign(Error(message),{code});
const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;

// Architectural events, derived from the TS LLD. No RTL samples are consumed.
function specification(c,frames){
  const chain=c.chain===2?['DTE','MU','VU','DTE']:['DTE',c.chain===1?'VU':'MU','DTE'];
  const last=chain.length-1,need=[!!(c.dir&3),!!(c.dir&4),!!(c.dir&8)];
  const balances=[1,1,1],events=[],states=[];
  let phase='空闲',tid=0,completed=0,acks=0,reserved=false,issued=false,rmem=true;
  for(const [i,f] of frames.entries()){
    const cycle=i+1;
    const event=(type,fields={})=>events.push({cycle,type,uid:c.uid,...fields});
    const returns=[64,128,256].map((bit,d)=>Boolean((f&bit)&&balances[d]===0));
    if((f&1)&&phase==='空闲'){event('进入');phase='等待下发'}
    if(phase==='等待下发'&&tid===last&&!reserved&&need.every((v,d)=>!v||balances[d]>0)){
      need.forEach((v,d)=>{if(v)balances[d]--});reserved=true;
    }
    if(phase==='等待下发'&&(f&2)&&(tid!==last||reserved)){
      issued=true;phase='等待完成';
      if(c.chain===3&&tid===last)rmem=false;
      event('下发',{unit:chain[tid],tid,sid:0,pc:(tid+1)*4096,pid:tid===last?c.pid:0,vc:tid===last?c.vc:0});
    }
    const ack=(f>>2)&3;
    if(issued&&ack&&((f>>4)&3)===tid){
      acks|=ack;
      const required=chain[tid]==='DTE'?2:3;
      if((acks&required)===required){
        completed|=1<<tid;issued=false;acks=0;
        if(tid===last){phase='等待退休'}
        else{tid++;phase='等待下发'}
      }
    }
    returns.forEach((v,d)=>{if(v)balances[d]++});
    if(f&512)rmem=true;
    if(phase==='等待退休'&&rmem){phase='已退休';event('退休')}
    states.push({phase,tid,completed,acks,balances:[...balances]});
  }
  return {events,states};
}

function parseRtl(stdout,frames){
  const lines=stdout.trim().split('\n').filter(Boolean);
  if(lines.length!==frames.length)throw fault(503,'RTL 返回的周期数不完整。');
  const events=[],states=[];
  for(const [i,line] of lines.entries()){
    const p=line.split(/\s+/);
    if(p.length!==35||p[0]!=='T'||Number(p[1])!==i+1||p.slice(2).some(x=>!/^[\da-f]+$/i.test(x)))throw fault(503,'RTL 采样格式异常。');
    const [entered,retired,exception,retireUid,grant,...data]=p.slice(2).map(x=>parseInt(x,16));
    const valids=[];
    for(let j=0;j<3;j++){
      const [valid,tid,uid,sid,pid,pc,vc]=data.slice(j*7,j*7+7);
      if(valid)valids.push({unit:units[j],tid,uid,sid,pid,pc,vc});
    }
    if(entered)events.push({cycle:i+1,type:'进入'}); // identity comes from the driven trigger port
    if(frames[i]&2)for(const issue of valids)events.push({cycle:i+1,type:'下发',...issue});
    if(retired)events.push({cycle:i+1,type:'退休',uid:retireUid});
    const [entries,tid,state,completed,credits,low,high]=data.slice(21);
    states.push({entries,tid,state,completed,grant,exception,valids,low,high,balances:[(credits>>10)&31,credits&31,(credits>>5)&31]});
  }
  return {states,events};
}

const running=new Set();
export async function replayTs(owner,body){
  if(['ts-whole','dataout-credit'].includes(body?.example)){
    try{return JSON.parse(readFileSync(new URL(body.example==='ts-whole'?'./ts-whole.json':'./ts-credit-example.json',import.meta.url),'utf8'))}
    catch{throw fault(503,'本机尚未生成 TS 蓝图实测快照，请配置私有设计环境后生成。')}
  }
  const c=body?.config,frames=body?.frames;
  if(!c||!integer(c.uid,0,65535)||!integer(c.pid,1,63)||!integer(c.vc,0,3)||!integer(c.chain,0,3)||
     !integer(c.dir,1,31)||!Array.isArray(frames)||frames.length>limit||
     frames.some(f=>!integer(f,0,1023)||((f>>2)&3)===3)||frames.filter(f=>f&1).length>1)
    throw fault(400,'请核对场景参数。每次实验支持一个 UID 和最多 256 拍。');
  if(running.has(owner)||running.size>=3)throw fault(429,'蓝图正在计算，请稍后重试。');
  running.add(owner);
  try{
    // One idle sampling edge after APB configuration establishes the initial observed state.
    const stimulus=[0,...frames];
    const input=[c.uid,c.pid,c.dir,c.vc,c.chain].join(' ')+'\n'+stimulus.join('\n')+'\n';
    const out=await new Promise((resolve,reject)=>{
      const proc=execFile('/usr/bin/nice',['-n','12',binary],{timeout:3500,maxBuffer:256*1024},(err,stdout)=>
        err?reject(fault(503,'TS 顶层仿真未完成。')):resolve(stdout));
      proc.stdin.on('error',()=>{});proc.stdin.end(input);
    });
    const rtl=parseRtl(out,stimulus),initial=rtl.states.shift(),design=specification(c,frames);
    for(const event of rtl.events)event.cycle--;
    for(const event of rtl.events)if(event.type==='进入')event.uid=c.uid;
    let mismatch=null;
    for(const [i,r] of rtl.events.entries()){
      const d=design.events[i];
      if(!d||['type','uid','tid','sid','unit','pid','pc','vc'].some(k=>d[k]!==r[k])){mismatch={index:i+1,reason:'顺序或身份字段',rtl:r,design:d||null};break}
      if(r.type==='下发'&&r.tid===(c.chain===2?3:2)){
        const actual=rtl.states[r.cycle-1].balances,expected=design.states[r.cycle-1].balances;
        if(actual.some((v,j)=>v!==expected[j])){mismatch={index:i+1,reason:'末任务下发时的方向余额',rtl:actual,design:expected};break}
      }
    }
    let referenceReplay;
    try{({referenceReplay}=await import('./ts-reference.mjs'))}catch{throw fault(503,'本机尚未生成 TS Reference 导出，请配置私有设计环境。')}
    const ref=referenceReplay(c,frames,rtl);
    return {revision:'4dacda33f0649f8694ad226a887def8c79920ed2',references,probes,initial,rtl,design,ref,mismatch};
  }finally{running.delete(owner)}
}
