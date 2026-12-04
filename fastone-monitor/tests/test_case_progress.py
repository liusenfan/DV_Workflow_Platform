"""Isolated partial/late Case evidence; no scheduler, compiler or simulation."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import case_progress as cp


class Progress(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.folder=Path(self.temp.name)
        self.rec=dict(request='a'*32,command='cgen sim_batch smoke',repo='/unused/dv_bachcore',privateWorkspace=True,time=0)
        self.source=dict(path='st/pre_sim/test/ts/scene.lst',kind='scene',env='bach_dv')
        cp._cache.clear()

    def tearDown(self):self.temp.cleanup()
    def write(self,name,value):
        p=self.folder/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(value))
    def plan(self,rows):self.write('case-plan.json',dict(exact=True,rows=rows))
    def event(self,n,name,result=None,iteration=1):
        self.write('case-events/bach_dv-{}-{}.json'.format(n,iteration),dict(name=name,env='bach_dv',iteration=iteration,outcome=result,at=100))
    def get(self,state='RUNNING'):return cp.build(self.folder,self.rec,state)

    def test_mixed_exact_counts_and_phase_not_case(self):
        self.plan(sum([cp.instances(n,self.source) for n in ('a','b','c','d','e')],[]))
        self.event(1,'a','pass');self.event(2,'b','fail (UVM_ERROR)');self.event(3,'c')
        self.write('case-context.json',dict(rsim='rsim',start=0))
        p=self.folder/'dv_bachcore/st/pre_sim/generator/inst_generator/rsim/sim_batch/batch.log';p.parent.mkdir(parents=True)
        p.write_text('case4 [d](1/1) seed=5 re_run_times=0/1: pass\n')
        got=self.get()
        self.assertEqual((got['total'],got['done'],got['remaining']),(5,2,3))
        self.assertEqual(got['counts'],dict(PASS=1,FAIL=1,RUNNING=1,WAITING=1,PENDING=1,UNRESOLVED=0))

    def test_finished_missing_is_not_pass_or_fail(self):
        self.plan(cp.instances('a',self.source,sims=2));self.event(1,'a','pass')
        got=self.get('COMPLETED');self.assertEqual(got['done'],1);self.assertEqual(got['counts']['UNRESOLVED'],1)

    def test_late_event_and_history_are_one_execution(self):
        self.plan(cp.instances('a',self.source,sims=2));self.event(1,'a','pass')
        self.assertEqual(self.get('FAILED')['remaining'],1)
        self.event(1,'a','fail',2)
        self.write('case-history.json',dict(request=self.rec['request'],rows=[dict(name='a',iteration=1,result='PASS',env='bach_dv',eventFile='bach_dv-1-1.json',stages=['PASS']*3,scene=self.source)]))
        got=self.get('FAILED');self.assertEqual(got['total'],2);self.assertEqual(got['done'],2)
        self.assertEqual(got['counts']['PASS'],1);self.assertEqual(got['counts']['FAIL'],1)

    def test_same_name_native_scene_do_not_cross(self):
        native=dict(self.source,kind='native',path='st/pre_sim/test/ts/manual.lst')
        self.plan(cp.instances('a',self.source)+cp.instances('a',native))
        self.event(1,'a','fail')
        self.assertEqual(self.get()['done'],0)
        self.write('case-history.json',dict(request=self.rec['request'],rows=[dict(name='a',iteration=1,result='PASS',env='bach_dv',scene=native,stages=['-','-','PASS'])]))
        got=self.get();self.assertEqual(got['done'],1);self.assertEqual(got['rows'][0]['status'],'PENDING')

    def test_generation_and_simulation_repeats(self):
        self.plan(cp.instances('a',self.source,runs=2,sims=3));self.event(1,'a_run_2','pass',2)
        got=self.get();self.assertEqual(got['total'],6);self.assertEqual(got['done'],1)

    def test_gen_failure_and_real_begin(self):
        self.plan(cp.instances('a',self.source)+cp.instances('b',self.source))
        p=self.folder/'dv_bachcore/st/pre_sim/generator/inst_generator/rsim/sim_batch';p.mkdir(parents=True)
        (p/'batch.log').write_text('case1 [a](1/1) seed=1 re_run_times=0/1: fail\n')
        (p/'run.log').write_text("case2 [b](1/1) in 'tmp1' BEGIN at (2026-12-3 12:0:0)\n")
        got=self.get();self.assertEqual(got['counts']['FAIL'],1);self.assertEqual(got['counts']['RUNNING'],1)
        self.assertEqual(got['rows'][1]['phase'],'GEN')

    def test_unknown_plan_never_claims_total_or_completion_percent(self):
        self.event(1,'a','pass');got=self.get('COMPLETED')
        self.assertIsNone(got['total']);self.assertFalse(got['exact']);self.assertEqual(got['observed'],1)

    def test_shared_workspace_logs_are_not_read(self):
        self.rec['privateWorkspace']=False
        self.plan(cp.instances('a',self.source))
        p=self.folder/'dv_bachcore/st/pre_sim/generator/inst_generator/rsim/sim_batch';p.mkdir(parents=True)
        (p/'batch.log').write_text('case1 [a](1/1) re_run_times=0/1: pass\n')
        self.assertEqual(self.get()['rows'][0]['stages'],['—']*3)

    def test_legacy_nested_scope_and_repeats(self):
        self.write('case-context.json',dict(scenes={'a':self.source}))
        p=self.folder/'dv_bachcore/st/pre_sim/test';p.mkdir(parents=True)
        (p/'cgen.cfg').write_text('batch.smoke = batch(child)\nbatch.child = ts/scene.lst,run_batch_times=2,sim_batch_times=2\n')
        got=self.get();self.assertTrue(got['exact']);self.assertEqual(got['total'],4)

    def test_final_cache_refreshes_late_result(self):
        self.plan(cp.instances('a',self.source));cp.progress(self.folder,self.rec,'COMPLETED',True)
        self.event(1,'a','pass');k=(str(self.folder),'COMPLETED');old=cp._cache[k];cp._cache[k]=(old[0]-31,old[1])
        self.assertEqual(cp.progress(self.folder,self.rec,'COMPLETED',True)['done'],1)

    def test_each_repeat_keeps_its_own_actual_seeds(self):
        self.plan(cp.instances('a',self.source,sims=2))
        rows=[]
        for i,seed in ((1,0),(2,4294967295)):
            rows.append(dict(name='a',iteration=i,result='PASS',env='bach_dv',scene=self.source,
                             eventFile='bach_dv-1-{}.json'.format(i),stages=['PASS']*3,
                             command='cgen sim a gseed=123 sseed={} rsim=rsim_w3'.format(seed)))
        self.write('case-history.json',dict(request=self.rec['request'],rows=rows))
        got=self.get('COMPLETED')['rows']
        self.assertEqual([(r['gseed'],r['sseed']) for r in got],[('123','0'),('123','4294967295')])
        self.assertIn('sseed=0',got[0]['command'])

    def test_event_seed_and_missing_generation_seed_are_not_invented(self):
        self.plan(cp.instances('a',self.source))
        self.write('case-events/bach_dv-1-1.json',dict(name='a',env='bach_dv',iteration=1,seed=12,outcome='pass'))
        row=self.get()['rows'][0]
        self.assertEqual(row['sseed'],'12');self.assertNotIn('gseed',row)

    def test_seed_command_identity_and_native(self):
        self.assertEqual(cp.command_seeds('cgen sim other gseed=1 sseed=2','a'),{})
        self.assertEqual(cp.command_seeds('cgen sim a gseed=1 sseed=0','a_run_2'),dict(gseed='1',sseed='0'))
        self.assertEqual(cp.command_seeds('cgen sim_only rvcore_dv a seed=5','a'),dict(sseed='5'))

    def test_generated_list_alias_dedup_but_manual_collision_kept(self):
        repo=self.folder/'dv_bachcore';p=repo/'st/pre_sim/test/ts/scene.lst'
        config=SimpleNamespace(batch_scene_entries=lambda name:[(p,1,1)],batch_simulations=lambda name:[dict(path=repo/'st/bach_dv/rsim/case_lst/ts.lst',dv='bach_dv',sim_dir='unused')])
        text=['# cgen: ts/scene.lst\n- case_name = a\n']
        cli=SimpleNamespace(catalog_paths=lambda paths:({},dict(a=(p,{},dict(execution_mode='full')))),
            _batch_base_cases=lambda path:{},scene_flow=SimpleNamespace(read_text=lambda path:text[0]),
            parse_case_blocks=lambda path:['a'],case_block_name=lambda block:block,_batch_case_fields=lambda lines,bases:{})
        self.assertEqual(len(cp.freeze(repo,'smoke',config,cli,{})['rows']),1)
        text[0]='- case_name = a\n'
        self.assertEqual(len(cp.freeze(repo,'smoke',config,cli,{})['rows']),2)

    def test_stale_generated_block_reconciled_with_actual_dispatch(self):
        rows=cp.instances('old_generated',dict(self.source,kind='native'))
        rows[0]['generatedAlias']=True
        rows+=cp.instances('current',self.source);self.plan(rows)
        self.assertFalse(self.get()['exact'])
        p=self.folder/'dv_bachcore/st/bach_dv/rsim/case_lst/batch_smoke.lst';p.parent.mkdir(parents=True)
        p.write_text('# Generated by cgen run_batch; retained for reproduction.\n- case_name = current\n')
        got=self.get();self.assertTrue(got['exact']);self.assertEqual(got['total'],1)

    def test_missing_manual_case_stays_in_expected_scope(self):
        self.plan(cp.instances('manual',dict(self.source,kind='native'))+cp.instances('a',self.source))
        p=self.folder/'dv_bachcore/st/bach_dv/rsim/case_lst/batch_smoke.lst';p.parent.mkdir(parents=True)
        p.write_text('# Generated by cgen run_batch; retained for reproduction.\n- case_name = a\n')
        got=self.get();self.assertEqual(got['total'],2);self.assertEqual(got['counts']['UNRESOLVED'],1)
        self.assertIn('手写 Case',got['rows'][0]['reason'])

if __name__=='__main__':unittest.main()
