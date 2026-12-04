"""Index declarative simulation cases from one immutable verification repository revision."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import fcntl
import hashlib
import stat
from contextlib import contextmanager, ExitStack

CASE_ROOT = 'st/pre_sim/test'
CASE_ROOTS = (CASE_ROOT, 'st/rvcore_dv/rsim/case_lst', 'st/bach_dv/rsim/case_lst')
BLOCK = re.compile(r'^\s*-\s*(scene|subscene|case_name)\s*=\s*([^\s#]+)')
DESCRIPTION = re.compile(r'^\s*description\s*=\s*(.*?)\s*$')
DIVIDER = re.compile(r'^\s*#[=\d\s*_-]*[=*_\-]{3,}[=\d\s*_-]*$')


def case_blocks(lines):
    base = None
    current = None
    rows = {}
    for number, line in enumerate(lines, 1):
        block = BLOCK.match(line)
        if block:
            if current is not None:
                current['end'] = number - 1
            kind, name = block.groups()
            if kind == 'subscene' and base is None:
                current = None
                continue
            if kind == 'subscene':
                name = base['name'] + '_' + name
            current = dict(name=name, line=number, kind=kind)
            if kind == 'scene':
                base = current
            elif kind == 'case_name':
                base = None
            else:
                current['base'] = base
                if 'description' in base:
                    current['description'] = base['description']
            rows[name] = current
        elif current is not None:
            match=DESCRIPTION.match(line)
            if match:
                current['description']=match.group(1)
    if current is not None:
        current['end'] = len(lines)
    return rows


def definitions(path, text):
    result = []
    for block in case_blocks(text.splitlines()).values():
        row = dict(name=block['name'], line=block['line'],
                   kind='native' if block['kind'] == 'case_name' else 'scene')
        if 'description' in block:
            row['description'] = block['description']
        result.append(row)
    return result


def validate_case_path(path):
    if (not any(path.startswith(root + '/') for root in CASE_ROOTS) or not path.endswith('.lst') or
            path.startswith(CASE_ROOT + '/demo_test/') or
            '\\' in path or any(part in ('', '.', '..') for part in path.split('/'))):
        raise ValueError('Invalid case definition path')


def workspace_catalog(repo):
    """Read actual owned workspace files, including dirty and untracked definitions."""
    files = {}
    fingerprint_cache = {}
    for root in CASE_ROOTS:
        for directory, dirs, names in os.walk(str(repo / root), followlinks=False):
            dirs[:] = sorted(d for d in dirs if d not in ('demo_test', '.git', 'output') and
                             not (Path(directory)/d).is_symlink())
            for name in sorted(names):
                if not name.endswith('.lst'): continue
                path = Path(directory)/name
                if path.resolve() != path or not path.is_file(): continue
                rel = path.relative_to(repo).as_posix()
                validate_case_path(rel)
                raw = path.read_bytes()
                if len(raw) > 4*1024*1024: raise ValueError('Case definition file too large')
                digest = hashlib.sha256(raw).hexdigest()
                files[rel] = [dict(d, sha=digest, **case_fingerprint(repo,rel,d['name'],raw,fingerprint_cache)) for d in definitions(rel, raw.decode('utf-8-sig','replace'))]
    def git(*args):
        return subprocess.check_output(['git']+list(args),cwd=str(repo),timeout=15).decode().strip()
    return dict(files=files, workspace=str(repo),revision=git('rev-parse','HEAD'),
                branch=git('rev-parse','--abbrev-ref','HEAD'),dirty=bool(git('status','--porcelain','--untracked-files=normal')),at=__import__('time').time())


def case_fingerprint(repo, rel, name, raw=None, cache=None):
    """Version the selected block, inherited base, explicit inputs and run configs.

    Fail closed for unresolved references; this is not a DV/RTL equivalence claim.
    """
    cache = {} if cache is None else cache
    try:
        repo=Path(repo).resolve(); source=repo/rel
        validate_case_path(rel)
        if source.resolve()!=source:raise ValueError('source link')
        raw=source.read_bytes() if raw is None else raw
        lines=raw.decode('utf-8-sig').splitlines();blocks=case_blocks(lines);block=blocks[name]
        selected=([block['base']] if 'base' in block else [])+[block]
        clean=lambda text:'\n'.join(l.strip() for l in text.splitlines() if l.strip() and not l.lstrip().startswith('#'))
        first=min(b['line'] for b in blocks.values())
        text=clean('\n'.join(lines[:first-1]+[l for b in selected for l in lines[b['line']-1:b['end']]]))
        facts={'case':text};seen=set();budget=[0]
        test=repo/CASE_ROOT;scene=source.parent
        def content(p):
            if p.resolve()!=p or repo not in p.parents:raise ValueError('external dependency')
            st=p.stat();key=(str(p),st.st_size,st.st_mtime_ns)
            if st.st_size>2*1024*1024:raise ValueError('dependency too large')
            if key not in cache:cache[key]=p.read_bytes()
            return cache[key]
        def program(ref):
            root=scene if 'program' in scene.relative_to(test).parts else scene/'program'
            direct=root/ref
            if direct.is_file():return direct
            parts=ref.split('/');roots=[root]
            if len(parts)>1:
                roots=[]
                for split in range(len(parts)-1,0,-1):
                    choices=[test.joinpath(*parts[:split])/'program',test/parts[0]/'program'/Path(*parts[1:split])]
                    roots=[p for p in choices if p.is_dir()]
                    if roots:break
            candidates=set()
            for root in roots:
                k=('program',str(root),parts[-1])
                if k not in cache:cache[k]=list(root.rglob(parts[-1]))
                candidates.update(cache[k])
            if len(candidates)!=1:raise ValueError('unresolved program')
            return next(iter(candidates))
        def add(p):
            p=Path(p)
            if str(p) in seen:return
            seen.add(str(p))
            if len(seen)>256:raise ValueError('dependency limit')
            data=content(p);budget[0]+=len(data)
            if budget[0]>8*1024*1024:raise ValueError('dependency limit')
            facts[p.relative_to(repo).as_posix()]=hashlib.sha256(data).hexdigest()
            if p.suffix.lower() in ('.s','.h','.sv','.svh','.cfg','.lst'):
                for ref in re.findall(r'(?:#|`)include\s*["<]([^">]+)[">]',data.decode('utf-8','replace')):
                    options=[p.parent/ref,p.parent/'api'/ref,scene/'program'/ref,scene/'seq'/ref]
                    found=next((x for x in options if x.is_file()),None)
                    if found is None:raise ValueError('unresolved include')
                    add(found)
        # Dynamic/API references require richer evidence than a lexical fingerprint.
        if re.search(r'\b(?:api|random)\s*\(',text):raise ValueError('dynamic dependency')
        for key,value in re.findall(r'(?<![\w.])(?=([\w.]+)\s*=\s*([^,\s]+))',text):
            tail=key.rsplit('.',1)[-1]
            if tail!='program':value=value.split('+')[0]
            if tail=='program':
                for ref in value.split('+'):add(program(ref.split(':')[-1]))
            elif tail in ('seq','native_seq'):
                add(scene/'seq'/value)
            elif tail=='src_path':
                directory=(source.parent.parent/value).resolve()
                if repo not in directory.parents or not directory.is_dir():raise ValueError('source directory')
                for p in directory.rglob('*'):
                    if p.is_file():add(p)
            elif re.search(r'\.(?:cfg|json|yaml|yml|lst|vmem|hex|bin|task_info)$',value):
                options=[scene/value,repo/value,source.parent.parent/value]
                found=next((p for p in options if p.is_file()),None)
                if found is None:raise ValueError('unresolved config')
                add(found)
        native_env=rel.split('/')[1] if rel.startswith(('st/bach_dv/rsim/case_lst/','st/rvcore_dv/rsim/case_lst/')) else 'rvcore_dv'
        envs=[native_env] if block['kind']=='case_name' else ['bach_dv','rvcore_dv','core_ref']
        for env in envs:
            for cfg in ('single.cfg','batch.cfg'):
                p=repo/'st'/env/'rsim/env_cfg'/cfg
                if p.is_file():add(p)
        digest=hashlib.sha256(json.dumps(facts,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
        return dict(fingerprint='case-deps-v1:'+digest,fingerprintStatus='verified')
    except (OSError,ValueError,KeyError,UnicodeError,RuntimeError):
        return dict(fingerprintStatus='unverified')


def case_source(repo, revision, path, name):
    if not re.fullmatch(r'[0-9a-f]{40}', revision):
        raise ValueError('Invalid case catalog revision')
    validate_case_path(path)
    def git(*args):
        return subprocess.check_output(['git'] + list(args), cwd=str(repo), timeout=30)

    listing = git('ls-tree', '-z', revision, '--', path).split(b'\0')
    for entry in filter(None, listing):
        header, filename = entry.split(b'\t', 1)
        mode, obj_type, oid = header.split()
        if filename == path.encode('utf-8') and mode in (b'100644', b'100755') and obj_type == b'blob':
            break
    else:
        raise ValueError('Case definition file not found at catalog revision')

    return source_excerpt(git('cat-file', 'blob', oid.decode('ascii')), revision, path, name)


def source_excerpt(raw, revision, path, name):
    # Keep the original indentation, comments, blank lines and internal line endings.
    lines = raw.decode('utf-8-sig', errors='replace').splitlines(True)
    case = case_blocks(lines).get(name)
    if case is None:
        raise ValueError('Case definition not found in selected file')
    def excerpt(block, kind):
        start, end = block['line'], block['end']
        while end > start and (not lines[end-1].strip() or DIVIDER.fullmatch(lines[end-1])):
            end -= 1
        return dict(kind=kind, name=block['name'], startLine=start, endLine=end,
                    text=''.join(lines[start-1:end]).rstrip('\r\n'))

    if case['kind'] == 'subscene':
        blocks = [excerpt(case['base'], 'base'), excerpt(case, 'subscene')]
    else:
        blocks = [excerpt(case, 'native' if case['kind'] == 'case_name' else 'scene')]
    return dict(revision=revision, path=path, name=name, blocks=blocks)


@contextmanager
def owned_fd(name, parent=None, directory=False):
    # Open each component relative to the already checked directory, including
    # the final file. A concurrent symlink replacement cannot escape the run.
    flags = os.O_RDONLY | os.O_NOFOLLOW | (os.O_DIRECTORY if directory else os.O_NONBLOCK)
    fd = os.open(str(name), flags, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or not (stat.S_ISDIR if directory else stat.S_ISREG)(info.st_mode):
            raise ValueError('Invalid run source owner or type')
        yield fd
    finally:
        os.close(fd)


def run_bytes(folder, relative):
    with ExitStack() as stack:
        for part in relative[:-1]:
            folder = stack.enter_context(owned_fd(part, folder, directory=True))
        fd = stack.enter_context(owned_fd(relative[-1], folder))
        with os.fdopen(fd, 'rb', closefd=False) as src:
            content = src.read(32 * 1024 * 1024 + 1)
    if len(content) > 32 * 1024 * 1024:
        raise ValueError('Run source exceeds size limit')
    return content


def run_case_source(regressions, owner, request, path, name):
    if not re.fullmatch(r'[0-9a-f]{32}', request):
        raise ValueError('Invalid run')
    validate_case_path(path)
    with owned_fd(regressions, directory=True) as base, owned_fd(request, base, directory=True) as folder:
        rec = json.loads(run_bytes(folder, ['receipt.json']).decode('utf-8'))
        if (rec.get('request') != request or rec.get('user') != owner or rec.get('external') or
                not re.fullmatch(r'[1-9]\d*', rec.get('job', ''))):
            raise ValueError('Run not found')
        scenes = json.loads(run_bytes(folder, ['case-context.json']).decode('utf-8')).get('scenes') or {}
        scene = scenes.get(name) or {}
        digest = scene.get('sha') or ''
        if scene.get('path') != path or not re.fullmatch(r'[0-9a-f]{64}', digest):
            raise ValueError('Missing frozen source identity')
        if rec.get('caseTarget'):
            roots = [entry for entry in os.listdir(folder) if entry.startswith('work-')]
            if len(roots) != 1:
                raise ValueError('Cannot identify private Case checkout')
        elif rec.get('privateWorkspace') or rec.get('git'):
            roots = []
        else:
            raise ValueError('Run has no private checkout')
        raw = run_bytes(folder, roots + ['dv_bachcore'] + path.split('/'))
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError('Run source differs from captured version')
    return dict(source_excerpt(raw, digest, path, name), origin='run', job=rec['job'])


def catalog(repo, revision='HEAD'):
    def git(args, data=None):
        return subprocess.run(['git']+args, cwd=str(repo), input=data, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, check=True, timeout=30).stdout
    head=git(['rev-parse',revision+'^{commit}']).decode().strip()
    listing=git(['ls-tree','-r','-z',head,'--']+[root+'/' for root in CASE_ROOTS])
    files=[]
    for item in listing.split(b'\0'):
        if not item: continue
        header,path=item.split(b'\t',1)
        mode,kind,oid=header.split()
        if kind==b'blob' and mode in (b'100644',b'100755') and path.endswith(b'.lst'):
            try:validate_case_path(path.decode('utf-8'))
            except ValueError:continue
            files.append((oid,path.decode('utf-8')))
    blobs=git(['cat-file','--batch'],b''.join(oid+b'\n' for oid,_ in files))
    pos=0;result={}
    for oid,path in files:
        end=blobs.index(b'\n',pos);actual,kind,length=blobs[pos:end].split()
        if actual!=oid or kind!=b'blob':raise ValueError('Invalid Git blob')
        start=end+1;pos=start+int(length)+1
        rows=definitions(path,blobs[start:pos-1].decode('utf-8-sig',errors='replace'))
        if rows:result[path]=rows
    return dict(revision=head, files=result)


def latest(repo):
    def git(root,args):
        return subprocess.check_output(['git']+args,cwd=str(root),stderr=subprocess.DEVNULL,timeout=35,
                                       env=dict(os.environ,GIT_TERMINAL_PROMPT='0')).decode().strip()
    sha=git(repo,['ls-remote','origin','HEAD']).split()[0]
    if not re.fullmatch('[a-f0-9]{40}',sha):raise ValueError('Invalid remote revision')
    try:
        git(repo,['cat-file','-e',sha+'^{commit}'])
        return catalog(repo,sha)
    except subprocess.CalledProcessError:
        pass
    cache=Path(os.environ['WORKBENCH_CONFIG'])/'report-case-objects.git'
    with (cache.parent/'report-case.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if not cache.exists():
            git(repo,['clone','--bare','--shared','--no-hardlinks',str(repo),str(cache)])
        try:
            git(cache,['cat-file','-e',sha+'^{commit}'])
        except subprocess.CalledProcessError:
            git(cache,['fetch','--no-tags',git(repo,['config','--get','remote.origin.url']),'+HEAD:refs/workbench/latest'])
            sha=git(cache,['rev-parse','refs/workbench/latest'])
        return catalog(cache,sha)


if __name__=='__main__':
    repo=Path(os.environ.get('WORKBENCH_SHARED_REPO',str(Path.home()/'proj_lsf/ai_core/dv_bachcore')))
    if sys.argv[1:2] == ['--source']:
        revision, path, name = sys.argv[2:]
        result = case_source(repo, revision, path, name)
    else:
        result = latest(repo) if '--latest' in sys.argv else catalog(repo)
    print(json.dumps(result,ensure_ascii=False))
