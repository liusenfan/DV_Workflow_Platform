import copy,json,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
BASE=Path(__file__).resolve().parents[1];sys.path[:0]=[str(BASE/'intranet'),str(BASE)]
import job_view as j
class PrintTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.folder=Path(self.temp.name)
        self.rec=dict(request='a'*32,job='123',command='cgen sim_batch smoke',repo='/p/dv_bachcore',privateWorkspace=True,user='member',cores=2)
        (self.folder/'case-context.json').write_text(json.dumps(dict(verify='dv-frozen',rtl='rtl-frozen',start=1,changes={'dv':{'trackedBytes':9,'complete':False,'reason':'untracked'}})))
        self.rows=[dict(id='1',occurrenceId='o1',name='same',env='bach_dv',kind='scene',path='st/pre_sim/test/ts/base/scene.lst',status='FAIL',stages=['PASS','PASS','FAIL'],gseed='1',sseed='2',command='cgen sim same gseed=1 sseed=2',diagnosis={'reason':'bad','analysis':{'finding':'existing canonical finding'}}),dict(id='2',occurrenceId='o2',name='same',env='rvcore_dv',kind='native',path='st/rvcore_dv/rsim/case_lst/lsu/base.lst',status='PASS',stages=['不适用','不适用','PASS'],sseed='0',command='cgen sim_only rvcore_dv same lst=base.lst sseed=0')]
        self.detail=dict(finished=True,result='FAIL',resultVersion='frozen-result-version',cases=copy.deepcopy(self.rows),caseProgress=dict(exact=True,total=2,rows=self.rows),diagnosis={})
    def test_frozen_versions_instances_and_existing_analysis(self):
        before=copy.deepcopy(self.detail)
        with patch.object(j.rd,'resolve',side_effect=AssertionError('must not analyse again')):d=j.batch_print(self.folder,self.rec,self.detail)
        self.assertEqual(self.detail,before);self.assertEqual(d['resultVersion'],self.detail['resultVersion']);self.assertEqual(len(d['rows']),2)
        self.assertEqual([r['module'] for r in d['rows']],['ts','lsu'])
        self.assertEqual(d['rows'][0]['diagnosis']['analysis']['finding'],'existing canonical finding')
        self.assertEqual(d['rows'][0]['dv'],'dv-frozen');self.assertEqual(d['rows'][1]['seeds']['sseed'],'0')
        self.assertIn('sim_only rvcore_dv',d['rows'][1]['reproduction']['command']);self.assertFalse(d['rows'][1]['reproductionNote'])
    def test_mismatched_seed_and_ambiguous_name_not_invented(self):
        self.rows[0]['sseed']='9'
        d=j.batch_print(self.folder,self.rec,self.detail)
        self.assertIsNone(d['rows'][0]['reproduction']);self.assertIn('不一致',d['rows'][0]['reproductionNote'])
        self.rows[0].pop('command');self.rows[0].pop('occurrenceId');self.rows[0].pop('path')
        d=j.batch_print(self.folder,self.rec,self.detail)
        self.assertIsNone(d['rows'][0]['reproduction']);self.assertEqual(d['rows'][0]['module'],'未归类')
    def test_running_and_single_not_allowed(self):
        self.detail['finished']=False
        with self.assertRaises(ValueError):j.batch_print(self.folder,self.rec,self.detail)
        self.detail['finished']=True;self.rec['command']='cgen sim same'
        with self.assertRaises(ValueError):j.batch_print(self.folder,self.rec,self.detail)
    def test_prestart_versions_marked_as_requested(self):
        (self.folder/'case-context.json').unlink();self.rec['git']={'dv':'requested-dv','rtl':'requested-rtl'}
        d=j.batch_print(self.folder,self.rec,self.detail)
        self.assertEqual(d['dv'],'requested-dv');self.assertIn('实际运行版本未记录',d['versionEvidence']['dv'])
if __name__=='__main__':unittest.main()
