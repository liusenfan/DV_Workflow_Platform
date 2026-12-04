"""Exercise the published Linux user agent without using Slurm or real user state."""
from concurrent.futures import ThreadPoolExecutor
import importlib.machinery
import importlib.util
import os
from pathlib import Path
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch


BASE = Path(__file__).resolve().parents[1]
APP = BASE / 'intranet'
LINUX = sys.platform.startswith('linux')
if LINUX:
    import pwd
    sys.path.insert(0, str(APP))
    import publish_environment_agent as publisher
    from environment_agent_runtime import agent_listener, runtime_directory
    loader = importlib.machinery.SourceFileLoader('fastone_bind_test', str(APP / 'fastone-bind'))
    helper = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(helper)


@unittest.skipUnless(LINUX, 'Fastone requires Linux SO_PEERCRED and flock')
class EnvironmentAgentTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.public = self.root / 'public'
        self.home = self.root / 'home'
        self.home.mkdir()
        self.uid = os.getuid()
        self.account = SimpleNamespace(pw_uid=self.uid, pw_name=pwd.getpwuid(self.uid).pw_name,
                                       pw_dir=str(self.home))
        self.runtime_base = self.root / 'sockets'
        self.runtime_base.mkdir()

    def test_publish_allowlist_atomic_update(self):
        app = self.root / 'app'
        app.mkdir()
        for name in publisher.APP_FILES:
            shutil.copyfile(str(APP / name), str(app / name))
        (app / 'bindings.json').write_text('private deployment metadata')
        old = self.public / publisher.publish(BASE, app, self.public)
        self.assertEqual(set(p.name for p in old.iterdir()),
                         set(publisher.CORE_FILES + publisher.APP_FILES + ('feed.sock','manifest.json')))
        self.assertEqual((self.public / 'fastone-bind').resolve(), old / 'fastone-bind')
        help_text = subprocess.check_output([str(self.public / 'fastone-bind'), '--help'])
        self.assertIn(b'--reconnect', help_text)
        self.assertEqual(os.readlink(str(old / 'feed.sock')), '../feed.sock')
        self.assertEqual(stat.S_IMODE((old / 'fastone-submit').stat().st_mode), 0o755)
        (app / 'agent.py').write_text('# revised')
        new = self.public / publisher.publish(BASE, app, self.public)
        self.assertNotEqual(old, new)
        self.assertEqual((self.public / 'fastone-bind').resolve(), new / 'fastone-bind')
        self.assertNotEqual((new / 'agent.py').read_bytes(), (old / 'agent.py').read_bytes())
        self.assertEqual(publisher.publish(BASE, app, self.public), new.name)

    def test_real_agent_concurrent_start_reconnect_and_stale_restart(self):
        bundle = self.public / publisher.publish(BASE, APP, self.public)
        original = subprocess.Popen
        processes = []
        def record(*args, **kwargs):
            proc = original(*args, **kwargs)
            processes.append(proc)
            return proc
        def cleanup():
            for proc in processes:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=6)
        self.addCleanup(cleanup)
        gateway_uid = self.uid + 1
        def start():
            helper.ensure_agent(bundle, self.account, gateway_uid, self.runtime_base)
        with patch.object(helper.subprocess, 'Popen', side_effect=record):
            with ThreadPoolExecutor(max_workers=5) as pool:
                futures = [pool.submit(start) for i in range(5)]
                for future in futures:
                    future.result(timeout=15)
            self.assertEqual(len(processes), 1)
            self.assertEqual(os.getsid(processes[0].pid), processes[0].pid)
            start()
            self.assertEqual(len(processes), 1)
            cleanup()
            self.assertTrue((self.runtime_base / ('bach-dv-agent-%d' % self.uid) / 'web.sock').exists())
            start()
            self.assertEqual(len(processes), 2)
        self.assertEqual(list(self.home.iterdir()), [])

    def test_unrelated_file_or_listener_is_preserved(self):
        folder = runtime_directory(self.runtime_base, self.uid)
        endpoint = folder / 'web.sock'
        endpoint.write_text('user file')
        with self.assertRaises(ValueError):
            agent_listener(folder)
        self.assertEqual(endpoint.read_text(), 'user file')
        endpoint.unlink()
        with socket.socket(socket.AF_UNIX) as other:
            other.bind(str(endpoint))
            other.listen(2)
            with self.assertRaises(ValueError):
                agent_listener(folder)
            self.assertTrue(endpoint.exists())

    def test_claim_checks_kernel_identity_and_response(self):
        profile = self.account
        path = self.root / 'broker'
        requests = []
        code = 'X' * 24
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(str(path))
            server.listen(1)
            def serve():
                conn, unused = server.accept()
                with conn, conn.makefile('rb') as stream:
                    requests.append(helper.json.loads(stream.readline().decode()))
                    conn.sendall(helper.json.dumps(dict(ok=True, state='claimed', uid=profile.pw_uid,
                                                        login=profile.pw_name)).encode() + b'\n')
            with self.assertRaises(ValueError):
                helper.claim(path, self.uid + 1, code, profile)
            with patch('environment_agent_runtime.peer_uid', return_value=self.uid + 1):
                with self.assertRaises(ValueError):
                    helper.claim(path, self.uid, code, profile)
            conn, unused = server.accept()
            with conn:
                self.assertEqual(conn.recv(32), b'')
            thread = threading.Thread(target=serve, daemon=True)
            thread.start()
            helper.claim(path, self.uid, code, profile)
            thread.join(timeout=3)
        self.assertEqual(requests, [dict(action='claim', code=code)])


if __name__ == '__main__':
    unittest.main()
