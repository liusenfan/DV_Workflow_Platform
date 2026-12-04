"""Public capacity and account-directory names only; never traverse private homes."""
import json,os,pwd,shutil,time
from pathlib import Path

def snapshot(root=Path('/fastone/users')):
    disk=shutil.disk_usage(str(root));users=[]
    for p in root.iterdir():
        if p.is_symlink() or not p.is_dir():continue
        info=p.stat()
        try:login=pwd.getpwuid(info.st_uid).pw_name
        except KeyError:continue
        if p.name!=login:continue
        users.append(dict(login=login,uid=info.st_uid))
    return dict(path=str(root),total=disk.total,used=disk.used,available=disk.free,at=time.time(),users=sorted(users,key=lambda r:r['login'].lower()))

if __name__=='__main__':print(json.dumps(snapshot()))
