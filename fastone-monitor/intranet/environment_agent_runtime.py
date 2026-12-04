"""Linux user-owned runtime shared by the login helper and personal agent."""
import errno
import fcntl
import os
from pathlib import Path
import socket
import stat
import struct


def runtime_directory(base, uid):
    folder = Path(base) / ('bach-dv-agent-{}'.format(uid))
    folder.mkdir(mode=0o700, exist_ok=True)
    info = folder.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != uid or info.st_mode & 0o022:
        raise ValueError('个人执行端目录的类型、属主或权限异常。')
    folder.chmod(0o711)
    return folder


def private_file(path):
    fd = os.open(str(path), os.O_WRONLY | os.O_APPEND | os.O_CREAT |
                 os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    stream = os.fdopen(fd, 'ab')
    info = os.fstat(fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or
            info.st_mode & 0o077 or info.st_nlink != 1):
        stream.close()
        raise ValueError('个人执行端锁或日志的类型、属主或权限异常。')
    return stream


def peer_uid(sock):
    return struct.unpack('iII', sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]


def connect_owned(path, uid):
    info = path.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != uid:
        raise ValueError('Unix 套接字的类型或属主异常。')
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        sock.settimeout(4)
        sock.connect(str(path))
        if peer_uid(sock) != uid:
            raise ValueError('Unix 套接字对端身份不匹配。')
        return sock
    except BaseException:
        sock.close()
        raise


def agent_listener(folder, inherited_lock=None):
    """Caller keeps the returned lock open throughout the lifetime of the listener."""
    path = folder / 'lock'
    if inherited_lock is None:
        lock = private_file(path)
    else:
        lock = os.fdopen(inherited_lock, 'ab')
        os.set_inheritable(inherited_lock, False)
    try:
        info = path.lstat()
        if (not os.path.samestat(info, os.fstat(lock.fileno())) or not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.getuid() or info.st_mode & 0o077):
            raise ValueError('个人执行端锁不匹配。')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        endpoint = folder / 'web.sock'
        try:
            with connect_owned(endpoint, os.getuid()):
                raise ValueError('个人执行端地址已有监听进程。')
        except FileNotFoundError:
            pass
        except OSError as error:
            if error.errno != errno.ECONNREFUSED:
                raise
            endpoint.unlink()
        return lock
    except BaseException:
        lock.close()
        raise
