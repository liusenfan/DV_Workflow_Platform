import sys,json,tempfile,unittest,copy
from pathlib import Path
from unittest.mock import patch
sys.path[:0]=[str(Path(__file__).resolve().parents[1])]
import execution_facts as ef
import w3_reports as reports
import run_diagnosis as rd

class Facts(unittest.TestCase):
    def test_ref_failure_is_normalized_once_and_report_versions_follow_late_cases(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)/('a'*32);folder.mkdir();root=Path(temp)/'reports';root.mkdir()
            rec=dict(request=folder.name,job='123',user='test',command='cgen sim x',time=100,repo='/unused/dv_bachcore')
            (folder/'case-history.json').write_text(json.dumps(dict(rows=[dict(name='x',result='FAIL',stages=['-','-','FAIL'])])))
            d=dict(stage=rd.REF,dut='未启动',reason='REF error',analysis={'finding':'one analysis'})
            with patch.object(rd,'resolve',return_value=dict(verdict='FAIL',task=d,cases=[d])) as analyze,patch.object(reports,'ROOT',root):
                ef._cache.clear();a=ef.snapshot(folder,rec,'FAILED');b=ef.snapshot(folder,rec,'FAILED')
                self.assertEqual(analyze.call_count,1);self.assertEqual(a,b);self.assertEqual(a['cases'][0]['stages'],['UNKNOWN','FAIL','UNRUN'])
                first=reports.publish_snapshot(folder,rec,a,'FAILED');self.assertEqual(first,reports.publish_snapshot(folder,rec,a,'FAILED'))
                self.assertEqual(reports.read(first)['meta']['resultVersion'],a['resultVersion'])
                c=copy.deepcopy(a);c['resultVersion']='later';c['cases'].append(dict(c['cases'][0],case_name='late',occurrenceId='b'*32))
                second=reports.publish_snapshot(folder,rec,c,'FAILED');self.assertNotEqual(first,second)
                self.assertEqual(reports.read(first)['meta']['total'],1);self.assertEqual(reports.read(second)['meta']['total'],2)
                self.assertEqual(rd.report_key(folder),'') # no generated report feeds its own diagnosis
    def test_batch_plan_identity_survives_late_evidence(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)/('c'*32);folder.mkdir();rec=dict(request=folder.name,job='124',command='cgen sim_batch smoke',repo='/unused/dv_bachcore',time=0)
            (folder/'case-plan.json').write_text(json.dumps(dict(exact=True,rows=[dict(name='x',caseName='x',env='bach_dv',kind='scene',path='st/pre_sim/test/ts/scene.lst',iteration=1)])))
            with patch.object(rd,'resolve',return_value={}):
                ef._cache.clear();a=ef.snapshot(folder,rec,'COMPLETED');self.assertEqual(a['caseProgress']['remaining'],1)
                (folder/'case-history.json').write_text(json.dumps(dict(request=rec['request'],rows=[dict(name='x',result='PASS',stages=['PASS']*3,iteration=1,occurrenceId='d'*32,sourceKind='scene',scene={'path':'st/pre_sim/test/ts/scene.lst'})])))
                ef._cache.clear();b=ef.snapshot(folder,rec,'COMPLETED');self.assertEqual(b['caseProgress']['done'],1)
                self.assertEqual(a['cases'][0]['planId'],b['cases'][0]['planId']);self.assertNotEqual(a['resultVersion'],b['resultVersion'])
if __name__=='__main__':unittest.main()
