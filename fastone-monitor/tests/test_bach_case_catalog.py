"""Catalog/selection tests only; never execute CGen or submit a job."""
import sys, tempfile, subprocess, unittest
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parents[1]/'intranet'), str(Path(__file__).resolve().parents[1])]
from case_sources import workspace_catalog, catalog, case_fingerprint, case_source
from case_runner import select
from case_history import case_source as attribute

class BachCatalog(unittest.TestCase):
 def test_catalog_source_selection_and_environment_fingerprints(self):
  with tempfile.TemporaryDirectory() as folder:
   repo=Path(folder).resolve();bach='st/bach_dv/rsim/case_lst';rv='st/rvcore_dv/rsim/case_lst';scene='st/pre_sim/test/ts/scene.lst'
   def put(path,text):
    p=repo/path;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text);return p
   put(bach+'/ts.lst','- case_name = same\n  base_case = bach_test\n- case_name = only_bach\n')
   put(bach+'/nested/base.lst','- case_name = nested\n')
   put(rv+'/ts.lst','- case_name = same\n');put(scene,'- scene = same\n')
   put('st/pre_sim/test/demo_test/scene.lst','- scene = hidden\n')
   cfg=put('st/bach_dv/rsim/env_cfg/single.cfg','WAVE = 0\n')
   other=put('st/rvcore_dv/rsim/env_cfg/single.cfg','WAVE = 0\n')
   def git(*args):return subprocess.check_output(['git','-c','user.name=Fixture','-c','user.email=fixture@example.invalid']+list(args),cwd=str(repo),stderr=subprocess.DEVNULL)
   git('init');git('add','.');git('commit','-m','fixture')
   for data in (workspace_catalog(repo),catalog(repo)):
    self.assertEqual([r['name'] for r in data['files'][bach+'/ts.lst']],['same','only_bach'])
    self.assertEqual(data['files'][rv+'/ts.lst'][0]['kind'],'native')
    self.assertEqual(data['files'][scene][0]['kind'],'scene')
    self.assertNotIn('st/pre_sim/test/demo_test/scene.lst',data['files'])
   put(bach+'/dirty.lst','- case_name = local_only\n')
   self.assertIn(bach+'/dirty.lst',workspace_catalog(repo)['files']);self.assertNotIn(bach+'/dirty.lst',catalog(repo)['files'])
   target=select(repo,bach+'/ts.lst','same');self.assertEqual(target['sim'],'st/bach_dv/rsim')
   self.assertEqual(select(repo,bach+'/nested/base.lst','nested')['sim'],'st/bach_dv/rsim')
   with self.assertRaises(ValueError):select(repo,bach+'/ts.lst','nested')
   original=case_fingerprint(repo,bach+'/ts.lst','same');self.assertEqual(original['fingerprintStatus'],'verified')
   other.write_text('WAVE = 1\n');self.assertEqual(original,case_fingerprint(repo,bach+'/ts.lst','same'))
   cfg.write_text('WAVE = 1\n');self.assertNotEqual(original,case_fingerprint(repo,bach+'/ts.lst','same'))
   excerpt=case_source(repo,git('rev-parse','HEAD').decode().strip(),bach+'/ts.lst','same')
   self.assertEqual(excerpt['blocks'][0]['name'],'same')
   self.assertNotIn('only_bach',excerpt['blocks'][0]['text'])

 def test_same_name_scene_bach_and_rvcore_keep_separate_sources(self):
  b='st/bach_dv/rsim/case_lst/ts.lst';r='st/rvcore_dv/rsim/case_lst/ts.lst';s='st/pre_sim/test/ts/scene.lst'
  ctx={'scenes':{'same':{'path':s,'kind':'scene'}},'nativeSources':{'same':[{'path':b,'env':'bach_dv','lst':'ts.lst','rsim':'rsim'},{'path':r,'env':'rvcore_dv','lst':'ts.lst','rsim':'rsim'}]}}
  for command,path,kind in [('cgen sim same',s,'scene'),('cgen sim_only bach_dv same lst=ts.lst',b,'native'),('cgen sim_only rvcore_dv same lst=ts.lst',r,'native')]:
   row={'name':'same','command':command};self.assertEqual(attribute(row,ctx,{})['path'],path);self.assertEqual(row['sourceKind'],kind)
  row={'name':'same','command':'cgen sim_only bach_dv same lst=wrong.lst'};self.assertEqual(attribute(row,ctx,{}),{})

if __name__=='__main__':unittest.main()
