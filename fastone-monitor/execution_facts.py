"""One versioned interpretation of execution evidence, shared by every reader."""
import copy
import hashlib
import json
import re
import threading
import time
from collections import OrderedDict
import case_history as ch
import case_progress as cp
import run_diagnosis as rd

_lock=threading.RLock()
_cache=OrderedDict()

def digest(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def phase_status(value, logs, finished):
    value=str(value or '')
    if value.startswith('FAIL'):return 'FAIL'
    if value in ('PASS','RUNNING','UNRUN','不适用'):return value
    text='\n'.join(x['tail'] for x in logs)
    errors=re.findall(r'^UVM_ERROR\s*:\s*(\d+)\s*$',text,re.M)
    fatals=re.findall(r'^UVM_FATAL\s*:\s*(\d+)\s*$',text,re.M)
    if any(x['error'] for x in logs) or any(int(x)>0 for x in errors+fatals):return 'FAIL'
    if errors and fatals and '$finish' in text:return 'PASS'
    return 'UNKNOWN' if finished or not logs else 'RUNNING'

def normalize(row, diagnosis=None):
    row=copy.deepcopy(row)
    d=diagnosis or row.get('diagnosis') or {}
    stages=(list(row.get('stages') or [])+['UNKNOWN']*3)[:3]
    stages=[s if s in ('PASS','FAIL','UNRUN','RUNNING','WAIT_RESULT','不适用') else 'UNKNOWN' for s in stages]
    index={rd.GEN:0,rd.REF:1,rd.BUILD:2,rd.LAUNCH:2,rd.RTL:2}.get(d.get('stage'))
    if d.get('stage') in rd.PREP:stages=['UNRUN']*3
    elif index is not None and row.get('result',row.get('status'))=='FAIL':
        stages[index]='FAIL'
        for i in range(index+1,3):stages[i]='UNRUN'
        if index==2 and d.get('dut')=='未启动':stages[2]='UNRUN'
    row['stages']=stages
    if d:row.update(diagnosis=d,reason=d.get('reason',row.get('reason','')))
    result=row.get('result',row.get('status','UNKNOWN'))
    if 'FAIL' in stages:result='FAIL'
    row['result']=result
    return row

def single_evidence(folder,rec,ctx,row,state):
    """Interpret retained private phase logs here, never in a presentation view."""
    try:import job_view as view
    except ImportError:return row
    repo=view.repo_for(folder,rec)
    if not repo or folder.resolve() not in repo.resolve().parents:return row
    rsim=ctx.get('rsim','rsim')
    if not re.fullmatch(r'[\w.-]+',rsim):return row
    env=(rec.get('caseTarget') or {}).get('env','bach_dv')
    if env not in ('bach_dv','rvcore_dv'):env='bach_dv'
    bases=[repo/'st/pre_sim/generator/inst_generator/rsim/sim_single',repo/'st/core_ref/ref_sim/sim_single',repo/'st'/env/rsim/'sim_single']
    failed=False
    for i,base in enumerate(bases):
        logs=[x for name in ('run.log','compile.log','sim.log') for x in [view.log_view(folder,base/name,ctx.get('start',rec.get('time',0)))] if x]
        status=phase_status(row['stages'][i],logs,state in cp.FINAL)
        if failed and status=='UNKNOWN':status='UNRUN'
        if (rec.get('caseTarget') or {}).get('kind')=='native' and i<2:status='不适用'
        row['stages'][i]=status
        if status=='FAIL':
            failed=True;row['result']='FAIL'
            if not row.get('diagnosis',{}).get('stage'):
                reason=next((x['error'] for x in logs if x['error']),row.get('reason','阶段失败'))
                d=dict(stage=(rd.GEN,rd.REF,rd.RTL)[i],reason=reason,dut='已启动' if i==2 else '未启动')
                d['analysis']=rd.fa.stage_analysis(d);row.update(reason=reason,diagnosis=d)
    return row

def snapshot(folder,rec,state,result=None):
    """Only evidence changes create another analysis/version. No page-specific verdicts."""
    archive=rd.json_file(folder/'storage-archive.json')
    if archive.get('schema')==1 and archive.get('request')==rec.get('request') and archive.get('state')==state and state in cp.FINAL and archive.get('facts',{}).get('resultVersion'):
        return copy.deepcopy(archive['facts'])
    key=str(folder)
    with _lock:
        signature=(state,rec.get('command'),digest(rec.get('caseTarget')),tuple(rd.fingerprint(folder/n) for n in ('case-history.json','case-context.json','case-plan.json','slurm-'+rec.get('job','')+'.out')))
        old=_cache.get(key)
        if old and old[1]==signature and time.monotonic()-old[0]<8:return copy.deepcopy(old[2])
        history=rd.json_file(folder/'case-history.json')
        ctx=rd.json_file(folder/'case-context.json')
        analysis=rd.resolve(folder,rec,state,result)
        batch=rec.get('command','').startswith('cgen sim_batch ')
        rows=ch.occurrence_ids(copy.deepcopy(history.get('rows',[])),rec['request'],legacy=True,single=not batch)
        if not rows and not batch and (analysis.get('verdict') or result):
            rows=[dict(name=rec['command'].split()[2],result=analysis.get('verdict') or result,command=rec['command'])]
            ch.occurrence_ids(rows,rec['request'],single=True)
        details=analysis.get('cases',[])
        normalized=[]
        for i,r in enumerate(rows):
            d=details[i] if i<len(details) else analysis.get('task') if not batch else None
            if not batch:
                r['scene']=ch.case_source(r,ctx,rec)
                if analysis.get('verdict'):r['result']=analysis['verdict']
            normalized.append(single_evidence(folder,rec,ctx,normalize(r,d),state) if not batch else normalize(r,d))
        progress=cp.build(folder,rec,state,normalized) if batch else None
        cases=progress['rows'] if progress else normalized
        roots=list(folder.glob('work-*/dv_bachcore')) if rec.get('caseTarget') else [folder/'dv_bachcore']
        frozen=roots[0] if len(roots)==1 and (rec.get('caseTarget') or rec.get('privateWorkspace') or rec.get('git')) else None
        dependency_cache={}
        for i,r in enumerate(cases):
            if batch:r['planId']=digest([rec['request'],'plan',r.get('id',str(i))])[:32]
            r.setdefault('occurrenceId',digest([rec['request'],'plan',r.get('id',str(i))])[:32])
            r['id']=r['occurrenceId']
            r['case_name']=r.get('caseName') or ch.case_name(r)
            r['result']=r.get('status',r.get('result','UNKNOWN'))
            r.setdefault('scene',{'path':r.get('path','')})
            r.setdefault('sourceKind',r.get('kind') if r.get('kind') in ('scene','native') else 'unresolved')
            scene=r['scene']
            if frozen and scene.get('path') and scene.get('sha') and not scene.get('fingerprint'):
                try:
                    from case_sources import case_fingerprint
                    source=frozen/scene['path']
                    if source.resolve()!=source or frozen not in source.parents:raise ValueError('source path')
                    raw=source.read_bytes()
                    if hashlib.sha256(raw).hexdigest()==scene['sha']:
                        scene.update(case_fingerprint(frozen,scene['path'],r['case_name'],raw,dependency_cache))
                except (OSError,ValueError,ImportError):pass
            r.update(request=rec['request'],job=rec.get('job',''),runKind='批次' if batch else '单跑',
                     at=r.get('at') or r.get('startedAt') or history.get('start') or ctx.get('start') or rec.get('time',0),ordinal=i)
        verdict=analysis.get('verdict') or result
        if any(r['result']=='FAIL' for r in cases):verdict='FAIL'
        elif progress and progress['remaining'] and verdict=='PASS':verdict=None
        task=analysis.get('task') or {}
        if not batch and cases and cases[0].get('diagnosis'):task=cases[0]['diagnosis']
        stable=dict(state=state,result=verdict,diagnosis=task,cases=cases,
                    exact=progress.get('exact') if progress else True,total=progress.get('total') if progress else len(cases))
        # Wall-clock build timestamps are not evidence revisions.
        version=digest(stable)
        value=dict(result=verdict,diagnosis=task,affected=analysis.get('affected',[]),cases=cases,
                   caseProgress=progress,resultVersion=version,factsAt=time.time())
        _cache[key]=(time.monotonic(),signature,value);_cache.move_to_end(key)
        while len(_cache)>256:_cache.popitem(last=False)
        return copy.deepcopy(value)
