"""Account-private job views. Read only this invocation's retained artifacts."""
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import run_diagnosis as rd


def read(folder, path, start=0, tail=False, limit=65536):
    try:
        if folder.resolve() not in path.resolve().parents or path.is_symlink():return ''
        with rd.read_owned(path,'rb') as stream:
            info=os.fstat(stream.fileno())
            if info.st_mtime<start-2:return ''
            if tail:stream.seek(max(0,info.st_size-limit))
            raw=stream.read(limit)
        return rd.fa.SECRETS.sub('[已隐藏]',raw.decode('utf-8','replace'))
    except OSError:return ''


def repo_for(folder, rec):
    if rec.get('caseTarget'):
        trees=[p/'dv_bachcore' for p in folder.glob('work-*') if p.is_dir() and not p.is_symlink()]
        return trees[0] if len(trees)==1 else None
    if rec.get('privateWorkspace') or rec.get('git'):return folder/Path(rec['repo']).name
    return None


def command_from(text, name):
    for line in text.splitlines():
        line=line.strip()
        if line.startswith('#'):continue
        try:words=shlex.split(line)
        except ValueError:continue
        index=3 if len(words)>1 and words[1]=='sim_only' else 2
        if len(words)>index and words[0]=='cgen' and words[1] in ('sim','sim_only','run','gen') and (words[index]==name or re.fullmatch(re.escape(words[index])+r'_run_[1-9]\d*',name)):
            if words[1]=='sim_only' and words[2] not in ('bach_dv','rvcore_dv'):continue
            if any(re.fullmatch(r'(?:gseed|sseed|seed)=\d+',w) for w in words):return line
    # Native single runner records its exact arguments and working directory.
    cmd=re.search(r'^cmd\s*:\s*(single\s+[^\r\n]+)',text,re.M)
    if cmd:
        try:words=shlex.split(cmd[1])
        except ValueError:return ''
        if 'case='+name in words and any(re.fullmatch(r'seed=\d+',w) for w in words):return 'regression cmd='+cmd[1]
    return ''


def reproduce(folder, base, name, start):
    if not base:return None
    for path in (base/'src/reproduce',base/'src/reproduce.sh',base/'run.log'):
        text=read(folder,path,start)
        command=command_from(text,name)
        if command:return dict(command=command,source=str(path.relative_to(folder)),cwd=str(base.parent))
    return None


def log_view(folder, path, start):
    tail=read(folder,path,start,True)
    if not tail:return None
    head=read(folder,path,start)
    errors=[s.strip() for s in (head+'\n'+tail).splitlines() if rd.ERROR.search(s.strip())
            and not re.fullmatch(r'UVM_(?:ERROR|FATAL)\s*:\s*\d+',s.strip())]
    return dict(source=str(path.relative_to(folder)),tail='\n'.join(tail.splitlines()[-120:]),error=next(iter(errors),'')[:1000])


def batch_reproduction(row, matched, cwd):
    """Use only this execution instance's retained command, including its seed checks."""
    import case_progress as cp
    source='本轮归档逐例命令'
    text=row.get('command','')
    if len(matched)==1 and command_from(matched[0].get('command',''),row['name']):
        text=matched[0]['command'];source='本轮归档报告 · '+str(row.get('eventFile') or row.get('occurrenceId') or row['id'])
    command=command_from(text,row['name'])
    recorded=cp.command_seeds(command,row['name']);seeds=dict(recorded)
    for key in ('gseed','sseed'):
        value=cp.valid_seed(row.get(key))
        if value is not None:seeds[key]=value
    if 'sseed' not in seeds and cp.valid_seed(row.get('seed')) is not None:seeds['sseed']=str(row['seed'])
    mismatch=any(k in recorded and k in seeds and recorded[k]!=seeds[k] for k in ('gseed','sseed'))
    repro=dict(command=command,source=source,cwd=cwd) if command and not mismatch else None
    kind=row.get('kind') or row.get('sourceKind') or (row.get('scene') or {}).get('kind')
    missing=[k for k in ('gseed','sseed') if not (kind=='native' and k=='gseed') and k not in seeds]
    note='复现命令与本轮种子不一致，未采用。' if mismatch else '本轮未保留可核验的复现命令。' if not repro else ''
    if missing:note+=' 缺少 '+ '、'.join(missing)+'，无法保证完整复现。'
    return repro,seeds,note.strip()


def batch_print(folder,rec,detail):
    """Projection of canonical facts; never reanalyse logs or inspect the current checkout."""
    archived=rd.json_file(folder/'storage-archive.json')
    if archived.get('request')==rec.get('request') and archived.get('report'):return archived['report']
    if not rec.get('command','').startswith('cgen sim_batch ') or not detail.get('finished'):
        raise ValueError('仅已结束的批量回归支持打印报告')
    data=build(folder,rec,detail);ctx=rd.json_file(folder/'case-context.json')
    version_evidence={}
    for key,context_key in (('dv','verify'),('rtl','rtl')):
        data[key]=ctx.get(context_key) or detail.get(key) or (rec.get('git') or {}).get(key)
        version_evidence[key]='运行快照' if ctx.get(context_key) or detail.get(key) else '仅提交时锁定；实际运行版本未记录' if data[key] else '未记录'
    progress=detail.get('caseProgress') or {};history=detail.get('cases',[])
    indices={key:{} for key in ('occurrenceId','eventFile')}
    for item in history:
        for key,index in indices.items():
            if item.get(key):index.setdefault(item[key],[]).append(item)
    rows=[]
    for row in progress.get('rows',history):
        matched=[]
        for key,index in indices.items():
            if row.get(key) and len(index.get(row[key],[]))==1:matched=index[row[key]];break
        repro,seeds,note=batch_reproduction(row,matched,data['runtime']['executionWorkspace'] or '本轮 DV 工作区')
        path=row.get('path') or (row.get('scene') or {}).get('path') or ''
        scene=re.fullmatch(r'st/pre_sim/test/([^/]+)/.+',path)
        native=re.fullmatch(r'st/(bach_dv|rvcore_dv)/rsim/case_lst/(.+)',path)
        module=scene[1] if scene else ((native[2].split('/')[0] if '/' in native[2] else Path(native[2]).stem) if native else '未归类')
        event=re.fullmatch(r'(bach_dv|rvcore_dv)-\d+-\d+\.json',row.get('eventFile',''))
        env=row.get('env') or (event[1] if event else native[1] if native else '未记录环境')
        diagnosis=row.get('diagnosis') or {}
        rows.append(dict(id=row.get('occurrenceId') or row.get('id'),name=row['name'],path=path,module=module,env=env,
                         generation=row.get('generation',1),iteration=row.get('iteration',1),kind=row.get('kind'),
                         status=row.get('result') or row.get('status') or 'UNKNOWN',stages=row.get('stages',[]),
                         reason=row.get('reason') or diagnosis.get('reason',''),diagnosis=diagnosis,
                         durationSeconds=row.get('durationSeconds'),seeds=seeds,reproduction=repro,reproductionNote=note,
                         dv=data['dv'],rtl=data['rtl']))
    return dict(schema=1,request=rec.get('request'),job=data['job'],owner=rec.get('user'),submission=data['submission'],
                finished=True,result=data['result'],resultVersion=data['resultVersion'],report=data['report'],
                dv=data['dv'],rtl=data['rtl'],versionEvidence=version_evidence,runtime=data['runtime'],changes=ctx.get('changes',{}),simulation=data['simulation'],
                diagnosis=data['diagnosis'],exact=progress.get('exact',False),expected=progress.get('total'),
                warnings=progress.get('warnings',[]),rows=rows)



def build(folder, rec, detail, occurrence=None):
    archived=rd.json_file(folder/'storage-archive.json')
    if archived.get('request')==rec.get('request') and occurrence in archived.get('caseViews',{}):
        return dict(archived['caseViews'][occurrence],storageNotice='仿真文件已清理；失败分析、复现命令与关键阶段日志已归档。')
    if archived.get('request')==rec.get('request') and archived.get('view') and occurrence is None:
        return dict(archived['view'],storageNotice='运行文件已清理或正在清理；此处显示清理前归档的结果与证据。')
    ctx=rd.json_file(folder/'case-context.json')
    history=detail.get('cases',[])
    batch=rec.get('command','').startswith('cgen sim_batch ')
    result=dict(kind='batch' if batch else 'single',job=rec.get('job'),submission=rec.get('command',''),
                dv=ctx.get('verify'),rtl=ctx.get('rtl'),finished=detail.get('finished',False),
                result=detail.get('result'),diagnosis=detail.get('diagnosis'),report=detail.get('report'),
                resultVersion=detail.get('resultVersion'),
                caseProgress=detail.get('caseProgress'),reproduction=None,simulation=configuration(folder,rec),
                runtime=dict(workspace=rec.get('repo'),executionWorkspace=str(repo_for(folder,rec) or ''),
                             node=ctx.get('node') or detail.get('node'),rsim=ctx.get('rsim'),
                             user=rec.get('user'),partition=rec.get('partition'),cores=rec.get('cores'),start=ctx.get('start')))
    if batch and occurrence is None:return result
    if batch:
        selected=[r for r in (detail.get('caseProgress') or {}).get('rows',[]) if r['id']==occurrence]
        if len(selected)!=1:raise ValueError('未找到本轮执行实例')
        row=selected[0];result['result']=row['status'];result['diagnosis']=row.get('diagnosis')
        matched=[r for r in history if row.get('eventFile') and r.get('eventFile')==row['eventFile']]
        result['reproduction'],_,_=batch_reproduction(row,matched,str(repo_for(folder,rec) or '本轮 DV 工作区'))
        if len(matched)==1:
            result['diagnosis']=matched[0].get('diagnosis')
    else:
        name=(rec.get('caseTarget') or {}).get('name') or rec['command'].split()[2]
        matches=[r for r in history if r.get('name')==name]
        row=matches[0] if len(matches)==1 else dict(name=name,stages=['UNKNOWN']*3)
    name=row['name'];result['name']=name;result['occurrence']=occurrence
    repo=repo_for(folder,rec);start=ctx.get('start',rec.get('time',0))
    bases={};paths={};rsim=ctx.get('rsim','rsim')
    if not re.fullmatch(r'[\w.-]+',rsim):rsim='rsim'
    env=row.get('env') or (ctx.get('scenes',{}).get(name) or {}).get('env','bach_dv')
    if env not in ('bach_dv','rvcore_dv'):env='bach_dv'
    if repo and folder.resolve() in repo.resolve().parents:
        if not batch:
            bases={'GEN':repo/'st/pre_sim/generator/inst_generator/rsim/sim_single',
                   'REF':repo/'st/core_ref/ref_sim/sim_single','RTL':repo/'st'/env/rsim/'sim_single'}
            result['reproduction']=reproduce(folder,bases['RTL'],name,start)
            for label,base in bases.items():paths[label]=[base/n for n in ('run.log','compile.log','sim.log')]
        else:
            event=re.fullmatch(r'(bach_dv|rvcore_dv)-(\d+)-(\d+)\.json',row.get('eventFile',''))
            if event:
                prefix='case{}_{}_{}_'.format(event[2],name,event[3])
                directory=repo/'st'/event[1]/rsim/'sim_batch/batch_rpt'
                paths['RTL']=[p for p in directory.glob('*.log') if p.name.startswith(prefix)][:12]
            # Match a complete name and iteration; ambiguous repeated sources stay unlinked.
            same=[r for r in (detail.get('caseProgress') or {}).get('rows',[]) if r['name']==name]
            if len({(r.get('kind'),r.get('path'),r.get('generation',1)) for r in same})==1:
                locations={'GEN':[repo/'st/pre_sim/generator/inst_generator/rsim/sim_batch/batch_rpt'],
                           'REF':list((repo/'st/core_ref'/rsim).glob('batch_rpt_cgen_*/report'))[:256]}
                for phase,dirs in locations.items():
                    paths[phase]=[p for d in dirs for p in d.glob('*.log') if re.fullmatch(r'case\d+_'+re.escape(name)+r'_1_\d+\.(?:sim|compile)\.log',p.name)][:12]
    phases=[];values=(list(row.get('stages') or [])+['UNKNOWN']*3)[:3]
    diag=detail.get('diagnosis') or {}
    for i,label in enumerate(('GEN','REF','RTL')):
        logs=[v for p in paths.get(label,[]) for v in [log_view(folder,p,start)] if v]
        status=values[i]
        reason=''
        if status=='FAIL':
            reason=reason or row.get('reason') or diag.get('reason','')
        phases.append(dict(name=label,status=status,reason=reason,logs=logs,
                           missing='' if logs else '本轮未保留该阶段日志。'))
    result['phases']=phases
    result['durationSeconds']=row.get('durationSeconds')
    import case_progress
    seeds=case_progress.command_seeds((result.get('reproduction') or {}).get('command'),name)
    native_command=(result.get('reproduction') or {}).get('command','')
    if native_command.startswith('regression cmd=single '):
        native_seed=re.search(r'(?:^|\s)seed=(\d+)(?:\s|$)',native_command)
        if native_seed:seeds['sseed']=native_seed[1]
    for key in ('gseed','sseed'):
        value=case_progress.valid_seed(row.get(key))
        if value is not None:seeds[key]=value
    if 'sseed' not in seeds and case_progress.valid_seed(row.get('seed')) is not None:seeds['sseed']=str(row['seed'])
    result['seeds']=dict(seeds,kind=row.get('kind') or (rec.get('caseTarget') or {}).get('kind') or 'scene')
    if result['reproduction']:
        command=result['reproduction']['command']
        # Never pair a newer RTL seed with an older retry command.
        recorded=case_progress.command_seeds(command,name)
        if any(key in recorded and key in seeds and recorded[key]!=seeds[key] for key in ('gseed','sseed')):
            result['reproduction']=None
    result['jobLog']=dict(source='Slurm 作业日志',tail=detail.get('tail',''))
    if archived.get('request')==rec.get('request'):result['storageNotice']='运行文件已清理；结果与复现信息保留，完整阶段日志可能不可用。'
    return result


def configuration(folder,rec):
    groups={}
    for path in list((folder/'simulation-effective').glob('*.json'))[:20000]:
        item=rd.json_file(path)
        if not item.get('effective'):continue
        key=json.dumps(item['effective'],sort_keys=True)
        if key not in groups:groups[key]=dict(effective=item['effective'],count=0)
        groups[key]['count']+=1
    return dict(requested=rec.get('simulation'),groups=list(groups.values())[:30],
                note='最终执行参数已生成；不代表 DUT 已启动。' if groups else '尚无本轮执行参数记录。')


def patch_view(folder, kind):
    ctx=rd.json_file(folder/'case-context.json');meta=ctx.get('changes',{}).get(kind,{})
    path=folder/(kind+'.patch')
    data=dict(kind=kind,version=ctx.get('verify' if kind=='dv' else 'rtl'),note=meta.get('reason',''),files=[])
    try:
        if path.is_symlink() or path.resolve().parent!=folder.resolve():raise OSError()
        with rd.read_owned(path,'rb') as stream:raw=stream.read(32*1024*1024+1)
        if len(raw)>32*1024*1024 or not meta.get('sha256') or hashlib.sha256(raw).hexdigest()!=meta['sha256']:raise OSError()
    except OSError:
        return dict(data,missing=True,message='本轮未归档可校验的已跟踪文件差异。')
    if not raw:return dict(data,message='本轮无已跟踪文件改动。')
    # Limit rendering only; never silently imply a truncated diff is complete.
    text=raw[:2*1024*1024].decode('utf-8','replace')
    offsets=sorted(set([0]+[m.start() for m in re.finditer(r'^diff --git ',text,re.M)]+[len(text)]))
    for first,last in zip(offsets,offsets[1:]):
        block=text[first:last]
        if block:data['files'].append(dict(name=block.splitlines()[0],text=block))
    if len(raw)>2*1024*1024:data['note']+='；页面仅展示前 2 MiB 差异。'
    return data
