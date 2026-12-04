import json,os,sys,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'intranet'))
from history_evidence import retain

class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name);self.rid='a'*32;self.job=self.root/self.rid;self.job.mkdir()
        (self.job/'receipt.json').write_text(json.dumps(dict(request=self.rid,user='alice')))
        (self.job/'slurm-final.json').write_text('{"state":"COMPLETED"}')
        (self.job/'report.html').write_text('<h1>PASS</h1>')
        (self.job/'run.log').write_bytes(b'a'*300000)
        (self.job/'trace.fsdb').write_bytes(b'wave')
    def tearDown(self):self.tmp.cleanup()
    def test_copy_and_wave_opt_in(self):
        result=retain(self.root,'alice',self.rid)
        self.assertEqual(result['waves'],0);self.assertTrue(any('头尾' in x for x in result['warnings']))
        self.assertEqual((self.job/'run.log').stat().st_size,300000)
        self.assertFalse((self.job/'retained-evidence/files/trace.fsdb').exists())
        result=retain(self.root,'alice',self.rid,True);self.assertEqual(result['waves'],1)
        copy=self.job/'retained-evidence/files/trace.fsdb'
        (self.job/'trace.fsdb').unlink();(self.job/'trace.fsdb').write_bytes(b'new wave')
        retain(self.root,'alice',self.rid,True);self.assertEqual(copy.read_bytes(),b'new wave')
    def test_active_identity_and_path(self):
        with self.assertRaises(ValueError):retain(self.root,'bob',self.rid)
        with self.assertRaises(ValueError):retain(self.root,'alice','../bad')
        (self.job/'slurm-final.json').write_text('{"state":"RUNNING"}')
        with self.assertRaises(ValueError):retain(self.root,'alice',self.rid)
    def test_symlink_no_escape(self):
        outside=self.root/'secret.log';outside.write_text('private')
        (self.job/'outside.log').symlink_to(outside)
        result=retain(self.root,'alice',self.rid)
        self.assertTrue(any('outside.log' in x for x in result['warnings']))
        self.assertFalse((self.job/'retained-evidence/files/outside.log').exists())
    def test_archive_symlink_denied(self):
        (self.job/'retained-evidence').symlink_to(self.root,target_is_directory=True)
        with self.assertRaises(ValueError):retain(self.root,'alice',self.rid)

if __name__=='__main__':unittest.main()
