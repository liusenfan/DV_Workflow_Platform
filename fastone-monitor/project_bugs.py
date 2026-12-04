"""Per-Fastone-account bridge to the existing Git-backed Bug Tool."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import signal
import subprocess
import tempfile
import time

ORIGIN = 'git@github.com:perfechpitch/bach_core_bug_sys.git'
STATE = Path.home()/'.local/state/fastone-monitor/project-bugs'
VERIFY = Path(os.environ.get('VERIFY_REPO') or (Path.home()/'proj_lsf/ai_core/dv_bachcore')).resolve()
OWNER = pwd.getpwuid(os.getuid()).pw_name
TOOLS = {'create':'bsubmit','analysis':'banalyze','escape':'bescape','reopen':'breopen','close':'bclose'}
TOOL_SHA256 = '2105f8d91b8d0894939bb89fec0a7cbde3fa0a149456e253bc961b7a5758f67e'
BUG_ID = re.compile(r'BUG-[0-9]{4}')
ENV_NAME = re.compile(r'[A-Za-z0-9_-]+')
# Fastone supplies PyYAML with its system Python, which is also used by bugtool.
YAML_READER = """
import sys,tarfile,re,json,yaml
rows=[]
archive=tarfile.open(mode='r|',fileobj=getattr(sys.stdin,'buffer',sys.stdin))
for f in archive:
    m=re.match(r'^bug_db/([A-Za-z0-9_-]+)/bugs/(BUG-[0-9]{4})[.]yaml$',f.name)
    if not m or not f.isfile(): continue
    obj=yaml.safe_load(archive.extractfile(f).read()) or {}
    if obj.get('bug_id')!=m.group(2): raise ValueError('Bug ID mismatch')
    rows.append(dict(env=m.group(1),id=m.group(2),status=obj['status'],module=obj.get('module','unknown'),
                     types=obj.get('type',[]),issue=obj.get('fail_info',obj.get('issue',''))))
print(json.dumps(rows))
"""


class Problem(Exception):
    def __init__(self,message,status=400):
        super().__init__(message)
        self.status=status


def run(args,cwd=None,stdin=b'',env=None,timeout=60):
    proc=subprocess.Popen([str(x) for x in args],cwd=str(cwd) if cwd else None,
                          env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
    try:
        out,err=proc.communicate(stdin,timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid,signal.SIGKILL)
        proc.communicate()
        raise Problem('Git 或 Bug Tool 超时。请刷新项目库核对结果。',504)
    if proc.returncode:
        msg=(err or out).decode('utf-8','replace').strip()
        raise Problem(msg[-800:] or 'Bug Tool 操作失败。',409)
    return out


def git(root,*args):
    return run(['git']+list(args),root,env=dict(os.environ,GIT_TERMINAL_PROMPT='0'))


@contextlib.contextmanager
def locked():
    STATE.mkdir(mode=0o700,parents=True,exist_ok=True)
    if STATE.is_symlink() or STATE.stat().st_uid!=os.getuid() or STATE.stat().st_mode & 0o077:
        raise Problem('Bug 接口缓存目录的属主或权限异常。',403)
    with (STATE/'lock').open('a') as stream:
        fcntl.flock(stream,fcntl.LOCK_EX)
        yield


def repository(force):
    mirror=STATE/'main.git'
    if not mirror.exists():
        with tempfile.TemporaryDirectory(dir=str(STATE)) as d:
            git(d,'clone','-q','--bare','--single-branch','--branch','main',ORIGIN,'repo')
            os.rename(str(Path(d)/'repo'),str(mirror))
        (STATE/'synced').touch()
    stamp=STATE/'synced'
    if force or not stamp.exists() or time.time()-stamp.stat().st_mtime>60:
        git(mirror,'fetch','-q','origin','refs/heads/main:refs/heads/main')
        stamp.touch()
    sha=git(mirror,'rev-parse','refs/heads/main').decode().strip()
    return mirror,sha


def environments(mirror,sha):
    setup=json.loads(git(mirror,'show',sha+':bug_setup.json').decode())
    result={}
    for item in setup['environments']:
        name=Path(item['bug_repo']).name
        rel=Path(item['path'])
        if not ENV_NAME.fullmatch(name) or rel.is_absolute() or '..' in rel.parts:
            raise Problem('Bug 系统的环境配置无效。',409)
        result[name]=rel
    return result


def rsims(rel):
    directory=VERIFY/rel.parent
    return sorted(p.name for p in directory.glob('rsim*') if p.is_dir() and
                  re.fullmatch(r'rsim(?:_[A-Za-z0-9_.-]+)?',p.name) and p.resolve().parent==directory.resolve())


def key(env,bug):
    if not ENV_NAME.fullmatch(env) or not BUG_ID.fullmatch(bug):
        raise Problem('请选择验证环境和有效的 Bug 编号。')
    return 'bug_db/{}/bugs/{}.yaml'.format(env,bug)


def read(env='',bug='',force=False):
    with locked():
        mirror,sha=repository(force)
    config=environments(mirror,sha)
    if bug:
        if env not in config:raise Problem('未知验证环境。')
        path=key(env,bug)
        raw=git(mirror,'show',sha+':'+path)
        obj=json.loads(run(['/usr/bin/python','-B','-c',
          'import sys,json,yaml;print(json.dumps(yaml.safe_load(sys.stdin),default=str))'],stdin=raw).decode())
        return dict(record=obj,version=hashlib.sha256(raw).hexdigest(),commit=sha)
    archive=git(mirror,'archive','--format=tar',sha,'bug_db')
    rows=json.loads(run(['/usr/bin/python','-B','-c',YAML_READER],stdin=archive).decode())
    return dict(rows=[r for r in rows if r['env'] in config],envs={n:rsims(p) for n,p in config.items()},commit=sha)


def field(req,name,required=True):
    s=req.get(name,'')
    if not isinstance(s,str) or len(s)>2000 or any(ord(c)<32 for c in s):
        raise Problem('字段无效或包含换行：'+name)
    if required and not s.strip():raise Problem('请填写：'+name)
    return s.strip()


def prompt(req,action):
    if action=='create':
        types=field(req,'types').split(',')
        if any(t not in ('func','perf','timing','ppa') for t in types):raise Problem('Bug 类型无效。')
        lines=[field(req,'module'),field(req,'issue'),','.join(types),field(req,'analysis',False)]
    elif action=='analysis':lines=[field(req,'analysis')]
    elif action=='escape':lines=[field(req,'stage'),field(req,'analysis')]
    elif action=='close':
        disposition=field(req,'disposition')
        if disposition not in ('fixed','accepted','invalid'):raise Problem('关闭类型无效。')
        lines=[disposition]
        if disposition!='invalid':lines.append(field(req,'resolvers'))
        if disposition!='fixed':lines.append(field(req,'reason'))
        lines.append(field(req,'analysis',False))
    else:lines=[]
    return ('\n'.join(lines+['yes'])+'\n').encode()


def save(path,data):
    with tempfile.NamedTemporaryFile(dir=str(STATE),delete=False,mode='w') as f:
        json.dump(data,f);f.flush();os.fsync(f.fileno())
    os.replace(f.name,str(path))


def write(req):
    rid=field(req,'request')
    if not re.fullmatch(r'[a-f0-9]{32}',rid):raise Problem('请求编号无效。')
    action=field(req,'action')
    if action not in TOOLS:raise Problem('操作无效。')
    env=field(req,'env')
    bug='' if action=='create' else field(req,'id')
    payload=prompt(req,action)
    fingerprint=hashlib.sha256(json.dumps(req,sort_keys=True).encode()).hexdigest()
    needs_scene=action in ('create','reopen') or (action=='close' and req['disposition']=='fixed')
    with locked():
        receipt=STATE/(rid+'.json')
        if receipt.exists():
            previous=json.loads(receipt.read_text())
            if previous['hash']!=fingerprint:raise Problem('请求编号已用于不同操作。',409)
            if 'result' in previous:return previous['result']
            raise Problem(previous.get('error','上次写入结果待核对，请刷新项目库。'),409)
        mirror,sha=repository(True)
        config=environments(mirror,sha)
        if env not in config:raise Problem('未知验证环境。')
        if bug:
            path=key(env,bug)
            raw=git(mirror,'show',sha+':'+path)
            if req.get('version')!=hashlib.sha256(raw).hexdigest():raise Problem('Bug 已更新，请重新打开详情核对。',409)
        if needs_scene:
            sim=field(req,'rsim')
            if sim not in rsims(config[env]):raise Problem('请选择本人 Verify 工作区中的 rsim 现场。')
            simdir=VERIFY/config[env].parent/sim
        with tempfile.TemporaryDirectory(dir=str(STATE)) as temp:
            checkout=Path(temp)/'bach_core_bug_sys'
            git(temp,'clone','-q','--branch','main','--shared',str(mirror),str(checkout))
            git(checkout,'remote','set-url','origin',ORIGIN)
            (Path(temp)/'dv_bachcore').symlink_to(VERIFY)
            db=checkout/'bug_db'/env
            # Separate the executable's Python import directory from the shared data checkout.
            code=git(mirror,'show',sha+':tools/bugtool.py')
            if hashlib.sha256(code).hexdigest()!=TOOL_SHA256:
                raise Problem('Bug Tool 版本已变化，请维护者核对写入协议；项目库仍可读取。',409)
            driver=Path(temp)/'driver'
            driver.mkdir()
            executable=driver/TOOLS[action]
            executable.write_bytes(code)
            args=['/usr/bin/python','-B',executable,'--skip-update','--db',db,'--author',OWNER]
            if action!='create':args.append(bug)
            if needs_scene:args+=['--env',simdir]
            if action=='close' and needs_scene:args+=['--verify-repo',VERIFY]
            environ=dict(os.environ,BUG_SYSTEM_REPO=str(checkout),VERIFY_REPO=str(VERIFY),BUG_TOOL_LOCAL_TEST='0',
                         GIT_TERMINAL_PROMPT='0',PYTHONIOENCODING='utf-8')
            save(receipt,dict(hash=fingerprint))
            try:
                output=run(args,driver,payload,environ,timeout=120)
                if '操作已取消' in output.decode('utf-8','replace'):
                    raise Problem('原工具已取消本次操作。',409)
                commit=git(checkout,'rev-parse','HEAD').decode().strip()
                changed=git(checkout,'diff-tree','--no-commit-id','--name-only','-r','HEAD').decode().splitlines()
                if not bug:
                    matches=[Path(p).stem for p in changed if Path(p).parent==Path('bug_db')/env/'bugs' and BUG_ID.fullmatch(Path(p).stem)]
                    if len(matches)!=1:raise Problem('无法确定已创建的编号，请刷新项目库核对。',409)
                    bug=matches[0]
                result=dict(env=env,id=bug,commit=commit)
                save(receipt,dict(hash=fingerprint,result=result))
                if (STATE/'synced').exists():(STATE/'synced').unlink()
                return result
            except (Problem,OSError) as exc:
                save(receipt,dict(hash=fingerprint,error=str(exc)))
                raise
