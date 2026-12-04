import os,sys,subprocess,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
BASE=Path(__file__).resolve().parents[1];sys.path[:0]=[str(BASE/'intranet'),str(BASE)]
import environment_check as check

class CheckTests(unittest.TestCase):
    def test_git_credentials_redacted_and_unreachable_not_faked_current(self):
        def command(args,*a,**kw):
            if args[1:]==['rev-parse','HEAD']:return 'a'*40
            if args[1:]==['rev-parse','--abbrev-ref','HEAD']:return 'main'
            if args[1]=='status':return ''
            if args[1]=='config':return 'https://SECRET_USER:SECRET_TOKEN@github.com/org/repo.git'
            if '@{upstream}' in args:return 'refs/remotes/origin/main'
            if args[1]=='ls-remote':raise subprocess.TimeoutExpired(args,15)
            raise AssertionError(args)
        with patch.object(check,'command',side_effect=command):data=check.git_info(Path('/unused'),True)
        self.assertEqual(data['status'],'ok');self.assertEqual(data['remoteStatus'],'unavailable')
        self.assertEqual(data['host'],'github.com');self.assertNotIn('SECRET',str(data));self.assertNotIn('latest',data)
    def test_local_cases_do_not_require_git_remote(self):
        with tempfile.TemporaryDirectory() as root:
            repo=Path(root)/'dv_bachcore';repo.mkdir();(repo.parent/'ai_core_50p_temp').mkdir()
            with patch.object(check.options,'workspace',return_value=repo),patch.object(check.options,'partitions',return_value=[{'name':'compute'}]),patch.object(check,'command',return_value=''),patch.object(check,'git_info',return_value={'status':'ok','remoteStatus':'unavailable'}):
                data=check.inspect_environment('~/dv_bachcore',True)
            self.assertTrue(data['capabilities']['cases']);self.assertTrue(data['capabilities']['submit']);self.assertFalse(data['capabilities']['git'])
            self.assertTrue(any(x['key']=='license' and x['status']=='warning' for x in data['checks']))
    def test_invalid_workspace_stops_before_scheduler(self):
        with patch.object(check.options,'workspace',side_effect=ValueError('not found')),patch.object(check,'command') as command:
            data=check.inspect_environment('~/missing/dv_bachcore',True)
        self.assertFalse(data['capabilities']['submit']);command.assert_not_called()

if __name__=='__main__':unittest.main()
