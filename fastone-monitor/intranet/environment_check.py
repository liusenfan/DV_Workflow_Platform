"""Bound-user preflight: read files and scheduler/Git metadata, never submit jobs."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import subprocess
import tempfile
import time
from urllib.parse import urlsplit
import regression_options as options


def command(args,cwd=None,timeout=8,env=None):
    p=subprocess.Popen(args,cwd=str(cwd) if cwd else None,env=env or dict(os.environ,GIT_OPTIONAL_LOCKS='0'),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
    try:stdout,stderr=p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(p.pid,signal.SIGKILL);p.communicate();raise
    if p.returncode:
        error=stderr.decode('utf-8',errors='replace').lower()
        reason='命令未通过'
        for marker,label in [('host key verification failed','远端主机指纹未验证'),('permission denied (publickey)','本人 SSH 密钥未获远端授权'),('could not resolve','远端域名解析失败'),('connection timed out','远端连接超时'),('connection refused','远端连接被拒绝'),('authentication failed','Git 凭据验证失败'),('permission denied','访问权限不足')]:
            if marker in error:reason=label;break
        raise ValueError(reason)
    return stdout.decode('utf-8',errors='replace').strip()


def git_info(repo,remote=False):
    result=dict(path=str(repo),status='unknown',remoteStatus='unchecked')
    try:
        result['commit']=command(['git','rev-parse','HEAD'],repo)
        result['branch']=command(['git','rev-parse','--abbrev-ref','HEAD'],repo)
        result['dirty']=bool(command(['git','status','--porcelain','--untracked-files=no'],repo))
        result['status']='ok'
        url=command(['git','config','--get','remote.origin.url'],repo)
        # Never return credentials embedded in remotes or raw Git error output.
        result['host']=urlsplit(url).hostname if '://' in url else url.split(':')[0].split('@')[-1]
        if not remote:return result
        ref=command(['git','rev-parse','--symbolic-full-name','@{upstream}'],repo)
        match=re.fullmatch(r'refs/remotes/([^/]+)/(.+)',ref)
        if not match:raise ValueError('没有跟踪分支')
        remote_name,branch=match.groups()
        # Fastone includes Git 1.8: use GIT_SSH as well as the newer GIT_SSH_COMMAND.
        ssh='exec /usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=6 -o ConnectionAttempts=1 -o StrictHostKeyChecking=yes "$@"\n'
        with tempfile.TemporaryDirectory(prefix='workbench-git-check-') as temp:
            wrapper=Path(temp)/'ssh';wrapper.write_text('#!/bin/sh\n'+ssh);wrapper.chmod(0o700)
            env=dict(os.environ,GIT_TERMINAL_PROMPT='0',GIT_OPTIONAL_LOCKS='0',GIT_SSH=str(wrapper),GIT_SSH_COMMAND=str(wrapper))
            text=command(['git','ls-remote','--exit-code',remote_name,'refs/heads/'+branch],repo,15,env)
        sha=text.split()[0]
        if not re.fullmatch('[a-f0-9]{40,64}',sha):raise ValueError('远端返回无效')
        result.update(remoteStatus='ok',remoteCommit=sha,tracking=remote_name+'/'+branch,latest=sha==result['commit'])
    except (OSError,ValueError,subprocess.SubprocessError) as exc:
        if result['status']=='ok' and remote:
            reason=str(exc) if isinstance(exc,ValueError) else '检查超时' if isinstance(exc,subprocess.TimeoutExpired) else '检查命令不可用'
            result.update(remoteStatus='unavailable',message='未能确认远端版本（'+reason+'）：请检查跟踪分支、本人 Git 凭据及网络；本地 Case 读取不受此项限制。')
        else:result.update(status='unavailable',message='未能读取本地 Git 信息')
    return result


def inspect_environment(spec,remote=False):
    profile=pwd.getpwuid(os.getuid());checks=[]
    def add(key,label,status,detail):checks.append(dict(key=key,label=label,status=status,detail=detail))
    data=dict(uid=os.getuid(),login=profile.pw_name,checkedAt=time.time(),remoteChecked=remote,jobs=None,checks=checks,git={},partitions=[])
    try:
        repo=options.workspace(spec);data['repo']=str(repo);rtl=repo.parent/'ai_core_50p_temp';data['rtl']=str(rtl)
        add('workspace','DV 工作区','ok',str(repo))
    except (OSError,ValueError) as exc:
        add('workspace','DV 工作区','blocked',str(exc));data['capabilities']=dict(cases=False,submit=False,git=False);return data
    add('rtl','关联 RTL','ok' if rtl.is_dir() and os.access(str(rtl),os.R_OK|os.X_OK) else 'blocked',str(rtl)+'（当前执行链路使用 DV 同级 RTL 目录）')
    writable=os.access(str(Path.home()),os.W_OK|os.X_OK)
    free=shutil.disk_usage(str(Path.home())).free
    add('storage','个人运行空间','ok' if writable and free>1024**3 else 'blocked','个人目录{}；所在文件系统可用 {:.1f} GiB。用户配额另受系统限制。'.format('可写' if writable else '不可写',free/1024**3))
    add('cgen','CGen 与配置','ok','已找到可执行 CGen、cgen.cfg 和 bach_dv/env_setup.sh')
    for env in ('bach_dv','rvcore_dv'):
        cfg=repo/'st'/env/'rsim/env_cfg'
        available=(cfg/'single.cfg').is_file() and (cfg/'batch.cfg').is_file()
        add('config_'+env,env+' 仿真配置','ok' if available else 'warning',str(cfg)+(' · single.cfg / batch.cfg 可读' if available else ' · 配置不完整'))
    try:
        data['jobs']=len(command(['squeue','-h','-u',profile.pw_name,'-o','%i']).splitlines())
        data['partitions']=options.partitions()
        add('slurm','Slurm 与分区','ok' if data['partitions'] else 'blocked','{} 个本人作业；{} 个可选分区。最终配额与 QOS 由调度器校验。'.format(data['jobs'],len(data['partitions'])))
    except (OSError,ValueError,subprocess.SubprocessError):add('slurm','Slurm 与分区','blocked','无法查询本人作业或可用分区')
    for tool in ('vcs','gcc','g++','make'):
        path=shutil.which(tool)
        add('tool_'+tool,tool,'ok' if path else 'warning',path or '执行端 PATH 未发现；项目环境脚本可能在任务中加载，尚未验证。')
    license_set=any(os.environ.get(k) for k in ('SNPSLMD_LICENSE_FILE','LM_LICENSE_FILE'))
    add('license','许可证','warning','已配置许可证环境变量；未申请许可证，空闲额度未验证。' if license_set else '执行端未发现许可证变量；可能由项目环境脚本加载，尚未验证。')
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures={key:pool.submit(git_info,path,remote) for key,path in [('dv',repo),('rtl',rtl)]}
        data['git']={key:future.result() for key,future in futures.items()}
    blocked=any(c['status']=='blocked' for c in checks)
    data['capabilities']=dict(cases=True,submit=not blocked,git=all(g.get('remoteStatus')=='ok' for g in data['git'].values()))
    data['note']='仅完成配置预检，未启动 GEN、REF、DUT 或申请许可证；可提交不代表仿真一定成功。'
    return data
