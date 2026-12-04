import hashlib,json,os,sys,tempfile,unittest
from pathlib import Path
sys.path[:0]=[str(Path(__file__).resolve().parents[1]/'intranet'),str(Path(__file__).resolve().parents[1])]
import job_view as j

class Views(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.f=Path(self.temp.name)
  self.rec=dict(command='case-run single credit st/pre_sim/test/scene.lst',caseTarget=dict(name='credit',kind='scene'),time=0)
  self.repo=self.f/'work-one/dv_bachcore';self.base=self.repo/'st/bach_dv/rsim/sim_single'
  (self.base/'src').mkdir(parents=True)
  (self.f/'case-context.json').write_text(json.dumps(dict(start=0,rsim='rsim')))
  self.d=dict(finished=True,result='PASS',diagnosis={},tail='',cases=[dict(name='credit',stages=['UNKNOWN','UNKNOWN','PASS'])])
 def tearDown(self):self.temp.cleanup()
 def put(self,p,text):p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text)
 def test_repro_precedence_and_identity(self):
  self.put(self.base/'src/reproduce.sh','cgen sim credit gseed=5 sseed=6 rsim=rsim\n# ignored')
  self.put(self.base/'run.log','cmd : single case=credit seed=7')
  r=j.build(self.f,self.rec,self.d)
  self.assertIn('sseed=6',r['reproduction']['command'])
  self.put(self.base/'src/reproduce.sh','cgen sim other sseed=8')
  self.assertIn('seed=7',j.build(self.f,self.rec,self.d)['reproduction']['command'])
 def test_no_guess_on_missing_or_stale_or_symlink(self):
  self.assertIsNone(j.build(self.f,self.rec,self.d)['reproduction'])
  p=self.base/'src/reproduce.sh';self.put(p,'cgen sim credit sseed=1');os.utime(str(p),(1,1))
  (self.f/'case-context.json').write_text(json.dumps(dict(start=10,rsim='rsim')))
  self.assertIsNone(j.build(self.f,self.rec,self.d)['reproduction'])
  p.unlink();p.symlink_to('/etc/passwd')
  self.assertIsNone(j.build(self.f,self.rec,self.d)['reproduction'])
 def test_three_phase_logs_not_overall_pass(self):
  self.put(self.base/'sim.log','UVM_ERROR : 0\nUVM_FATAL : 0\n$finish\n')
  r=j.build(self.f,self.rec,self.d)
  self.assertEqual([x['status'] for x in r['phases']],['UNKNOWN','UNKNOWN','PASS'])
 def test_predut_failure_has_unrun_phases(self):
  self.d['diagnosis']=dict(stage='环境加载',reason='env_setup.sh not found')
  self.d['cases']=[dict(name='credit',stages=['UNRUN']*3)]
  self.assertEqual([x['status'] for x in j.build(self.f,self.rec,self.d)['phases']],['UNRUN']*3)
 def test_failed_phase_and_error(self):
  self.put(self.repo/'st/pre_sim/generator/inst_generator/rsim/sim_single/sim.log','UVM_FATAL @ 0: bad input\nUVM_ERROR : 0\nUVM_FATAL : 1\n$finish\n')
  self.d['cases']=[dict(name='credit',stages=['FAIL','UNRUN','UNRUN'],reason='bad input')]
  r=j.build(self.f,self.rec,self.d)
  self.assertEqual([x['status'] for x in r['phases']],['FAIL','UNRUN','UNRUN'])
  self.assertIn('bad input',r['phases'][0]['reason'])
 def test_legacy_overall_fail_is_not_rtl_execution(self):
  self.d['diagnosis']=dict(stage='REF 执行',reason='REF error',dut='未启动')
  self.d['result']='FAIL'
  self.d['cases']=[dict(name='credit',stages=['UNKNOWN','FAIL','UNRUN'])]
  (self.f/'case-history.json').write_text(json.dumps(dict(rows=[dict(name='credit',stages=['-','-','FAIL'])])))
  r=j.build(self.f,self.rec,self.d)
  self.assertEqual([p['status'] for p in r['phases']],['UNKNOWN','FAIL','UNRUN'])
 def test_view_never_reinterprets_raw_evidence(self):
  self.put(self.base/'sim.log','UVM_FATAL @ 0: old wrong evidence')
  self.d['cases']=[dict(name='credit',stages=['PASS']*3)]
  self.assertEqual([x['status'] for x in j.build(self.f,self.rec,self.d)['phases']],['PASS']*3)
 def test_patch_integrity_and_empty(self):
  raw=b'diff --git a/x b/x\n-old\n+new\n';(self.f/'dv.patch').write_bytes(raw)
  (self.f/'case-context.json').write_text(json.dumps(dict(changes=dict(dv=dict(sha256=hashlib.sha256(raw).hexdigest())))))
  self.assertEqual(len(j.patch_view(self.f,'dv')['files']),1)
  (self.f/'dv.patch').write_bytes(b'wrong');self.assertTrue(j.patch_view(self.f,'dv')['missing'])
  self.assertTrue(j.patch_view(self.f,'rtl')['missing'])
 def test_batch_requires_exact_instance(self):
  self.rec=dict(command='cgen sim_batch smoke',repo='/p/dv_bachcore',privateWorkspace=True,time=0)
  self.d['caseProgress']=dict(rows=[dict(id='0',name='credit',status='PASS',stages=['PASS']*3,eventFile='bach_dv-1-1.json')])
  (self.f/'case-history.json').write_text(json.dumps(dict(rows=[dict(name='credit',eventFile='bach_dv-2-1.json',command='cgen sim credit sseed=9')])))
  self.assertIsNone(j.build(self.f,self.rec,self.d,'0')['reproduction'])
  with self.assertRaises(ValueError):j.build(self.f,self.rec,self.d,'bad')

 def test_batch_seeds_command_and_frozen_environment(self):
  self.rec=dict(command='cgen sim_batch smoke',repo='/p/dv_bachcore',privateWorkspace=True,time=0,user='alice',partition='compute',cores=2)
  (self.f/'case-context.json').write_text(json.dumps(dict(verify='dv-old',rtl='rtl-old',node='compute-1',rsim='rsim_w3')))
  self.d['caseProgress']=dict(rows=[dict(id='0',name='credit',kind='scene',status='PASS',stages=['PASS']*3,gseed='12',sseed='0',command='cgen sim credit gseed=12 sseed=0')])
  r=j.build(self.f,self.rec,self.d,'0')
  self.assertEqual((r['seeds']['gseed'],r['seeds']['sseed']),('12','0'))
  self.assertEqual(r['dv'],'dv-old');self.assertEqual(r['runtime']['node'],'compute-1')
  self.assertIn('sseed=0',r['reproduction']['command'])
  self.d['caseProgress']['rows'][0]['sseed']='9'
  self.assertIsNone(j.build(self.f,self.rec,self.d,'0')['reproduction'])

 def test_native_command_and_generation_only(self):
  self.assertEqual(j.command_from('cgen sim_only rvcore_dv native lst=base.lst sseed=0','native'),'cgen sim_only rvcore_dv native lst=base.lst sseed=0')
  self.assertEqual(j.command_from('cgen run credit gseed=5','credit'),'cgen run credit gseed=5')
  self.assertEqual(j.command_from('cgen sim_only rvcore_dv other sseed=1','native'),'')

if __name__=='__main__':unittest.main()
