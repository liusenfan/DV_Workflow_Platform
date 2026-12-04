"""Run as the Fastone user whose jobs and workspace this listener serves."""
import os
import socket
import struct
import sys
import fcntl
import hashlib
import json
import re
import subprocess
import threading
import time
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qs

import session
import job_view
from case_runner import select as select_case
from case_sources import run_case_source

_maintenance=threading.Lock()
_active_writes=0
_draining=False


@lru_cache(maxsize=256)
def coverage_table(key):
    table = session.w3_reports.read(key).get('coverage') or {}
    names = {'环境', 'SCORE', 'GROUP', 'LINE', 'TOGGLE', 'COND', 'FSM'}
    columns = table.get('columns', [])
    indices = [i for i, col in enumerate(columns) if col in names]
    def label(value):
        return value.get('label', '') if isinstance(value, dict) else value
    return dict(columns=[columns[i] for i in indices], rows=[
        [label(row[i]) for i in indices] for row in table.get('rows', [])
        if indices and len(row) == len(columns)])


def report_index():
    """Artifact metadata only; task state is read through the shared task catalog."""
    rows=[]
    for task in session.recent_regressions(None):
        rid=task.get('request','')
        if task.get('user')!=session.m.OWNER or not re.fullmatch('[a-f0-9]{32}',rid):continue
        try:
            key=(session.REGRESSIONS/rid/'report.id').read_text().strip()
            if re.fullmatch('[a-f0-9]{64}',key):rows.append(dict(request=rid,report=key))
        except FileNotFoundError:pass
    archives=[]
    for meta in session.w3_reports.catalog():
        try:archives.append(dict(meta=meta,coverage=coverage_table(meta['id'])))
        except FileNotFoundError:continue
    return dict(rows=rows,archives=archives)


def report_catalog():
    catalog = session.task_catalog()
    rows = []
    for task in catalog['rows']:
        if task.get('user') != session.m.OWNER or not re.fullmatch('[a-f0-9]{32}', task.get('request','')):
            continue
        row = {k:task.get(k) for k in ('request','job','command','time','result','state','cores','diagnosis')}
        path = session.REGRESSIONS / row['request'] / 'report.id'
        try:
            key = path.read_text().strip()
            if re.fullmatch('[a-f0-9]{64}', key):
                row['report'] = key
        except FileNotFoundError:
            pass
        if row['result'] or row.get('report'):
            rows.append(row)
    archives = []
    for meta in catalog['archives']:
        try:
            archives.append(dict(meta=meta, coverage=coverage_table(meta['id'])))
        except FileNotFoundError:
            continue
    return dict(rows=rows, archives=archives)


def stop_record(rid, remove):
    if not isinstance(rid, str) or not re.fullmatch('[a-f0-9]{32}', rid):
        return 400, dict(message='任务编号无效。')
    folder = session.REGRESSIONS / rid
    receipt = folder / 'receipt.json'
    if folder.is_symlink() or receipt.is_symlink() or not receipt.is_file() or receipt.stat().st_uid != os.getuid():
        return 404, dict(message='找不到该执行账号的任务。')
    rec = json.loads(receipt.read_text())
    job = rec.get('job', '')
    if rec.get('user') != session.m.OWNER or rec.get('request') != rid or not re.fullmatch('[1-9][0-9]*', job or ''):
        return 409, dict(message='无法确认该记录对应的 Slurm 作业。')
    with (folder / 'stop.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        terminal = folder / 'slurm-final.json'
        if not terminal.exists():
            session.refresh_states({job:rid}, {})
        if terminal.exists() and json.loads(terminal.read_text()).get('state') in session.FINAL_STATES:
            return session.remove_task_record(rid) if remove else (200, dict(message='作业已结束。'))
        rows = session.m.command(['squeue','-h','-j',job,'--user',session.m.OWNER,'-o','%i|%u|%k|%j'],5)
        matches = [line.split('|') for line in rows.splitlines()]
        live = next((a for a in matches if len(a)==4 and a[:3]==[job,session.m.OWNER,'w3-'+rid]), None)
        if rec.get('external'):
            verified=session.external_job(job,rec['external'])
            if verified and verified['state'] in session.FINAL_STATES:
                return session.remove_task_record(rid) if remove else (200,dict(message='作业已结束。'))
            live=next((a for a in matches if verified and len(a)==4 and a[:2]==[job,session.m.OWNER]
                       and a[3]==verified['name']),None)
        if not live:
            return 409, dict(message='Slurm 尚未确认任务身份或最终状态，请刷新后重试。')
        session.m.command(['scancel','--user',session.m.OWNER,'--name',live[3],job],5)
        if remove:
            (folder/'remove-after-stop').touch()
        session.catalog_snapshot=None
        return 202, dict(request=rid, message='已请求停止。'+('确认作业结束后自动移除记录。' if remove else '请查看 Slurm 状态。'))


def finish_removals():
    for marker in session.REGRESSIONS.glob('*/remove-after-stop'):
        path=marker.parent/'slurm-final.json'
        if path.is_file() and json.loads(path.read_text()).get('state') in session.FINAL_STATES:
            status,_=session.remove_task_record(marker.parent.name)
            if status==200:
                try: marker.unlink()
                except FileNotFoundError: pass


def failure_evidence(b,submit=False):
    rid=b.get('request')
    if not isinstance(rid,str) or not re.fullmatch('[0-9a-f]{32}',rid):raise ValueError('请求号无效。')
    folder=session.REGRESSIONS/rid
    status,detail=session.regression_detail(rid)
    if status!=200 or not detail.get('finished') or detail.get('result')!='FAIL':
        raise ValueError('只能分析本人已结束的失败任务。')
    rec=json.loads((folder/'receipt.json').read_text())
    ctx=session.run_diagnosis.json_file(folder/'case-context.json')
    history=session.run_diagnosis.json_file(folder/'case-history.json')
    rows=[row for row in history.get('rows',[]) if row.get('result')=='FAIL']
    if not rows and rec['command'].startswith(('cgen sim ','case-run single ')):
        rows=[dict(name=rec['command'].split()[2],command=rec['command'])]
    choices=[dict(name=session.case_history.case_name(r),command=r.get('command','')) for r in rows]
    occurrence=b.get('occurrence',0)
    if type(occurrence) is not int or occurrence<0 or occurrence>=max(1,len(rows)):
        raise ValueError('失败实例已变化。')
    row=rows[occurrence] if rows else {}
    name=session.case_history.case_name(row) if row else ''
    versions=[ctx.get('verify') or history.get('verify',''),ctx.get('rtl') or history.get('rtl','')]
    seeds=dict(re.findall(r'\b(gseed|sseed)=([0-9]{1,10})\b',row.get('command','')))
    if len(rows)==1 and len(seeds)<2:
        cmd=next((l for l in reversed(detail.get('tail','').splitlines()) if re.search(r'\bcgen sim '+re.escape(name)+r'\s',l) and 'gseed=' in l and 'sseed=' in l),'')
        seeds.update(dict(re.findall(r'\b(gseed|sseed)=([0-9]{1,10})\b',cmd)))
        facts=((detail.get('diagnosis') or {}).get('analysis') or {}).get('facts',[])
        for fact in facts:
            match=re.fullmatch(r'仿真器种子 · GEN (\d+)，RTL (\d+)',fact)
            if match:
                seeds.setdefault('gseed',match[1])
                seeds.setdefault('sseed',match[2])
    captured=ctx.get('changes',{})
    shas=[];patches={}
    evidence=True
    for label,version in zip(('dv','rtl'),versions):
        match=re.fullmatch(r'([0-9a-f]{40})(?:（有已跟踪文件改动）)?',version or '')
        if not match:evidence=False;continue
        shas.append(match[1])
        change=captured.get(label,{})
        if change.get('complete'):
            if change.get('trackedBytes'):patches[label]=change['sha256']
        elif not rec.get('git') or change or match[0]!=match[1]:evidence=False
    replay=bool(row.get('command','').split()[:2]!=['cgen','sim_only'] and not rec.get('caseTarget',{}).get('kind')=='native'
                and name and evidence and set(seeds)=={'sseed','gseed'})
    if submit:
        if not replay:raise ValueError('缺少已验证的干净双仓版本或原始双种子，无法按原条件补跑。')
        git=dict(dv=shas[0],rtl=shas[1],replay=dict(seeds,source=rid,occurrence=occurrence,patches=patches))
        return session.submit_regression(dict(request=b['replayId'],repo=rec['repo'],name=name,mode='sim',
            cores=1,partition=rec.get('partition','compute'),rsim='rsim',
            **({'simulation':rec['simulation']} if rec.get('simulation') else {})),runner_dir=Path(__file__).resolve().parent,git=git)
    previous=[]
    if name:
        for prior,data in session.case_history.history_files():
            if prior['request']==rid or prior['time']>=rec['time']:continue
            for r in data['rows']:
                if session.case_history.case_name(r)==name:previous.append(dict(job=prior['job'],result=r['result'],
                    at=prior['time'],verify=data.get('verify',''),rtl=data.get('rtl','')))
    previous.sort(key=lambda r:r['at'],reverse=True)
    passing=next((r for r in previous if r['result']=='PASS'),None)
    changed={};scene_diff=''
    if passing and rec['repo']:
        for key,root,base,head in [('DV',Path(rec['repo']),passing['verify'],versions[0]),('RTL',Path(rec['repo']).parent/'ai_core_50p_temp',passing['rtl'],versions[1])]:
            if all(re.fullmatch('[0-9a-f]{40}',s or '') for s in (base,head)):
                try:changed[key]=session.reg_options.git_text(root,'diff','--name-status',base,head,'--').splitlines()[:100]
                except ValueError:pass
                filename=(row.get('scene') or {}).get('path','')
                if key=='DV' and re.fullmatch(r'st/pre_sim/test/[A-Za-z0-9_./-]+\.lst',filename) and '..' not in Path(filename).parts:
                    try:scene_diff=session.reg_options.git_text(root,'diff','--no-ext-diff','--no-textconv','-U2',base,head,'--',filename)[:12000]
                    except ValueError:pass
    return 200,dict(name=name,choices=choices,diagnosis=detail.get('diagnosis'),failure=row.get('reason',''),history=previous[:10],
                    versions=versions,seeds=seeds,replay=replay,changes=changed,sceneDiff=scene_diff,workspace=captured)


class VersionConfirmationRequired(ValueError):
    pass


def freshness_check(refs, rows):
    # Include only the identities and observations the operator actually reviewed.
    fields=('selected','remote','remoteRef','branch','state','latest')
    snapshot=[(refs[k], [rows[k][f] for f in fields]) for k in ('dv','rtl')]
    return hashlib.sha256(json.dumps(snapshot,ensure_ascii=True).encode()).hexdigest()


def launch_git_regression(repo,b):
    action=b['action']
    name=b.get('name')
    mode=b.get('mode') or ('daily' if action=='submit' and name!='all' else 'full')
    if mode not in ('daily','full'):
        raise ValueError('请选择日常或全量 Git 回归。')
    if mode=='daily' and action=='branches':
        return 200,session.reg_options.daily_git_branches(repo)
    versions={k:b[k] for k in ('dv','rtl')}
    if action in ('preview','update'):
        if mode=='full' and action=='preview':
            plan=dict(session.reg_options.git_plan(repo,versions['dv'],versions['rtl']))
        elif mode!='daily':
            raise ValueError('无效的版本核对操作。')
        else:
            lock=b.get('locked')
            if lock is not None and (not isinstance(lock,dict) or any(
                not re.fullmatch('[0-9a-f]{40}',str(lock.get(k,''))) for k in versions)):
                raise ValueError('锁定的版本无效，请重新核对。')
            plan=session.reg_options.daily_git_plan(repo,versions['dv'],versions['rtl'],update=action=='update',locked=lock)
            plan['check']=freshness_check(versions,plan['freshness'])
        compute=next((p for p in session.reg_options.partitions() if p['name']=='compute'),None)
        if compute is None:
            raise ValueError('当前账号无法提交到 compute 分区，请检查分区权限和状态。')
        plan['resources']=dict(partition='compute',minCores=1,maxCores=compute['maxCores'],concurrencyLinked=True)
        return 200,plan
    if action!='submit' or any(not isinstance(v,str) or not re.fullmatch('[0-9a-f]{40}',v) for v in versions.values()):
        raise ValueError('请先锁定两份提交。')
    if (mode=='full')!=(name=='all'):
        raise ValueError('请选择与日常或全量回归对应的批次。')
    manifest=b.get('manifest','')
    if not isinstance(manifest,str) or len(manifest.encode())>480000:
        raise ValueError('交付清单过长。')
    for line in manifest.splitlines():
        if line.strip() and not re.fullmatch(r'(bach_dv|rvcore_dv)\s+[\w.-]+\s+[1-9]\d*',line.strip()):
            raise ValueError('清单每行填写：环境 Case名称 次数。')
    git=dict(versions,manifest=manifest)
    verify=None
    if mode=='daily':
        refs=b.get('refs')
        check=b.get('check')
        keep=b.get('keepCurrent',False)
        if (not isinstance(refs,dict) or set(refs)!=set(versions) or
                not all(isinstance(refs[k],str) for k in versions) or type(keep) is not bool or
                not isinstance(check,str) or not re.fullmatch('[0-9a-f]{64}',check)):
            raise VersionConfirmationRequired('版本核对尚未完成，请先核对 DV 和 RTL。')
        git['daily']=dict(refs=refs,check=check,keepCurrent=keep)
        def verify():
            now=session.reg_options.daily_git_freshness(repo,refs['dv'],refs['rtl'],locked=versions)
            if check!=freshness_check(refs,now):
                raise VersionConfirmationRequired('版本核对结果已变化，请重新查看两个仓库，再确认提交。')
            if not keep and any(row['state']!='current' for row in now.values()):
                raise VersionConfirmationRequired('版本核对发现差异或远端暂不可用，请选择更新或明确保留锁定版本。')
            return now
        config=session.reg_options.inputs(repo,versions['dv'])
    else:
        config=session.reg_options.git_plan(repo,versions['dv'],versions['rtl'])
    configurable=mode=='daily' or 'simulation' in b
    minimum=1 if configurable else max(config['batch'].values())
    cores=b.get('cores',2) if configurable else minimum
    if type(cores) is not int or not minimum<=cores<=64:
        raise ValueError('申请 CPU 核数必须为整数，所选 DV 版本的 Batch 至少需要 %s 核，最多 64 核。'%minimum)
    if mode=='daily':
        git['cgenConcurrency']=dict(policy='allocation-v1',run_batch_proc=cores,sim_batch_proc=cores)
    request=dict(request=b['request'],mode='sim_batch',name=name,repo=str(repo),rsim='rsim_w3',
                 partition='compute',cores=cores)
    if 'simulation' in b:request['simulation']=b['simulation']
    return session.submit_regression(request,runner_dir=Path(__file__).resolve().parent,git=git,verify_versions=verify)


class Agent(session.Personal):
    def authorized(self, writing=False):
        peer = self.connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
        return struct.unpack("3i", peer)[1] == gateway_uid

    def do_GET(self):
        route,_,query_string=self.path.partition('?')
        if route=='/api/storage-usage':
            if not self.authorized():return self.send_error(403)
            import storage_agent
            return self.send_data(200,json.dumps(storage_agent.snapshot(session.REGRESSIONS,session.m.OWNER,Path.home(),parse_qs(query_string).get('tasks')==['1'])).encode())
        if route in ('/api/workspace-catalog','/api/workspace-case-source'):
            if not self.authorized():return self.send_error(403)
            try:
                from case_sources import workspace_catalog, source_excerpt
                query=parse_qs(query_string)
                repo=session.reg_options.workspace(query.get('repo',[session.reg_options.DEFAULT_REPO])[0])
                if route=='/api/workspace-catalog':data=workspace_catalog(repo)
                else:
                    target=select_case(repo,query.get('file',[''])[0],query.get('case',[''])[0])
                    raw=(repo/target['path']).read_bytes()
                    data=source_excerpt(raw,target['sha'],target['path'],target['name'])
                return self.send_data(200,json.dumps(data).encode())
            except (ValueError,OSError,subprocess.SubprocessError) as exc:
                return self.send_data(503,json.dumps(dict(message=str(exc))).encode())
        if route=='/api/environment-health':
            peer_uid=struct.unpack('3i',self.connection.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[1]
            if peer_uid not in (gateway_uid,os.getuid()):return self.send_error(403)
            data=dict(protocol=1,uid=os.getuid(),login=session.m.OWNER,gatewayUid=gateway_uid,simulationConfig=2,gitWorkspace=1,storageUsage=1,
                      release=Path(__file__).resolve().parent.name,environmentConfig=2,draining=_draining)
            return self.send_data(200,json.dumps(data).encode())
        if route=='/api/simulation-baseline':
            if not self.authorized():return self.send_error(403)
            try:
                repo=session.reg_options.workspace(parse_qs(query_string).get('repo',[session.reg_options.DEFAULT_REPO])[0])
                cfg=repo/'st/bach_dv/rsim/env_cfg'
                def values(name):
                    with session.run_diagnosis.read_owned(cfg/name) as stream:text=stream.read(65536)
                    return dict(re.findall(r'^(\w+)\s*=\s*(.+)$',text,re.M))
                single=values('single.cfg');batch=dict(single,WAVE='0',COV='1',VCS_LOG='0',UVM_VERBOSITY='UVM_NONE');batch.update(values('batch.cfg'))
                return self.send_data(200,json.dumps(dict(sim=single,sim_batch=batch,scope='st/bach_dv/rsim；其他目录以本轮执行参数为准')).encode())
            except (OSError,ValueError):return self.send_error(404)
        if route=='/api/environment-check':
            if not self.authorized():return self.send_error(403)
            try:
                from environment_check import inspect_environment
                params=parse_qs(query_string)
                data=inspect_environment(params.get('repo',[session.reg_options.DEFAULT_REPO])[0],params.get('remote',['0'])[0]=='1')
            except ValueError as exc:
                return self.send_data(400,json.dumps(dict(message=str(exc))).encode())
            except (OSError,subprocess.SubprocessError):
                return self.send_data(503,json.dumps(dict(message='读取本人 Slurm 作业列表失败。')).encode())
            return self.send_data(200,json.dumps(data).encode())
        if route=='/api/case-run-source':
            if not self.authorized():return self.send_error(403)
            try:
                query=parse_qs(query_string)
                if set(query)!={'request','file','case'} or any(len(v)!=1 for v in query.values()):
                    raise ValueError('Invalid source query')
                source=run_case_source(session.REGRESSIONS,session.m.OWNER,query['request'][0],query['file'][0],query['case'][0])
            except (OSError,ValueError,TypeError,AttributeError):
                return self.send_error(404)
            return self.send_data(200,json.dumps(source,ensure_ascii=False).encode())
        view=re.fullmatch(r'/api/job-view/([0-9a-f]{32})',route)
        if view:
            if not self.authorized():return self.send_error(403)
            folder=session.REGRESSIONS/view[1]
            rec=session.run_diagnosis.json_file(folder/'receipt.json')
            if folder.is_symlink() or rec.get('request')!=view[1] or rec.get('user')!=session.m.OWNER:return self.send_error(404)
            query=parse_qs(query_string)
            if set(query)-{'case','diff','print'} or any(len(v)!=1 for v in query.values()) or len(query)>1:return self.send_error(400)
            try:
                if 'diff' in query:
                    if query['diff'][0] not in ('dv','rtl'):return self.send_error(400)
                    data=job_view.patch_view(folder,query['diff'][0])
                else:
                    status,detail=session.regression_detail(view[1])
                    if status!=200:return self.send_error(status)
                    if 'print' in query:
                        if query['print']!=['1']:return self.send_error(400)
                        if not detail.get('finished') or not rec.get('command','').startswith('cgen sim_batch '):
                            return self.send_data(409,json.dumps(dict(message='仅已结束的批量回归支持打印报告。')).encode())
                        data=job_view.batch_print(folder,rec,detail)
                    else:data=job_view.build(folder,rec,detail,query.get('case',[None])[0])
                    if not query:data['detail']=detail
                return self.send_data(200,json.dumps(data,ensure_ascii=False).encode())
            except (OSError,ValueError,KeyError):return self.send_error(404)
        artifact=re.fullmatch(r'/api/run-artifacts/([0-9a-f]{32})/(report\.html|dv\.patch|rtl\.patch|scope-review\.json)',self.path)
        if artifact:
            if not self.authorized():return self.send_error(403)
            folder=session.REGRESSIONS/artifact[1]
            rec=session.run_diagnosis.json_file(folder/'receipt.json')
            if folder.is_symlink() or rec.get('request')!=artifact[1] or rec.get('user')!=session.m.OWNER:return self.send_error(404)
            path=folder/artifact[2]
            if artifact[2]=='report.html':
                try:key=(folder/'report.id').read_text().strip()
                except FileNotFoundError:return self.send_error(404)
                if not re.fullmatch('[a-f0-9]{64}',key):return self.send_error(404)
                path=session.w3_reports.ROOT/(key+'.html')
                if not path.is_file() and (folder/'report.html').is_file():
                    raw=(folder/'report.html').read_bytes()
                    if hashlib.sha256(raw).hexdigest()==key:return self.send_data(200,raw,'application/octet-stream')
            if path.is_symlink() or not path.is_file():return self.send_error(404)
            return self.send_data(200,path.read_bytes(),'application/octet-stream')
        if self.path=='/api/case-result-rows':
            if not self.authorized():return self.send_error(403)
            results=[]
            for rec,data in session.case_history.history_files():
                for i,row in enumerate(data['rows']):
                    scene={k:v for k,v in (row.get('scene') or {}).items() if k in ('path','sha','fingerprint')}
                    results.append(dict(case_name=session.case_history.case_name(row),result=row['result'],
                                        sourceKind=row.get('sourceKind'),command=row.get('command',''),
                                        scene=scene,
                                        request=rec['request'],kind=data['kind'],job=data['job'],
                                        at=row.get('at') or data.get('start') or 0,ordinal=i,occurrenceId=row.get('occurrenceId'),
                                        durationSeconds=row.get('durationSeconds'),durationSource=row.get('durationSource')))
            results.sort(key=lambda r:(r['at'],r['request'],r['ordinal']),reverse=True)
            return self.send_data(200,json.dumps(results).encode())
        if self.path in ('/api/case-tree-index','/api/case-tree-index?latest=1'):
            if not self.authorized():
                return self.send_error(403)
            refs={}
            for rec,data in session.case_history.history_files():
                for i,row in enumerate(data['rows']):
                    if row['result']=='UNRUN':
                        continue
                    cli=(row.get('command') or '').split()
                    kind=row.get('sourceKind') or ''
                    if not kind and cli[:1]==['cgen'] and len(cli)>1:
                        if cli[1]=='sim_only':kind='native'
                        elif cli[1] in ('sim','run','gen'):kind='scene'
                    key=(session.case_history.case_name(row),(row.get('scene') or {}).get('path',''),kind)
                    ref=refs.setdefault(key,dict(name=key[0],path=key[1],kind=kind,count=0))
                    ref['count']+=1
                    # Match the history page's order, including ties within a batch.
                    rank=(row.get('at') or data.get('start') or 0,rec['request'],i)
                    if 'rank' not in ref or rank>ref['rank']:
                        ref.update(rank=rank,at=rank[0],result=row['result'])
            result=sorted(refs.values(),key=lambda ref:ref['rank'],reverse=True)
            for ref in result:
                del ref['rank']
            return self.send_data(200,json.dumps(result).encode())
        if self.path=='/api/report-index':
            if not self.authorized():return self.send_error(403)
            return self.send_data(200,json.dumps(report_index(),ensure_ascii=False).encode())
        if self.path=='/api/report-catalog':
            if not self.authorized():
                return self.send_error(403)
            return self.send_data(200,json.dumps(report_catalog()).encode())
        if self.path=='/api/task-catalog' and self.authorized():
            finish_removals()
        super().do_GET()

    def do_POST(self):
        global _active_writes,_draining
        if self.path=='/api/environment-drain':
            peer=struct.unpack('iII',self.connection.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[1]
            if peer!=os.getuid():return self.send_error(403)
            try:
                size=int(self.headers.get('Content-Length',0))
                if not 0<size<1024:raise ValueError()
                data=json.loads(self.rfile.read(size));assert type(data['drain']) is bool
            except (ValueError,KeyError,TypeError,AssertionError):return self.send_error(400)
            with _maintenance:
                import storage_agent
                _draining=data['drain'];active=_active_writes+sum(j.get('status')=='running' for j in storage_agent.JOBS.values())
            return self.send_data(200,json.dumps(dict(active=active,draining=_draining)).encode())
        with _maintenance:
            if _draining:return self.send_data(503,json.dumps(dict(message='执行端正在更新，请稍后重试；已提交作业继续运行。')).encode())
            _active_writes+=1
        try:return self.handle_post()
        finally:
            with _maintenance:_active_writes-=1

    def handle_post(self):
        if self.path in ('/api/storage-preview','/api/storage-clean','/api/storage-round'):
            if not self.authorized(True):return self.send_error(403)
            try:
                size=int(self.headers.get('Content-Length',0))
                if not 0<size<=2048:raise ValueError('清理参数无效。')
                b=json.loads(self.rfile.read(size));import storage_agent
                def capture(folder,rec):
                    if rec.get('command','').startswith('cgen sim_batch '):session.case_history.refresh_batch(folder,rec)
                    status,detail=session.regression_detail(rec['request'])
                    if status!=200 or not detail.get('finished'):raise ValueError('任务终态未确认。')
                    facts=session.execution_facts.snapshot(folder,rec,detail['state'],detail.get('result'))
                    view=job_view.build(folder,rec,detail)
                    report=job_view.batch_print(folder,rec,detail) if rec.get('command','').startswith('cgen sim_batch ') else None
                    case_views={}
                    for row in (facts.get('caseProgress') or {}).get('rows',[]):
                        if row.get('status',row.get('result'))=='FAIL':
                            case_views[row['id']]=job_view.build(folder,rec,detail,row['id'])
                    archived=dict(schema=1,request=rec['request'],state=detail['state'],facts=facts,view=view,report=report,caseViews=case_views,at=time.time())
                    if len(json.dumps(archived).encode())>60*1024*1024:raise ValueError('归档证据超过安全读取上限，未清理。')
                    return archived
                if self.path.endswith('round'):result=storage_agent.archive_round(session.REGRESSIONS,session.m.OWNER,b.get('request'),capture)
                elif self.path.endswith('preview'):result=storage_agent.preview(session.REGRESSIONS,session.m.OWNER,b.get('request'))
                else:result=storage_agent.clean(session.REGRESSIONS,session.m.OWNER,b.get('request'),b.get('token'),capture,b.get('version'))
                return self.send_data(200,json.dumps(result).encode())
            except (ValueError,TypeError,KeyError) as exc:return self.send_data(409,json.dumps(dict(message=str(exc))).encode())
            except (OSError,subprocess.SubprocessError):return self.send_data(503,json.dumps(dict(message='暂时无法核对目录或调度状态，未启动新的清理。')).encode())
        if self.path == '/api/w5':
            if not self.authorized(True):
                return self.send_error(403)
            try:
                size = int(self.headers.get('Content-Length', 0))
                if not 0 < size <= 131072:
                    raise ValueError('场景配置过长。')
                data = json.loads(self.rfile.read(size))
                if data.get('action') not in ('options', 'create', 'run'):
                    raise ValueError('场景操作无效。')
                repo = session.reg_options.workspace(data.get('repo', session.reg_options.DEFAULT_REPO))
                payload = dict(data, repo=str(repo))
                checked = subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('scene_development.py'))],
                    input=json.dumps(payload).encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
                result = json.loads(checked.stdout)
                if checked.returncode or result.get('error'):
                    raise ValueError(result.get('error', 'CGen 校验失败。'))
                code = 200
                if data['action'] == 'run':
                    target = select_case(repo, result['file'], result['name'])
                    req = dict(request=data.get('request'), mode='sim', name=result['name'], repo=str(repo))
                    req.update((k, data[k]) for k in ('cores', 'partition','simulation') if k in data)
                    code, result = session.submit_regression(req, target, Path(__file__).resolve().parent)
            except (ValueError, TypeError, KeyError) as exc:
                code, result = 400, dict(message=str(exc))
            except subprocess.TimeoutExpired:
                code, result = 503, dict(message='CGen 配置检查超时，尚未提交仿真。')
            except (OSError, subprocess.SubprocessError):
                code, result = 503, dict(message='无法读取个人工作区或执行 CGen 校验。')
            return self.send_data(code, json.dumps(result).encode())
        if self.path in ('/api/failure-evidence','/api/failure-replay'):
            if not self.authorized(True):return self.send_error(403)
            try:
                size=int(self.headers.get('Content-Length',0))
                if not 0<size<=2048:raise ValueError('请求参数过长。')
                status,result=failure_evidence(json.loads(self.rfile.read(size)),self.path.endswith('replay'))
            except (ValueError,KeyError,TypeError) as exc:status,result=400,dict(message=str(exc))
            except (OSError,subprocess.SubprocessError):status,result=503,dict(message='暂时无法读取原始证据。')
            return self.send_data(status,json.dumps(result).encode())
        if self.path in ('/api/adopt-job','/api/plan-fingerprint'):
            if not self.authorized(True):return self.send_error(403)
            try:
                size=int(self.headers.get('Content-Length',0))
                if not 0<size<=4096:raise ValueError('请求长度无效。')
                b=json.loads(self.rfile.read(size))
                if self.path=='/api/adopt-job':status,result=session.adopt_job(b['job'])
                else:
                    repo=session.reg_options.workspace(b['repo'])
                    basis=[session.reg_options.git_text(d,'rev-parse','HEAD').strip() for d in
                           (repo,repo.parent/'ai_core_50p_temp')]
                    opts=session.reg_options.inputs(repo)
                    basis.extend([opts['batch'],opts['cases'],opts['scope'],opts['registry']])
                    status,result=200,dict(digest=hashlib.sha256(json.dumps(basis,sort_keys=True).encode()).hexdigest(),
                                           dv=basis[0],rtl=basis[1],cores=max(opts['batch'].values()))
            except (ValueError,KeyError,TypeError) as exc:status,result=400,dict(message=str(exc))
            except (OSError,subprocess.SubprocessError):status,result=503,dict(message='Slurm 或工作区暂不可用。')
            return self.send_data(status,json.dumps(result).encode())
        if self.path=='/api/git-launch':
            if not self.authorized(True):return self.send_error(403)
            try:
                size=int(self.headers.get('Content-Length',0))
                if not 0<size<=524288:raise ValueError('请求过长。')
                b=json.loads(self.rfile.read(size))
                if not isinstance(b,dict):raise ValueError('提交参数无效。')
                repo=session.reg_options.workspace(b.get('repo',session.reg_options.DEFAULT_REPO))
                status,result=launch_git_regression(repo,b)
            except VersionConfirmationRequired as exc:status,result=409,dict(message=str(exc))
            except (TypeError,ValueError,KeyError) as exc:status,result=400,dict(message=str(exc))
            except (OSError,subprocess.SubprocessError):status,result=503,dict(message='Git 仓库暂不可用，请重新核对。')
            return self.send_data(status,json.dumps(result).encode())
        if self.path=='/api/run-case':
            if not self.authorized(True):
                return self.send_error(403)
            try:
                size=int(self.headers.get('Content-Length',0))
                if not 0<size<=2048: raise ValueError('提交参数无效。')
                data=json.loads(self.rfile.read(size))
                if not isinstance(data,dict): raise ValueError('提交参数无效。')
                repo=session.reg_options.workspace(data.get('repo',session.reg_options.DEFAULT_REPO))
                target=select_case(repo,data.get('file'),data.get('name'))
                if data.get('sha') and data['sha']!=target['sha']:
                    raise ValueError('工作区定义已变化，请刷新 Case 目录后重新提交。')
                req=dict(request=data.get('request'),mode='sim',name=target['name'],repo=str(repo))
                req.update((k,data[k]) for k in ('cores','partition','simulation') if k in data)
                code,result=session.submit_regression(req,target,Path(__file__).resolve().parent)
            except (ValueError,TypeError) as exc:
                code,result=400,dict(message=str(exc))
            except OSError:
                code,result=503,dict(message='无法读取个人工作区或写入任务记录。')
            return self.send_data(code,json.dumps(result).encode())
        if self.path=='/api/retain-history':
            if not self.authorized(True):return self.send_error(403)
            try:
                size=int(self.headers.get('Content-Length',0))
                if not 0<size<=4096:raise ValueError('保存参数过长。')
                data=json.loads(self.rfile.read(size))
                import history_evidence
                result=history_evidence.retain(session.REGRESSIONS,session.m.OWNER,data.get('request'),data.get('waves',False))
                return self.send_data(200,json.dumps(result).encode())
            except (ValueError,TypeError,AttributeError) as e:return self.send_data(400,json.dumps(dict(message=str(e))).encode())
            except OSError:return self.send_data(503,json.dumps(dict(message='证据目录暂不可用，尚未标记保存成功。')).encode())
        if self.path!='/api/stop-record':
            return super().do_POST()
        if not self.authorized(True):
            return self.send_error(403)
        try:
            size=int(self.headers.get('Content-Length',0))
            if not 0<size<=1024: raise ValueError()
            data=json.loads(self.rfile.read(size))
            if not isinstance(data,dict) or type(data.get('remove')) is not bool: raise ValueError()
            code,result=stop_record(data.get('request'),data['remove'])
        except (ValueError,TypeError):
            code,result=400,dict(message='任务参数无效。')
        except (OSError,subprocess.SubprocessError):
            code,result=503,dict(message='未能确认 Slurm 操作，请刷新核对。')
        self.send_data(code,json.dumps(result).encode())


def refresh_case_history():
    while True:
        time.sleep(60)
        try:
            session.case_history.sync_history(list(session.case_history.receipts()))
        except Exception as exc:
            print('Case history refresh failed: {}'.format(type(exc).__name__),file=sys.stderr,flush=True)


if __name__ == "__main__":
    from environment_agent_runtime import agent_listener, runtime_directory

    if len(sys.argv) not in (2, 4) or (len(sys.argv) == 4 and sys.argv[2] != '--lock-fd'):
        raise SystemExit('usage: agent.py GATEWAY_UID [--lock-fd FD]')
    gateway_uid = int(sys.argv[1])
    os.umask(0o077)
    folder = runtime_directory(os.environ.get('WORKBENCH_AGENT_DIR', '/tmp'), os.getuid())
    lock = agent_listener(folder, int(sys.argv[3]) if len(sys.argv) == 4 else None)
    path = folder / "web.sock"
    with session.m.Server(str(path), Agent) as server:
        os.chmod(str(path), 0o666)
        threading.Thread(target=refresh_case_history,daemon=True).start()
        server.serve_forever()
