"""Owner-only disk sampling and explicit cleanup of ended, isolated run trees."""
import copy,fcntl,hashlib,json,os,re,secrets,shutil,stat,subprocess,threading,time
from pathlib import Path

LOCK=threading.RLock()
CACHE={}
BUSY=set()
TOKENS={}
JOBS={}
FINAL={'COMPLETED','FAILED','CANCELLED','TIMEOUT','OUT_OF_MEMORY','NODE_FAIL','BOOT_FAIL','DEADLINE','PREEMPTED','REVOKED','SPECIAL_EXIT'}

def read(path):
    try:
        fd=os.open(str(path),os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd) as f:
            info=os.fstat(f.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_size>64*1024*1024:raise ValueError('文件身份无效')
            return json.load(f)
    except FileNotFoundError:return {}

def atomic(path,data):
    temp=path.with_name(path.name+'.'+secrets.token_hex(8)+'.tmp')
    fd=os.open(str(temp),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,'w') as f:json.dump(data,f,ensure_ascii=False);f.flush();os.fsync(f.fileno())
    os.replace(str(temp),str(path))

def usage(path,timeout=600):
    started=time.time()
    try:
        r=subprocess.run(['nice','-n','19','du','-skx','--',str(path)],stdout=subprocess.PIPE,stderr=subprocess.PIPE,universal_newlines=True,timeout=timeout)
        if r.returncode:return dict(bytes=None,at=time.time(),status='partial',message='目录有不可读取项，未作为完整占用统计。')
        return dict(bytes=int(r.stdout.split()[0])*1024,at=time.time(),startedAt=started,status='ok')
    except (OSError,ValueError,subprocess.TimeoutExpired):return dict(bytes=None,at=time.time(),status='unavailable',message='容量扫描未完成，稍后重试。')

def start_scan(key,work):
    with LOCK:
        if key in BUSY:return
        BUSY.add(key)
    def run():
        try:work()
        finally:
            with LOCK:BUSY.discard(key)
    threading.Thread(target=run,daemon=True).start()

def snapshot(root,owner,home,tasks=False):
    key=str(root);cachefile=root.parent/'storage-usage.json'
    with LOCK:
        if key not in CACHE:
            try:CACHE[key]=read(cachefile) or {'tasks':{}}
            except (OSError,ValueError):CACHE[key]={'tasks':{}}
        data=CACHE[key];data.setdefault('tasks',{})
    def save():
        with LOCK:atomic(cachefile,data)
    def scan_home():
        result=usage(home)
        with LOCK:data['home']=result
        save()
    if time.time()-data.get('home',{}).get('at',0)>3600:start_scan(key+'/home',scan_home)
    if tasks:
        def scan_tasks():
            entries=[]
            for folder in root.iterdir() if root.exists() else []:
                if not re.fullmatch('[a-f0-9]{32}',folder.name) or folder.is_symlink():continue
                try:
                    rec=read(folder/'receipt.json')
                    if rec.get('request')!=folder.name or rec.get('user')!=owner:continue
                    cleaned=read(folder/'storage-cleaned.json')
                    if cleaned:
                        with LOCK:
                            if JOBS.get(folder.name,{}).get('status')!='running':JOBS[folder.name]=cleaned
                    old=data['tasks'].get(folder.name,{})
                    if time.time()-old.get('at',0)<(86400 if (folder/'slurm-final.json').exists() else 600):continue
                    entries.append((rec.get('time',0),folder))
                except (OSError,ValueError):continue
            for _,folder in sorted(entries,reverse=True):
                measured=usage(folder,180)
                with LOCK:data['tasks'][folder.name]=measured
                save()
        start_scan(key+'/tasks',scan_tasks)
    with LOCK:return dict(login=owner,uid=os.getuid(),home=copy.deepcopy(data.get('home')),tasks=copy.deepcopy(data['tasks']) if tasks else {},scanningHome=key+'/home' in BUSY,scanningTasks=key+'/tasks' in BUSY,cleanup=copy.deepcopy(JOBS))

def checked(root,owner,request):
    if not isinstance(request,str) or not re.fullmatch('[a-f0-9]{32}',request):raise ValueError('任务编号无效。')
    if root.is_symlink() or root.resolve()!=root:raise ValueError('运行目录路径无效。')
    folder=root/request;info=folder.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid!=os.getuid() or info.st_mode&0o022:raise ValueError('任务目录身份无效。')
    rec=read(folder/'receipt.json')
    if rec.get('request')!=request or rec.get('user')!=owner:raise ValueError('只能清理本人任务。')
    if rec.get('external'):raise ValueError('接管的外部作业不支持清理。')
    if read(folder/'slurm-final.json').get('state') not in FINAL:raise ValueError('只可清理已结束的任务。')
    return folder,rec

def candidates(folder,rec):
    if not (rec.get('privateWorkspace') or rec.get('git') or rec.get('caseTarget')):raise ValueError('旧任务未使用独立工作区，不允许清理项目目录。')
    paths=[]
    for p in folder.iterdir():
        if p.name not in ('dv_bachcore','ai_core_50p_temp') and not re.fullmatch('work-[A-Za-z0-9_-]+',p.name):continue
        info=p.lstat()
        if not stat.S_ISDIR(info.st_mode) or p.is_symlink() or info.st_uid!=os.getuid() or p.resolve().parent!=folder:raise ValueError('运行目录包含异常链接或所有者。')
        paths.append(dict(name=p.name,device=info.st_dev,inode=info.st_ino))
    return sorted(paths,key=lambda p:p['name'])

def inactive(rec):
    job=rec.get('job','')
    if not re.fullmatch('[1-9][0-9]*',job):raise ValueError('没有可核验的 Slurm 作业号。')
    # Expired terminal IDs make `squeue -j` return an error. Enumerate the
    # owner's live queue instead, after checked() verified its terminal receipt.
    r=subprocess.run(['squeue','-h','--user',rec['user'],'-o','%i'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,universal_newlines=True,timeout=10)
    if r.returncode or job in r.stdout.split():raise ValueError('作业仍在调度器中，或无法确认已经结束。')

def preview(root,owner,request):
    folder,rec=checked(root,owner,request);inactive(rec);paths=candidates(folder,rec)
    if not paths:raise ValueError('没有可清理的独立运行目录。')
    if (folder/'retained-evidence/manifest.json').exists():raise ValueError('该任务有保留证据，请先在运行历史核对保留设置；此入口不清理。')
    token=secrets.token_hex(24)
    with LOCK:
        for k,v in list(TOKENS.items()):
            if v['until']<time.time():TOKENS.pop(k,None)
        TOKENS[token]=dict(request=request,paths=paths,until=time.time()+600)
    return dict(token=token,request=request,job=rec['job'],paths=[str(folder/p['name']) for p in paths],expiresAt=time.time()+600)

def delete_trees(folder,paths):
    if not shutil.rmtree.avoids_symlink_attacks:raise ValueError('当前 Python 不支持安全目录清理。')
    for entry in paths:
        p=folder/entry['name'];info=p.lstat()
        if p.resolve().parent!=folder or p.is_symlink() or (info.st_dev,info.st_ino)!=(entry['device'],entry['inode']):raise ValueError('目录已变化，请重新预览。')
        # Linux fd-based rmtree does not follow descendant or swapped directory symlinks.
        shutil.rmtree(str(p))

def archive_round(root,owner,request,capture):
    """Archive results without freezing the latest round's live evidence reader."""
    folder,rec=checked(root,owner,request);inactive(rec)
    cleaned=read(folder/'storage-cleaned.json')
    if cleaned.get('status')=='done':return dict(status='cleaned',ready=True,paths=[],version=read(folder/'storage-archive.json').get('facts',{}).get('resultVersion'))
    archive=capture(folder,rec);facts=archive.get('facts',{});version=facts.get('resultVersion')
    if archive.get('request')!=request or not version:raise ValueError('结果尚未完整归档。')
    observation=read(folder/'round-observation.json');now=time.time()
    if observation.get('version')!=version:
        observation=dict(version=version,since=now);atomic(folder/'round-observation.json',observation)
    progress=facts.get('caseProgress') or {}
    unresolved=any(r.get('status',r.get('result')) not in ('PASS','FAIL','UNRUN','CANCELLED') for r in progress.get('rows',[]))
    ready=now-observation['since']>=60 and not unresolved
    archive['ready']=ready
    atomic(folder/'round-archive.json',archive)
    paths=[str(folder/p['name']) for p in candidates(folder,rec)]
    return dict(status='archived' if ready else 'waiting',ready=ready,version=version,paths=paths,
                message='结果已归档' if ready else '等待结果稳定或晚到的 Case 结果；暂不清理旧轮次')

def clean(root,owner,request,token,capture,expected_version=None):
    with LOCK:
        approved=TOKENS.pop(token,None)
        if not approved or approved['request']!=request or approved['until']<time.time():raise ValueError('清理确认已过期，请重新预览。')
        if JOBS.get(request,{}).get('status')=='running':raise ValueError('正在清理，请等待完成。')
        folder,rec=checked(root,owner,request);inactive(rec)
        if candidates(folder,rec)!=approved['paths']:raise ValueError('目录已变化，请重新预览。')
        if (folder/'retained-evidence/manifest.json').exists():raise ValueError('任务已保留，无法清理。')
        JOBS[request]=dict(status='running',at=time.time(),message='正在归档结果并清理运行文件。')
    def work():
        try:
            with (folder/'storage-clean.lock').open('a') as lock:
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                inactive(rec)
                if (folder/'retained-evidence/manifest.json').exists():raise ValueError('任务已保留，无法清理。')
                archive=read(folder/'storage-archive.json')
                if not archive:
                    archive=capture(folder,rec)
                    if archive.get('request')!=request or not archive.get('facts',{}).get('resultVersion'):raise ValueError('结果尚未完整归档，未清理。')
                    if expected_version and archive['facts']['resultVersion']!=expected_version:raise ValueError('结果已更新，等待重新归档后清理。')
                    atomic(folder/'storage-archive.json',archive)
                inactive(rec)
                delete_trees(folder,approved['paths'])
                marker=dict(status='done',at=time.time(),message='运行目录已清理；结果、版本、seed、复现命令及归档报告保留。')
                atomic(folder/'storage-cleaned.json',marker)
                measured=usage(folder,30)
                with LOCK:
                    CACHE.get(str(root),{}).get('tasks',{}).pop(request,None)
                    if str(root) in CACHE:
                        CACHE[str(root)]['tasks'][request]=measured
                        CACHE[str(root)].pop('home',None)
                        atomic(root.parent/'storage-usage.json',CACHE[str(root)])
        except Exception as exc:marker=dict(status='error',at=time.time(),message='清理未完成：'+str(exc)+ '；已归档结果保留，可核对后重试。')
        with LOCK:JOBS[request]=marker
    threading.Thread(target=work,daemon=True).start()
    return dict(status='running',request=request,message='已开始清理，页面将自动更新。')
