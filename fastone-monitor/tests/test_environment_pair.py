"""Exercise Fastone pairing in private fixtures. No accounts or jobs are created."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

INTRANET = Path(__file__).resolve().parents[1] / 'intranet'
sys.path.insert(0, str(INTRANET))
import environment_pair as pair


@unittest.skipUnless(sys.platform.startswith('linux'), 'Linux Unix socket credentials and ownership')
class PairingTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir='/tmp')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.gateway = os.getuid()
        self.a, self.b = sorted({50101, 50102, 50103} - {self.gateway})[:2]
        self.names = {self.a: 'fastone_a', self.b: 'fastone_b', self.gateway: 'gateway'}
        self.mapfile = self.root / 'bindings.json'
        self.mapfile.write_text(json.dumps({'existing': self.gateway} if self.gateway else {}))
        self.mapfile.chmod(0o600)
        self.online = True
        def account(uid):
            if uid in self.names:
                return SimpleNamespace(pw_name=self.names[uid], pw_shell='/bin/tcsh')
            if uid in (0, 500, 65534):
                return SimpleNamespace(pw_name='system', pw_shell='/bin/sh')
            if uid == 3000:
                return SimpleNamespace(pw_name='daemon', pw_shell='/sbin/nologin')
        p = patch.object(pair, 'account', account)
        p.start()
        self.addCleanup(p.stop)
        self.restart()

    def restart(self):
        if hasattr(self, 'service'):
            self.service.db.close()
        self.service = pair.Pairings(self.root, self.gateway, 1000, lambda uid, login: self.online)
        self.addCleanup(self.service.db.close)

    def web(self, action, owner='alice', session='a' * 64, **params):
        request = dict(action=action, owner=owner, session=session, **params)
        return self.service.handle(self.gateway, request)

    def claim(self, uid, issued):
        return self.service.handle(uid, dict(action='claim', code=issued['code']))

    def error(self, status, function, *args, **kwargs):
        with self.assertRaises(pair.Problem) as err:
            function(*args, **kwargs)
        self.assertEqual(err.exception.status, status)

    def finish(self, uid, owner='alice'):
        issued = self.web('issue', owner)
        self.claim(uid, issued)
        return self.web('confirm', owner, challenge=issued['challenge'])

    def test_session_proof_and_legacy_map(self):
        issued = self.web('issue')
        for path in self.root.iterdir():
            if path.is_file():
                self.assertFalse(issued['code'].encode() in path.read_bytes())
                self.assertFalse(('a' * 64).encode() in path.read_bytes())
        self.assertNotIn('code', self.web('status'))
        self.error(403, self.service.handle, self.a, dict(action='issue', owner='alice', session='a' * 64))
        self.error(400, self.service.handle, self.a, dict(action='claim', code=issued['code'], uid=self.b))
        self.error(409, self.web, 'confirm', challenge=issued['challenge'])
        claimed = self.claim(self.a, issued)
        self.assertEqual((claimed['uid'], claimed['login']), (self.a, 'fastone_a'))
        self.error(410, self.claim, self.b, issued)
        self.assertEqual(self.web('status', session='b' * 64)['state'], 'unbound')
        self.assertEqual(self.web('status', 'bob')['state'], 'unbound')
        self.error(409, self.web, 'confirm', session='b' * 64, challenge=issued['challenge'])
        self.error(409, self.web, 'cancel', 'bob', challenge=issued['challenge'])
        self.online = False
        self.error(409, self.web, 'confirm', challenge=issued['challenge'])
        self.assertNotIn('alice', json.loads(self.mapfile.read_text()))
        self.online = True
        self.restart()
        current = self.web('status')
        self.assertEqual(current['state'], 'claimed')
        self.assertEqual(self.web('confirm', challenge=current['challenge'])['state'], 'bound')
        self.error(409, self.web, 'confirm', challenge=current['challenge'])
        self.error(409, self.web, 'issue')
        self.error(409, self.web, 'unbind', 'bob', uid=self.a)
        self.error(409, self.web, 'unbind', uid=self.b)
        self.assertEqual(json.loads(self.mapfile.read_text())['alice'], self.a)
        self.assertEqual(self.mapfile.stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.root / 'environment-pair.sqlite3').stat().st_mode & 0o777, 0o600)

    def test_history_reserved_after_unbind_and_rename(self):
        self.finish(self.a)
        issued = self.web('issue', 'bob')
        self.error(409, self.claim, self.a, issued)
        self.web('unbind', uid=self.a)
        self.restart()
        self.error(409, self.claim, self.a, issued)
        self.finish(self.a)
        self.web('unbind', uid=self.a)
        self.names[self.a] = 'replacement'
        self.error(409, self.claim, self.a, self.web('issue'))
        self.finish(self.b)

    def test_expiry_cancel_and_replacement(self):
        first = self.web('issue')
        second = self.web('issue', session='b' * 64)
        self.error(410, self.claim, self.a, first)
        self.error(409, self.web, 'cancel', challenge=second['challenge'])
        with patch.object(pair.time, 'time', return_value=second['expiresAt']):
            self.error(410, self.claim, self.a, second)
            self.assertEqual(self.web('status', session='b' * 64)['state'], 'unbound')
        third = self.web('issue')
        self.claim(self.a, third)
        with patch.object(pair.time, 'time', return_value=third['expiresAt']):
            self.error(409, self.web, 'confirm', challenge=third['challenge'])
        fourth = self.web('issue')
        self.web('cancel', challenge=fourth['challenge'])
        self.error(410, self.claim, self.a, fourth)

    def test_restricted_and_service_identity(self):
        issued = self.web('issue')
        for uid in (0, 500, 3000, 65534, 99999):
            self.error(403, self.claim, uid, issued)
        if self.gateway >= 1000 and self.gateway != 65534:
            self.web('unbind', 'existing', uid=self.gateway)
            self.error(403, self.claim, self.gateway, issued)
            self.finish(self.gateway, 'existing')
            # Even an eligible login cannot create a previously unreserved gateway binding.
            self.web('unbind', 'existing', uid=self.gateway)
            with self.service.db:
                self.service.db.execute('DELETE FROM history WHERE uid=?', (self.gateway,))
            self.error(403, self.claim, self.gateway, issued)

    def test_concurrent_claims_and_confirms(self):
        issued = self.web('issue')
        def race(fn, args):
            def attempt(arg):
                try:
                    return fn(arg)
                except pair.Problem as exc:
                    return exc.status
            with ThreadPoolExecutor(2) as pool:
                return list(pool.map(attempt, args))
        claims = race(lambda uid: self.claim(uid, issued), [self.a, self.b])
        winner = next(result['uid'] for result in claims if isinstance(result, dict))
        self.assertIn(410, claims)
        second = self.web('issue', 'bob')
        self.error(409, self.claim, winner, second)
        confirms = race(lambda _: self.web('confirm', challenge=issued['challenge']), [0, 1])
        self.assertIn(409, confirms)
        self.assertEqual(json.loads(self.mapfile.read_text())['alice'], winner)

    def test_racing_cancellation_wins_during_agent_probe(self):
        issued = self.web('issue')
        self.claim(self.a, issued)
        started, released = threading.Event(), threading.Event()
        def probe(uid, login):
            started.set()
            return released.wait(5)
        self.service.verify_agent = probe
        with ThreadPoolExecutor(1) as pool:
            future = pool.submit(self.web, 'confirm', challenge=issued['challenge'])
            try:
                self.assertTrue(started.wait(5))
                self.web('cancel', challenge=issued['challenge'])
            finally:
                released.set()
            self.error(409, future.result)
        self.assertNotIn('alice', json.loads(self.mapfile.read_text()))

    def test_publish_failure_can_only_recover_by_same_web_owner(self):
        issued = self.web('issue')
        self.claim(self.a, issued)
        with patch.object(pair, 'write_bindings', side_effect=OSError('fixture')):
            with self.assertRaises(OSError):
                self.web('confirm', challenge=issued['challenge'])
        self.restart()
        self.assertNotIn('alice', json.loads(self.mapfile.read_text()))
        self.error(409, self.claim, self.a, self.web('issue', 'bob'))
        self.finish(self.a)


@unittest.skipUnless(sys.platform.startswith('linux'), 'Linux Unix socket credentials and ownership')
class LocalSocketTest(unittest.TestCase):
    def test_watchdog_keeps_single_writer_until_request_finishes(self):
        parent_gone, observed, started, finish = (threading.Event() for _ in range(4))
        def parent():
            if parent_gone.is_set():
                observed.set()
                return 1
            return 4321
        def handle(peer, request):
            started.set()
            finish.wait(4)
            return {'ok': True}
        service = SimpleNamespace(gateway_uid=os.getuid(), handle=handle)
        with tempfile.TemporaryDirectory(dir='/tmp') as tmp, patch.object(pair.os, 'getppid', parent):
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
                endpoint = str(Path(tmp) / 'broker.sock')
                listener.bind(endpoint)
                listener.listen(1)
                with ThreadPoolExecutor(1) as pool, socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                    server = pool.submit(pair.serve, listener, service, 4321)
                    try:
                        client.connect(endpoint)
                        client.sendall(b'{}\n')
                        self.assertTrue(started.wait(3))
                        parent_gone.set()
                        self.assertTrue(observed.wait(3))
                        with self.assertRaises(TimeoutError):
                            server.result(timeout=0.1)
                    finally:
                        parent_gone.set()
                        finish.set()
                    server.result(timeout=3)

    def test_agent_liveness_uses_peer_uid_and_health(self):
        uid = os.getuid()
        with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
            folder = Path(tmp) / ('bach-dv-agent-' + str(uid))
            folder.mkdir(mode=0o711)
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
                listener.bind(str(folder / 'web.sock'))
                listener.listen(2)
                listener.settimeout(4)
                def answer(login):
                    conn, _ = listener.accept()
                    with conn:
                        self.assertEqual(pair.peer_uid(conn), uid)
                        self.assertIn(b'/api/environment-health', conn.recv(1024))
                        body = json.dumps(dict(protocol=1, uid=uid, login=login, gatewayUid=uid)).encode()
                        conn.sendall(b'HTTP/1.0 200 OK\r\n\r\n' + body)
                for login in ('other', 'mine'):
                    with ThreadPoolExecutor(1) as pool:
                        future = pool.submit(answer, login)
                        self.assertEqual(pair.live_agent(Path(tmp), uid, 'mine', uid), login == 'mine')
                        future.result()
                folder.chmod(0o777)
                self.assertFalse(pair.live_agent(Path(tmp), uid, 'mine', uid))

    def test_real_broker_socket_and_restartable_challenge(self):
        if not os.getuid():
            self.skipTest('the broker requires an unprivileged gateway')
        with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
            root = Path(tmp)
            config, public = root / 'private', root / 'public'
            config.mkdir(mode=0o700)
            public.mkdir(mode=0o711)
            (config / 'bindings.json').write_text('{}')
            (config / 'bindings.json').chmod(0o600)
            endpoint = public / 'environment.sock'
            args = [sys.executable, '-B', str(INTRANET / 'environment_pair.py'), '--config', str(config),
                    '--socket', str(endpoint), '--parent-pid', str(os.getpid())]
            def call(data):
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
                    conn.settimeout(4)
                    conn.connect(str(endpoint))
                    self.assertEqual(pair.peer_uid(conn), os.getuid())
                    conn.sendall(json.dumps(data).encode() + b'\n')
                    with conn.makefile('rb') as stream:
                        return json.loads(stream.readline())
            base = dict(owner='alice', session='f' * 64)
            for action in ('issue', 'status'):
                child = subprocess.Popen(args, stdout=subprocess.DEVNULL)
                try:
                    deadline = time.monotonic() + 5
                    while time.monotonic() < deadline:
                        self.assertIsNone(child.poll())
                        try:
                            reply = call(dict(base, action=action))
                            break
                        except (FileNotFoundError, ConnectionRefusedError):
                            time.sleep(0.025)
                    else:
                        self.fail('Temporary broker did not start')
                    self.assertEqual(reply['state'], 'waiting')
                    self.assertEqual(endpoint.stat().st_mode & 0o777, 0o666)
                    if action == 'issue':
                        challenge = reply['challenge']
                        denied = call(dict(action='claim', code=reply['code']))
                        self.assertFalse(denied['ok'])
                        self.assertEqual(denied['status'], 403)
                    else:
                        self.assertEqual(reply['challenge'], challenge)
                        self.assertNotIn('code', reply)
                finally:
                    child.terminate()
                    child.wait(timeout=5)


if __name__ == '__main__':
    unittest.main()
