import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

BASE=Path(__file__).resolve().parents[1];APP=BASE/'intranet';sys.path[:0]=[str(APP),str(BASE)]
import environment_manager as em
import publish_environment_agent as publisher

class ManagerTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.addCleanup(self.temp.cleanup)
        self.public=self.root/'public';self.home=self.root/'home';self.home.mkdir();self.runtime=self.root/'runtime';self.runtime.mkdir()
        self.app=self.root/'app';self.app.mkdir()
        for name in publisher.APP_FILES:shutil.copy2(APP/name,self.app/name)
        self.uid=os.getuid();self.folder=em.runtime_directory(self.runtime,self.uid)
        self.env=patch.dict(os.environ,HOME=str(self.home),WORKBENCH_AGENT_DIR=str(self.runtime));self.env.start();self.addCleanup(self.env.stop)
    def release(self):return publisher.publish(BASE,self.app,self.public)
    def test_upgrade_rollback_integrity_and_owner_permissions(self):
        first=self.release();manager=em.Manager(self.public,self.uid,self.folder,first)
        self.addCleanup(lambda:em.stop_agent(self.folder,manager.child))
        unrelated=subprocess.Popen(['sleep','120']);self.addCleanup(lambda:(unrelated.terminate(),unrelated.wait()))
        with self.assertRaises(PermissionError):manager.request(dict(action='status',uid=self.uid),self.uid+1)
        with self.assertRaises(PermissionError):manager.request(dict(action='update',uid=self.uid+1),self.uid)
        self.assertEqual(manager.status()['current'],first)
        with (self.app/'agent.py').open('a') as stream:stream.write('\n# isolated revision 2\n')
        second=self.release();old_pid=manager.child.pid
        with self.assertRaises(ValueError):manager.request(dict(action='update',uid=self.uid,target=first),self.uid)
        manager.request(dict(action='update',uid=self.uid,target=second),self.uid)
        manager.request(dict(action='update',uid=self.uid,target=second),self.uid)
        for _ in range(200):
            if not manager.busy:break
            time.sleep(.1)
        self.assertFalse(manager.busy);self.assertEqual(manager.status()['current'],second)
        self.assertNotEqual(manager.child.pid,old_pid);self.assertIsNone(unrelated.poll())
        self.assertEqual(em.agent_call(self.folder)['release'],second)
        self.assertEqual(em.agent_call(self.folder,'POST','/api/environment-drain',{'drain':True})['active'],0)
        em.agent_call(self.folder,'POST','/api/environment-drain',{'drain':False})
        (self.app/'agent.py').write_text("raise RuntimeError('isolated startup failure')\n")
        third=self.release();manager.request(dict(action='update',uid=self.uid,target=third),self.uid)
        for _ in range(200):
            if not manager.busy:break
            time.sleep(.1)
        self.assertEqual(manager.status()['status'],'rolled_back');self.assertEqual(manager.status()['current'],second)
        self.assertIsNone(unrelated.poll())
        (self.public/third/'agent.py').write_text('# tampered')
        with self.assertRaises(ValueError):em.checked_release(self.public,self.uid)
        self.assertTrue((self.public/first/'agent.py').exists(),'old releases retained')
    def test_waits_for_submissions_before_stopping(self):
        first=self.release();manager=em.Manager(self.public,self.uid,self.folder,first)
        self.addCleanup(lambda:em.stop_agent(self.folder,manager.child));pid=manager.child.pid
        real=em.agent_call;calls=[]
        def held(folder,method='GET',path='/api/environment-health',payload=None):
            if path.endswith('drain') and payload.get('drain'):
                calls.append(pid)
                if len(calls)<3:return dict(active=1)
            return real(folder,method,path,payload)
        with patch.object(em,'agent_call',side_effect=held):
            manager.request(dict(action='restart',uid=self.uid),self.uid)
            time.sleep(.4);self.assertEqual(manager.child.pid,pid);self.assertIsNone(manager.child.poll())
            for _ in range(200):
                if not manager.busy:break
                time.sleep(.1)
        self.assertEqual(manager.status()['status'],'ready');self.assertGreaterEqual(len(calls),3)
    def test_daemon_survives_caller_and_recovers_agent(self):
        import pwd
        release=self.release();profile=SimpleNamespace(pw_uid=self.uid,pw_name=pwd.getpwuid(self.uid).pw_name,pw_dir=str(self.home))
        data=em.ensure_manager(self.public/release,profile,self.uid,self.runtime)
        with em.connect_owned(self.folder/'manager.sock',self.uid) as sock:
            pid=struct.unpack('iII',sock.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[0]
        def cleanup():
            os.kill(pid,signal.SIGTERM)
            for _ in range(120):
                if not Path('/proc',str(pid)).exists():return
                time.sleep(.1)
        self.addCleanup(cleanup)
        self.assertEqual(data['current'],release)
        with em.connect_owned(self.folder/'web.sock',self.uid) as sock:
            child=struct.unpack('iII',sock.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[0]
        os.kill(child,signal.SIGTERM)
        for _ in range(120):
            time.sleep(.1)
            try:
                if em.manager_call(self.folder,dict(action='status',uid=self.uid))['online']:break
            except (OSError,ValueError):pass
        self.assertTrue(em.manager_call(self.folder,dict(action='status',uid=self.uid))['online'])

if __name__=='__main__':unittest.main()
