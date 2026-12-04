import sys,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'intranet'))
from case_sources import case_fingerprint

class Fingerprints(unittest.TestCase):
 def test_case_base_dependencies_and_unrelated_sibling(self):
  with tempfile.TemporaryDirectory() as t:
   repo=Path(t);rel='st/pre_sim/test/ts/scene.lst';p=repo/rel;p.parent.mkdir(parents=True)
   program=p.parent/'program';program.mkdir();(program/'a.S').write_text('#include "a.h"\n')
   (program/'a.h').write_text('value=1')
   text='- scene = a\n task.0 = program=a.S, pid=1\n- subscene = x\n param = 2\n- scene = b\n param = 3\n'
   p.write_text(text)
   fp=lambda name='a_x':case_fingerprint(repo,rel,name)
   original=fp();self.assertEqual(original['fingerprintStatus'],'verified')
   p.write_text(text.replace('param = 3','param = 99'));self.assertEqual(fp(),original)
   p.write_text(text.replace('pid=1','pid=2'));self.assertNotEqual(fp(),original)
   p.write_text(text);(program/'a.h').write_text('value=2');self.assertNotEqual(fp(),original)
   (program/'a.h').unlink();self.assertEqual(fp()['fingerprintStatus'],'unverified')
 def test_external_reference_is_not_certified(self):
  with tempfile.TemporaryDirectory() as t:
   repo=Path(t);rel='st/rvcore_dv/rsim/case_lst/manual.lst';p=repo/rel;p.parent.mkdir(parents=True)
   p.write_text('- case_name = a\n src_path = /missing/elsewhere\n')
   self.assertEqual(case_fingerprint(repo,rel,'a'),{'fingerprintStatus':'unverified'})

if __name__=='__main__':unittest.main()
