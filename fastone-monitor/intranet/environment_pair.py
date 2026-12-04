"""Local Fastone pairing authority. The HTTPS gateway and this service share a UID."""
import argparse
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import sqlite3
import stat
import struct
import tempfile
import threading
import time


TTL = 600
MAX_REQUEST = 2048
DEFAULT_SOCKET = '/var/tmp/fastone-monitor-2045/environment.sock'


class Problem(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def digest(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


def peer_uid(conn):
    credentials = struct.Struct('iII')
    return credentials.unpack(conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, credentials.size))[1]


def account(uid):
    import pwd
    try:
        return pwd.getpwuid(uid)
    except KeyError:
        return None


def login_uid_min():
    try:
        for line in Path('/etc/login.defs').read_text().splitlines():
            match = re.fullmatch(r'\s*UID_MIN\s+(\d+)\s*(?:#.*)?', line)
            if match:
                return max(1, int(match[1]))
    except FileNotFoundError:
        pass
    return 1000


def trusted_directory(path, uid):
    # Also protect the name in its parent, including shared sticky directories.
    for directory in list(reversed(path.parents)) + [path]:
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, uid):
            raise RuntimeError('Unsafe pairing directory')
        writable = info.st_mode & 0o022
        if writable and (directory == path or not info.st_mode & stat.S_ISVTX):
            raise RuntimeError('Writable pairing directory')
    if path.lstat().st_uid != uid:
        raise RuntimeError('Incorrect pairing directory owner')


def file_info(path, uid, private=False):
    info = path.lstat()
    mask = 0o077 if private else 0o022
    if not stat.S_ISREG(info.st_mode) or info.st_uid != uid or info.st_mode & mask or info.st_nlink != 1:
        raise RuntimeError('Unsafe pairing file')


def parse_bindings(data):
    def unique_keys(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError('Duplicate binding owner')
        return result
    bindings = json.loads(data, object_pairs_hook=unique_keys)
    if (not isinstance(bindings, dict) or any(type(v) is not int or v < 1 or v >= 2**32 - 1
            for v in bindings.values()) or len(set(bindings.values())) != len(bindings)):
        raise ValueError('Invalid Fastone binding map')
    return bindings


def write_bindings(path, bindings):
    fd, tmp = tempfile.mkstemp(prefix='.bindings-', dir=str(path.parent))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as out:
            json.dump(bindings, out, ensure_ascii=False, sort_keys=True)
            out.write('\n')
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, str(path))
        directory = os.open(str(path.parent), os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def live_agent(agent_dir, uid, login, gateway_uid):
    folder = agent_dir / ('bach-dv-agent-' + str(uid))
    path = folder / 'web.sock'
    try:
        directory, endpoint = folder.lstat(), path.lstat()
        if (directory.st_uid != uid or not stat.S_ISDIR(directory.st_mode) or directory.st_mode & 0o022
                or endpoint.st_uid != uid or not stat.S_ISSOCK(endpoint.st_mode)):
            return False
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            deadline = time.monotonic() + 2.0
            conn.settimeout(2.0)
            conn.connect(str(path))
            if peer_uid(conn) != uid:
                return False
            conn.sendall(b'GET /api/environment-health HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n')
            reply = bytearray()
            while len(reply) < 8192:
                conn.settimeout(max(0, deadline - time.monotonic()))
                chunk = conn.recv(8192 - len(reply))
                if not chunk:
                    break
                reply.extend(chunk)
            else:
                return False
        header, body = bytes(reply).split(b'\r\n\r\n', 1)
        if not re.fullmatch(rb'HTTP/1\.[01] 200(?: [^\r\n]*)?', header.split(b'\r\n', 1)[0]):
            return False
        health = json.loads(body.decode('utf-8'))
        return (isinstance(health, dict) and type(health.get('protocol')) is int and health['protocol'] == 1
                and health.get('uid') == uid and health.get('login') == login and health.get('gatewayUid') == gateway_uid)
    except (OSError, ValueError, RecursionError):
        return False


class Pairings:
    def __init__(self, config, gateway_uid, min_uid, verify_agent, denied=()):
        self.config = config
        self.gateway_uid = gateway_uid
        self.min_uid = min_uid
        self.denied = set(denied) | {0, 65534}
        self.verify_agent = verify_agent
        self.lock = threading.Lock()
        path = config / 'environment-pair.sqlite3'
        fd = os.open(str(path), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        os.close(fd)
        file_info(path, gateway_uid, private=True)
        self.db = sqlite3.connect(str(path), check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS history (
                uid INTEGER PRIMARY KEY, owner TEXT NOT NULL, login TEXT, legacy INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS challenges (
                owner TEXT PRIMARY KEY, session TEXT NOT NULL, challenge TEXT UNIQUE NOT NULL,
                digest TEXT UNIQUE, expires INTEGER NOT NULL, uid INTEGER UNIQUE, login TEXT);
        """)
        self.bindings()

    def bindings(self):
        path = self.config / 'bindings.json'
        file_info(path, self.gateway_uid)
        bindings = parse_bindings(path.read_text(encoding='utf-8'))
        with self.db:
            for owner, uid in bindings.items():
                previous = self.db.execute('SELECT owner FROM history WHERE uid=?', (uid,)).fetchone()
                if previous is None:
                    entry = account(uid)
                    self.db.execute('INSERT INTO history VALUES(?,?,?,1)', (uid, owner, entry.pw_name if entry else None))
                elif previous['owner'] != owner:
                    raise RuntimeError('Conflicting Fastone binding history')
        return bindings

    def eligible(self, uid, owner):
        entry = account(uid)
        former = self.db.execute('SELECT * FROM history WHERE uid=?', (uid,)).fetchone()
        if (not entry or uid < self.min_uid or uid in self.denied
                or os.path.basename(entry.pw_shell) in ('false', 'nologin', 'sync', 'shutdown', 'halt')
                or (uid == self.gateway_uid and not (former and former['legacy'] and former['owner'] == owner))):
            raise Problem(403, '此系统账号不能用于自助绑定。')
        if former and (former['owner'] != owner or former['login'] != entry.pw_name):
            raise Problem(409, '此 Fastone 账号已有绑定记录，请联系管理员核对。')
        return entry.pw_name

    def status(self, owner, session, bindings):
        if owner in bindings:
            uid = bindings[owner]
            row = self.db.execute('SELECT login FROM history WHERE uid=?', (uid,)).fetchone()
            return dict(ok=True, state='bound', uid=uid, login=row['login'])
        row = self.db.execute('SELECT * FROM challenges WHERE owner=? AND session=? AND expires>?',
                              (owner, session, int(time.time()))).fetchone()
        if row is None:
            return dict(ok=True, state='unbound')
        result = dict(ok=True, state='waiting', challenge=row['challenge'], expiresAt=row['expires'])
        if row['uid'] is not None:
            result.update(state='claimed', uid=row['uid'], login=row['login'])
        return result

    def claim(self, uid, code, bindings):
        if not isinstance(code, str) or not re.fullmatch('[A-Za-z0-9_-]{24}', code):
            raise Problem(400, '配对码格式无效。')
        row = self.db.execute('SELECT owner,challenge FROM challenges WHERE digest=? AND expires>?',
                              (digest(code), int(time.time()))).fetchone()
        if row is None:
            raise Problem(410, '配对码已失效，请在网页重新生成。')
        if uid in bindings.values() or row['owner'] in bindings:
            raise Problem(409, '此账号已绑定，无需再次配对。')
        login = self.eligible(uid, row['owner'])
        try:
            with self.db:
                self.db.execute('UPDATE challenges SET digest=NULL,uid=?,login=? WHERE challenge=?',
                                (uid, login, row['challenge']))
        except sqlite3.IntegrityError:
            raise Problem(409, '此 Fastone 账号已有待确认的配对。')
        return dict(ok=True, state='claimed', uid=uid, login=login)

    def handle(self, peer, request):
        fields = {'status': (), 'issue': (), 'confirm': ('challenge',), 'cancel': ('challenge',), 'unbind': ('uid',)}
        if not isinstance(request, dict) or not isinstance(request.get('action'), str):
            raise Problem(400, '配对请求格式无效。')
        action = request['action']
        if action == 'claim':
            if set(request) != {'action', 'code'}:
                raise Problem(400, '配对请求格式无效。')
        else:
            if peer != self.gateway_uid:
                raise Problem(403, '请从工作台管理绑定。')
            if action not in fields or set(request) != {'action', 'owner', 'session'} | set(fields[action]):
                raise Problem(400, '配对请求格式无效。')
            owner, session = request['owner'], request['session']
            if (not isinstance(owner, str) or not 1 <= len(owner) <= 128 or not owner.isprintable()
                    or not isinstance(session, str) or not re.fullmatch('[a-f0-9]{64}', session)):
                raise Problem(400, '登录身份无效。')
            session = digest(session)
        with self.lock:
            bindings = self.bindings()
            with self.db:
                self.db.execute('DELETE FROM challenges WHERE expires<=?', (int(time.time()),))
            if action == 'claim':
                return self.claim(peer, request['code'], bindings)
            current = self.status(owner, session, bindings)
            if action == 'status':
                return current
            if action == 'unbind':
                if type(request['uid']) is not int or bindings.get(owner) != request['uid']:
                    raise Problem(409, '当前绑定已变化，请刷新后核对。')
                # Preserve the history reservation even when this web account disconnects.
                with self.db:
                    self.db.execute('DELETE FROM challenges WHERE owner=?', (owner,))
                del bindings[owner]
                write_bindings(self.config / 'bindings.json', bindings)
                return dict(ok=True, state='unbound')
            if owner in bindings:
                raise Problem(409, '请先解除当前绑定，再绑定其他环境。')
            if action == 'issue':
                code = secrets.token_urlsafe(18)
                challenge = secrets.token_hex(16)
                expires = int(time.time()) + TTL
                with self.db:
                    self.db.execute('DELETE FROM challenges WHERE owner=?', (owner,))
                    self.db.execute('INSERT INTO challenges(owner,session,challenge,digest,expires) VALUES(?,?,?,?,?)',
                                    (owner, session, challenge, digest(code), expires))
                return dict(ok=True, state='waiting', code=code, challenge=challenge, expiresAt=expires)
            if current.get('challenge') is None or request['challenge'] != current['challenge']:
                raise Problem(409, '配对已变化或已过期，请刷新后核对。')
            if action == 'cancel':
                with self.db:
                    self.db.execute('DELETE FROM challenges WHERE challenge=?', (request['challenge'],))
                return dict(ok=True, state='unbound')
            if current['state'] != 'claimed':
                raise Problem(409, '请先在本人的 Fastone 终端完成验证。')
            uid, login = current['uid'], current['login']
        # An unresponsive personal agent must not block other users' pairing requests.
        if not self.verify_agent(uid, login):
            raise Problem(409, '个人执行端尚未就绪，请在 Fastone 终端启动后重试。')
        with self.lock:
            bindings = self.bindings()
            if self.status(owner, session, bindings) != current or uid in bindings.values() or self.eligible(uid, owner) != login:
                raise Problem(409, '配对已变化，请刷新后核对。')
            # Commit the permanent reservation and consume the challenge before publishing the route.
            # A crash between the two commits permits a fresh pairing by the same owner only.
            with self.db:
                self.db.execute('INSERT OR IGNORE INTO history VALUES(?,?,?,0)', (uid, owner, login))
                self.db.execute('DELETE FROM challenges WHERE owner=?', (owner,))
            bindings[owner] = uid
            write_bindings(self.config / 'bindings.json', bindings)
            return dict(ok=True, state='bound', uid=uid, login=login)


def serve_request(conn, peer, service):
    try:
        deadline = time.monotonic() + 3
        data = bytearray()
        while b'\n' not in data and len(data) <= MAX_REQUEST:
            conn.settimeout(max(0, deadline - time.monotonic()))
            part = conn.recv(MAX_REQUEST + 1 - len(data))
            if not part:
                break
            data.extend(part)
        if not data.endswith(b'\n') or len(data) > MAX_REQUEST:
            raise Problem(400, '配对请求格式无效。')
        request = json.loads(data.decode('utf-8'))
        reply = service.handle(peer, request)
    except Problem as error:
        reply = dict(ok=False, status=error.status, message=str(error))
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        reply = dict(ok=False, status=400, message='配对请求格式无效。')
    except (OSError, sqlite3.Error, RuntimeError, ValueError):
        reply = dict(ok=False, status=503, message='配对服务暂不可用。')
    try:
        conn.settimeout(1)
        conn.sendall(json.dumps(reply, ensure_ascii=False).encode('utf-8') + b'\n')
    except OSError:
        pass


def remove_stale(path, uid):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if info.st_uid != uid or not stat.S_ISSOCK(info.st_mode):
        raise RuntimeError('Unsafe pairing socket')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
        probe.settimeout(1)
        error = probe.connect_ex(str(path))
    if error != errno.ECONNREFUSED:
        raise RuntimeError('Pairing endpoint already in use')
    path.unlink()


def serve(listener, service, parent_pid):
    gateway_uid = service.gateway_uid
    workers = threading.BoundedSemaphore(24)
    gateway_workers = threading.BoundedSemaphore(8)
    counts, lock = {}, threading.Condition()

    def worker(conn, uid, pool):
        try:
            with conn:
                serve_request(conn, uid, service)
        finally:
            with lock:
                counts[uid] -= 1
                if not counts[uid]:
                    del counts[uid]
                if not counts:
                    lock.notify_all()
            pool.release()

    listener.listen(64)
    listener.settimeout(0.5)
    while parent_pid is None or os.getppid() == parent_pid:
        try:
            conn, _ = listener.accept()
        except socket.timeout:
            continue
        try:
            uid = peer_uid(conn)
        except OSError:
            conn.close()
            continue
        pool = gateway_workers if uid == gateway_uid else workers
        with lock:
            if counts.get(uid, 0) >= (8 if uid == gateway_uid else 3) or not pool.acquire(False):
                conn.close()
                continue
            counts[uid] = counts.get(uid, 0) + 1
        threading.Thread(target=worker, args=(conn, uid, pool), daemon=True).start()
    # Keep the configuration lock until the old process finishes every accepted mutation.
    with lock:
        lock.wait_for(lambda: not counts)


def main():
    import fcntl
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    parser.add_argument('--socket', default=DEFAULT_SOCKET)
    parser.add_argument('--parent-pid', type=int)
    parser.add_argument('--deny-uid', type=int, action='append', default=[])
    args = parser.parse_args()
    os.umask(0o077)
    uid = os.geteuid()
    if uid == 0 or uid != os.getuid():
        raise SystemExit('Run the pairing service as the unprivileged workbench gateway')
    path, config = Path(args.socket).absolute(), Path(args.config).absolute()
    trusted_directory(config, uid)
    trusted_directory(path.parent, uid)
    if not path.parent.lstat().st_mode & stat.S_IXOTH:
        raise SystemExit('Fastone users require traverse permission on the pairing socket directory')
    if args.parent_pid is not None and os.getppid() != args.parent_pid:
        return
    lockfile = config / 'environment-pair.lock'
    fd = os.open(str(lockfile), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'r+b') as lock:
        file_info(lockfile, uid, private=True)
        deadline = time.monotonic() + 8
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if args.parent_pid is not None and os.getppid() != args.parent_pid:
                    return
                if time.monotonic() >= deadline:
                    raise RuntimeError('Pairing service already active')
                time.sleep(0.1)
        agent_dir = Path(os.environ.get('WORKBENCH_AGENT_DIR', '/tmp'))
        service = Pairings(config, uid, login_uid_min(), lambda u, n: live_agent(agent_dir, u, n, uid), args.deny_uid)
        remove_stale(path, uid)
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
            listener.bind(str(path))
            try:
                os.chmod(str(path), 0o666)
                serve(listener, service, args.parent_pid)
            finally:
                path.unlink()


if __name__ == '__main__':
    main()
