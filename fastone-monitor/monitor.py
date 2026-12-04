#!/usr/bin/env python3
import concurrent.futures
from collections import deque
from functools import lru_cache
import fcntl
import json
import os
import pwd
import re
import secrets
import socket
import socketserver
import stat
import struct
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path


PERIOD = 10
LOCAL = socket.gethostname().split('.')[0]
RUNTIME = Path('/tmp/fastone-monitor-{}'.format(os.getuid()))
SOCKET = RUNTIME / 'http.sock'
PAGE = Path(__file__).with_name('index.html').read_bytes()
snapshot = b'{"nodes":[],"status":"starting","time":null}'
overview = snapshot
known_nodes = {}
previous_cpu = {}
previous_processes = {}
previous_scan = None
clock_ticks = os.sysconf('SC_CLK_TCK')
user_names = {}
OWNER = pwd.getpwuid(os.getuid()).pw_name
JOB_ID = re.compile(r'[1-9][0-9]{0,9}(?:_[0-9]{1,10})?')
ACTIVE = ('RUNNING', 'CONFIGURING', 'SUSPENDED')
control_key = ''
trends = {}
trend_saved = 0
history_snapshot = b'{}'
user_history = {}
PUBLIC = Path('/var/tmp/fastone-monitor-{}'.format(os.getuid()))


def command(args, timeout):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL,
                                   timeout=timeout, universal_newlines=True)


def discover():
    output = command(['sinfo', '-N', '-h', '-o', '%N|%P|%T|%C'], 4)
    result = {}
    for line in output.splitlines():
        name, partition, state, counts = line.split('|')
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', name):
            raise ValueError('unexpected Slurm node name')
        alloc, idle, other, total = map(int, counts.split('/'))
        node = result.setdefault(name, dict(role='compute', partitions=[], state=state,
                                           alloc=alloc, idle=idle, other=other, total=total))
        node['partitions'].append(partition.rstrip('*'))
    return result


def machine_sample(name):
    if name == LOCAL:
        with open('/proc/stat') as f:
            cpu = f.readline()
        load = Path('/proc/loadavg').read_text()
        boot = Path('/proc/sys/kernel/random/boot_id').read_text()
        memory = Path('/proc/meminfo').read_text()
    else:
        sample = command(['ssh', '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes',
                          '-oConnectTimeout=3', '-oControlMaster=auto', '-oControlPersist=45',
                          '-oControlPath=' + str(RUNTIME / 'ssh-%C'), name,
                          'head -1 /proc/stat && cat /proc/loadavg /proc/sys/kernel/random/boot_id /proc/meminfo'], 5)
        cpu, load, boot, memory = sample.split('\n', 3)
    counters = list(map(int, cpu.split()[1:9]))
    mem = {k: int(v) for k, v in re.findall(r'^(MemAvailable|MemTotal):\s+(\d+) kB', memory, re.M)}
    return ((boot.strip(), sum(counters), counters[3] + counters[4]),
            dict(load=list(map(float, load.split()[:3])), available=mem['MemAvailable'],
                 memory=mem['MemTotal']))


def login_activity():
    global previous_processes, previous_scan
    now = time.monotonic()
    current, processes = {}, []
    with os.scandir('/proc') as entries:
        for entry in entries:
            if not entry.name.isdigit():
                continue
            try:
                with open(entry.path + '/stat', 'rb') as f:
                    data = f.read()
                end = data.rindex(b')')
                fields = data[end + 2:].split()
                key = (int(entry.name), int(fields[19]))  # PID and start time
                ticks = int(fields[11]) + int(fields[12])  # utime + stime
                current[key] = ticks
                delta = ticks - previous_processes.get(key, ticks)
                if not delta or previous_scan is None:
                    continue
                with open(entry.path + '/status', 'rb') as f:
                    uid = int(next(line for line in f if line.startswith(b'Uid:')).split()[2])
                if uid not in user_names:
                    try:
                        user_names[uid] = pwd.getpwuid(uid).pw_name
                    except KeyError:
                        user_names[uid] = str(uid)
                name = data[data.index(b'(') + 1:end].decode('utf-8', 'replace')
                processes.append(dict(user=user_names[uid], pid=key[0], name=name,
                                      cores=delta / (clock_ticks * (now - previous_scan))))
            except (OSError, ValueError, IndexError, StopIteration):
                continue  # A process can exit during the snapshot.
    warming = previous_scan is None
    previous_scan, previous_processes = now, current
    return dict(kind='usage', status='warming' if warming else 'ok', rows=processes)


@lru_cache(maxsize=128)
def assigned_nodes(expression):
    if '[' not in expression:
        return expression.split(',')
    return command(['scontrol', 'show', 'hostnames', expression], 3).splitlines()


def cluster_jobs(nodes):
    # Keep pending arrays grouped. One scheduler request serves all browsers and nodes.
    output = command(['squeue', '--noheader', '--states=PENDING,RUNNING,COMPLETING,CONFIGURING,SUSPENDED',
                      '--format=%i|%u|%T|%C|%D|%V|%P|%N|%r|%E|%j'], 4)
    result = {n: dict(kind='allocation', status='ok', rows=[], queue=[]) for n in nodes}
    for line in output.splitlines():
        job, user, state, cpus, count, submitted, partition, hosts, reason, dependency, title = line.split('|',10)
        row = dict(id=job, user=user, state=state, name=title, submitted=submitted,
                   cancellable=bool(user == OWNER and state in ACTIVE + ('PENDING',) and JOB_ID.fullmatch(job)))
        if state == 'PENDING':
            try:
                age = max(0, int(time.time()-time.mktime(time.strptime(submitted, '%Y-%m-%dT%H:%M:%S'))))
            except ValueError:
                age = None
            row.update(requested=int(cpus), partition=partition, reason=reason, dependency=dependency, age=age)
            for n, info in nodes.items():
                if set(info['partitions']).intersection(partition.split(',')):
                    result[n]['queue'].append(row)
        else:
            row['cores'] = int(cpus) if int(count) == 1 and state != 'SUSPENDED' else None
            for n in assigned_nodes(hosts):
                if n in result:
                    result[n]['rows'].append(row)
    return result


def cpu_seconds(value):
    # Slurm emits MM:SS.mmm, HH:MM:SS or D-HH:MM:SS.
    if not re.fullmatch(r'(?:\d+-)?\d+(?::\d+){1,2}(?:\.\d+)?', value):
        return None
    days, _, clock = value.rpartition('-')
    seconds = 0
    for part in clock.split(':'):
        seconds = seconds * 60 + float(part)
    return int(days or 0)*86400 + seconds


def read_finished(node, since, now):
    start = time.strftime('%Y-%m-%dT%H:%M:%S', time.localtime(since))
    args = ['sacct','-a','-N',node,'-S',start,'-E','now','-n','-P','--units=K',
            '-o','JobID,User,End,ElapsedRaw,AllocCPUS,TotalCPU,MaxRSS,State,ExitCode,JobName']
    output = subprocess.check_output(args, timeout=15, stderr=subprocess.DEVNULL,
                                     env=dict(os.environ, SLURM_TIME_FORMAT='%s')).decode('utf-8','replace')
    rows, rss = {}, {}
    for line in output.splitlines():
        fields = line.split('|',9)
        if len(fields) != 10:
            continue
        jid, user, end, elapsed, alloc, cpu, peak, state, code, name = fields
        parent, step, _ = jid.partition('.')
        if re.fullmatch(r'\d+(?:\.\d+)?K?', peak):
            rss[parent] = max(rss.get(parent,0), float(peak.rstrip('K')))
        if step or not end.isdigit() or not now-86400 <= int(end) <= now or not elapsed.isdigit():
            continue
        seconds = cpu_seconds(cpu)
        length = int(elapsed)
        rows[jid] = dict(id=jid,user=user,name=name,end=int(end),elapsed=length,alloc=int(alloc or 0),
                         avg=seconds/length if length and seconds is not None else None,state=state,exit=code)
    for jid, row in rows.items():
        row['rss'] = rss.get(jid) or None
    return rows


def history_loop():
    global history_snapshot
    cache = {}
    while not known_nodes:
        time.sleep(1)
    while True:
        start = time.monotonic()
        for node in list(known_nodes):
            now = int(time.time())
            old = cache.get(node, {})
            try:
                rows = {r['id']:r for group in user_history.get(node,{}).values()
                        for r in group if r['end'] >= now-86400}
                since = max(now-86400, old.get('time',0)-300)
                rows.update(read_finished(node, since, now))
                ordered = sorted(rows.values(),key=lambda r:(r['end'],r['id']),reverse=True)
                by_user = {}
                for row in ordered:
                    group = by_user.setdefault(row['user'],[])
                    if len(group)<50:
                        group.append(row)
                user_history[node] = by_user
                cache[node] = dict(status='ok', time=now, all=ordered[:50],
                                   mine=[r for r in ordered if r['user']==OWNER][:50])
            except (OSError, ValueError, subprocess.SubprocessError):
                cache[node] = dict(old,status='unavailable')
        history_snapshot = json.dumps(cache).encode()
        publish_cache('desktop-history',json.dumps([cache,user_history]).encode())
        time.sleep(max(1,60-(time.monotonic()-start)))


def publish_cache(name, data):
    # Only the service account can read the NFS copy. Each node's Unix socket
    # still selects the user's view from the kernel-supplied peer credentials.
    target=Path(__file__).resolve().with_name(name+'.json')
    temp=target.with_suffix('.tmp')
    try:
        temp.write_bytes(data)
        temp.replace(target)
    except OSError:
        pass  # Local monitoring stays available during a shared-storage outage.


def update_trends(rows, now):
    global trend_saved
    for r in rows:
        points = trends.setdefault(r['name'],deque(maxlen=361))
        while points and points[0][0] < now-3600:
            points.popleft()
        busy = r.get('busy')
        points.append([now, r.get('alloc'), round(busy*r['total']/100,2) if busy is not None and r.get('total') else None,
                       r.get('available')])
        r['trend'] = list(points)
    if now-trend_saved >= 60:
        try:
            tmp = RUNTIME / 'trend.tmp'
            tmp.write_text(json.dumps({n:list(p) for n,p in trends.items()}))
            tmp.replace(RUNTIME/'trend.json')
            trend_saved = now
        except OSError:
            pass


def collect(pool):
    global known_nodes, previous_cpu, snapshot, overview
    try:
        known_nodes = discover()
        status = 'ok'
    except (OSError, ValueError, subprocess.SubprocessError):
        status = 'slurm-unavailable'
    nodes = {name: dict(info) for name, info in known_nodes.items()}
    nodes.setdefault(LOCAL, dict(role='login', total=os.cpu_count(), partitions=[]))
    futures = {}
    for name, row in nodes.items():
        row['name'] = name
        if status != 'ok' and row['role'] == 'compute':
            for field in ('alloc', 'idle', 'other', 'total', 'state'):
                row.pop(field, None)
        if re.match(r'down|future|power_down|powered_down', row.get('state', ''), re.I):
            row['sample'] = 'offline'
        else:
            futures[name] = pool.submit(machine_sample, name)
    current = {}
    login = pool.submit(login_activity)
    jobs = pool.submit(cluster_jobs, known_nodes)
    for name, future in futures.items():
        row = nodes[name]
        try:
            counters, metrics = future.result()
            current[name] = counters
            boot, total, idle = counters
            old = previous_cpu.get(name)
            row.update(metrics, sample='ok')
            if old and old[0] == boot and total > old[1] and idle >= old[2]:
                row['busy'] = round(max(0, 100 * (1 - (idle - old[2]) / (total - old[1]))), 1)
        except (OSError, ValueError, KeyError, IndexError, subprocess.SubprocessError):
            row['sample'] = 'unavailable'
    previous_cpu = current
    for name, row in nodes.items():
        try:
            row['activity'] = login.result() if row['role']=='login' else jobs.result()[name]
        except (OSError, ValueError, subprocess.SubprocessError):
            nodes[name]['activity'] = dict(status='unavailable', rows=[])
    rows = sorted(nodes.values(), key=lambda row: (row['role'] != 'login', row['name']))
    now = int(time.time())
    update_trends(rows, now)
    sample = dict(nodes=rows, status=status, time=now, owner=OWNER)
    snapshot = json.dumps(sample).encode()
    publish_cache('desktop-status',snapshot)
    summary = [{k: v for k, v in row.items() if k != 'activity'} for row in rows]
    overview = json.dumps(dict(sample, nodes=summary)).encode()


def sampling_loop():
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        while True:
            start = time.monotonic()
            collect(pool)
            time.sleep(max(0.2, PERIOD - (time.monotonic() - start)))


def cancel_job(request):
    node, job, submitted = (request.get(k) for k in ('node', 'job', 'submitted'))
    if not isinstance(job, str) or not JOB_ID.fullmatch(job):
        return 400, '无效作业 ID'
    sample = json.loads(snapshot.decode())
    if not sample.get('time') or time.time() - sample['time'] > 25:
        return 409, '采样已过期，请刷新后重试'
    activity = next((n.get('activity', {}) for n in sample['nodes']
                     if n['role'] == 'compute' and n['name'] == node), {})
    row = next((r for r in activity.get('rows', []) + activity.get('queue', []) if r['id']==job), None)
    if not row or not row['cancellable'] or row['submitted'] != submitted:
        return 403, '仅可取消列表中自己当前的作业'
    # Recheck the scheduler at click time, including array element and submission time.
    try:
        pending = row.get('state') == 'PENDING'
        location = ['--partition',row['partition']] if pending else ['--nodelist',node]
        live = command(['squeue','-h','--array','--jobs',job,'--user',OWNER] + location +
                       ['--format=%i|%u|%V|%T'], 4).splitlines()
        if not any(line == '|'.join([job, OWNER, submitted, state])
                   for state in (('PENDING',) if pending else ACTIVE) for line in live):
            return 409, '作业已结束或状态发生变化，请刷新'
    except (OSError, subprocess.SubprocessError):
        return 409, '无法确认当前作业，请刷新后重试'
    try:
        command(['scancel', '--user', OWNER, job], 5)
    except (OSError, subprocess.SubprocessError):
        return 503, '未取得 Slurm 确认，请检查最新作业状态'
    return 200, 'Slurm 已受理取消请求'


class Handler(BaseHTTPRequestHandler):
    frame_options = 'DENY'

    def end_headers(self):
        self.send_header('X-Frame-Options', self.frame_options)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        super().end_headers()

    def do_POST(self):
        if self.path != '/api/cancel':
            self.send_error(404)
            return
        host = self.headers.get('Host', '')
        token = self.headers.get('Authorization', '')
        if (not re.fullmatch(r'(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?', host)
                or self.headers.get('Origin') != 'http://' + host
                or not control_key or not secrets.compare_digest(token.encode(), ('Bearer ' + control_key).encode())):
            self.send_error(403)
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if self.headers.get_content_type() != 'application/json' or not 0 < length <= 1024:
                raise ValueError()
            request = json.loads(self.rfile.read(length).decode())
            if not isinstance(request, dict):
                raise ValueError()
        except (ValueError, UnicodeError):
            self.send_error(400)
            return
        status, message = cancel_job(request)
        body = json.dumps(dict(message=message)).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == '/':
            data, mime = PAGE, 'text/html; charset=utf-8'
        elif self.path == '/api/status':
            data, mime = snapshot, 'application/json'
        elif self.path == '/api/overview':
            data, mime = overview, 'application/json'
        elif self.path == '/api/history':
            data, mime = history_snapshot, 'application/json'
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(5)
        return connection, address


class Feed(socketserver.StreamRequestHandler):
    shared_files=False

    def handle(self):
        _, uid, _ = struct.unpack('3i', self.request.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        user = pwd.getpwuid(uid).pw_name
        route = self.rfile.readline(64).strip()
        if route == b'history':
            if self.shared_files:
                data, per_user=json.loads(Path(__file__).resolve().with_name('desktop-history.json').read_text())
            else:
                data, per_user=json.loads(history_snapshot.decode()), user_history
            for node, h in data.items():
                h['mine'] = per_user.get(node,{}).get(user,[])
        elif route in (b'status',b'overview'):
            if self.shared_files:
                data=json.loads(Path(__file__).resolve().with_name('desktop-status.json').read_text())
                if route==b'overview':
                    for node in data['nodes']:
                        node.pop('activity',None)
            else:
                data = json.loads((snapshot if route==b'status' else overview).decode())
            data.update(owner=user, personal=True)
            for node in data['nodes']:
                activity = node.get('activity',{})
                if node['role']=='login' and 'rows' in activity:
                    activity['rows'] = [{k:r[k] for k in ('user','pid','name','cores')}
                                        for r in activity['rows']]
                for row in activity.get('rows',[]) + activity.get('queue',[]):
                    if 'id' in row:
                        row['cancellable'] = bool(row['user']==user and row['state'] in ACTIVE+('PENDING',)
                                                  and JOB_ID.fullmatch(row['id']))
        else:
            return
        self.wfile.write(json.dumps(data).encode())


def start_feed(serve=False):
    PUBLIC.mkdir(mode=0o755,exist_ok=True)
    info = PUBLIC.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise RuntimeError('unsafe shared program directory')
    PUBLIC.chmod(0o755)
    files = ['monitor.py','w3_reports.py','failure_analysis.py','run_diagnosis.py','case_history.py','project_bugs.py','case_sources.py','regression_options.py','session.py','case_progress.py','cgen_parallel.py','index.html','fastone-submit','Fastone-Monitor.desktop']
    workbench = ['workbench.js','workbench.css','workbench.html']
    if all(Path(__file__).with_name(name).is_file() for name in workbench):
        files.extend(workbench)
    for name in files:
        temp = PUBLIC / (name+'.new')
        source = Path(__file__).with_name(name)
        if name=='case_sources.py' and not source.is_file():
            source=source.parent/'intranet'/name
        temp.write_bytes(source.read_bytes())
        temp.chmod(0o755 if name in ('fastone-submit','Fastone-Monitor.desktop') else 0o644)
        temp.replace(PUBLIC/name)
    path = PUBLIC/'feed.sock'
    if path.exists():
        path.unlink()
    server = Server(str(path),Feed)
    path.chmod(0o666)
    if serve:
        with server:
            server.serve_forever()
        return
    threading.Thread(target=server.serve_forever,daemon=True).start()


def main():
    global control_key
    os.umask(0o077)
    RUNTIME.mkdir(mode=0o700, exist_ok=True)
    info = RUNTIME.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError('unsafe runtime directory')
    with (RUNTIME / 'service.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        if LOCAL=='compute-1':
            Feed.shared_files=True
            (RUNTIME/'pid').write_text(str(os.getpid()))
            start_feed(serve=True)
            return
        keyfile = RUNTIME / 'control.key'
        if not keyfile.exists():
            keyfile.write_text(secrets.token_hex(32) + '\n')
        control_key = keyfile.read_text().strip()
        if not re.fullmatch(r'[0-9a-f]{64}', control_key):
            raise RuntimeError('invalid control key')
        if SOCKET.exists():
            SOCKET.unlink()
        try:
            saved = json.loads((RUNTIME/'trend.json').read_text())
            for name, points in saved.items():
                trends[name] = deque((p for p in points if len(p)==4 and time.time()-3600 <= p[0] <= time.time()), maxlen=361)
        except (OSError,TypeError,ValueError,AttributeError):
            pass
        with Server(str(SOCKET), Handler) as server:
            start_feed()
            (RUNTIME / 'pid').write_text(str(os.getpid()))
            threading.Thread(target=sampling_loop, daemon=True).start()
            threading.Thread(target=history_loop, daemon=True).start()
            server.serve_forever()


if __name__ == '__main__':
    main()
