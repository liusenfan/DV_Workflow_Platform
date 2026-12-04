"""Preserve bounded evidence in the owner's private job directory; never run project code."""
import fcntl,hashlib,json,os,re,stat,time
from pathlib import Path

FINAL={'COMPLETED','FAILED','CANCELLED','TIMEOUT','OUT_OF_MEMORY','NODE_FAIL','BOOT_FAIL','DEADLINE','PREEMPTED','REVOKED','SPECIAL_EXIT'}
def retain(root,owner,request,waves=False):
    if not isinstance(request,str) or not re.fullmatch(r'[a-f0-9]{32}',request):raise ValueError('保存参数无效。')
    folder=root/request
    if folder.is_symlink() or folder.resolve().parent!=root.resolve():raise ValueError('作业目录无效。')
    fd=os.open(str(folder/'storage-clean.lock'),os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if (folder/'storage-archive.json').exists():raise ValueError('本轮运行文件已归档清理，不能再保留完整原件。')
        return _retain(root,owner,request,waves)

def _retain(root,owner,request,waves=False):
    if not isinstance(request,str) or not re.fullmatch(r'[a-f0-9]{32}',request) or type(waves) is not bool:raise ValueError('保存参数无效。')
    folder=root/request
    if folder.is_symlink() or folder.resolve().parent!=root.resolve():raise ValueError('作业目录无效。')
    def owned(path):
        if folder.resolve() not in path.resolve().parents:raise ValueError('证据路径越界。')
        fd=os.open(str(path),os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.getuid():os.close(fd);raise ValueError('证据文件不可读取。')
        return os.fdopen(fd,'rb'),s
    with owned(folder/'receipt.json')[0] as f:rec=json.load(f)
    if rec.get('request')!=request or rec.get('user')!=owner:raise ValueError('作业身份不匹配。')
    final={}
    if (folder/'slurm-final.json').exists():
        with owned(folder/'slurm-final.json')[0] as f:final=json.load(f)
    if not rec.get('rejected') and final.get('state') not in FINAL:raise ValueError('仅可归档已结束的作业，请先刷新作业状态。')
    archive=folder/'retained-evidence'
    if archive.is_symlink():raise ValueError('保存目录无效。')
    archive.mkdir(mode=0o700,exist_ok=True)
    with (archive/'save.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        entries=[];warnings=[];used=0;scanned=0;wave_count=0;started=time.monotonic()
        fixed={'receipt.json','case-context.json','case-history.json','case-plan.json','cgen-scope.json','report.html','workbench-report.html','report.id','dv.patch','rtl.patch','slurm-final.json','reproduce','reproduce.sh'}
        for directory,dirs,files in os.walk(str(folder),followlinks=False):
            dirs[:]=[d for d in dirs if d not in ('retained-evidence','.git','csrc','simv.daidir','DVEfiles','__pycache__') and not (Path(directory)/d).is_symlink()]
            for name in files:
                scanned+=1
                if scanned>50000 or len(entries)>=5000 or time.monotonic()-started>20:break
                path=Path(directory)/name;rel=str(path.relative_to(folder));suffix=path.suffix.lower()
                wave=suffix in ('.fsdb','.vpd','.vcd','.wlf')
                if wave:
                    wave_count+=1
                    if not waves:continue
                elif name not in fixed and not (suffix in ('.log','.cfg','.lst') or 'simulation-effective' in path.parts and suffix=='.json'):continue
                try:
                    f,info=owned(path)
                    dest=archive/'files'/rel
                    if any(p.is_symlink() for p in [dest]+list(dest.parents) if p!=folder):raise ValueError('保存路径无效。')
                    dest.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
                    with f:
                        if wave:
                            if not dest.exists() or dest.stat().st_ino!=info.st_ino:
                                temp=dest.with_name(dest.name+'.linking')
                                if temp.exists() or temp.is_symlink():temp.unlink()
                                os.link(str(path),str(temp),follow_symlinks=False);os.replace(str(temp),str(dest))
                            entries.append(dict(path=rel,bytes=info.st_size,kind='wave',mode='hardlink'));continue
                        limit=256*1024 if suffix=='.log' else 8*1024*1024
                        if used+min(info.st_size,limit)>64*1024*1024:warnings.append('证据副本达到 64 MiB 上限，未复制项仍保留在原作业目录。');continue
                        truncated=info.st_size>limit
                        if truncated and suffix=='.log':
                            head=f.read(limit//2);f.seek(max(limit//2,info.st_size-limit//2));raw=head+b'\n[WORKBENCH: middle omitted; original retained]\n'+f.read(limit//2)
                        elif truncated:
                            warnings.append(rel+' 超过单文件上限，原件未复制。');continue
                        else:raw=f.read(limit)
                    temp=dest.with_name(dest.name+'.writing');temp.write_bytes(raw);temp.chmod(0o600);os.replace(str(temp),str(dest));used+=len(raw)
                    entries.append(dict(path=rel,bytes=info.st_size,savedBytes=len(raw),mode='head-tail' if truncated else 'copy',sha256=hashlib.sha256(raw).hexdigest()))
                except (OSError,ValueError):warnings.append(rel+' 未能保存，请检查原件。')
            if scanned>50000 or len(entries)>=5000 or time.monotonic()-started>20:
                warnings.append('已达到本次扫描上限，可稍后再次保存；未覆盖的文件不宣称已归档。');break
        paths={r['path'] for r in entries}
        for name in ('case-context.json','case-history.json'):
            if name not in paths:warnings.append(name+' 未归档或原件缺失。')
        if not any(p in paths for p in ('report.html','workbench-report.html')):warnings.append('未找到本轮报告 HTML。')
        if not any(p.endswith('.log') for p in paths):warnings.append('未找到关键日志。')
        if waves and not any(e.get('kind')=='wave' for e in entries):warnings.append('已选择保留波形，但未找到可保留的波形文件。')
        if any(e['mode']=='head-tail' for e in entries):warnings.append('较大日志仅复制头尾摘要；完整原件留在原作业目录。')
        manifest=dict(savedAt=int(time.time()),request=request,waves=waves,files=entries,warnings=list(dict.fromkeys(warnings)),bytes=used)
        temp=archive/'manifest.json.writing';temp.write_text(json.dumps(manifest));temp.chmod(0o600);os.replace(str(temp),str(archive/'manifest.json'))
        return dict(savedAt=manifest['savedAt'],fileCount=len(entries),bytes=used,waves=sum(e.get('kind')=='wave' for e in entries),warnings=manifest['warnings'],files=[{k:e[k] for k in ('path','mode','bytes')} for e in entries])
