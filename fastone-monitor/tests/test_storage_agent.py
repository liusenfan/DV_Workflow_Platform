import json,os,sys,tempfile,time,unittest
from pathlib import Path
from unittest.mock import patch
sys.path[:0]=[str(Path(__file__).resolve().parents[1]/'intranet'),str(Path(__file__).resolve().parents[1])]
import storage_agent as s
import execution_facts as facts
import case_history as history
import job_view

class StorageTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name).resolve()/'regressions';self.root.mkdir();self.rid='a'*32;self.folder=self.root/self.rid;self.folder.mkdir(mode=0o700)
  self.rec=dict(request=self.rid,user='alice',job='123',privateWorkspace=True,command='cgen sim_batch smoke');s.atomic(self.folder/'receipt.json',self.rec);s.atomic(self.folder/'slurm-final.json',{'state':'COMPLETED'})
  (self.folder/'dv_bachcore').mkdir();(self.folder/'dv_bachcore/generated.bin').write_bytes(b'x'*4096);(self.folder/'slurm-123.out').write_text('PASS');(self.folder/'dv.patch').write_text('diff')
  self.out=self.root.parent/'personal-project';self.out.mkdir();(self.out/'must-keep').write_text('source')
  s.TOKENS.clear();s.JOBS.clear();s.CACHE.clear();self.inactive=patch.object(s,'inactive',lambda rec:None);self.inactive.start()
 def tearDown(self):self.inactive.stop();self.tmp.cleanup()
 def capture(self,folder,rec):return dict(schema=1,request=self.rid,state='COMPLETED',facts=dict(result='PASS',resultVersion='f'*64,cases=[dict(occurrenceId='id',result='PASS',gseed=123,sseed=456)],caseProgress=None,diagnosis={},factsAt=1),view=dict(result='PASS',reproduction={'command':'cgen sim x gseed=123 sseed=456'}),report={'result':'PASS','rows':[{'seeds':{'gseed':123}}]})
 def wait(self):
  for i in range(200):
   if s.JOBS[self.rid]['status']!='running':return
   time.sleep(.01)
  self.fail('cleanup timed out')
 def test_clean_preserves_canonical_result_report_and_external_symlinks(self):
  (self.folder/'dv_bachcore/link').symlink_to(self.out,target_is_directory=True)
  p=s.preview(self.root,'alice',self.rid);s.clean(self.root,'alice',self.rid,p['token'],self.capture);self.wait()
  self.assertEqual(s.JOBS[self.rid]['status'],'done');self.assertFalse((self.folder/'dv_bachcore').exists());self.assertEqual((self.out/'must-keep').read_text(),'source');self.assertTrue((self.folder/'dv.patch').exists())
  before=self.capture(None,None)['facts'];self.assertEqual(facts.snapshot(self.folder,self.rec,'COMPLETED'),before)
  with patch.object(history,'collect_history',side_effect=AssertionError('must not reinterpret deleted evidence')):history.refresh_batch(self.folder,self.rec)
  self.assertEqual(job_view.batch_print(self.folder,self.rec,{'finished':True})['result'],'PASS');self.assertEqual(job_view.build(self.folder,self.rec,{} )['reproduction']['command'],'cgen sim x gseed=123 sseed=456')
 def test_active_foreign_path_and_kept_rejected(self):
  with self.assertRaises(ValueError):s.preview(self.root,'bob',self.rid)
  with self.assertRaises(ValueError):s.preview(self.root,'alice','../project')
  s.atomic(self.folder/'slurm-final.json',{'state':'RUNNING'})
  with self.assertRaises(ValueError):s.preview(self.root,'alice',self.rid)
  s.atomic(self.folder/'slurm-final.json',{'state':'COMPLETED'});(self.folder/'retained-evidence').mkdir();(self.folder/'retained-evidence/manifest.json').write_text('{}')
  with self.assertRaises(ValueError):s.preview(self.root,'alice',self.rid)
 def test_top_symlink_swap_stale_nonce_and_failed_archive_do_not_delete(self):
  p=s.preview(self.root,'alice',self.rid);(self.folder/'dv_bachcore').rename(self.folder/'renamed');(self.folder/'dv_bachcore').symlink_to(self.out,target_is_directory=True)
  with self.assertRaises(ValueError):s.clean(self.root,'alice',self.rid,p['token'],self.capture)
  (self.folder/'dv_bachcore').unlink();(self.folder/'renamed').rename(self.folder/'dv_bachcore');p=s.preview(self.root,'alice',self.rid);s.TOKENS[p['token']]['until']=0
  with self.assertRaises(ValueError):s.clean(self.root,'alice',self.rid,p['token'],self.capture)
  p=s.preview(self.root,'alice',self.rid);s.clean(self.root,'alice',self.rid,p['token'],lambda *args:{});self.wait();self.assertEqual(s.JOBS[self.rid]['status'],'error');self.assertTrue((self.folder/'dv_bachcore/generated.bin').exists())
 def test_slurm_unavailable_and_queued_are_not_treated_as_ended(self):
  self.inactive.stop()
  for status,out in [(0,'123'),(1,'')]:
   with patch.object(s.subprocess,'run',return_value=type('R',(),dict(returncode=status,stdout=out))()):
    with self.assertRaises(ValueError):s.preview(self.root,'alice',self.rid)
  with patch.object(s.subprocess,'run',return_value=type('R',(),dict(returncode=0,stdout='999\n'))()) as command:
   self.assertTrue(s.preview(self.root,'alice',self.rid)['token'])
   self.assertEqual(command.call_args[0][0],['squeue','-h','--user','alice','-o','%i'])
  self.inactive.start()

 def test_round_archive_does_not_freeze_reader_and_waits_for_stability(self):
  first=s.archive_round(self.root,'alice',self.rid,self.capture)
  self.assertFalse(first['ready']);self.assertTrue((self.folder/'round-archive.json').exists());self.assertFalse((self.folder/'storage-archive.json').exists())
  observation=s.read(self.folder/'round-observation.json');observation['since']-=61;s.atomic(self.folder/'round-observation.json',observation)
  self.assertTrue(s.archive_round(self.root,'alice',self.rid,self.capture)['ready'])
  def late(folder,rec):
   data=self.capture(folder,rec);data['facts']['resultVersion']='new';return data
  self.assertFalse(s.archive_round(self.root,'alice',self.rid,late)['ready'])
  p=s.preview(self.root,'alice',self.rid);s.clean(self.root,'alice',self.rid,p['token'],late,expected_version='old');self.wait()
  self.assertEqual(s.JOBS[self.rid]['status'],'error');self.assertTrue((self.folder/'dv_bachcore').exists())

 def test_unresolved_case_results_block_automatic_rotation(self):
  def incomplete(folder,rec):
   data=self.capture(folder,rec);data['facts']['caseProgress']={'rows':[{'status':'UNRESOLVED'}]};return data
  s.archive_round(self.root,'alice',self.rid,incomplete)
  observation=s.read(self.folder/'round-observation.json');observation['since']-=120;s.atomic(self.folder/'round-observation.json',observation)
  self.assertFalse(s.archive_round(self.root,'alice',self.rid,incomplete)['ready'])

if __name__=='__main__':unittest.main()
