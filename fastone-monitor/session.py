"""Personal HTTP endpoint for a Fastone desktop or SSH session."""
import json
import fcntl
import hashlib
import os
from pathlib import Path
from functools import lru_cache
import re
import secrets
import shlex
import socket
import stat
import struct
from http.cookies import SimpleCookie, CookieError
import subprocess
import sys
import tempfile
import threading
import time

import monitor as m
import w3_reports
import sim_policy
import case_history
import case_progress
import run_diagnosis
import execution_facts
import project_bugs
import regression_options as reg_options
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent
WORKBENCH = {
    '/': ('workbench.html', 'text/html; charset=utf-8'),
    '/app.js': ('workbench.js', 'text/javascript; charset=utf-8'),
    '/style.css': ('workbench.css', 'text/css; charset=utf-8'),
}
login_token = secrets.token_hex(32)
bootstrap = ''
embed_digest = ''
WORKBENCH_ORIGIN = 'https://bach-core-dv-workbench.famous-chick-8901.chatgpt.site'
browser_host = ''
grant_lock = threading.Lock()
last_request = time.monotonic()
recovery_checked={}


def feed(route):
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
        s.settimeout(5)
        s.connect(str(ROOT/'feed.sock'))
        _, uid, _ = struct.unpack('3i',s.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        if uid != ROOT.stat().st_uid:
            raise OSError('invalid feed owner')
        s.sendall(route.encode()+b'\n')
        with s.makefile('rb') as f:
            return f.read()


def job_command(jid):
    if not isinstance(jid,str) or not m.JOB_ID.fullmatch(jid):
        return 400,dict(message='无效作业 ID')
    # Ask both sources as the OS user. Keep name/command data out of the shared feed.
    live = []
    try:
        live = m.command(['squeue','-h','--array','--user',m.OWNER,'-j',jid,
                          '-o','%i\x1f%U\x1f%V\x1f%Z\x1f%o'],4).splitlines()
    except subprocess.CalledProcessError:
        pass
    info = None
    for line in live:
        a = line.split('\x1f',4)
        if len(a)==5 and a[:2]==[jid,str(os.getuid())]:
            info = dict(submitted=a[2],cwd=a[3],execution=a[4])
            break
    if info is None:
        history = m.command(['sacct','-n','-P','-X','-u',m.OWNER,'-j',jid,
                             '-o','JobID,User,Submit,WorkDir'],6)
        for line in history.splitlines():
            a = line.split('|',3)
            if len(a)==4 and a[:2]==[jid,m.OWNER]:
                info = dict(submitted=a[2],cwd=a[3])
                break
    if info is None:
        return 404,dict(message='未找到属于当前账号的作业')
    path = Path.home()/'.local/state/fastone-monitor/submissions'/(jid.split('_')[0]+'.json')
    try:
        rec = json.loads(path.read_text())
        submit = time.mktime(time.strptime(info['submitted'],'%Y-%m-%dT%H:%M:%S'))
        if abs(rec['time']-submit)<300:
            info.update(command=rec['command'],cwd=rec['cwd'])
    except (OSError,ValueError,KeyError,TypeError):
        pass
    return 200,info


REGRESSIONS = Path.home()/'.local/state/fastone-monitor/regressions'


def save_regression(path, record):
    with tempfile.NamedTemporaryFile(mode='w',dir=str(path.parent),delete=False) as stream:
        json.dump(record,stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(stream.name,str(path))


def recent_regressions(limit=10):
    paths=sorted((p for p in REGRESSIONS.glob('*/receipt.json') if not (p.parent/'removed').exists()),
                 key=lambda p:p.stat().st_mtime,reverse=True)
    records=[json.loads(p.read_text()) for p in paths[:limit]]
    return [r for r in records if r.get('user')==m.OWNER and re.fullmatch(r'[a-f0-9]{32}',r.get('request',''))]


def remove_task_record(rid):
    global catalog_snapshot
    if not isinstance(rid,str) or not re.fullmatch(r'[a-f0-9]{32}',rid):
        return 400,dict(message='任务编号无效。')
    folder=REGRESSIONS/rid
    missing=404,dict(message='当前账号没有这条任务记录。')
    if folder.is_symlink():
        return missing
    with catalog_lock:
        try:
            receipt=folder/'receipt.json'
            if receipt.is_symlink() or receipt.stat().st_uid!=os.getuid():
                return missing
            record=json.loads(receipt.read_text())
            if record.get('user')!=m.OWNER or record.get('request')!=rid:
                return missing
            # Preserve submit retry identity and allow an active job to finish writing its report.
            with (folder/'removed').open('x'):
                pass
        except FileExistsError:
            pass
        except FileNotFoundError:
            return missing
        catalog_snapshot=None
    return 200,dict(request=rid)


FINAL_STATES = {'COMPLETED','FAILED','CANCELLED','TIMEOUT','OUT_OF_MEMORY','NODE_FAIL',
                'BOOT_FAIL','DEADLINE','PREEMPTED','REVOKED','SPECIAL_EXIT'}


def slurm_elapsed(value):
    value = value or ''
    if value.isdigit():  # sacct ElapsedRaw
        return int(value)
    match = re.fullmatch(r'(?:(\d+)-)?(?:(\d+):)?(\d+):(\d{2})', value)
    if not match:
        return None
    days, hours, minutes, seconds = (int(n or 0) for n in match.groups())
    return ((days * 24 + hours) * 60 + minutes) * 60 + seconds


def regression_state(record):
    jid, tag=record['job'],'w3-'+record['request']
    if record.get('external'):
        row=external_job(jid,record['external'])
        return dict(state=row['state'],node=row['node'],exit=row['exit'],
                    elapsedSeconds=row['elapsedSeconds']) if row else dict(state='UNKNOWN',node=None,exit=None)
    try:
        fields=dict(re.findall(r'(?:^|\s)(\w+)=(\S+)',m.command(['scontrol','show','job','-o',jid],3)))
        if (fields.get('JobId')==jid and fields.get('Comment')==tag and
                fields.get('UserId')=='{}({})'.format(m.OWNER,os.getuid())):
            return dict(state=fields['JobState'],node=fields.get('NodeList'),exit=fields.get('ExitCode'),
                        elapsedSeconds=slurm_elapsed(fields.get('RunTime')),
                        queueReason=fields.get('Reason') if fields['JobState']=='PENDING' else None)
    except (OSError,subprocess.SubprocessError):
        pass
    try:
        lines=m.command(['sacct','-n','-P','-X','-u',m.OWNER,'-j',jid,
                         '-o','JobIDRaw,User,Submit,State,ExitCode,NodeList,Comment,ElapsedRaw'],4)
        for line in lines.splitlines():
            parts=line.split('|')
            if len(parts)!=8 or parts[:2]!=[jid,m.OWNER]:
                continue
            _,_,submitted,state,exit_code,node,comment,elapsed=parts
            if comment!=tag:
                if comment or abs(time.mktime(time.strptime(submitted,'%Y-%m-%dT%H:%M:%S'))-record['time'])>120:
                    continue
            return dict(state=state.split()[0].rstrip('+'),node=node,exit=exit_code,elapsedSeconds=slurm_elapsed(elapsed))
    except (ValueError,OSError,subprocess.SubprocessError):
        pass
    return dict(state='UNKNOWN',node=None,exit=None)


def recover_job(folder, rec):
    if rec.get('job') or rec.get('rejected') or rec.get('user')!=m.OWNER:
        return rec
    tag='w3-'+rec['request']
    name=rec.get('jobName') or ('bach-case-'+rec['request'] if rec.get('caseTarget') else
          'bach-local-'+hashlib.sha256(rec['repo'].encode()).hexdigest()[:12])
    ids=set()
    try:
        start=time.strftime('%Y-%m-%dT%H:%M:%S',time.localtime(rec['time']-120))
        for args in (['squeue','-h','-u',m.OWNER,'-n',name,'-o','%i|%u|%j|%k'],
                     ['sacct','-n','-X','-P','-u',m.OWNER,'-S',start,'--name',name,'-o','JobIDRaw,User,JobName%80,Comment%80']):
            try: lines=m.command(args,5)
            except (OSError,subprocess.SubprocessError):continue
            for row in lines.splitlines():
                cells=row.strip().split('|')
                if len(cells)==4 and cells[1:]==[m.OWNER,name,tag] and re.fullmatch(r'[1-9]\d*',cells[0]):
                    ids.add(cells[0])
    except (OSError,subprocess.SubprocessError):
        return rec
    if len(ids)==1:
        jid=ids.pop()
        rec.update(job=jid,log=str(folder/('slurm-'+jid+'.out')),message='已从 Slurm 找回原作业')
        save_regression(folder/'receipt.json',rec)
    return rec


def external_job(jid,identity=None):
    if not isinstance(jid,str) or not re.fullmatch(r'[1-9]\d{0,11}',jid):return None
    rows=m.command(['sacct','-X','-n','-P','-u',m.OWNER,'-j',jid,'-o',
                    'JobIDRaw,User,Submit,JobName,State,ExitCode,NodeList,ReqCPUS,Comment,ElapsedRaw'],5)
    matches=[]
    for line in rows.splitlines():
        f=line.split('|')
        if len(f)!=10 or f[:2]!=[jid,m.OWNER] or not f[7].isdigit():continue
        if identity and (f[2],f[3])!=(identity.get('submitted'),identity.get('name')):continue
        matches.append(dict(submitted=f[2],name=f[3],state=f[4].split()[0].rstrip('+'),
                            exit=f[5],node=f[6],cores=int(f[7]),tag=f[8],elapsedSeconds=slurm_elapsed(f[9])))
    return matches[0] if len(matches)==1 else None


def adopt_job(jid):
    row=external_job(jid)
    if not row:return 404,dict(message='Slurm 未返回属于本人且身份唯一的作业。')
    if row['tag'].startswith('w3-'):
        rid=row['tag'][3:]
        if re.fullmatch('[a-f0-9]{32}',rid):
            code,detail=regression_detail(rid)
            if code==200 and detail.get('job')==jid:return 200,dict(request=rid,job=jid)
        return 409,dict(message='作业已由工作台提交，原始回执尚待核对。')
    rid=hashlib.sha256(('external/'+m.OWNER+'/'+jid+'/'+row['submitted']).encode()).hexdigest()[:32]
    folder=REGRESSIONS/rid
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    with (folder/'submit.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if not (folder/'receipt.json').exists():
            save_regression(folder/'receipt.json',dict(request=rid,user=m.OWNER,job=jid,
                time=int(time.mktime(time.strptime(row['submitted'],'%Y-%m-%dT%H:%M:%S'))),
                command='Slurm 作业 '+row['name'],cores=row['cores'],repo='',log='',
                message='已接管调度记录',external=dict(name=row['name'],submitted=row['submitted'])))
    global catalog_snapshot
    catalog_snapshot=None
    return 200,dict(request=rid,job=jid)


def regression_detail(rid):
    folder=REGRESSIONS/rid
    try:
        record=json.loads((folder/'receipt.json').read_text())
    except FileNotFoundError:
        return 404,dict(message='没有找到这次个人回归')
    jid=record.get('job','')
    if record.get('user')!=m.OWNER or record.get('request')!=rid:
        return 404,dict(message='没有找到这次个人回归')
    if not jid and record.get('rejected'):
        facts=execution_facts.snapshot(folder,record,'SUBMIT_FAILED','FAIL')
        report=w3_reports.publish_snapshot(folder,record,facts,'SUBMIT_FAILED')
        return 200,dict(request=rid,time=record.get('time',0),repo=record.get('repo',''),cores=record.get('cores',1),
                        job='',command=record['command'],state='SUBMIT_FAILED',node=None,exit=None,
                        report=report,finished=True,result=facts['result'],log='',tail='',
                        diagnosis=facts['diagnosis'],cases=facts['cases'],caseProgress=facts['caseProgress'],
                        resultVersion=facts['resultVersion'],factsAt=facts['factsAt'])
    if not re.fullmatch(r'[1-9][0-9]*',jid):
        with (folder/'submit.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            record=recover_job(folder,json.loads((folder/'receipt.json').read_text()))
        jid=record.get('job','')
        if not jid:return 200,dict(job='',command=record['command'],state='待核对',finished=False,tail='',log='',result=None)
    cached=folder/'slurm-final.json'
    if cached.is_file():
        state=json.loads(cached.read_text())
    else:
        state=regression_state(record)
        if state['state'] in FINAL_STATES:
            save_regression(cached,state)
    tail=regression_tail(folder,jid)
    result=regression_verdict(record['command'],tail)
    progress=None
    if state['state']=='RUNNING':
        chain,stage=log_activity(record['command'],tail)
        try:stamp=(folder/('slurm-'+jid+'.out')).lstat().st_mtime_ns
        except OSError:stamp=0
        progress=running_progress(folder,chain,stage,stamp)
    try:
        report_id=(folder/'report.id').read_text().strip()
    except FileNotFoundError:
        report_id=''
    case_history.sync_history(list(case_history.receipts()))
    facts=execution_facts.snapshot(folder,record,state['state'],result)
    ctx=run_diagnosis.json_file(folder/'case-context.json')
    if state['state'] in FINAL_STATES:
        report_id=w3_reports.publish_snapshot(folder,record,facts,state['state'])
    return 200,dict(request=rid,time=record['time'],cores=record.get('currentCores',record['cores']),repo=record['repo'],job=jid,command=record['command'],state=state['state'],node=state['node'],exit=state['exit'],
                    report=report_id if re.fullmatch(r'[0-9a-f]{64}',report_id) else None,
                    finished=state['state'] in FINAL_STATES,result=facts['result'],log=record['log'],
                    elapsedSeconds=state.get('elapsedSeconds'),queueReason=state.get('queueReason'),progress=progress,
                    caseProgress=facts['caseProgress'],cases=facts['cases'],resultVersion=facts['resultVersion'],factsAt=facts['factsAt'],
                    diagnosis=facts['diagnosis'],affected=facts['affected'],
                    changes=ctx.get('changes',{}),dv=ctx.get('verify',''),rtl=ctx.get('rtl',''),
                    scopeReview=json.loads((folder/'scope-review.json').read_text()) if (folder/'scope-review.json').is_file() else None,
                    tail='\n'.join(tail.splitlines()[-120:]))


def regression_tail(folder,jid):
    tail=''
    try:
        fd=os.open(str(folder/('slurm-'+jid+'.out')),os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as stream:
            info=os.fstat(fd)
            if stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid():
                stream.seek(max(0,info.st_size-65536))
                tail=stream.read(65536).decode('utf-8','replace')
    except FileNotFoundError:
        pass
    return tail


def regression_verdict(command,tail):
    words=command.split()
    if len(words)>=3 and words[:2] in (['cgen','sim'],['case-run','single']):
        summaries=re.findall(r'^CGEN RESULT: (PASS|FAIL)\s*\n[=*-]+\s*\nCase: ([^\s]+)\s*$',tail,re.M)
        if summaries and summaries[-1][1]==words[2]:
            return summaries[-1][0]
    if words[:2]==['cgen','sim_batch']:
        summaries=re.findall(r'^CGEN BATCH RESULT: (PASS|FAIL)\s*$',tail,re.M)
        if summaries:
            return summaries[-1]
    return None


@lru_cache(maxsize=512)
def log_summary(rid,jid,command,inode,stamp,size):
    tail=regression_tail(REGRESSIONS/rid,jid)
    chain,stage=log_activity(command,tail)
    return regression_verdict(command,tail),chain,stage


def log_activity(command,tail):
    if not command.startswith(('cgen sim ','cgen sim_batch ','case-run single ')):
        return None,None
    chain=None
    stage=None
    for raw in tail.splitlines():
        line=raw.lstrip()
        if line.startswith('CURRENT_PATH') and re.match(r'^CURRENT_PATH\s*:',line):
            env=run_diagnosis.context(line)
            stage={run_diagnosis.GEN:'CGEN',run_diagnosis.REF:'REF','core':'BUILD'}.get(env)
            chain=None
        elif line.startswith('UVM_INFO') and '[BACH_COMPLETION]' in line:
            stage='DUT'
            event=re.search(r'\bchain=(\d{1,10})/(\d{1,10})\b',line)
            if not event or command.startswith('cgen sim_batch '):continue
            done,total=map(int,event.groups())
            if 0<=done<=total and total:
                chain=(done,total)
        elif line.startswith('UVM_') and (re.search(r'\[RNTST\] Running test (?:bach_core_|rvcore_)',line) or
                re.search(r'/st/(?:bach_dv|rvcore_dv)/',line) and run_diagnosis.runtime_marker(line)):
            stage='DUT'
        elif line.startswith('Regression begin:') and stage=='BUILD':
            stage='DISPATCH'
        elif line.startswith('Regression end!') and stage in ('BUILD','DISPATCH','DUT'):
            stage='FINISH'
        elif not stage and line.startswith(('DV work tree:','Case work tree:','Case Linux CPU affinity:','bach_dv environment ready:')):
            stage='PREP'
    return chain,stage


@lru_cache(maxsize=128)
def rtl_event_in(directory,inode,changed,interval):
    # Dispatch creates an event before simulation; the runner fills in outcome
    # later. Cache for at most one polling interval even for an in-place update.
    dispatched=False
    read_count=0
    with os.scandir(str(directory)) as entries:
        for i,entry in enumerate(entries):
            if i>=4096:break
            match=re.fullmatch(r'(bach_dv|rvcore_dv)-\d+-\d+\.json',entry.name)
            if not match:continue
            info=entry.stat(follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_size>4096:continue
            read_count+=1
            if read_count>64:break
            with run_diagnosis.read_owned(directory/entry.name) as f:
                try:event=json.loads(f.read(4097))
                except ValueError:continue
            if isinstance(event,dict) and event.get('env')==match[1] and event.get('name') and event.get('at'):
                dispatched=True
                outcome=str(event.get('outcome') or '').lower()
                if outcome=='pass' or re.search(r'\buvm_(?:error|fatal)\b',outcome):
                    return 'DUT'
    return 'DISPATCH' if dispatched else None


def running_progress(folder,chain,stage=None,stamp=0):
    phase={}
    phase_stamp=0
    try:
        fd=os.open(str(folder/'progress.json'),os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as f:
            info=os.fstat(fd)
            if stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid() and info.st_size<=1024:
                phase=json.loads(f.read(1024).decode())
                phase_stamp=info.st_mtime_ns
        if not isinstance(phase,dict):
            phase={}
    except (OSError,ValueError):
        pass
    env=phase.get('environment')
    if env in ('inst_generator','core_ref') and (not stage or phase_stamp>=stamp):
        stage='CGEN' if env=='inst_generator' else 'REF'
        stamp=phase_stamp
    counts={}
    if env in ('bach_dv','rvcore_dv'):
        total=phase.get('total')
        ticks=phase.get('ticks')
        if type(total) is int and total>0 and isinstance(ticks,str) and re.fullmatch(r'rtl-[a-zA-Z0-9_-]{1,64}',ticks):
            try:
                info=(folder/ticks).lstat()
                if stat.S_ISREG(info.st_mode) and info.st_uid==os.getuid() and info.st_size<=total:
                    counts=dict(done=info.st_size,total=total)
            except OSError:
                pass
    if chain and stage in (None,'DUT'):
        return dict(stage='DUT',label='DUT · 已退休 UID',done=chain[0],total=chain[1])
    events=folder/'case-events'
    try:
        info=events.lstat()
        if (stage not in ('DUT','FINISH') and stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid() and
                (stage not in ('CGEN','REF','PREP') or info.st_mtime_ns>=stamp)):
            stage=rtl_event_in(events,info.st_ino,info.st_mtime_ns,int(time.monotonic()//10)) or stage
    except OSError:
        pass
    if env in ('bach_dv','rvcore_dv') and stage not in ('DUT','DISPATCH','FINISH') and (not stage or phase_stamp>=stamp):
        stage='DISPATCH' if counts else 'BUILD'
    labels={'CGEN':'CGen 生成','REF':'REF 参考模型','BUILD':'RTL 准备 / 编译',
            'DUT':'DUT 仿真','DISPATCH':'RTL 用例调度','FINISH':'DUT 批次收尾','PREP':'工作区准备'}
    key={'DISPATCH':'BUILD','FINISH':'DUT'}.get(stage,stage)
    if stage not in ('DUT','DISPATCH','FINISH'):counts={}
    return dict(stage=key or 'UNKNOWN',label=labels.get(stage,'阶段待确认'),**counts)


def refresh_states(pending,states):
    # Two bounded bulk queries per group, regardless of the number of open views.
    ids=list(pending)
    for offset in range(0,len(ids),200):
        batch=ids[offset:offset+200]
        try:
            live=m.command(['squeue','-h','-u',m.OWNER,'-j',','.join(batch),'-o','%i|%T|%N|%k|%M|%R'],3)
        except (OSError,subprocess.SubprocessError):
            live=''
        for line in live.splitlines():
            p=line.split('|',5)
            if len(p)==6 and p[0] in pending and p[3]=='w3-'+pending[p[0]]:
                states[p[0]]=dict(state=p[1],node=p[2],exit=None,elapsedSeconds=slurm_elapsed(p[4]),
                                  queueReason=p[5].strip('()') if p[1]=='PENDING' else None)
        missing=[jid for jid in batch if jid not in states]
        if not missing:
            continue
        try:
            hist=m.command(['sacct','-n','-P','-X','-u',m.OWNER,'-j',','.join(missing),
                            '-o','JobIDRaw,User,State,ExitCode,NodeList,Comment,ElapsedRaw'],4)
        except (OSError,subprocess.SubprocessError):
            continue
        for line in hist.splitlines():
            p=line.split('|')
            if len(p)!=7 or p[0] not in pending or p[1]!=m.OWNER or p[5]!='w3-'+pending[p[0]]:
                continue
            state=dict(state=p[2].split()[0].rstrip('+'),exit=p[3],node=p[4],elapsedSeconds=slurm_elapsed(p[6]))
            states[p[0]]=state
            if state['state'] in FINAL_STATES:
                save_regression(REGRESSIONS/pending[p[0]]/'slurm-final.json',state)


def regression_plans():
    env=dict(os.environ,LC_ALL='C')
    proc=subprocess.run(['crontab','-l'],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                        universal_newlines=True,timeout=3)
    plans=[]
    if proc.returncode:
        return plans,('ok' if 'no crontab for' in proc.stderr.lower() else 'unavailable')
    zone='节点时间'
    for line in proc.stdout.splitlines():
        line=line.strip()
        if line.startswith('CRON_TZ='):
            zone=line[8:].strip('"\' ')
        if not line or line.startswith('#') or re.match(r'^\w+\s*=',line):
            continue
        parts=line.split(None,1 if line.startswith('@') else 5)
        if len(parts)!=(2 if line.startswith('@') else 6):
            continue
        match=re.search(r'(?:^|[\s/;])cgen\s+(git_regression|sim_batch|run_batch|sim)\b(?:\s+([A-Za-z0-9_.-]+))?',parts[-1])
        if match:
            plans.append(dict(schedule=' '.join(parts[:-1]),command=match[0].lstrip(' /;'),zone=zone))
    return plans,'ok'


catalog_lock=threading.Lock()
catalog_snapshot=None
catalog_at=0
last_activity={}


def task_catalog():
    global catalog_snapshot,catalog_at
    with catalog_lock:
        if catalog_snapshot is not None and time.monotonic()-catalog_at<4:
            return catalog_snapshot
        records=recent_regressions(None)
        case_history.sync_history(list(case_history.receipts()))
        states,pending={},{}
        for r in records:
            if not r.get('job') and not r.get('rejected') and time.monotonic()>recovery_checked.get(r['request'],0):
                folder=REGRESSIONS/r['request']
                with (folder/'submit.lock').open('a') as lock:
                    try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                    except BlockingIOError:continue
                    r.update(recover_job(folder,json.loads((folder/'receipt.json').read_text())))
                    recovery_checked[r['request']]=time.monotonic()+60
            jid=r.get('job','')
            if not re.fullmatch(r'[0-9]+',jid):
                continue
            cache=REGRESSIONS/r['request']/'slurm-final.json'
            if cache.is_file():
                states[jid]=json.loads(cache.read_text())
            elif r.get('external'):
                try:states[jid]=regression_state(r)
                except (OSError,subprocess.SubprocessError):states[jid]=dict(state='UNKNOWN',node=None,exit=None)
                if states[jid]['state'] in FINAL_STATES:save_regression(cache,states[jid])
            else:
                pending[jid]=r['request']
        refresh_states(pending,states)
        rows=[]
        active=set()
        for r in records:
            jid=r.get('job','')
            result=chain=stage=progress=None
            stamp=0
            rid=r['request']
            state=states.get(jid,{}).get('state','UNKNOWN')
            if jid and re.fullmatch(r'[0-9]+',jid):
                try:
                    st=(REGRESSIONS/r['request']/('slurm-'+jid+'.out')).lstat()
                    stamp=st.st_mtime_ns
                    result,chain,stage=log_summary(rid,jid,r['command'],st.st_ino,stamp,st.st_size)
                    if state=='RUNNING':
                        active.add(rid)
                        last=last_activity.get(rid)
                        if last and last[0]==st.st_ino and last[1]<=st.st_size:
                            stage=stage or last[3]
                            if stage=='DUT' and chain is None:chain=last[2]
                        last_activity[rid]=(st.st_ino,st.st_size,chain,stage)
                except FileNotFoundError:
                    pass
            if state=='RUNNING':
                progress=running_progress(REGRESSIONS/rid,chain,stage,stamp)
            if not jid and r.get('rejected'):
                state,result='SUBMIT_FAILED','FAIL'
            facts=execution_facts.snapshot(REGRESSIONS/rid,r,state,result)
            report=None
            if state in FINAL_STATES or state=='SUBMIT_FAILED':
                report=w3_reports.publish_snapshot(REGRESSIONS/rid,r,facts,state)
            context=run_diagnosis.json_file(REGRESSIONS/rid/'case-context.json')
            final_file=REGRESSIONS/rid/'slurm-final.json'
            ended_at=final_file.stat().st_mtime if final_file.is_file() and state in FINAL_STATES else None
            rows.append(dict(request=r['request'],job=jid,user=r['user'],repo=r['repo'],command=r['command'],
                             startedAt=context.get('start'),endedAt=ended_at,endSource='first-observed' if ended_at else None,
                             time=r['time'],cores=r.get('currentCores',r['cores']),state=state,result=facts['result'],
                             finished=state in FINAL_STATES or state=='SUBMIT_FAILED',
                             elapsedSeconds=states.get(jid,{}).get('elapsedSeconds'),queueReason=states.get(jid,{}).get('queueReason'),
                             diagnosis=facts['diagnosis'],report=report,resultVersion=facts['resultVersion'],factsAt=facts['factsAt'],cases=facts['cases'],
                             caseProgress={k:v for k,v in facts['caseProgress'].items() if k!='rows'} if facts['caseProgress'] else None,
                             progress=progress,message=r['message'] if not jid else ''))
        for rid in last_activity.keys()-active:
            del last_activity[rid]
        try:
            plans,availability=regression_plans()
        except (OSError,subprocess.SubprocessError):
            plans,availability=[],'unavailable'
        catalog_snapshot=dict(user=m.OWNER,time=int(time.time()),rows=rows,plans=plans,archives=w3_reports.catalog(),
                              planStatus=availability,host=socket.gethostname().split('.')[0])
        catalog_at=time.monotonic()
        return catalog_snapshot


def submit_regression(req, case_target=None, runner_dir=None, git=None, verify_versions=None):
    rid=req.get('request')
    mode=req.get('mode')
    name=req.get('name')
    simdir=req.get('rsim','')
    cores=req.get('cores',reg_options.SINGLE_CORES if mode=='sim' else None)
    try:
        simulation=sim_policy.validate(req['simulation']) if 'simulation' in req else None
    except ValueError as exc:return 400,dict(message=str(exc))
    partition=req.get('partition',reg_options.DEFAULT_PARTITION)
    spec=req.get('repo')
    ident=r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}'
    if (not isinstance(rid,str) or not re.fullmatch(r'[a-f0-9]{32}',rid)
            or mode not in ('sim','sim_batch')
            or not isinstance(name,str) or not re.fullmatch(ident,name)
            or not isinstance(simdir,str) or (simdir and not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.-]{0,127}',simdir))
            or not isinstance(partition,str) or not reg_options.NAME.fullmatch(partition)
            or type(cores) is not int or not 1<=cores<=64):
        return 400,dict(message='请核对回归类型、分区、名称、仿真目录和申请核数（1–64）。')
    if simulation and mode=='sim_batch' and type(simulation['proc']) is int and simulation['proc']>cores:
        return 400,dict(message='PROC 不能超过申请 CPU 核数，请减少并发数或增加核数。')
    try:
        repo=reg_options.workspace(spec)
    except (OSError,ValueError):
        return 400,dict(message='该账号无法使用此 dv_bachcore 工作区，请核对路径和环境。')
    cli=[mode,name]+(['rsim='+simdir] if simdir else [])
    if git and git.get('replay'):
        cli+=['gseed='+git['replay']['gseed'],'sseed='+git['replay']['sseed']]
    command='cgen '+' '.join(cli)
    if case_target is not None:
        command='case-run single '+name+' '+case_target['path']
    linked=bool(git and 'cgenConcurrency' in git)
    if linked:
        policy=git['cgenConcurrency']
        if (not isinstance(policy,dict) or policy.get('policy')!='allocation-v1' or not git.get('daily')
                or mode!='sim_batch' or case_target is not None
                or any(type(policy.get(k)) is not int or policy[k]!=cores for k in ('run_batch_proc','sim_batch_proc'))):
            return 400,dict(message='日常 Git 回归并发参数与申请核数不一致，请重新配置。')
    directory=REGRESSIONS/rid
    directory.mkdir(mode=0o700,parents=True,exist_ok=True)
    path=directory/'receipt.json'
    output=str(directory/'slurm-%j.out')
    with (directory/'submit.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if path.exists():
            old=json.loads(path.read_text())
            old.setdefault('partition',reg_options.DEFAULT_PARTITION)
            # A one-click retry may refer to a receipt from the former two-CPU default.
            requested_cores=old['cores'] if case_target is not None and 'cores' not in req else cores
            if old.get('simulation')!=simulation or old.get('git')!=git or (old['repo'],old['command'],old['cores'],old['partition'])!=(str(repo),command,requested_cores,partition):
                return 409,dict(message='提交编号已用于另一组参数，请重新配置。')
            old=recover_job(directory,old)
            return (200 if old.get('job') else 422 if old.get('rejected') else 409),old
        try:
            limit=next((p['maxCores'] for p in reg_options.partitions() if p['name']==partition),0)
            if not limit:
                return 400,dict(message='当前执行账号无法向所选分区提交，请重新选择。')
            if cores>limit:
                return 400,dict(message='{} 分区每笔作业最多可申请 {} 核。'.format(partition,limit))
            if case_target is None:
                catalog=reg_options.inputs(repo,git['dv'] if git else None)
                if mode=='sim' and name not in catalog['cases']:
                    return 400,dict(message='当前工作区的 CGen registry 中找不到这个 Case。')
                if mode=='sim_batch':
                    required_partition=catalog['batchRoute'].get('partition')
                    if required_partition and partition!=required_partition:
                        return 400,dict(message='当前工作区的 CGen 只允许在 {} 分区运行 Batch。'.format(required_partition))
                    # Older schedules can explicitly request CGen's reserved all batch.
                    if name not in catalog['batches'] and name!='all':
                        return 400,dict(message='当前工作区的 cgen.cfg 中找不到这个命名 Batch。')
                    minimum=1 if linked or simulation else max(catalog['batch'].values())
                    if cores<minimum:
                        return 400,dict(message='当前工作区的 Batch 至少需要 {} 核。'.format(minimum))
        except ValueError as exc:
            return 400,dict(message=str(exc))
        except (OSError,subprocess.SubprocessError):
            return 503,dict(message='暂时无法核对 Slurm 分区或工作区配置，请稍后重试。')
        job_name=('bach-case-' if case_target is not None else 'bach-local-')+rid
        record=dict(request=rid,user=m.OWNER,repo=str(repo),jobName=job_name,command=command,cores=cores,partition=partition,
                    time=int(time.time()),message='受理结果待核对，请先在 Slurm 核对作业备注 w3-'+rid)
        if simulation:
            record['simulation']=simulation
            (directory/'sim_policy.py').write_bytes(Path(sim_policy.__file__).read_bytes())
        if verify_versions is not None:
            # The existing-receipt path above must survive a new remote push or an outage.
            record['gitFreshness']=verify_versions()
        history_script=directory/'case_history.py'
        report_script=directory/'w3_reports.py'
        history_script.write_bytes(Path(case_history.__file__).read_bytes())
        report_script.write_bytes(Path(w3_reports.__file__).read_bytes())
        (directory/'case_progress.py').write_bytes(Path(case_progress.__file__).read_bytes())
        # Freeze the helpers alongside each receipt, including jobs already queued
        # when the personal agent is upgraded.
        (directory/'regression_options.py').write_bytes(Path(reg_options.__file__).read_bytes())
        sources=Path(sys.modules[reg_options.definitions.__module__].__file__)
        (directory/'case_sources.py').write_bytes(sources.read_bytes())
        prepare=''
        if git:
            record['git']=git
        if case_target is not None:
            record['caseTarget']=case_target
            (directory/'case_runner.py').write_bytes((runner_dir/'case_runner.py').read_bytes())
            launch='python3 -B '+shlex.quote(str(directory/'case_runner.py'))
        else:
            worktree=directory/repo.name
            checkout='--checkout' if git else '--checkout-local'
            record['privateWorkspace']=True
            prepare='python3 -B '+shlex.quote(str(directory/'regression_options.py'))+' '+checkout+' && cd '+shlex.quote(str(worktree))+' || exit 125; '
            launch=' '.join(shlex.quote(x) for x in [str(worktree/'st/pre_sim/generator/script/cgen')]+cli)
            if linked:
                helper=directory/'cgen_parallel.py'
                helper.write_bytes((ROOT/'cgen_parallel.py').read_bytes())
                launch='python3 -B '+shlex.quote(str(helper))
            if simulation:launch='python3 -B '+shlex.quote(str(directory/'sim_policy.py'))
        save_regression(path,record)
        # The project bootstrap sources env_setup.sh when TOP_ONLY is absent.
        wrap=('unset TOP_ONLY; export LOCAL={0} CGEN_W3_JOB_DIR={1}; {5}python3 -B {2} start; {3}; rc=$?; '
              'if test -f "$CGEN_W3_JOB_DIR/report.html"; then python3 -B {4} "$CGEN_W3_JOB_DIR"; fi; '
              'python3 -B {2} finish; exit "$rc"').format(
            shlex.quote(str(repo.parent if case_target is not None else directory)),shlex.quote(str(directory)),
            shlex.quote(str(history_script)),launch,shlex.quote(str(report_script)),prepare)
        cmd=[str(ROOT/'fastone-submit'),'--parsable','--partition='+partition,'--nodes=1',
             '--ntasks=1','--cpus-per-task='+str(cores),'--job-name='+job_name,
             '--comment=w3-'+rid,'--output='+output,'--wrap='+wrap]
        try:
            proc=subprocess.run(cmd,cwd=str(directory),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE,universal_newlines=True,timeout=20)
        except (OSError,subprocess.TimeoutExpired):
            return 503,record
        match=re.fullmatch(r'([1-9][0-9]*)(?:;[\w.-]+)?',proc.stdout.strip())
        if not match:
            error=proc.stderr.strip()
            if proc.returncode and error:
                record['message']='Slurm 提交失败：'+error[:400]
                if not proc.stdout.strip() and 'sbatch: error:' in error:
                    record['rejected']=True
                save_regression(path,record)
            return (422 if record.get('rejected') else 502),record
        jid=match[1]
        record.update(job=jid,log=output.replace('%j',jid),message='Slurm 已受理')
        save_regression(path,record)
        return 201,record


def job_cpu_shape(jid, partition, submitted):
    fields = 'JobID:32,UserID:16,State:18,SubmitTime:32,NumCPUs:12,NumNodes:12,NumTasks:12,CPUsPerTask:12,Comment:72'
    output = m.command(['squeue','-h','--array','--user',m.OWNER,'--jobs',jid,
                        '--partition',partition,'-O',fields],4)
    for line in output.splitlines():
        cols = line.split(None,8)
        if len(cols)>=8 and cols[:2]==[jid,str(os.getuid())] and cols[3]==submitted:
            try:
                return (cols[2],) + tuple(int(v) for v in cols[4:8]) + (cols[8].strip() if len(cols)>8 else '',)
            except ValueError:
                break
    return None


def resize_cpus(req):
    jid, node = req.get('job'), req.get('node')
    old, target = req.get('previous'), req.get('target')
    if (not isinstance(jid,str) or not m.JOB_ID.fullmatch(jid)
            or type(target) is not int or type(old) is not int or min(old,target)<1):
        return 400,dict(message='请输入至少 1 核的整数目标核数')
    sample = json.loads(feed('status').decode())
    selected = next((n for n in sample['nodes'] if n['name']==node and n['role']=='compute'),{})
    row = next((r for r in selected.get('activity',{}).get('queue',[]) if r['id']==jid),{})
    if (not sample.get('time') or time.time()-sample['time']>25 or not selected.get('total')):
        return 409,dict(message='节点采样已过期，请刷新后再试')
    if (row.get('user')!=m.OWNER or not row.get('cancellable') or row['submitted']!=req.get('submitted')):
        return 403,dict(message='仅可调整自己选中的排队作业，请刷新列表')
    if target>selected['total']:
        return 400,dict(message='申请超过本节点的逻辑 CPU 总数')
    # Multiple browser sessions of this SSH user share a lock. Slurm also
    # enforces ownership and job state when it executes the update RPC.
    lockdir=Path.home()/'.local/state/fastone-monitor'
    lockdir.mkdir(mode=0o700,parents=True,exist_ok=True)
    with (lockdir/'resize.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        args=(jid,row['partition'],row['submitted'])
        shape=job_cpu_shape(*args)
        if not shape or shape[0]!='PENDING':
            return 409,dict(message='作业已离开排队状态或其身份已变化')
        _, current, nodes, tasks, per_task, comment=shape
        if nodes!=1 or tasks<1 or per_task<1 or current!=tasks*per_task or target%tasks:
            return 400,dict(message='需要单节点、固定任务布局，目标核数须为任务数的整数倍')
        if current!=target and current!=old:
            return 409,dict(message='申请量已变为 {} 核，请刷新后重新确认'.format(current))
        adopted=hashlib.sha256(('external/'+m.OWNER+'/'+jid+'/'+row['submitted']).encode()).hexdigest()[:32]
        rid=comment[3:] if re.fullmatch(r'w3-[0-9a-f]{32}',comment) else adopted
        path=REGRESSIONS/rid/'receipt.json'
        rec=run_diagnosis.json_file(path)
        tracked=rec.get('job')==jid and rec.get('request')==rid and rec.get('user')==m.OWNER
        manual_proc=(rec.get('simulation') or {}).get('proc')
        if tracked and rec['command'].startswith('cgen sim_batch ') and type(manual_proc) is int and target//tasks<manual_proc:
            return 400,dict(message='本批次已指定 PROC={}，申请核数不能低于该并发数。'.format(manual_proc))
        linked=bool((rec.get('git') or {}).get('daily') and
                    (rec.get('git') or {}).get('cgenConcurrency',{}).get('policy')=='allocation-v1')
        if tracked and target<current and rec['command'].startswith('cgen sim_batch ') and not linked and not rec.get('simulation'):
            try:
                repo=reg_options.workspace(rec['repo'])
                minimum=max(reg_options.inputs(repo,(rec.get('git') or {}).get('dv'))['batch'].values())
            except (OSError,ValueError,subprocess.SubprocessError):
                return 409,dict(message='无法核对本批次的并发配置，暂时无法下调核数')
            if target<minimum:
                return 400,dict(message='本批次的 CGen 并发配置至少需要 {} 核'.format(minimum))
        if current!=target:
            try:
                m.command(['scontrol','update','JobId='+jid,'NumCPUs='+str(target),
                           'CPUsPerTask='+str(target//tasks)],5)
            except subprocess.CalledProcessError:
                return 409,dict(message='Slurm 拒绝调整，请刷新核对作业状态和资源限制')
            after=job_cpu_shape(*args)
            if not after or after[1:]!=(target,1,tasks,target//tasks,comment):
                return 409,dict(message='修改已提交，暂未读回目标核数，请刷新确认')
        if tracked and rec.get('currentCores',rec['cores'])!=target:
            # Preserve the original submission parameters for idempotent retries.
            with (path.parent/'submit.lock').open('a') as submission:
                fcntl.flock(submission,fcntl.LOCK_EX)
                receipt=json.loads(path.read_text())
                receipt['currentCores']=target
                save_regression(path,receipt)
        if current==target:
            return 200,dict(message='Slurm 当前已申请 {} 核'.format(target))
        return 200,dict(message='Slurm 已确认申请从 {} 核改为 {} 核（{} 个任务，每个 {} 核）'.format(
            current,target,tasks,target//tasks))


class Personal(m.Handler):
    def end_headers(self):
        if self.path=='/embedded':
            self.send_header('Content-Security-Policy','frame-ancestors '+WORKBENCH_ORIGIN)
        super().end_headers()

    @property
    def frame_options(self):
        return 'SAMEORIGIN' if self.path=='/monitor' else 'DENY'

    def send_data(self,status,body,mime='application/json',cookie=None):
        self.send_response(status)
        self.send_header('Content-Type',mime)
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(body)))
        if cookie:
            self.send_header('Set-Cookie',cookie)
        self.end_headers()
        self.wfile.write(body)

    def host_type(self):
        name, sep, port = self.headers.get('Host','').rpartition(':')
        if not sep or not re.fullmatch(r'[0-9]{1,5}',port):
            return None
        if name == browser_host:
            return 'browser'
        if name in ('127.0.0.1','localhost'):
            return 'loopback'
        return None

    def authorized(self,writing=False):
        global last_request
        host = self.headers.get('Host','')
        kind = self.host_type()
        token_ok = secrets.compare_digest(self.headers.get('Authorization','').encode(),('Bearer '+login_token).encode())
        if not token_ok and kind == 'browser':
            jar = SimpleCookie()
            try:
                jar.load(self.headers.get('Cookie',''))
                value = jar['fastone_session'].value
                token_ok = secrets.compare_digest(value.encode(),login_token.encode())
            except (CookieError,KeyError):
                pass
        ok = kind and token_ok and (not writing or self.headers.get('Origin')=='http://'+host)
        if ok:
            last_request = time.monotonic()
        return bool(ok)

    def do_GET(self):
        if self.path=='/embedded' and embed_digest and self.host_type()=='browser':
            self.send_data(200,m.PAGE,'text/html; charset=utf-8')
            return
        if self.path in WORKBENCH:
            kind=self.host_type()
            if not kind:
                self.send_error(403)
                return
            if kind=='loopback' and self.path=='/':
                # Browsers carry the fragment across this redirect. Only the unique
                # loopback hostname receives the cookie, even across tabs or ports.
                port=self.headers['Host'].rsplit(':',1)[1]
                self.send_response(302)
                self.send_header('Cache-Control','no-store')
                self.send_header('Location','http://{}:{}/'.format(browser_host,port))
                self.send_header('Content-Length','0')
                self.end_headers()
                return
            filename,mime=WORKBENCH[self.path]
            try:
                body=(ROOT/filename).read_bytes()
            except FileNotFoundError:
                if self.path!='/':
                    self.send_error(404)
                    return
                body=m.PAGE
            except OSError:
                self.send_error(503)
                return
            self.send_data(200,body,mime)
            return
        if not self.authorized():
            self.send_error(403)
            return
        if self.path.partition('?')[0]=='/api/project-bugs':
            args=parse_qs(urlsplit(self.path).query)
            try:
                result=project_bugs.read(args.get('env',[''])[0],args.get('id',[''])[0],args.get('refresh',[''])[0]=='1')
                self.send_data(200,json.dumps(result,ensure_ascii=False).encode())
            except project_bugs.Problem as exc:
                self.send_data(exc.status,json.dumps(dict(message=str(exc))).encode())
            except (ValueError,OSError,KeyError):
                self.send_data(503,json.dumps(dict(message='项目库暂不可读，请核对 Fastone Git 权限和环境配置。')).encode())
            return
        if self.path.partition('?')[0]=='/api/case-history':
            try:
                args=parse_qs(urlsplit(self.path).query)
                number=max(1,int(args.get('page',['1'])[0]))
                view=args.get('view',['runs'])[0]
                if view not in ('runs','summary'):
                    raise ValueError('invalid case history view')
                data=case_history.page(args.get('q',[''])[0][:180],args.get('result',[''])[0],number,
                                       view,args.get('case_name',[''])[0])
                self.send_data(200,json.dumps(data,ensure_ascii=False).encode())
            except ValueError:
                self.send_error(400)
            except OSError:
                self.send_error(503)
            return
        if self.path=='/monitor':
            self.send_data(200,m.PAGE,'text/html; charset=utf-8')
            return
        if self.path.partition('?')[0]=='/api/regression-options':
            try:
                query=parse_qs(urlsplit(self.path).query)
                repo=reg_options.workspace(query.get('repo',[''])[0])
                status,data=200,reg_options.options(repo)
            except ValueError as exc:
                status,data=400,dict(message=str(exc))
            except (OSError,subprocess.SubprocessError):
                status,data=503,dict(message='无法读取工作区或 Slurm 分区，请稍后重试。')
            return self.send_data(status,json.dumps(data).encode())
        if self.path=='/api/regressions':
            self.send_data(200,json.dumps(dict(user=m.OWNER,recent=recent_regressions())).encode())
            return
        if self.path=='/api/task-catalog':
            try:
                self.send_data(200,json.dumps(task_catalog()).encode())
            except (OSError,ValueError):
                self.send_error(503)
            return
        archived=re.fullmatch(r'/api/w3-reports/([0-9a-f]{64})',self.path)
        if archived:
            try:
                self.send_data(200,json.dumps(w3_reports.read(archived[1]),ensure_ascii=False).encode())
            except FileNotFoundError:
                self.send_error(404)
            except (OSError,ValueError):
                self.send_error(503)
            return
        detail=re.fullmatch(r'/api/regressions/([a-f0-9]{32})',self.path)
        if detail:
            try:
                code,data=regression_detail(detail[1])
            except (ValueError,OSError):
                code,data=503,dict(message='暂时无法读取作业详情')
            self.send_data(code,json.dumps(data).encode())
            return
        route = self.path.partition('/api/')[2]
        if route not in ('history','overview','status'):
            self.send_error(404)
            return
        try:
            self.send_data(200,feed(route))
        except OSError:
            self.send_error(503)

    def do_POST(self):
        global bootstrap
        if self.path=='/api/embed-login':
            auth = re.fullmatch(r'Bearer ([0-9a-f]{64})', self.headers.get('Authorization',''))
            if (not embed_digest or not auth or self.host_type()!='browser'
                    or self.headers.get('Origin')!='http://'+self.headers['Host']
                    or not secrets.compare_digest(hashlib.sha256(auth[1].encode()).hexdigest(),embed_digest)):
                self.send_error(403)
                return
            self.send_data(200,json.dumps(dict(key=login_token)).encode())
            return
        if self.path in ('/api/login','/api/ready'):
            exchange = self.path=='/api/login'
            host=self.headers.get('Host','')
            with grant_lock:
                ok=(bool(bootstrap) and self.host_type()
                    and self.headers.get('Origin')=='http://'+host
                    and secrets.compare_digest(self.headers.get('Authorization','').encode(),('Bearer '+bootstrap).encode()))
                if ok and exchange:
                    bootstrap=''
            if ok:
                use_cookie=exchange and self.host_type()=='browser'
                data=dict(key=login_token) if exchange and not use_cookie else dict(user=m.OWNER)
                cookie='fastone_session={}; Path=/; HttpOnly; SameSite=Strict'.format(login_token) if use_cookie else None
                self.send_data(200,json.dumps(data).encode(),cookie=cookie)
            else:
                self.send_error(403)
            return
        if not self.authorized(True):
            self.send_error(403)
            return
        if self.path=='/api/w3-reports':
            try:
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=w3_reports.MAX_BYTES or self.headers.get_content_type()!='application/octet-stream':
                    raise ValueError('请选择不超过 8 MiB 的 W3 HTML 文件。')
                raw=self.rfile.read(size)
                if len(raw)!=size:
                    raise ValueError('文件传输不完整。')
                meta=w3_reports.archive(raw)
                self.send_data(200,json.dumps(meta).encode())
            except (ValueError,UnicodeError) as exc:
                self.send_data(400,json.dumps(dict(message=str(exc))).encode())
            except OSError:
                self.send_error(503)
            return
        try:
            length = int(self.headers.get('Content-Length',0))
            max_body=32768 if self.path=='/api/project-bugs' else 1024
            if not 0<length<=max_body or self.headers.get_content_type()!='application/json':
                raise ValueError()
            req = json.loads(self.rfile.read(length).decode())
            if not isinstance(req,dict):
                raise ValueError()
            if self.path=='/api/project-bugs':
                status,result=200,project_bugs.write(req)
            elif self.path=='/api/regressions':
                status,result = submit_regression(req)
            elif self.path=='/api/remove-task-record':
                status,result = remove_task_record(req.get('request'))
            elif self.path=='/api/command':
                status,result = job_command(req.get('job'))
            elif self.path=='/api/increase-cpus':
                status,result = resize_cpus(req)
            elif self.path=='/api/cancel':
                m.snapshot = feed('status')
                status,msg = m.cancel_job(req)
                result = dict(message=msg)
            else:
                self.send_error(404)
                return
        except project_bugs.Problem as exc:
            self.send_data(exc.status,json.dumps(dict(message=str(exc))).encode())
            return
        except ValueError:
            self.send_error(400)
            return
        except (OSError,subprocess.SubprocessError):
            self.send_error(503)
            return
        self.send_data(status,json.dumps(result).encode())


def desktop_session():
    global bootstrap,browser_host
    if not os.environ.get('DISPLAY'):
        raise SystemExit('Open this launcher inside your Fastone graphical desktop.')
    feed('overview')
    browser_host='fm-'+secrets.token_hex(16)+'.localhost'
    bootstrap=secrets.token_hex(32)

    class LoopbackServer(m.Server):
        address_family=socket.AF_INET

    with LoopbackServer(('127.0.0.1',0),Personal) as server, tempfile.TemporaryDirectory(prefix='fastone-desktop-') as directory:
        entry=Path(directory)/'open.html'
        url='http://{}:{}/#ssh={}'.format(browser_host,server.server_address[1],bootstrap)
        # Other users on the login node can see process arguments. Only pass the
        # private file path to Firefox, and remove the file once login succeeds.
        entry.write_text('<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">'
                         '<script>location.replace('+json.dumps(url)+')</script>')
        browser=subprocess.Popen(['/usr/bin/firefox','--new-tab',entry.as_uri()])
        server.timeout=2
        while time.monotonic()-last_request<900:
            server.handle_request()
            if not bootstrap and entry.exists():
                entry.unlink()
            if bootstrap and browser.poll() not in (None,0):
                raise SystemExit('Firefox could not open the monitor inside this desktop.')


def main():
    global bootstrap,browser_host,embed_digest
    os.umask(0o077)
    if sys.argv[1:]==['--desktop']:
        desktop_session()
        return
    if len(sys.argv)!=2 or not re.fullmatch('[a-f0-9]{32}',sys.argv[1]):
        raise SystemExit('invalid session id')
    browser_host='fm-'+sys.argv[1]+'.localhost'
    handshake = sys.stdin.readline(160).strip()
    match = re.fullmatch(r'([0-9a-f]{64})(?: ([0-9a-f]{64}))?',handshake)
    if not match:
        raise SystemExit('missing SSH session handshake')
    bootstrap,embed_digest = match.groups('')
    feed('overview')
    folder = Path('/tmp')/('fastone-view-'+sys.argv[1])
    folder.mkdir(mode=0o700)
    sock = folder/'web.sock'
    try:
        with m.Server(str(sock),Personal) as server:
            server.timeout=5
            while time.monotonic()-last_request<900 and os.getppid()!=1:
                server.handle_request()
    finally:
        if sock.exists():
            sock.unlink()
        folder.rmdir()


if __name__=='__main__':
    main()
