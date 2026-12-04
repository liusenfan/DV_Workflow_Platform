"""Read local regression inputs without executing code from a selected workspace."""
import json
import hashlib
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
import time
import uuid

try:
    from case_sources import CASE_ROOT, definitions
except ModuleNotFoundError:
    from intranet.case_sources import CASE_ROOT, definitions


DEFAULT_REPO = '~/proj_lsf/ai_core/dv_bachcore'
DEFAULT_PARTITION = 'compute'
SINGLE_CORES = 1
NAME = re.compile(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}')
FIELD = re.compile(r'^([A-Za-z][A-Za-z0-9_.]*)\s*=\s*(.*)$')
_partition_cache = {}
_partition_lock = threading.Lock()


def workspace(spec):
    if not isinstance(spec, str) or len(spec) > 400 or not re.fullmatch(r'(?:/|~/)[A-Za-z0-9_./-]+', spec):
        raise ValueError('请输入 Fastone 上 dv_bachcore 的绝对路径或 ~/ 路径。')
    repo = Path(spec).expanduser().resolve()
    cgen = repo / 'st/pre_sim/generator/script/cgen'
    if (repo.name != 'dv_bachcore' or not cgen.is_file() or not os.access(str(cgen), os.X_OK)
            or not (repo / 'st/bach_dv/env_setup.sh').is_file() or not (repo / CASE_ROOT / 'cgen.cfg').is_file()):
        raise ValueError('当前账号无法使用此工作区，请核对路径、CGen 和环境脚本。')
    return repo


def git_text(repo,*args):
    try:
        return subprocess.check_output(['git']+list(args),cwd=str(repo),stderr=subprocess.DEVNULL,timeout=15).decode('utf-8')
    except subprocess.SubprocessError:
        raise ValueError('本地 Git 对象库中找不到所选提交或配置文件。')


def git_plan(repo,dv,rtl):
    versions={}
    for key,path,ref in [('dv',repo,dv),('rtl',repo.parent/'ai_core_50p_temp',rtl)]:
        if not isinstance(ref,str) or not (ref=='HEAD' or re.fullmatch('[0-9a-f]{40}',ref)):
            raise ValueError('版本请输入 HEAD 或完整的 Git 提交号。')
        versions[key]=git_text(path,'rev-parse','--verify',ref+'^{commit}').strip()
    return _version_plan(repo,versions)


def _version_plan(repo,versions):
    catalog=inputs(repo,versions['dv'])
    return dict(versions,batches=catalog['batches'],batch=catalog['batch'],scope=catalog['scope'],
                registry=catalog['registry'],sceneCount=len(catalog['cases']))


_SHA = re.compile(r'[0-9a-f]{40}')


def _git(repo,*args,**options):
    return subprocess.check_output(['git']+list(args),cwd=str(repo),stderr=subprocess.DEVNULL,
                                   env=dict(os.environ,GIT_TERMINAL_PROMPT='0'),
                                   timeout=options.get('timeout',12)).decode('utf-8').strip()


def _optional_git(repo,*args):
    try:
        return _git(repo,*args)
    except subprocess.CalledProcessError as error:
        if error.returncode in (1,128):
            return ''
        raise


def _object_cache(repo):
    identity=hashlib.sha256(str(repo.resolve()).encode()).hexdigest()
    return Path.home()/'.local/share/bach-dv-workbench/daily-git'/identity/(repo.name+'.git')


def _objects(repo,sha):
    if _optional_git(repo,'rev-parse','--verify',sha+'^{commit}')==sha:
        return repo
    cache=_object_cache(repo)
    if cache.is_dir() and _optional_git(cache,'rev-parse','--verify',sha+'^{commit}')==sha:
        return cache
    raise ValueError('本地 Git 对象库中找不到锁定的提交。')


def _fetch_daily(repo,remote,ref,sha):
    try:
        _objects(repo,sha)
        return
    except ValueError:
        pass
    cache=_object_cache(repo)
    cache.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    if not cache.exists():
        # The source checkout may be shared. Keep fetched objects and refs on the
        # user's shared home, where a later Slurm job can read them on compute.
        with tempfile.TemporaryDirectory(dir=str(cache.parent)) as tmp:
            fresh=Path(tmp)/'objects.git'
            _git(repo,'clone','--quiet','--bare','--shared','--',str(repo.resolve()),str(fresh),timeout=45)
            try:
                fresh.rename(cache)
            except OSError:
                if not cache.is_dir():
                    raise
    # Use the source repository's fetch URL, including its insteadOf expansion.
    # No credentials or remote URLs are included in the response or receipt.
    url=_git(repo,'ls-remote','--get-url',remote)
    pending='refs/workbench/pending/'+uuid.uuid4().hex
    try:
        _git(repo,'--git-dir='+str(cache),'fetch','--quiet','--no-tags','--no-recurse-submodules',
             '--',url,ref+':'+pending,timeout=70)
        if _git(cache,'rev-parse','--verify',pending+'^{commit}')!=sha:
            raise ValueError('获取期间远端分支发生了变化，请重新核对版本。')
        _git(cache,'update-ref','refs/workbench/daily/'+sha,sha)
    finally:
        _git(cache,'update-ref','-d',pending)


def _tracking(repo,branch):
    if not branch:
        return '', ''
    remote=_optional_git(repo,'config','--get','branch.'+branch+'.remote')
    merge=_optional_git(repo,'config','--get','branch.'+branch+'.merge')
    return remote, merge


def _default_remote(remotes):
    if 'origin' in remotes:
        return 'origin'
    return remotes[0] if len(remotes)==1 else ''


def _list_daily_heads(repo):
    remote=''
    try:
        remotes=_git(repo,'remote').splitlines()
        current=_optional_git(repo,'symbolic-ref','--quiet','--short','HEAD')
        upstream,merge=_tracking(repo,current)
        remote=upstream if upstream and upstream!='.' else _default_remote(remotes)
        if remote in remotes and not remote.startswith('-'):
            rows=_git(repo,'ls-remote','--heads',remote)
            heads=set()
            for line in rows.splitlines():
                sha,sep,ref=line.partition('\t')
                if sep and _SHA.fullmatch(sha) and ref.startswith('refs/heads/'):
                    heads.add(ref[len('refs/heads/'):])
            return dict(remote=remote,branches=sorted(heads),available=True)
    except (OSError,subprocess.SubprocessError,UnicodeError):
        pass
    return dict(remote=remote,branches=[],available=False)


def daily_git_branches(repo):
    with ThreadPoolExecutor(max_workers=2) as pool:
        dv=pool.submit(_list_daily_heads,repo)
        rtl=pool.submit(_list_daily_heads,repo.parent/'ai_core_50p_temp')
        return dict(dv=dv.result(),rtl=rtl.result())


def _latest_commit(repo,remote,remote_ref):
    try:
        for line in _git(repo,'ls-remote',remote,remote_ref).splitlines():
            sha,sep,ref=line.partition('\t')
            if sep and ref==remote_ref and _SHA.fullmatch(sha):
                return sha
    except (OSError,subprocess.SubprocessError,UnicodeError):
        pass
    return ''


def _daily_selection(repo,ref,locked):
    if not isinstance(ref,str) or not ref or len(ref)>4096 or '\x00' in ref or ref.startswith('-'):
        raise ValueError('版本请输入 HEAD、分支、标签或完整的 Git 提交号。')
    remotes=_git(repo,'remote').splitlines()
    current=_optional_git(repo,'symbolic-ref','--quiet','--short','HEAD')
    remote,remote_ref=_tracking(repo,current)
    source=ref
    if ref!='HEAD' and not _SHA.fullmatch(ref):
        try:
            _git(repo,'check-ref-format','refs/heads/'+ref)
        except subprocess.CalledProcessError:
            raise ValueError('无效的 Git 版本。')
        if ref.startswith('refs/remotes/'):
            # An enumerated remote head stays tied to that exact branch even when
            # no local tracking ref exists, or when the server later deletes it.
            source=ref
        else:
            candidates=[ref] if ref.startswith('refs/') else ['refs/heads/'+ref,'refs/remotes/'+ref,'refs/tags/'+ref]
            source=next((c for c in candidates if c.startswith(('refs/heads/','refs/remotes/','refs/tags/'))
                         and _optional_git(repo,'show-ref','--verify',c)),None)
        if source and source.startswith('refs/remotes/'):
            short=source[len('refs/remotes/'):]
            remote=next((r for r in sorted(remotes,key=len,reverse=True) if short.startswith(r+'/')),'')
            if not remote or remote.startswith('-'):
                raise ValueError('所选跟踪分支没有对应的远端。')
            branch=short[len(remote)+1:]
            remote_ref='refs/heads/'+branch
            if not locked:
                if _tracking(repo,current)==(remote,remote_ref):
                    source='HEAD'
                elif _optional_git(repo,'show-ref','--verify',remote_ref):
                    source=remote_ref
                elif not _optional_git(repo,'show-ref','--verify',source):
                    source=None
        elif source and source.startswith('refs/heads/'):
            remote,remote_ref=_tracking(repo,source[len('refs/heads/'):])
            if not remote or remote=='.':
                remote=_default_remote(remotes)
                remote_ref=source
        elif not source:
            if not locked:
                raise ValueError('当前仓库中找不到该分支或标签。')
            remote,remote_ref=_default_remote(remotes),''
    if not remote or remote=='.':
        remote,remote_ref=_default_remote(remotes),'HEAD'
    latest=''
    branch=remote_ref[len('refs/heads/'):] if remote_ref.startswith('refs/heads/') else remote_ref
    if remote in remotes and not remote.startswith('-') and (remote_ref=='HEAD' or remote_ref.startswith('refs/heads/')):
        latest=_latest_commit(repo,remote,remote_ref)
    if locked is not None or _SHA.fullmatch(ref):
        sha=locked if locked is not None else ref
        _objects(repo,sha)
    elif source:
        sha=git_text(repo,'rev-parse','--verify',source+'^{commit}').strip()
    elif latest:
        _fetch_daily(repo,remote,remote_ref,latest)
        sha=latest
    else:
        raise ValueError('所选分支没有本地提交，且暂时无法从远端锁定版本。')
    state='unknown' if not latest else 'current' if sha==latest else 'different'
    return dict(selected=sha,remote=remote,branch=branch,remoteRef=remote_ref,latest=latest,state=state)


def daily_git_freshness(repo,dv,rtl,locked=None):
    if locked is not None and (not isinstance(locked,dict) or set(locked)!={'dv','rtl'}
                               or any(not isinstance(v,str) or not _SHA.fullmatch(v) for v in locked.values())):
        raise ValueError('请先锁定 DV 和 RTL 两份提交。')
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            tasks={k:pool.submit(_daily_selection,path,ref,locked[k] if locked else None)
                   for k,path,ref in [('dv',repo,dv),('rtl',repo.parent/'ai_core_50p_temp',rtl)]}
            return {k:t.result() for k,t in tasks.items()}
    except (OSError,subprocess.SubprocessError):
        raise ValueError('暂时无法读取工作区的 Git 版本或分支配置。')


def daily_git_plan(repo,dv,rtl,update=False,locked=None):
    repos={'dv':repo,'rtl':repo.parent/'ai_core_50p_temp'}
    freshness=daily_git_freshness(repo,dv,rtl,locked)
    try:
        if update:
            if any(not row['latest'] for row in freshness.values()):
                raise ValueError('尚未查到两个仓库的远端版本，请重查或确认沿用已锁定版本。')
            with ThreadPoolExecutor(max_workers=2) as pool:
                tasks=[pool.submit(_fetch_daily,repos[k],row['remote'],row['remoteRef'],row['latest'])
                       for k,row in freshness.items()]
                for task in tasks:
                    task.result()
            for row in freshness.values():
                row.update(selected=row['latest'],state='current')
    except (OSError,subprocess.SubprocessError):
        raise ValueError('暂时无法读取或获取 Git 提交，请核对远端连接和本人的仓库读权限。')
    versions={k:v['selected'] for k,v in freshness.items()}
    return dict(_version_plan(repo,versions),freshness=freshness)


def inputs(repo,revision=None):
    root = (repo / CASE_ROOT).resolve()
    objects = _objects(repo,revision) if revision and _SHA.fullmatch(revision) else repo
    fields, key = {}, None
    def read(name):
        return git_text(objects,'show',revision+':'+CASE_ROOT+'/'+name) if revision else (root/name).read_text(encoding='utf-8-sig')
    for raw in read('cgen.cfg').splitlines():
        line = raw.partition('#')[0].strip()
        if not line:
            continue
        field = FIELD.match(line)
        if field:
            key, value = field.groups()
            if key in fields:
                raise ValueError('cgen.cfg 字段重复：' + key)
            fields[key] = value.strip()
        elif key is not None:
            fields[key] += line
        else:
            raise ValueError('cgen.cfg 中有无法识别的配置行。')
    batch = {'run_batch_proc': 1, 'sim_batch_proc': 1}
    if 'batch_cfg' in fields:
        for part in fields['batch_cfg'].split('+'):
            name, sep, value = part.strip().partition('=')
            name, value = name.strip(), value.strip()
            if not sep or not re.fullmatch(r'[0-9]+', value):
                raise ValueError('cgen.cfg 的 batch_cfg 配置无效。')
            if name in batch and int(value) > 0:
                batch[name] = int(value)
            elif name != 'allow_partial_gen' or value not in ('0', '1'):
                raise ValueError('cgen.cfg 的 batch_cfg 配置无效：' + name)
    names = set()
    for entry in fields.get('registry', '').split('+'):
        entry = entry.strip()
        if entry.startswith('sim_dir:'):
            continue
        source = (root / entry).resolve()
        if (not entry or Path(entry).is_absolute() or root not in source.parents
                or source.suffix != '.lst' or (not revision and not source.is_file())):
            raise ValueError('cgen.cfg 的 registry 中有无效的 Case 定义路径。')
        for row in definitions(entry, read(entry)):
            name = row['name']
            if row['kind'] == 'scene' and NAME.fullmatch(name):
                if name in names:
                    raise ValueError('当前工作区重复注册了 Case：' + name)
                names.add(name)
    batches = sorted(key[6:] for key in fields if key.startswith('batch.') and NAME.fullmatch(key[6:]))
    return dict(cases=sorted(names), batches=['all']+[b for b in batches if b!='all'], batch=batch, singleCores=SINGLE_CORES,
                registry=fields.get('registry',''),batchRoute=batch_route(objects,revision),
                scope={name:fields['batch.'+name] for name in batches})


def copy_sim_inputs(source, repo, name):
    """Preserve an existing named environment without importing its previous runs."""
    for domain in ('bach_dv', 'rvcore_dv', 'core_ref'):
        relative = Path('st') / domain / name
        origin = source / relative
        if not origin.is_dir():
            continue  # CGen will create this environment from its private default.
        dest = repo / relative
        dest.mkdir(parents=True, exist_ok=True)
        inputs = ('env_cfg', 'case_lst', 'link_files', 'src_file')
        if domain == 'core_ref':
            inputs += ('clean', 'reference_execution_test.sv', 'tb.f', 'test.sv', 'test_top.sv')
        for component in inputs:
            path = origin / component
            if not path.exists():
                continue
            target = dest / component
            if path.is_symlink():
                # CGen frequently creates absolute links to the original default rsim.
                # Rebase them to the private copy before case list/compile writes.
                resolved = path.resolve()
                try:
                    copied = repo / resolved.relative_to(source)
                except ValueError:
                    copied = None
                if copied is not None and copied.exists() and (not target.exists() or target.is_symlink()):
                    if target.is_symlink():
                        target.unlink()
                    target.symlink_to(os.path.relpath(str(copied), str(dest)), target_is_directory=copied.is_dir())
                    continue
            if target.is_symlink():
                target.unlink()
            if path.is_dir():
                target.mkdir(exist_ok=True)
                subprocess.run(['rsync','-rltp','--safe-links','--',str(path)+'/',str(target)+'/'],check=True)
            else:
                subprocess.run(['rsync','-Ltp','--',str(path),str(target)],check=True)


def private_checkout(source, root, rsim='rsim'):
    """Prepare independent writable DV inputs from this user's current working tree."""
    repo = root / source.name
    print('DV work tree: {}'.format(repo), flush=True)
    git = ['git']
    if (source / '.git').exists():
        # Keep Git history for the native report, with an independent index and working files.
        subprocess.run(['git', 'clone', '--quiet', '--no-checkout', '--shared', '--', str(source), str(repo)], check=True)
        # Include staged additions/deletions when archiving the private tree's
        # tracked diff. The shared object database already contains their blobs.
        entries = subprocess.check_output(['git', 'ls-files', '--stage', '-z'], cwd=str(source))
        subprocess.run(['git', 'update-index', '-z', '--index-info'], cwd=str(repo), input=entries, check=True)
    else:
        # A personal DV workspace can also be a source export. Apply its ignore rules with a private index.
        subprocess.run(['git', 'init', '--quiet', str(repo)], check=True)
        git += ['--git-dir='+str(repo/'.git'), '--work-tree='+str(source)]
    # Copy live inputs, including uncommitted edits. Never import another simulation's outputs.
    scratch = ['.cgen_compute/', '.cgen_compute.lock', 'st/*/rsim_*/', 'compile_*rollback*/',
               '.cgen_sim_only*/', 'batch_rpt_*/', 'sim_single/', 'sim_batch/', 'sim_recheck/',
               'st/st_git_regression/', 'st/pre_sim/test/**/output/', 'st/pre_sim/generator/seq_link/']
    if rsim != 'rsim':
        scratch.extend('st/{}/{}/'.format(domain, rsim) for domain in ('bach_dv', 'rvcore_dv', 'core_ref'))
    files = subprocess.check_output(git + ['ls-files', '-z', '--cached', '--others', '--exclude-standard'] +
                                    ['--exclude='+pattern for pattern in scratch], cwd=str(source))
    subprocess.run(['rsync', '-ltp', '--safe-links', '--ignore-missing-args', '--from0', '--files-from=-',
                    '--', './', str(repo)+'/'], input=files, cwd=str(source), check=True)
    if rsim != 'rsim':
        copy_sim_inputs(source, repo, rsim)
    # RTL is a compilation input. CGen, REF, generated file lists and VCS all write in the private DV tree.
    design = source.parent / 'ai_core_50p_temp'
    if not design.is_dir():
        raise ValueError('个人工作区缺少 RTL 目录 ai_core_50p_temp。')
    (root / design.name).symlink_to(design, target_is_directory=True)
    return repo


def prepare_git(directory):
    record=json.loads((directory/'receipt.json').read_text())
    repo=Path(record['repo'])
    for source,key in [(repo,'dv'),(repo.parent/'ai_core_50p_temp','rtl')]:
        dest=directory/source.name
        objects=_objects(source,record['git'][key])
        subprocess.run(['git','clone','--quiet','--shared','--no-checkout','--',str(objects),str(dest)],check=True)
        subprocess.run(['git','checkout','--quiet','--detach',record['git'][key]],cwd=str(dest),check=True)
        if git_text(dest,'rev-parse','HEAD').strip()!=record['git'][key]:
            raise ValueError('检出版本与请求不一致。')
        replay=record['git'].get('replay',{})
        digest=replay.get('patches',{}).get(key)
        if digest:
            if not re.fullmatch('[a-f0-9]{32}',replay.get('source','')):raise ValueError('原始请求号无效。')
            data=(directory.parent/replay['source']/(key+'.patch')).read_bytes()
            if hashlib.sha256(data).hexdigest()!=digest:raise ValueError('原始差异校验失败。')
            subprocess.run(['git','apply','--binary','-'],cwd=str(dest),input=data,check=True)


def batch_route(repo,revision=None):
    scripts = repo / 'st/pre_sim/generator/script'
    dispatcher = scripts / 'cgen_compute.py'
    if revision:
        prefix=revision+':st/pre_sim/generator/script/'
        if 'cgen_compute.dispatch(' not in git_text(repo,'show',prefix+'cgen'):return {}
        text=git_text(repo,'show',prefix+'cgen_compute.py')
    else:
        if not dispatcher.is_file() or 'cgen_compute.dispatch(' not in (scripts/'cgen').read_text(encoding='utf-8'):return {}
        text=dispatcher.read_text(encoding='utf-8')
    # This CGen launcher checks these literals against the live allocation. Inspect
    # them as data so opening the form cannot run Python from a user's workspace.
    route = {}
    for key in ('PARTITION', 'NODE'):
        match = re.search(r'^' + key + r"""\s*=\s*['"]([A-Za-z0-9_][A-Za-z0-9_.-]*)['"]\s*(?:#.*)?$""", text, re.M)
        if match:
            route[key.lower()] = match[1]
    return route


def partitions(personal=True):
    # A personal agent runs under one Unix UID. Test-only asks Slurm's controller
    # about that identity and never puts a job in the queue.
    with _partition_lock:
        cached = _partition_cache.get(personal)
        if cached and time.monotonic() < cached[0]:
            return cached[1]
        result = {}
        listing = subprocess.check_output(['sinfo', '-N', '-h', '-o', '%P|%a|%c'], timeout=5,
                                          stderr=subprocess.DEVNULL, universal_newlines=True)
        for line in listing.splitlines():
            fields = line.split('|')
            if len(fields) != 3:
                continue
            raw, availability, limit = fields
            name = raw.rstrip('*')
            if availability.lower() != 'up' or not NAME.fullmatch(name) or not limit.rstrip('+').isdigit():
                continue
            limit = min(64, int(limit.rstrip('+')))
            if limit > 0:
                result[name] = max(limit, result.get(name, 0))
        allowed = []
        for name, limit in sorted(result.items(), key=lambda item: (item[0] != DEFAULT_PARTITION, item[0])):
            if personal:
                probe = subprocess.run(['sbatch', '--test-only', '--partition='+name, '--nodes=1', '--ntasks=1',
                                        '--cpus-per-task=1', '--wrap=true'], timeout=6,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if probe.returncode:
                    continue
            allowed.append(dict(name=name, maxCores=limit))
        _partition_cache[personal] = (time.monotonic() + (60 if allowed else 10), allowed)
        return allowed


def options(repo, personal=True):
    return dict(inputs(repo), partitions=partitions(personal), personal=personal)


if __name__ == '__main__' and sys.argv[1:] == ['--project']:
    # An unbound account can preview the designated project only.
    repo = workspace(os.environ.get('WORKBENCH_SHARED_REPO', DEFAULT_REPO))
    print(json.dumps(options(repo, personal=False)))

if __name__ == '__main__' and sys.argv[1:] == ['--checkout']:
    prepare_git(Path(os.environ['CGEN_W3_JOB_DIR']))


if __name__ == '__main__' and sys.argv[1:] == ['--checkout-local']:
    directory = Path(os.environ['CGEN_W3_JOB_DIR'])
    record = json.loads((directory/'receipt.json').read_text())
    sim = next((part[5:] for part in record['command'].split() if part.startswith('rsim=')), 'rsim')
    private_checkout(Path(record['repo']), directory, sim)
