import json,sys,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import case_progress as cp

class Timing(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.folder=Path(self.temp.name)
        self.rec=dict(repo='/project/dv_bachcore',privateWorkspace=True,time=0)
        self.ctx=dict(rsim='rsim',start=0)
        self.path=self.folder/'dv_bachcore/st/bach_dv/rsim/sim_batch/batch.log';self.path.parent.mkdir(parents=True)
        self.path.write_text('Tsim=9m.15s case1 [credit](1/2) seed=10 re_run_times=0/1: pass\nTsim=0m.0s case1 [credit](2/2) seed=11 re_run_times=1/1: fail(UVM_ERROR)\n')
    def tearDown(self):self.temp.cleanup()
    def test_per_occurrence_and_zero(self):
        rows=[dict(name='credit',env='bach_dv',result='PASS',iteration=1,eventFile='bach_dv-1-1.json'),
              dict(name='credit',env='bach_dv',result='FAIL',iteration=2,eventFile='bach_dv-1-2.json')]
        got=cp.with_timings(self.folder,self.rec,self.ctx,rows)
        self.assertEqual([r['durationSeconds'] for r in got],[555,0]);self.assertNotIn('durationSeconds',rows[0])
    def test_no_shared_workspace_or_inflight_estimates(self):
        r=dict(name='credit',env='bach_dv',status='RUNNING',iteration=1)
        self.assertNotIn('durationSeconds',cp.with_timings(self.folder,self.rec,self.ctx,[r])[0])
        r['status']='PASS';self.rec['privateWorkspace']=False
        self.assertNotIn('durationSeconds',cp.with_timings(self.folder,self.rec,self.ctx,[r])[0])
    def test_seed_environment_and_stale_report_guards(self):
        r=dict(name='credit',env='bach_dv',result='PASS',iteration=1,seed=99)
        self.assertNotIn('durationSeconds',cp.with_timings(self.folder,self.rec,self.ctx,[r])[0])
        r.update(seed=10,env='rvcore_dv')
        self.assertNotIn('durationSeconds',cp.with_timings(self.folder,self.rec,self.ctx,[r])[0])
        r['env']='bach_dv';self.ctx['start']=self.path.stat().st_mtime+100
        self.assertNotIn('durationSeconds',cp.with_timings(self.folder,self.rec,self.ctx,[r])[0])
    def test_same_name_sources_need_occurrence_identity(self):
        rows=[dict(name='credit',env='bach_dv',result='PASS',iteration=1,sourceKind=k) for k in ('scene','native')]
        self.assertTrue(all('durationSeconds' not in r for r in cp.with_timings(self.folder,self.rec,self.ctx,rows)))
        rows[1]['eventFile']='bach_dv-1-1.json'
        got=cp.with_timings(self.folder,self.rec,self.ctx,rows)
        self.assertNotIn('durationSeconds',got[0]);self.assertEqual(got[1]['durationSeconds'],555)
    def test_late_report_replacement_invalidates_cache(self):
        r=dict(name='credit',env='bach_dv',result='PASS',iteration=1)
        self.assertEqual(cp.with_timings(self.folder,self.rec,self.ctx,[r])[0]['durationSeconds'],555)
        self.path.write_text('Tsim=10m.2s case1 [credit](1/2) seed=10 re_run_times=0/1: pass\n')
        self.assertEqual(cp.with_timings(self.folder,self.rec,self.ctx,[r])[0]['durationSeconds'],602)
    def test_pre_dut_failure_has_no_rtl_duration(self):
        r=dict(name='credit',env='bach_dv',result='FAIL',iteration=2,stages=['FAIL','UNRUN','UNRUN'])
        self.assertNotIn('durationSeconds',cp.with_timings(self.folder,self.rec,self.ctx,[r])[0])
if __name__=='__main__':unittest.main()
