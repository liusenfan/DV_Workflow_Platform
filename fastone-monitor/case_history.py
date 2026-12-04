"""Account-private case executions, keyed by submission and occurrence."""
import collections
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from functools import lru_cache

import w3_reports

STATE = Path.home()/'.local/state/fastone-monitor'
OWNER = pwd.getpwuid(os.getuid()).pw_name
RID = re.compile(r'[a-f0-9]{32}')
ENVS = ('bach_dv','rvcore_dv')
TERMINAL_STATES = {'COMPLETED','FAILED','TIMEOUT','CANCELLED','OUT_OF_MEMORY','NODE_FAIL','PREEMPTED','BOOT_FAIL','DEADLINE'}
LOCK = threading.Lock()
last_sync = None


def atomic(path, value):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=str(path.parent), delete=False) as f:
        json.dump(value,f,ensure_ascii=False,separators=(',',':'))
        inode=os.fstat(f.fileno()).st_ino
    os.replace(f.name,str(path))
    return inode


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def revision(root):
    try:
        sha=subprocess.check_output(['git','rev-parse','HEAD'],cwd=str(root),stderr=subprocess.DEVNULL,timeout=5).decode().strip()
        rc=subprocess.run(['git','diff','--quiet','HEAD','--'],cwd=str(root),stderr=subprocess.DEVNULL,timeout=8).returncode
        return sha+('（有已跟踪文件改动）' if rc==1 else '（工作树状态未知）' if rc else '')
    except (OSError,subprocess.SubprocessError):
        return ''


def capture_tree(folder,repo,label):
    """Store tracked binary/text changes in the private job directory for replay."""
    patch=folder/(label+'.patch')
    info=dict(complete=False,patch=patch.name)
    try:
        with tempfile.TemporaryFile(dir=str(folder)) as tmp:
            subprocess.run(['git','diff','--binary','--no-ext-diff','--no-textconv','HEAD','--'],cwd=str(repo),
                           stdout=tmp,stderr=subprocess.DEVNULL,timeout=45,check=True)
            if tmp.tell()>32*1024*1024:
                info['reason']='已跟踪差异超过 32 MiB';return info
            tmp.seek(0)
            raw=tmp.read()
            w3_reports.write_atomic(patch,raw)
        paths=subprocess.check_output(['git','ls-files','--others','--exclude-standard','-z'],cwd=str(repo),
                                      stderr=subprocess.DEVNULL,timeout=15).decode('utf-8','replace').split('\0')
        paths=[p for p in paths if p]
        info.update(complete=not paths,trackedBytes=len(raw),sha256=hashlib.sha256(raw).hexdigest(),
                    untracked=len(paths),untrackedPaths=paths[:200])
        if paths:info['reason']='存在未跟踪文件，未归档其内容'
    except (OSError,subprocess.SubprocessError) as exc:info['reason']=type(exc).__name__
    return info


def batch_native_sources(repo, targets, cli, plan=None):
    """Freeze the registered sim: lists, before CGen generates its runtime lists."""
    sources=collections.defaultdict(list)
    for target in targets:
        path=Path(target['path'])
        relative=Path(os.path.relpath(str(path),str(repo))).as_posix()
        if plan is None:
            names=[cli.case_block_name(block) for block in cli.parse_case_blocks(str(path))]
        else:
            # Built-in all deliberately excludes CGen-managed blocks from its manual sources.
            names=[item['case'] for item in plan['manual']
                   if item['source']==relative and item['dv']==target['dv']]
        source=dict(kind='native',path=relative,env=target['dv'],lst=target['lst'],
                    rsim=target['rsim'],sha=hashlib.sha256(path.read_bytes()).hexdigest())
        for name in dict.fromkeys(names):
            sources[name].append(source)
    return dict(sources)


def snapshot(folder, rec):
    repo=Path(rec['repo'])
    if rec.get('privateWorkspace') or rec.get('git'):
        repo=folder/repo.name
    _,mode,name,*opts=rec['command'].split()
    rsim=next((x[5:] for x in opts if x.startswith('rsim=')),'rsim')
    data=dict(start=int(time.time()),node=socket.gethostname().split('.')[0],rsim=rsim,
              verify=revision(repo),rtl=revision(repo.parent/'ai_core_50p_temp'),scenes={})
    data['changes']={k:capture_tree(folder,path,k) for k,path in
                     [('dv',repo),('rtl',repo.parent/'ai_core_50p_temp')]}
    target=rec.get('caseTarget')
    if target:
        data['rsim']=target.get('sim',rsim)
        data['scenes'][name]={k:target[k] for k in ('path','sha','description','kind') if k in target}
    atomic(folder/'case-context.json',data)
    if target and target['kind']=='native':
        return
    sys.path.insert(0,str(repo/'st/pre_sim/generator/script'))
    import test_cli
    plan=None
    if mode=='sim_batch' and name=='all':
        plan=test_cli.all_batch_plan(rsim)
        atomic(folder/'cgen-scope.json',plan)
        audit_scope(folder,rec,plan,[],False)
    if target:
        paths=[repo/target['path']]
        mode='sim'
    elif mode=='sim_batch':
        config=test_cli.load_cgen_config(required=True)
        paths=[p for p,_,_ in config.batch_scene_entries(name)]
        # Older pinned CGen revisions may not expose all manual list readers.
        # Omit the key for incomplete evidence so a same-name Scene is never assumed.
        try:
            data['nativeSources']=batch_native_sources(repo,config.batch_simulations(name),test_cli,plan)
        except (AttributeError,OSError,ValueError,KeyError) as exc:
            print('Manual Case sources unavailable: {}'.format(type(exc).__name__),file=sys.stderr)
    else:
        paths=test_cli.sources()
    for filename in dict.fromkeys(paths):
        path=Path(filename)
        raw=path.read_bytes()
        if mode=='sim':
            bases=re.findall(rb'(?m)^\s*-\s*scene\s*=\s*([\w.-]+)',raw)
            if not any(name==b.decode() or name.startswith(b.decode()+'_') for b in bases):
                continue
        _,names=test_cli.catalog_paths([str(path)])
        digest=hashlib.sha256(raw).hexdigest()
        for case,(_,scene,con) in names.items():
            if mode=='sim' and case!=name:
                continue
            data['scenes'][case]=dict(description=scene.get('description',''),base=con['scene_name'],
                sub=str(con.get('sub_scene_id') or ''),path=path.relative_to(repo).as_posix(),sha=digest,
                kind='scene',env='rvcore_dv' if con.get('execution_mode')=='rvcore_only' else 'bach_dv',
                mode=con.get('execution_mode',''),sceneMode=con.get('scene_mode',''))
        if mode=='sim' and name in data['scenes']:
            break
    atomic(folder/'case-context.json',data)
    if mode=='sim_batch':
        try:
            import case_progress
            atomic(folder/'case-plan.json',case_progress.freeze(repo,name,config,test_cli,data,plan))
        except Exception as exc:
            # Progress instrumentation must never prevent the regression itself.
            print('Case progress plan unavailable: {}'.format(type(exc).__name__),file=sys.stderr)


def catalog_path(path):
    return (isinstance(path,str) and path.startswith(('st/pre_sim/test/','st/rvcore_dv/rsim/case_lst/','st/bach_dv/rsim/case_lst/')) and path.endswith('.lst')
            and not re.search(r'[\\\x00-\x1f\x7f]',path)
            and all(part not in ('','.','..') for part in path.split('/')))


def case_source(row,ctx,rec):
    """Resolve against the job's captured inputs, never a legacy row's name-derived path."""
    command=(row.get('command') or '').split()
    name=row['name']
    target=rec.get('caseTarget') or {}
    row['sourceKind']='unresolved'
    row.pop('case_name',None)

    def located(source,kind,canonical):
        if not catalog_path(source.get('path')) or source.get('kind',kind)!=kind:
            return {}
        row['sourceKind']=kind
        if name!=canonical:
            row['case_name']=canonical
        return dict(source,kind=kind)

    if target:
        if target.get('name')!=name or target.get('kind') not in ('scene','native'):
            return {}
        frozen=(ctx.get('scenes') or {}).get(name,{})
        # caseTarget is the source explicitly selected for this single job.
        source=dict(frozen,**target) if frozen.get('path')==target.get('path') else target
        return located(source,target['kind'],name)

    scene_map=ctx.get('scenes') or {}
    submitted=rec.get('command','').split()
    if submitted[:2] in (['cgen','sim'],['case-run','single']):
        if len(submitted)<3 or submitted[2]!=name:
            return {}
        source=scene_map.get(name) or row.get('scene') or {}
        if submitted[:2]==['cgen','sim']:
            # An explicit single sim takes a Scene, including when DUT never started.
            if not source.get('path'):
                row['sourceKind']='scene'
                return {}
            return located(source,'scene',name)
        if len(submitted)>=4 and source.get('path')==submitted[3]:
            kind=source.get('kind') or ('scene' if source.get('base') else '')
            if kind in ('native','scene'):
                return located(source,kind,name)
        return {}

    native_map=ctx.get('nativeSources') or {}
    concrete=name
    env=row.get('env')
    is_manual=command[:2]==['cgen','sim_only']
    is_scene=len(command)>=3 and command[0]=='cgen' and command[1] in ('sim','run','gen')
    if is_manual or is_scene:
        if is_manual and (len(command)<4 or command[2] not in ENVS or (env and env!=command[2])):
            return {}
        concrete=command[3] if is_manual else command[2]
        if name!=concrete and not re.fullmatch(re.escape(concrete)+r'_run_[1-9]\d*',name):
            return {}
    elif command:
        return {}
    if concrete not in scene_map and concrete not in native_map and not is_manual:
        base=re.sub(r'_run_[1-9]\d*$','',concrete)
        if base in scene_map or base in native_map:
            concrete=base

    if is_manual:
        options=dict(part.split('=',1) for part in command[4:] if '=' in part)
        matches=[src for src in native_map.get(concrete,()) if src.get('env')==command[2]
                 and src.get('lst')==options.get('lst','case.lst') and src.get('rsim')==options.get('rsim','rsim')]
        return located(matches[0],'native',concrete) if len(matches)==1 else {}

    scene=scene_map.get(concrete) or {}
    if scene and scene.get('kind','scene')=='scene':
        scene_env=scene.get('env')
        if not scene_env and scene.get('mode'):
            scene_env='rvcore_dv' if scene['mode']=='rvcore_only' else 'bach_dv'
        if scene_env and env and scene_env!=env:
            scene={}
    else:
        scene={}
    # CGen may emit a synthetic "cgen sim NAME" for a manual RTL result
    # without a reproduction command. Its GEN and REF cells are both "-".
    stages=row.get('stages') or []
    if is_scene and stages[:2]!=['-','-']:
        # Old archives may retain only the original generation command. The
        # catalog can resolve a proved Scene by name iff that definition is unique.
        generated=(command[1] in ('gen','run') or any(s in ('PASS','FAIL') for s in stages[:2])
                   or any(re.fullmatch(r'gseed=\d+',part) for part in command[3:]))
        if generated and concrete not in scene_map and 'nativeSources' not in ctx:
            row['sourceKind']='scene'
            if name!=concrete:
                row['case_name']=concrete
            return {}
        return located(scene,'scene',concrete)
    if 'nativeSources' not in ctx:
        return {}  # Old Scene-only snapshots cannot disambiguate an RTL event.
    manual=[src for src in native_map.get(concrete,()) if not env or src.get('env')==env]
    if scene and not manual:
        return located(scene,'scene',concrete)
    if not scene and len(manual)==1:
        return located(manual[0],'native',concrete)
    return {}


def case_row(command, gen, ref, rtl, reason='', name=''):
    tokens=command.split()
    if len(tokens)>=4 and tokens[:2]==['cgen','sim_only']:
        # Older CGen HTML used the environment column of this command as its case label.
        name=tokens[3]
    elif not name and len(tokens)>=3 and tokens[0]=='cgen':
        name=tokens[2]
    if not name:
        return None
    stages=[('GEN',gen),('REF',ref),('RTL',rtl)]
    fail=next((stage for stage,status in stages if status.startswith('FAIL')),None)
    status='FAIL' if fail else rtl if rtl in ('PASS','UNRUN') else 'UNKNOWN'
    reason=(reason or (fail+' 阶段失败，原生记录未给出原因。' if fail else '')).strip()
    return dict(name=name,result=status,reason=reason if fail else '',command=command,stages=[gen,ref,rtl])


def archived_rows(report):
    reasons=collections.defaultdict(collections.deque)
    failure_table=(report.get('analysis') or {}).get('table') or {}
    for row in failure_table.get('rows',[]):
        if len(row)>=3:
            key=row[0].get('command','') if isinstance(row[0],dict) else row[0]
            reasons[key].append(row[2])
    rows=[]
    for cells in (report.get('cases') or {}).get('rows',[]):
        if len(cells)!=5:
            continue
        name,g,r,rtl,repro=cells
        cmd=repro.get('command','') if isinstance(repro,dict) else repro
        reason=reasons[cmd].popleft() if 'FAIL' in (g,r,rtl) and reasons[cmd] else ''
        row=case_row(cmd,g,r,rtl,reason,name)
        if row:
            rows.append(row)
    if len(rows)==1 and rows[0]['result']=='FAIL':
        note=(report.get('diagnosis') or {}).get('note','')
        if note.startswith('分析结论'):
            rows[0]['reason']=note
    return rows


def native_rows(path, command, definitions=(), identify=None):
    mode,name=command.split()[1:3]
    rows=[]
    table=[]
    in_table=False
    single=[]
    with path.open(encoding='utf-8',errors='replace') as stream:
        for raw in stream:
            line=raw.strip()
            if mode in ('sim','single'):
                if re.fullmatch(r'CGEN RESULT: (PASS|FAIL)',line):
                    single=[line]
                elif single and len(single)<14:
                    single.append(line)
            elif line.startswith('| CASE CMD'):
                rows=merge_rows(rows,identify(table) if identify else table,definitions)
                table=[]
                in_table=True
            elif line=='SUMMARY':
                in_table=False
            elif in_table and line.startswith('|'):
                cols=[c.strip() for c in line.strip('|').split('|',4)]
                if len(cols)>=4 and cols[0].startswith('cgen '):
                    row=case_row(*cols)
                    if row:
                        table.append(row)
    if single and 'Case: '+name in single:
        result=single[0].split()[-1]
        reason=next((s[8:] for s in single if s.startswith('Reason: ')),'')
        stage=next((s[7:] for s in single if s.startswith('Stage: ')),'')
        table=[case_row(command,'-','-',result,(stage+' · '+reason).strip(' ·'),name)]
    return merge_rows(rows,identify(table) if identify else table,definitions)


def occurrence(row, definitions):
    """Fields supplied by two different producers can establish (or rule out) a match."""
    name=row['name']
    words=row.get('command','').split()
    kind=row.get('sourceKind')
    facts={'kind':kind} if kind in ('native','scene') else {}
    command_name=None
    if words[:2]==['cgen','sim_only'] and len(words)>=4:
        facts.update(kind='native',env=words[2])
        command_name=words[3]
    elif words[:1]==['cgen'] and len(words)>=3 and words[1] in ('run','sim','gen'):
        # When RTL omitted its reproduction script, CGen emits a generic
        # "sim" command even for a hand-written case. GEN/REF are then absent.
        if words[1]!='sim' or row.get('stages',[])[:2]!=['-','-'] or any(x.startswith('gseed=') for x in words):
            facts['kind']='scene'
        command_name=words[2]
    if command_name:
        if re.fullmatch(re.escape(command_name)+r'_run_[1-9]\d*',name):
            facts['generation']=name.rsplit('_',1)[1]
        name=command_name
    suffix=re.fullmatch(r'(.+)_run_([1-9]\d*)',name)
    if (suffix and facts.get('kind')!='native' and name not in definitions and suffix[1] in definitions):
        name,facts['generation']=suffix.groups()
    for word in words[2:]:
        key,sep,value=word.partition('=')
        if sep and value and key in ('sseed','gseed','lst','rsim'):
            facts[key]=value
    for source,key in [('env','env'),('seed','sseed'),('iteration','iteration'),
                       ('rsim','rsim'),('eventFile','eventFile'),('sourceKind','kind')]:
        value=row.get(source)
        if key=='kind' and value not in ('scene','native'):
            continue
        if value is not None and value!='':
            facts.setdefault(key,str(value))
    return name,facts


def occurrence_ids(rows, request, legacy=False, single=False):
    """Persist identities across source reordering and late report enrichment."""
    for index,row in enumerate(rows):
        if single:
            row['occurrenceId']=hashlib.sha256((request+':single').encode()).hexdigest()[:32]
        elif not re.fullmatch(r'[a-f0-9]{32}',str(row.get('occurrenceId',''))):
            row['occurrenceId']=(hashlib.sha256((request+':legacy:'+str(index)).encode()).hexdigest()[:32]
                                 if legacy else uuid.uuid4().hex)
    return rows


def enrich_row(row, other):
    terminal=('PASS','FAIL')
    if row['result'] not in terminal and (other['result'] in terminal or row['result']=='UNKNOWN' and other['result']=='UNRUN'):
        row.update(result=other['result'],reason=other.get('reason',''))
    elif row['result']==other['result']=='FAIL' and not row.get('reason'):
        row['reason']=other.get('reason','')
    stages=list(row.get('stages') or ['-','-','-'])
    for i,stage in enumerate(other.get('stages') or []):
        if stages[i] not in terminal and (stage in terminal or stages[i] in ('-','—','')):
            stages[i]=stage
    row['stages']=stages
    for key in ('at','timeType','env','seed','iteration','rsim','eventFile','occurrenceId'):
        if row.get(key) in (None,'') and other.get(key) not in (None,''):
            row[key]=other[key]
    # A final RTL command includes the simulation seed that a GEN-only row lacks.
    command=other.get('command','')
    if command and (not row.get('command') or
                    (command.startswith('cgen sim_only ') and not row['command'].startswith('cgen sim_only ')) or
                    ('sseed=' in command and 'sseed=' not in row['command'])):
        row['command']=command
    if re.fullmatch(re.escape(row['name'])+r'_run_[1-9]\d*',other['name']):
        row['name']=other['name']


def merge_rows(rows, incoming, definitions=()):
    """Union independent views as multisets. Repeated instances within a view remain distinct."""
    if not incoming:
        return rows
    if not rows:
        return list(incoming)
    # Reproduction commands still identify the base when an old receipt has no Scene snapshot.
    bases=set(definitions)
    for row in rows+incoming:
        cmd=row.get('command','').split()
        if len(cmd)>=3 and cmd[0]=='cgen' and cmd[1] in ('run','gen','sim'):
            if not re.search(r'_run_[1-9]\d*$',cmd[2]) or cmd[2] in definitions:
                bases.add(cmd[2])
    by_name=collections.defaultdict(list)
    for i,row in enumerate(rows):
        name,facts=occurrence(row,bases)
        by_name[name].append((i,facts))
    candidates=[]
    for j,row in enumerate(incoming):
        name,facts=occurrence(row,bases)
        options=[]
        for i,other in by_name.get(name,[]):
            shared=facts.keys() & other.keys()
            if any(facts[key]!=other[key] for key in shared):
                continue
            # A GEN/REF failure without an RTL run cannot be the source of an RTL event.
            if ((row.get('eventFile') and 'FAIL' in rows[i].get('stages',[])[:2]) or
                    (rows[i].get('eventFile') and 'FAIL' in row.get('stages',[])[:2])):
                continue
            score=(int('eventFile' in shared),int('sseed' in shared)+int('gseed' in shared),len(shared))
            options.append((score,i,other))
        candidates.append((max((x[0] for x in options),default=(0,0,0)),len(options),j,options))
    used=set()
    reserved=set()
    new=[]
    # Match the most specific records first, before consuming unnamed/seedless slots.
    for _,__,j,options in sorted(candidates,key=lambda x:(tuple(-n for n in x[0]),x[1],x[2])):
        available=[x for x in options if x[1] not in used]
        if not available:
            new.append(j)
            continue
        best=max(x[0] for x in available)
        matches=[x for x in available if x[0]==best]
        _,i,_=matches[0]
        used.add(i)
        if (incoming[j].get('_ambiguousSource') or rows[i].get('_ambiguousSource')) and not best[0]:
            # A partial table can have just one entry for a name that the frozen
            # plan assigns to both a Scene and a hand-written case.
            reserved.add(i)
            continue
        # If the evidence could apply to different sources or seeds, reserve the
        # occurrence for counting but never attach one source's outcome to another.
        plausible=[x for x in options if (x[1] not in used or x[1]==i or x[1] in reserved)
                   and x[0][:2]==best[:2]]
        if len(plausible)>1:
            fields=collections.defaultdict(set)
            for _,__,facts in plausible:
                for key,value in facts.items():
                    fields[key].add(value)
            if any(len(values)>1 for values in fields.values()):
                reserved.add(i)
                continue
        enrich_row(rows[i],incoming[j])
    return rows+[incoming[j] for j in sorted(new)]


@lru_cache(maxsize=12)
def baseline_scenes(repo,sha):
    """Recover explicitly labelled descriptions from a recorded immutable Verify commit."""
    if not re.fullmatch(r'[0-9a-f]{40}',sha or ''):
        return {}
    pattern=r'^[[:space:]]*(-[[:space:]]*(scene|subscene)|description)[[:space:]]*='
    try:
        raw=subprocess.check_output(['git','grep','-I','-n','-E',pattern,sha,'--','st/pre_sim/test/*/scene.lst'],
                                    cwd=repo,stderr=subprocess.DEVNULL,timeout=10).decode('utf-8','replace')
    except (OSError,subprocess.SubprocessError):
        return {}
    found={}
    base=path=None
    for line in raw.splitlines():
        m=re.match(r'^[^:]+:([^:]+):\d+:\s*(-\s*(?:scene|subscene)|description)\s*=\s*(.*)$',line)
        if not m:
            continue
        filename,key,value=m.groups()
        if filename!=path:
            base=None
            path=filename
        key=key.replace(' ','').replace('\t','')
        if key=='-scene':
            base=value.strip()
            found[base]=dict(base=base,path=path,origin='Git 基线描述')
        elif key=='description' and base:
            found[base]['description']=value.strip()
        elif key=='-subscene' and base:
            found[base+'_'+value.strip()]=dict(found[base],sub=value.strip())
    return found


def original_reports(folder, request):
    """Read late native HTML even after a generated workbench report has been archived."""
    seen=None
    native=folder/'report.html'
    try:
        with native.open('rb') as stream:
            report=w3_reports.parse(stream.read(w3_reports.MAX_BYTES+1))
        seen=report['meta']['id']
        yield report
    except (OSError,ValueError,KeyError):
        pass
    try:
        key=(folder/'report.id').read_text().strip()
        if key!=seen:
            report=w3_reports.read(key)
            if report.get('meta',{}).get('resultVersion'):
                original=report['meta'].get('originalReport')
                if not original:return
                report=w3_reports.read(original)
            if dict(report.get('versions',[])).get('请求号')!=request:
                yield report
    except (OSError,ValueError,KeyError):
        pass


def event_rows(folder):
    rows=[]
    for path in sorted((folder/'case-events').glob('*.json')):
        try:
            event=read_json(path)
            if not isinstance(event,dict) or not isinstance(event.get('name'),str) or not event['name']:
                continue
            raw=str(event.get('outcome') or '')
            result='PASS' if raw.lower()=='pass' else 'FAIL' if raw.lower().startswith('fail') else 'UNKNOWN'
            row=dict(name=event['name'],command='',result=result,reason=raw if result=='FAIL' else '',
                     stages=['-','-',result],eventFile=path.name)
            row.update((k,event[k]) for k in ('at','env','iteration','seed','rsim') if event.get(k) is not None)
            if row.get('at'):
                row['timeType']='RTL 开始'
            rows.append(row)
        except (OSError,ValueError):
            continue
    return rows


def collect(folder,rec,started=None):
    if rec.get('command','').startswith('cgen sim_batch '):
        with (folder/'case-history.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            return collect_history(folder,rec,started)
    return collect_history(folder,rec,started)


def collect_history(folder,rec,started):
    ctx=read_json(folder/'case-context.json') if (folder/'case-context.json').is_file() else {}
    previous={}
    history=folder/'case-history.json'
    if history.is_file():
        try:
            previous=read_json(history)
        except ValueError:
            previous={}
        if not isinstance(previous,dict) or previous.get('job')!=rec['job'] or previous.get('request')!=rec['request']:
            previous={}
    reports=list(original_reports(folder,rec['request']))
    versions=dict(reports[0].get('versions',[])) if reports else {}
    scenes=ctx.get('scenes') or {}
    single=rec['command'].split()
    if len(single)>=3 and single[:2]==['cgen','sim'] and single[2] not in scenes:
        # Earliest single-job histories kept the source on the row, before snapshots existed.
        for stored in previous.get('rows',[]):
            source=stored.get('scene') or {}
            if stored.get('name')==single[2] and source.get('path'):
                scenes=dict(scenes)
                scenes[single[2]]=source
                break
    if not scenes and 'nativeSources' not in ctx:
        scenes=baseline_scenes(rec['repo'],versions.get('Verify 基线',''))
    source_context=dict(ctx,scenes=scenes)
    definitions=set(scenes)|set(ctx.get('nativeSources',{}))
    def identify(batch):
        for row in batch:
            source=case_source(row,source_context,rec)
            name=row['name']
            if name not in definitions:
                name=re.sub(r'_run_[1-9]\d*$','',name)
            native=ctx.get('nativeSources',{}).get(name,[])
            if (not source and native and (name in scenes or len(native)>1) and
                    not row.get('command','').startswith('cgen sim_only ') and row.get('stages',[])[:2] in (['-','-'],[])):
                row['_ambiguousSource']=True
            env=source.get('env')
            if not env and source.get('mode'):
                env='rvcore_dv' if source['mode']=='rvcore_only' else 'bach_dv'
            if env and not row.get('env'):
                row['env']=env
        return batch
    rows=[]
    for report in reports:
        rows=merge_rows(rows,identify(archived_rows(report)),definitions)
    log=folder/('slurm-'+rec['job']+'.out')
    if log.is_file():
        rows=merge_rows(rows,native_rows(log,rec['command'],definitions,identify),definitions)
    rows=merge_rows(rows,identify(event_rows(folder)),definitions)
    older=[]
    for stored in occurrence_ids([dict(r) for r in previous.get('rows',[])],rec['request'],legacy=True):
        row=dict(stored)
        words=row.get('command','').split()
        if words[:2]==['cgen','sim_only'] and len(words)>=4:
            row['name']=words[3]
        older.append(row)
    rows=merge_rows(rows,identify(older),definitions)
    for row in rows:
        row.pop('_ambiguousSource',None)
        row['scene']=case_source(row,source_context,rec)
        if row['result']=='FAIL':
            row['reason']=re.split(r';\s*(?:case logs?|log|batch log):',row['reason'],maxsplit=1,flags=re.I)[0]
    import case_progress
    rows=case_progress.with_timings(folder,rec,ctx,rows)
    occurrence_ids(rows,rec['request'],single=rec['command'].startswith(('cgen sim ','case-run single ')))
    payload=dict(job=rec['job'],request=rec['request'],kind='单跑' if rec['command'].startswith(('cgen sim ','case-run single ')) else '批次',
                 runCommand=rec['command'],workspace=rec['repo'],node=ctx.get('node') or previous.get('node',''),
                 rsim=ctx.get('rsim') or previous.get('rsim',''),start=started or previous.get('start') or ctx.get('start'),
                 rtl=ctx.get('rtl') or versions.get('Design 基线','') or previous.get('rtl',''),
                 verify=ctx.get('verify') or versions.get('Verify 基线','') or previous.get('verify',''),rows=rows)
    inode=atomic(history,payload)
    scope=folder/'cgen-scope.json'
    if scope.is_file():
        audit_scope(folder,rec,read_json(scope),rows,True)
    return inode


def audit_scope(folder,rec,plan,rows,finished):
    expanded=collections.Counter()
    for item in plan['scenes']+plan['manual']:
        expanded[(item['dv'],item['case'])]+=int(item['sim_batch_times'])
    expected=collections.Counter()
    for line in (rec.get('git') or {}).get('manifest','').splitlines():
        if line.strip():
            env,case,count=line.split()
            expected[(env,case)]+=int(count)
    actual=collections.Counter()
    unresolved=0
    for row in rows:
        rtl=(row.get('stages') or ['','',row.get('result') if row.get('timeType')=='RTL 开始' else ''])[2]
        env=row.get('env')
        parts=row.get('command','').split()
        if env not in ENVS and parts[:2]==['cgen','sim_only'] and len(parts)>3:env=parts[2]
        if rtl not in ('PASS','FAIL') or env not in ENVS:
            unresolved+=1
        else:actual[env,case_name(row)]+=1
    def diff(left,right):
        return [dict(env=k[0],case=k[1],count=v) for k,v in sorted((left-right).items())]
    atomic(folder/'scope-review.json',dict(finished=finished,planned=sum(expanded.values()),actual=sum(actual.values()),
        expected=sum(expected.values()) if expected else None,unresolved=unresolved,
        expectedInstances=diff(expected,collections.Counter()),expandedInstances=plan['scenes']+plan['manual'],
        actualInstances=diff(actual,collections.Counter()),manualSources=plan.get('simulation_sources',[]),
        missingFromPlan=diff(expected,expanded),extraInPlan=diff(expanded,expected) if expected else [],
        missingFromRun=diff(expanded,actual),extraInRun=diff(actual,expanded)))


def receipts():
    for p in (STATE/'regressions').glob('*/receipt.json'):
        if not RID.fullmatch(p.parent.name):
            continue
        rec=read_json(p)
        if (not p.parent.is_symlink() and rec.get('user')==OWNER and rec.get('request')==p.parent.name and
                (re.fullmatch(r'[1-9]\d*',rec.get('job','')) or rec.get('rejected'))):
            yield p.parent,rec


def file_version(path):
    try:
        st=path.stat()
    except FileNotFoundError:
        return None
    return (st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns)


def batch_evidence(folder,rec):
    # The archived report may arrive after its id. Event files can be replaced or edited in place.
    names=['receipt.json','case-context.json','cgen-scope.json','report.html','report.id',
           'workbench-report.html','slurm-'+rec['job']+'.out']
    sources=[(n,file_version(folder/n)) for n in names]
    try:
        key=(folder/'report.id').read_text().strip()
        if re.fullmatch(r'[a-f0-9]{64}',key):
            sources.append((key,file_version(w3_reports.ROOT/(key+'.json'))))
    except FileNotFoundError:
        pass
    for p in sorted((folder/'case-events').glob('*.json')):
        sources.append((p.name,file_version(p)))
    return hashlib.sha256(json.dumps(sources,separators=(',',':')).encode()).hexdigest()


def refresh_batch(folder,rec,started=None):
    archived=read_json(folder/'storage-archive.json') if (folder/'storage-archive.json').is_file() else {}
    if archived.get('schema')==1 and archived.get('request')==rec.get('request') and archived.get('facts',{}).get('resultVersion'):return
    history=folder/'case-history.json'
    marker=folder/'case-history-sync.json'
    # Personal agents and shared-page readers are separate processes.
    with (folder/'case-history.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        signature=batch_evidence(folder,rec)
        try:
            previous=read_json(marker)
        except (FileNotFoundError,ValueError):
            previous={}
        version=file_version(history)
        if version and previous==dict(schema=3,evidence=signature,history=list(version)):
            return
        written=collect_history(folder,rec,started)
        version=file_version(history)
        # Already queued jobs have a frozen writer which predates the lock.
        if version and version[0]==written:
            atomic(marker,dict(schema=3,evidence=signature,history=version))


def reconcile(records):
    pending={}
    for folder,rec in records:
        if not rec.get('job') or rec.get('external'):
            continue
        has_history=(folder/'case-history.json').is_file()
        try:
            if rec.get('command','').startswith('cgen sim_batch '):
                final=folder/'slurm-final.json'
                if has_history or (final.is_file() and read_json(final).get('state') in TERMINAL_STATES):
                    refresh_batch(folder,rec)
                    continue
            if not has_history:
                pending[rec['job']]=(folder,rec)
        except (OSError,ValueError):
            continue
    ids=list(pending)
    for n in range(0,len(ids),150):
        output=subprocess.check_output(['sacct','-nPX','-u',OWNER,'-j',','.join(ids[n:n+150]),'-o','JobIDRaw,State,Start,End,Comment'],
                                       timeout=5,stderr=subprocess.DEVNULL).decode()
        for line in output.splitlines():
            fields=line.split('|')
            if len(fields)!=5 or fields[0] not in pending:
                continue
            job,state,start,end,tag=fields
            folder,rec=pending[job]
            if not state.strip() or state.split()[0].rstrip('+') not in TERMINAL_STATES or tag!='w3-'+rec['request']:
                continue
            try:
                t=int(datetime.datetime.strptime(start,'%Y-%m-%dT%H:%M:%S').timestamp())
                if rec.get('command','').startswith('cgen sim_batch '):
                    refresh_batch(folder,rec,t)
                else:
                    collect(folder,rec,t)
            except (OSError,ValueError):
                continue


@lru_cache(maxsize=128)
def saved(path,mtime):
    return read_json(path)


def sync_history(records):
    global last_sync
    with LOCK:
        if last_sync is None or time.monotonic()-last_sync>60:
            try:
                reconcile(records)
            except (OSError,subprocess.SubprocessError):
                pass
            last_sync=time.monotonic()


def history_files():
    # Compatibility views consume the canonical execution interpretation.
    import execution_facts
    records=list(receipts())
    sync_history(records)
    for folder,rec in records:
        data=read_json(folder/'case-history.json') if (folder/'case-history.json').is_file() else {}
        final=read_json(folder/'slurm-final.json') if (folder/'slurm-final.json').is_file() else {}
        state=final.get('state','SUBMIT_FAILED' if rec.get('rejected') else 'UNKNOWN')
        facts=execution_facts.snapshot(folder,rec,state)
        if facts['cases']:
            yield rec,dict(data,rows=facts['cases'],kind='批次' if rec['command'].startswith('cgen sim_batch ') else '单跑',job=rec.get('job',''),resultVersion=facts['resultVersion'])


def case_name(row):
    if row.get('case_name'):
        return row['case_name']
    name=row['name']
    # Older reports may have an iteration label and a canonical reproduction command.
    if '_run_' in name:
        cmd=row.get('command','').split()
        if len(cmd)>=3 and cmd[:2]==['cgen','sim'] and re.fullmatch(re.escape(cmd[2])+r'_run_[1-9]\d*',name):
            return cmd[2]
    return name


def page(query,status,number,view='runs',exact=''):
    query=query.casefold()
    items=[]
    counts=collections.Counter()
    for rec,data in history_files():
        for i,r in enumerate(data['rows']):
            name=case_name(r)
            if view=='summary':
                if query in name.casefold():
                    counts[name]+=int(r['result']!='UNRUN')
            elif (name==exact if exact else query in r['name'].casefold()) and (not status or r['result']==status):
                items.append((r.get('at') or data['start'] or 0,rec['request'],i,r,data))
    if view=='summary':
        names=sorted(counts,key=lambda n:(n.casefold(),n))
        number=min(number,max(1,(len(names)+49)//50))
        rows=[dict(case_name=n,run_count=counts[n]) for n in names[(number-1)*50:number*50]]
        return dict(total=len(names),page=number,rows=rows)
    items.sort(key=lambda x:x[:3],reverse=True)
    number=min(number,max(1,(len(items)+49)//50))
    rows=[dict(row,job=d['job'],request=rid,kind=d['kind'],at=t,timeType=row.get('timeType','作业开始'),rtl=d['rtl'],verify=d['verify'],
               workspace=d['workspace'],rsim=d['rsim'],node=d['node'],runCommand=d['runCommand'])
          for t,rid,_,row,d in items[(number-1)*50:number*50]]
    return dict(total=len(items),page=number,rows=rows)


if __name__=='__main__':
    folder=Path(os.environ['CGEN_W3_JOB_DIR'])
    rec=read_json(folder/'receipt.json')
    if rec.get('user')!=OWNER or rec['request']!=folder.name:
        raise SystemExit('invalid receipt')
    if sys.argv[1]=='start':
        snapshot(folder,rec)
    elif sys.argv[1]=='finish':
        rec['job']=os.environ['SLURM_JOB_ID']
        collect(folder,rec)
