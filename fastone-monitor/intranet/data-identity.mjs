import {createHash} from 'node:crypto';
// Versioned IDs are additive. Existing request/occurrence/report IDs and URLs stay valid.
const project='bach-core-dv';
const id=(kind,parts)=>kind+'-v1:'+createHash('sha256').update(JSON.stringify([project,...parts])).digest('hex');
export const backend=process.env.WORKBENCH_BACKEND_ID||'fastone';
export const taskId=(owner,uid,request)=>id('task',[backend,owner,uid,request]);
export const caseId=(kind,path,name)=>path&&['scene','native'].includes(kind)?id('case',[path.startsWith('st/rvcore_dv/')?'rvcore_dv':'bach_dv',kind,path,name]):null;
export const caseRunId=(task,occurrence)=>task&&occurrence?id('case-run',[task,occurrence]):null;
export const reportId=(owner,uid,hash)=>id('report',[backend,owner,uid,hash]);
export const bugId=(env,number)=>id('bug',['perfechpitch/bach_core_bug_sys',env,number]);
export const canManage=(actor,row)=>actor.role==='admin'||row.owner===actor.username;
export const isBatch=row=>/^cgen\s+sim_batch\s/.test(row.command||'');
export const canViewTask=(actor,row)=>canManage(actor,row)||!isBatch(row);
export const taskView=(actor,row)=>({...row,mine:row.owner===actor.username,manage:canManage(actor,row)});
