"""Per-user agent supervisor. No sudo, SSH credentials, or Slurm operations."""
import argparse
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import signal
import socket
import socketserver
import stat
import struct
import subprocess
import sys
import threading
import time
from environment_agent_runtime import connect_owned, private_file, runtime_directory


def checked_release(public, gateway_uid, target=None):
    public=Path(public)
    info=public.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid!=gateway_uid or info.st_mode&0o022:
        raise ValueError('发布目录权限异常')
    release=public/target if target else (public/'fastone-bind').resolve().parent
    if release.parent!=public or not re.fullmatch(r'agent-[a-f0-9]{32}',release.name):raise ValueError('发布版本无效')
    info=release.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid!=gateway_uid or info.st_mode&0o022:raise ValueError('发布版本权限异常')
    def read(name):
        path=release/name;st=path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=gateway_uid or st.st_mode&0o022:raise ValueError('发布文件权限异常')
        return path.read_bytes()
    manifest=json.loads(read('manifest.json').decode())
    if manifest.get('protocol')!=1 or manifest.get('release')!=release.name or not isinstance(manifest.get('files'),dict):raise ValueError('版本清单无效')
    if not {'agent.py','environment_manager.py','fastone-bind'}.issubset(manifest['files']):raise ValueError('执行程序不完整')
    for name,digest in manifest['files'].items():
        if not re.fullmatch(r'[\w.-]+',name) or hashlib.sha256(read(name)).hexdigest()!=digest:raise ValueError('执行程序校验失败')
    return release


def agent_call(folder, method='GET', path='/api/environment-health', payload=None):
    with connect_owned(folder/'web.sock',os.getuid()) as sock:
        sock.settimeout(5)
        raw=json.dumps(payload or {}).encode() if method=='POST' else b''
        sock.sendall(('{} {} HTTP/1.0\r\nHost: localhost\r\nContent-Length: {}\r\n\r\n'.format(method,path,len(raw))).encode()+raw)
        with http.client.HTTPResponse(sock) as response:
            response.begin();data=response.read(32769)
            if response.status!=200 or len(data)>32768:raise ValueError('执行端暂不可用')
            return json.loads(data.decode())


def stop_agent(folder, child=None):
    try:
        with connect_owned(folder/'web.sock',os.getuid()) as sock:
            pid,uid,_=struct.unpack('iII',sock.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
    except OSError:
        if child and child.poll() is None:child.terminate();child.wait(timeout=12)
        return
    process=Path('/proc')/str(pid)
    args=(process/'cmdline').read_bytes().rstrip(b'\0').decode().split('\0')
    if uid!=os.getuid() or process.stat().st_uid!=uid or not any(Path(a).name=='agent.py' for a in args):raise ValueError('执行端进程身份异常')
    os.kill(pid,signal.SIGTERM)
    for _ in range(120):
        if child and child.pid==pid:child.poll()
        if not process.exists():return
        time.sleep(.1)
    raise ValueError('执行端未退出，更新已中止')


class Manager:
    def __init__(self,public,gateway_uid,folder,bundle):
        self.public=Path(public);self.gateway_uid=gateway_uid;self.folder=folder
        self.current=checked_release(public,gateway_uid,bundle);self.previous=None
        self.child=None;self.mutex=threading.Lock();self.busy=False;self.stopping=False
        self.state=dict(status='starting',message='正在启动执行端',updated=time.time())
        self.start(self.current);self.set_state('ready','执行端已就绪')
    def set_state(self,status,message):
        self.state=dict(status=status,message=message,updated=time.time())
    def start(self,bundle):
        env=dict(os.environ,WORKBENCH_AGENT_DIR=str(self.folder.parent))
        with private_file(self.folder/'agent.log') as log:
            self.child=subprocess.Popen(['/usr/bin/python3','-EsB',str(bundle/'agent.py'),str(self.gateway_uid)],cwd=str(bundle),env=env,
                                        stdin=subprocess.DEVNULL,stdout=log,stderr=log,start_new_session=True)
        for _ in range(120):
            if self.child.poll() is not None:break
            try:
                health=agent_call(self.folder)
                if health.get('uid')==os.getuid() and health.get('gatewayUid')==self.gateway_uid and health.get('release')==bundle.name:return
            except (OSError,ValueError,http.client.HTTPException):pass
            time.sleep(.1)
        if self.child.poll() is None:
            self.child.terminate();self.child.wait(timeout=12)
        raise ValueError('新执行端健康检查失败')
    def status(self):
        try:latest=checked_release(self.public,self.gateway_uid).name;error=''
        except (OSError,ValueError) as exc:latest=None;error=str(exc)
        try:health=agent_call(self.folder);online=health.get('release')==self.current.name
        except (OSError,ValueError,http.client.HTTPException):online=False
        return dict(self.state,protocol=1,uid=os.getuid(),login=pwd.getpwuid(os.getuid()).pw_name,
                    current=self.current.name,latest=latest,previous=self.previous.name if self.previous else None,
                    online=online,updatable=bool(latest and latest!=self.current.name),busy=self.busy,releaseError=error)
    def request(self,body,peer):
        if peer not in (os.getuid(),self.gateway_uid) or body.get('uid')!=os.getuid():raise PermissionError('无权管理此执行端')
        action=body.get('action')
        if action=='status':return self.status()
        if action not in ('update','restart'):raise ValueError('不支持此操作')
        with self.mutex:
            if self.busy:return self.status()
            target=checked_release(self.public,self.gateway_uid) if action=='update' else self.current
            if action=='update' and body.get('target')!=target.name:raise ValueError('发布版本已变化，请刷新后重试')
            if target==self.current and action=='update':return self.status()
            self.busy=True;self.set_state('waiting','等待正在处理的请求结束')
            threading.Thread(target=self.replace,args=(target,),daemon=True).start()
        return self.status()
    def replace(self,target):
        old=self.current;stopped=False
        try:
            try:
                for _ in range(180):
                    state=agent_call(self.folder,'POST','/api/environment-drain',{'drain':True})
                    if not state['active']:break
                    time.sleep(1)
                else:raise ValueError('请求仍在处理，本次更新已取消')
            except OSError:
                if self.child.poll() is None:raise
            self.set_state('updating','正在切换版本；Slurm 作业继续运行')
            stop_agent(self.folder,self.child);stopped=True
            self.start(target);self.previous=old if old!=target else self.previous;self.current=target
            self.set_state('ready','更新完成，连接验证通过')
        except Exception as exc:
            if stopped:
                try:
                    stop_agent(self.folder,self.child);self.start(old);self.current=old
                    self.set_state('rolled_back','更新失败，已恢复上一版本：'+str(exc))
                except Exception:self.set_state('offline','恢复失败，请使用页面中的重连命令')
            else:
                try:agent_call(self.folder,'POST','/api/environment-drain',{'drain':False})
                except Exception:pass
                self.set_state('error',str(exc))
        finally:self.busy=False
    def watch(self):
        while not self.stopping:
            time.sleep(5)
            with self.mutex:
                if not self.busy and self.child and self.child.poll() is not None:
                    self.busy=True
                    try:self.start(self.current);self.set_state('ready','已自动恢复执行端')
                    except Exception:self.set_state('offline','执行端启动失败，可在网页重试')
                    finally:self.busy=False


def manager_call(folder,body):
    with connect_owned(folder/'manager.sock',os.getuid()) as sock:
        sock.settimeout(12)
        sock.sendall(json.dumps(body).encode()+b'\n')
        with sock.makefile('rb') as stream:reply=json.loads(stream.readline(32769).decode())
        if not reply.get('ok'):raise ValueError(reply.get('message','管理服务暂不可用'))
        return reply['data']


def ensure_manager(bundle,account,gateway_uid,runtime_base=Path('/tmp')):
    folder=runtime_directory(runtime_base,account.pw_uid)
    def ready():
        try:return manager_call(folder,{'action':'status','uid':account.pw_uid})
        except (OSError,ValueError):return None
    existing=ready()
    if existing:return existing
    with private_file(folder/'manager.lock') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:child=None
        else:
            with private_file(folder/'manager.log') as log:
                child=subprocess.Popen(['/usr/bin/python3','-EsB',str(bundle/'environment_manager.py'),str(gateway_uid),
                                        '--public',str(bundle.parent),'--bundle',bundle.name,'--runtime',str(runtime_base),'--lock-fd',str(lock.fileno())],
                                       cwd=str(bundle),env=dict(os.environ,HOME=account.pw_dir,USER=account.pw_name,LOGNAME=account.pw_name),
                                       stdin=subprocess.DEVNULL,stdout=log,stderr=log,start_new_session=True,pass_fds=(lock.fileno(),))
        for _ in range(160):
            result=ready()
            if result:
                if child:threading.Thread(target=child.wait,daemon=True).start()
                return result
            if child and child.poll() is not None:break
            time.sleep(.1)
    raise ValueError('管理服务尚未就绪，请查看本人 manager.log 后重连')


def main():
    parser=argparse.ArgumentParser();parser.add_argument('gateway',type=int);parser.add_argument('--public',type=Path,required=True)
    parser.add_argument('--bundle',required=True);parser.add_argument('--runtime',type=Path,default=Path('/tmp'));parser.add_argument('--lock-fd',type=int)
    args=parser.parse_args();os.umask(0o077);folder=runtime_directory(args.runtime,os.getuid())
    lock=os.fdopen(args.lock_fd,'ab') if args.lock_fd is not None else private_file(folder/'manager.lock')
    if not os.path.samestat(os.fstat(lock.fileno()),(folder/'manager.lock').lstat()):raise ValueError('管理锁不匹配')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    endpoint=folder/'manager.sock'
    if endpoint.exists():
        info=endpoint.lstat()
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid!=os.getuid():raise ValueError('管理地址权限异常')
        try:
            with connect_owned(endpoint,os.getuid()):raise ValueError('管理服务已存在')
        except ConnectionRefusedError:endpoint.unlink()
    manager=Manager(args.public,args.gateway,folder,args.bundle)
    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            self.connection.settimeout(5)
            peer=struct.unpack('iII',self.connection.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[1]
            try:
                raw=self.rfile.readline(4097)
                if len(raw)>4096 or not raw.endswith(b'\n'):raise ValueError('请求过长')
                data=manager.request(json.loads(raw.decode()),peer);reply=dict(ok=True,data=data)
            except PermissionError as exc:reply=dict(ok=False,status=403,message=str(exc))
            except (OSError,ValueError,TypeError,KeyError,AttributeError) as exc:reply=dict(ok=False,status=409,message=str(exc))
            self.wfile.write(json.dumps(reply).encode()+b'\n')
    class Server(socketserver.ThreadingMixIn,socketserver.UnixStreamServer):daemon_threads=True
    with Server(str(endpoint),Handler) as server:
        endpoint.chmod(0o666);threading.Thread(target=manager.watch,daemon=True).start()
        def quit_service(*_):
            manager.stopping=True
            if manager.child and manager.child.poll() is None:manager.child.terminate();manager.child.wait(timeout=12)
            raise SystemExit()
        signal.signal(signal.SIGTERM,quit_service);server.serve_forever()

if __name__=='__main__':main()
