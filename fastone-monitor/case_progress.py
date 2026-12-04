"""Read-only, per-submission Case progress. Never execute project code on HTTP reads."""
import collections
import copy
import json
import os
from pathlib import Path
import re
import shlex
import stat
import threading
import time
from functools import lru_cache

LIMIT = 20000
MAX_BYTES = 8 * 1024 * 1024
FINAL = {'COMPLETED','FAILED','CANCELLED','TIMEOUT','OUT_OF_MEMORY','NODE_FAIL',
         'BOOT_FAIL','DEADLINE','PREEMPTED','REVOKED','SPECIAL_EXIT','SUBMIT_FAILED'}
_cache = collections.OrderedDict()
_lock = threading.Lock()


def read(path, json_value=False):
    try:
        fd = os.open(str(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_size > MAX_BYTES:
                return {} if json_value else ''
            text = stream.read(MAX_BYTES + 1).decode('utf-8', 'replace')
        return json.loads(text) if json_value else text
    except (OSError, ValueError):
        return {} if json_value else ''


def instances(name, source, runs=1, sims=1):
    if not 1 <= runs * sims <= LIMIT:
        raise ValueError('Case instance limit')
    return [dict(name=name + ('_run_' + str(g) if runs > 1 else ''), caseName=name,
                 generation=g, iteration=i, env=source.get('env',''),
                 path=source.get('path',''), kind=source.get('kind','scene'))
            for g in range(1, runs + 1) for i in range(1, sims + 1)]


def freeze(repo, name, config, cli, ctx, all_plan=None):
    """Called only by the existing job-side snapshot, after its private checkout."""
    rows = []
    if all_plan:
        for kind, key in [('scene','scenes'),('native','manual')]:
            for item in all_plan[key]:
                rows += instances(item['case'], dict(path=item['source'], env=item['dv'], kind=kind),
                                  sims=item['sim_batch_times'])
    else:
        for path, runs, sims in config.batch_scene_entries(name):
            _, names = cli.catalog_paths([str(path)])
            for case, (_, _, concrete) in names.items():
                source = dict(path=Path(path).relative_to(repo).as_posix(), kind='scene',
                              env='rvcore_dv' if concrete.get('execution_mode')=='rvcore_only' else 'bach_dv')
                rows += instances(case, source, runs, sims)
        selected={(r['env'],r['name']) for r in rows}
        for target in config.batch_simulations(name):
            bases = cli._batch_base_cases(target['sim_dir'])
            # CGen ignores a duplicate only when the native list explicitly marks
            # it as generated. A genuinely hand-written same-name block is NOT
            # the Scene instance and must never inherit its result.
            generated=set(re.findall(r'^# (?:cgen:|CGen 来源：)[^\n]*\n-\s*case_name\s*=\s*(\S+)',
                                     cli.scene_flow.read_text(target['path']),re.M))
            for block in cli.parse_case_blocks(target['path']):
                case=cli.case_block_name(block)
                if (target['dv'],case) in selected and case in generated:continue
                if target.get('sim_batch_times_explicit'):
                    block = cli.case_block_with_times(block, target['sim_batch_times'])
                fields = cli._batch_case_fields(block.splitlines(), bases)
                added=instances(case,dict(path=Path(target['path']).relative_to(repo).as_posix(), env=target['dv'], kind='native'),
                                sims=int(fields.get('batch_times',1)))
                # Publishing a selected domain can remove an old generated block
                # absent from this Scene selection. Confirm it against the actual
                # retained batch list rather than counting stale generated code.
                for item in added:item['generatedAlias']=case in generated
                rows += added
    if len(rows) > LIMIT:
        raise ValueError('Case instance limit')
    return dict(version=1, exact=True, source='提交时 CGen 展开清单', rows=rows)


def legacy_plan(folder, rec, ctx):
    """Recover Scene-only named batches from private pinned config and frozen names.
    Manual inherited repetitions cannot be guessed; retain observed evidence instead.
    """
    scope = read(folder/'cgen-scope.json', True)
    if isinstance(scope,dict) and 'scenes' in scope and 'manual' in scope:
        rows=[]
        for kind,key in [('scene','scenes'),('native','manual')]:
            for item in scope[key]:
                rows += instances(item['case'],dict(path=item['source'],env=item['dv'],kind=kind),sims=item['sim_batch_times'])
        return dict(exact=True,source='本轮全量展开清单',rows=rows)
    repo=folder/Path(rec.get('repo','dv_bachcore')).name
    if not (rec.get('privateWorkspace') or rec.get('git')) or not ctx.get('scenes'):
        return {}
    fields,key={},None
    for raw in read(repo/'st/pre_sim/test/cgen.cfg').splitlines():
        line=raw.partition('#')[0].strip()
        if not line:continue
        match=re.match(r'^([\w.]+)\s*=\s*(.*)$',line)
        if match:key,value=match.groups();fields[key]=value
        elif key:fields[key]+=line
    rows,seen=[],set()
    def expand(name,active=()):
        if name in active or len(active)>30:raise ValueError('cyclic batch')
        value=fields.get('batch.'+name)
        if not value:raise ValueError('no frozen batch')
        for token in value.split('+'):
            parts=[x.strip() for x in token.split(',')];target=parts[0]
            nested=re.fullmatch(r'batch\(([\w.-]+)\)',target)
            if nested:expand(nested[1],active+(name,));continue
            if target.startswith('sim:'):raise ValueError('manual repetition unavailable')
            path='st/pre_sim/test/'+target
            if path in seen:raise ValueError('duplicate source')
            seen.add(path)
            options={'run_batch_times':1,'sim_batch_times':1}
            for part in parts[1:]:
                k,v=part.split('=');options[k.strip()]=int(v)
            selected=[(n,s) for n,s in ctx['scenes'].items() if s.get('path')==path]
            if not selected:raise ValueError('missing source')
            for n,s in selected:rows.extend(instances(n,s,options['run_batch_times'],options['sim_batch_times']))
    try:
        expand(rec['command'].split()[2])
        if len(rows)>LIMIT:raise ValueError('too many instances')
        return dict(exact=True,source='本轮固定配置与 Scene 快照',rows=rows)
    except (KeyError,ValueError,IndexError):return {}


def stage_logs(folder,rec,ctx):
    if not (rec.get('privateWorkspace') or rec.get('git')):return []
    repo=(folder/Path(rec.get('repo','dv_bachcore')).name).resolve()
    # No shared workspace scans: only a few known directories in this job.
    if folder.resolve() not in repo.parents:return []
    rsim=ctx.get('rsim','rsim')
    if not re.fullmatch(r'[\w.-]+',rsim):return []
    paths=[('GEN',repo/'st/pre_sim/generator/inst_generator/rsim/sim_batch','')]
    ref=repo/'st/core_ref'/rsim
    paths += [('REF',p/'report','') for p in sorted(ref.glob('batch_rpt_cgen_*'))[:256]]
    paths += [('RTL',repo/'st'/env/rsim/'sim_batch',env) for env in ('bach_dv','rvcore_dv')]
    found=[]
    for stage,directory,env in paths:
        if repo not in directory.resolve().parents:continue
        # A private checkout may contain old tracked outputs. Ignore pre-job logs.
        for filename in ('run.log','batch.log'):
            p=directory/filename
            try:
                if p.stat().st_mtime < ctx.get('start',rec.get('time',0))-2:continue
            except OSError:continue
            text=read(p)
            if filename=='run.log':
                for m in re.finditer(r"case\d+ \[([^\]\r\n]+)\]\((\d+)/\d+\) in '[^'\r\n]+' (BEGIN|END) at",text):
                    found.append(dict(name=m[1],iteration=int(m[2]),stage=stage,env=env,status='RUNNING' if m[3]=='BEGIN' else 'WAIT_RESULT'))
            else:
                for m in re.finditer(r'case\d+ \[([^\]\r\n]+)\]\((\d+)/\d+\).*?re_run_times=[^:\r\n]+:\s*(pass|fail[^\r\n]*|unrun)',text,re.I):
                    result='PASS' if m[3].lower()=='pass' else 'FAIL' if m[3].lower().startswith('fail') else 'UNRUN'
                    seed=re.search(r'\bseed=(\d+)\b',m[0])
                    found.append(dict(name=m[1],iteration=int(m[2]),stage=stage,env=env,status=result,reason=m[3] if result=='FAIL' else '',seed=seed[1] if seed else None))
    return found


@lru_cache(maxsize=128)
def timing_file(path,version):
    """Tsim is wall time between regression worker BEGIN and END, not DUT cycles."""
    rows=[]
    pattern=r'^Tsim=(\d+)m\.(\d+)s\s+case(\d+)\s+\[([^\]\r\n]+)\]\((\d+)/\d+\)\s+seed=(\d+)\s+re_run_times=\d+/\d+:\s*(pass|fail[^\r\n]*)'
    for m in re.finditer(pattern,read(Path(path)),re.M|re.I):
        if int(m[2])>=60:continue
        rows.append(dict(seconds=int(m[1])*60+int(m[2]),number=int(m[3]),name=m[4],iteration=int(m[5]),
                         seed=m[6],result='PASS' if m[7].lower()=='pass' else 'FAIL'))
    return rows


def with_timings(folder,rec,ctx,rows):
    """Attach only uniquely attributable, completed RTL report entries.
    Never divide batch wall time or scan another run's mutable shared workspace.
    """
    if not (rec.get('privateWorkspace') or rec.get('git')):return rows
    repo=(folder/Path(rec.get('repo','dv_bachcore')).name).resolve()
    rsim=ctx.get('rsim','rsim')
    if folder.resolve() not in repo.parents or not re.fullmatch(r'[\w.-]+',rsim):return rows
    records=[]
    for env in ('bach_dv','rvcore_dv'):
        path=repo/'st'/env/rsim/'sim_batch/batch.log'
        try:
            st=path.stat()
            if repo not in path.resolve().parents or st.st_mtime<ctx.get('start',rec.get('time',0))-2:continue
        except OSError:continue
        records.extend(dict(e,env=env) for e in timing_file(str(path),(st.st_ino,st.st_size,st.st_mtime_ns)))
    result=[]
    for row in rows:
        r=dict(row);result.append(r)
        outcome=r.get('result',r.get('status'))
        if outcome not in ('PASS','FAIL'):continue
        stages=r.get('stages') or []
        if len(stages)>2 and stages[2] not in ('PASS','FAIL') and not str(stages[2]).upper().startswith('FAIL'):continue
        matches=[e for e in records if e['name']==r.get('name') and e['result']==outcome
                 and (not r.get('env') or r['env']==e['env'])
                 and (not r.get('iteration') or str(r['iteration'])==str(e['iteration']))
                 and (r.get('seed') is None or str(r['seed'])==e['seed'])]
        event=re.fullmatch(r'(bach_dv|rvcore_dv)-(\d+)-(\d+)\.json',r.get('eventFile',''))
        if event:
            matches=[e for e in matches if (e['env'],e['number'],e['iteration'])==(event[1],int(event[2]),int(event[3]))]
        elif sum(other.get('name')==r.get('name') and other.get('env')==r.get('env') and
                 other.get('iteration')==r.get('iteration') for other in rows)>1:
            continue
        if len(matches)==1:
            r.update(durationSeconds=matches[0]['seconds'],durationSource='cgen-rtl-batch-v1')
    return result


def command_seeds(command,name):
    """Only accept seeds from a command that names this exact Case or its generated alias."""
    try:words=shlex.split(command or '')
    except ValueError:return {}
    if len(words)<3 or words[0]!='cgen':return {}
    native=words[1]=='sim_only'
    index=3 if native else 2
    if len(words)<=index or words[1] not in ('sim','sim_only','run','gen'):return {}
    if native and words[2] not in ('bach_dv','rvcore_dv'):return {}
    if words[index]!=name and not re.fullmatch(re.escape(words[index])+r'_run_[1-9]\d*',name):return {}
    result={}
    for part in words[index+1:]:
        m=re.fullmatch(r'(gseed|sseed|seed)=(\d+)',part)
        if m:result['sseed' if m[1]=='seed' else m[1]]=m[2]
    return result


def valid_seed(value):
    return str(value) if value is not None and re.fullmatch(r'\d+',str(value)) else None


def build(folder,rec,state,history_override=None):
    ctx=read(folder/'case-context.json',True)
    if not isinstance(ctx,dict):ctx={}
    plan=read(folder/'case-plan.json',True)
    if not isinstance(plan,dict) or not plan.get('exact'):
        plan=legacy_plan(folder,rec,ctx)
    exact=bool(plan.get('exact')); rows=[]; warnings=[]
    actual_lists={}
    if rec.get('privateWorkspace') or rec.get('git'):
        batch=rec['command'].split()[2];rsim=ctx.get('rsim','rsim')
        if re.fullmatch(r'[\w.-]+',batch) and re.fullmatch(r'[\w.-]+',rsim):
            repo=(folder/Path(rec.get('repo','dv_bachcore')).name).resolve()
            for env in ('bach_dv','rvcore_dv'):
                path=repo/'st'/env/rsim/'case_lst'/('batch_'+batch+'.lst')
                try:
                    if folder.resolve() not in path.resolve().parents or path.stat().st_mtime<ctx.get('start',rec.get('time',0))-2:continue
                except OSError:continue
                text=read(path)
                if text.startswith('# Generated by cgen run_batch;'):
                    actual_lists[env]=set(re.findall(r'^\s*-\s*case_name\s*=\s*(\S+)',text,re.M))
    for index,item in enumerate(plan.get('rows',[])[:LIMIT]):
        if item.get('generatedAlias'):
            if item.get('env') not in actual_lists:exact=False
            elif item['name'] not in actual_lists[item['env']]:continue
        row=dict(item,id=str(index),stages=['—','—','—'],status='PENDING',reason='')
        if row.get('kind')=='native':row['stages']=['不适用','不适用','—']
        if row.get('kind')=='native' and row.get('env') in actual_lists and row['name'] not in actual_lists[row['env']]:
            row.update(status='UNRESOLVED',reason='提交时清单包含该手写 Case，但本轮 CGen 生成的 RTL 调度清单未包含；尚无执行结果。')
        rows.append(row)
    history=read(folder/'case-history.json',True)
    historical=history.get('rows',[]) if isinstance(history,dict) and history.get('request')==rec.get('request') else []
    if history_override is not None:historical=history_override
    evidence=[]
    for r in historical:
        source=r.get('scene') or {}
        evidence.append(dict(r,path=source.get('path',''),kind=source.get('kind',r.get('sourceKind',''))))
    # Match exact sources where known; never assign a name-only event arbitrarily.
    def matches(e,phase=False):
        result=[]
        for r in rows:
            if e.get('name')!=r['name']:continue
            if e.get('env') and r.get('env') and e['env']!=r['env']:continue
            if phase and r.get('kind')!='scene':continue
            if e.get('path') and r.get('path') and e['path']!=r['path']:continue
            if e.get('kind') in ('scene','native') and r.get('kind')!=e['kind']:continue
            if not phase and e.get('iteration') and int(e['iteration'])!=r.get('iteration',1):continue
            result.append(r)
        return result
    for e in evidence:
        candidates=matches(e)
        if len(candidates)!=1:
            if len(rows)<LIMIT:
                r=dict(name=e['name'],caseName=e.get('case_name',e['name']),env=e.get('env',''),
                       kind=e.get('kind',''),path=e.get('path',''),iteration=e.get('iteration',1),
                       id='observed-'+str(e.get('occurrenceId') or len(rows)),stages=['—','—','—'],status='PENDING',reason='')
                if candidates:r.update(kind='unresolved',path='',sourceKind='unresolved')
                rows.append(r);candidates=[r];exact=False
                warnings.append('存在无法唯一关联提交清单的执行结果，已保留为独立记录；总数待核对')
            else:
                warnings.append('存在无法唯一匹配到执行实例的历史结果');continue
        r=candidates[0]
        for field in ('occurrenceId','scene','sourceKind','diagnosis','at','durationSeconds','durationSource','command'):
            if field in e:r[field]=e[field]
        r['stages']=(list(e.get('stages') or [])+['—']*3)[:3]
        if e.get('result') in ('PASS','FAIL'):r['status']=e['result']
        r['reason']=str(e.get('reason',''))[:1000]
        seeds=command_seeds(e.get('command'),r['name'])
        r.update(seeds)
        if seeds:r['command']=e['command']
        if valid_seed(e.get('seed')) is not None:r['sseed']=valid_seed(e['seed'])
        if e.get('eventFile'):r['eventFile']=e['eventFile']
    for e in stage_logs(folder,rec,ctx):
        idx=('GEN','REF','RTL').index(e['stage']);candidates=matches(e,idx<2)
        # GEN/REF are shared by all RTL repeats for a single generation.
        identities={(r.get('kind'),r.get('path'),r.get('generation',1)) for r in candidates}
        if len(identities)!=1 or (idx==2 and len(candidates)!=1):continue
        for r in candidates:
            seed_key='gseed' if idx==0 else 'sseed' if idx==2 else None
            if seed_key and seed_key not in r and valid_seed(e.get('seed')) is not None:r[seed_key]=valid_seed(e['seed'])
            if r['status'] in ('PASS','FAIL'):continue
            r['stages'][idx]=e['status']
            if e['status']=='FAIL':r.update(status='FAIL',reason=e.get('reason',''))
            elif idx==2 and e['status']=='PASS':r['status']='PASS'
    event_paths=sorted((folder/'case-events').glob('*.json'))
    if len(event_paths)>LIMIT:exact=False;warnings.append('事件超过显示上限，统计尚不完整')
    for path in event_paths[:LIMIT]:
        e=read(path,True)
        if not isinstance(e,dict) or not isinstance(e.get('name'),str):continue
        candidates=[r for r in rows if r.get('eventFile')==path.name] or matches(e)
        if len(candidates)!=1:
            if not candidates and not exact and len(rows)<LIMIT:
                r=dict(name=e['name'],caseName=e['name'],env=e.get('env',''),kind='',path='',iteration=e.get('iteration',1),
                       id='event-'+path.name,stages=['—','—','—'],status='PENDING',reason='')
                rows.append(r);candidates=[r]
            else:
                warnings.append('存在同名或范围外事件，未猜测归属');continue
        r=candidates[0];raw=str(e.get('outcome') or '')
        status='PASS' if raw.lower()=='pass' else 'FAIL' if raw.lower().startswith('fail') else 'RUNNING'
        if r['status'] not in ('PASS','FAIL') or status in ('PASS','FAIL'):
            r['stages'][2]=status;r['status']=status
            if status=='FAIL':r['reason']=raw[:1000]
        r['startedAt']=e.get('at');r['eventFile']=path.name
        if valid_seed(e.get('seed')) is not None:r['sseed']=valid_seed(e['seed'])
    finished=state in FINAL
    for r in rows:
        if any(str(s).upper().startswith('FAIL') for s in r['stages']):r['status']='FAIL'
        if r['status'] not in ('PASS','FAIL','UNRESOLVED'):
            if finished:r['status']='UNRESOLVED'
            elif any(v in ('RUNNING','WAIT_RESULT') for v in r['stages']):r['status']='RUNNING'
            elif any(v=='PASS' for v in r['stages']):r['status']='WAITING'
        r['phase']=next((label for label,value in reversed(list(zip(('GEN','REF','RTL'),r['stages']))) if value not in ('—','-','不适用','UNRUN','UNKNOWN')), '')
    rows=with_timings(folder,rec,ctx,rows)
    counts=dict.fromkeys(('PASS','FAIL','RUNNING','WAITING','PENDING','UNRESOLVED'),0)
    for r in rows:counts[r['status']]+=1
    done=counts['PASS']+counts['FAIL']
    if not exact:warnings.insert(0,'本轮完整展开清单尚不可用；仅展示已取得证据的 Case，不估算总数')
    if counts['UNRESOLVED']:
        warnings.append('作业已结束，仍有 Case 未执行或未收到最终结果；后续证据到达后自动补齐' if finished else
                        '存在提交清单中包含、但 CGen RTL 调度清单未包含的 Case；请筛选“未完成 / 待核对”查看')
    return dict(version=1,exact=exact,total=len(rows) if exact else None,observed=len(rows),done=done,
                remaining=len(rows)-done if exact else None,counts=counts,rows=rows,
                source=plan.get('source','已取得的执行证据'),warnings=list(dict.fromkeys(warnings)),
                updated=int(time.time()),finished=finished)


def progress(folder,rec,state,detail=False):
    if not rec.get('command','').startswith('cgen sim_batch '):return None
    key=(str(folder),state)
    with _lock:
        old=_cache.get(key)
        # Final jobs are also refreshed: late Case results must not freeze forever.
        ttl=30 if state in FINAL else 8
        if old and time.monotonic()-old[0]<ttl:data=old[1]
        else:
            try:data=build(folder,rec,state)
            except (OSError,ValueError,KeyError,TypeError,IndexError):
                data=dict(exact=False,total=None,observed=0,done=0,remaining=None,counts={},rows=[],
                          warnings=['本轮 Case 进度暂不可读，稍后自动重试'],updated=int(time.time()))
            _cache[key]=(time.monotonic(),data);_cache.move_to_end(key)
            while len(_cache)>256:_cache.popitem(last=False)
        return copy.deepcopy(data if detail else {k:v for k,v in data.items() if k!='rows'})
