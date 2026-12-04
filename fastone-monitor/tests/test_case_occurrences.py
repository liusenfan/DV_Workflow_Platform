"""Case-history reader tests. All inputs are immutable report/log examples or temp files."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

if os.name=='posix':
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    import case_history as history


@unittest.skipUnless(os.name=='posix','Fastone reader uses POSIX descriptors')
class CaseOccurrences(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder=Path(temp.name)
        self.rec=dict(job='101',request='a'*32,repo=temp.name,command='cgen sim_batch smoke')
        self.log=self.folder/'slurm-101.out'
        self.events=self.folder/'case-events'
        self.events.mkdir()
        self.log_rows=[]

    def table(self,rows):
        self.log_rows.append('| CASE CMD | GEN | REF | RTL_SIM | PHENOMENON |\n'+
                             '\n'.join('| '+ ' | '.join(row)+' |' for row in rows)+'\nSUMMARY\n')
        self.log.write_text(''.join(self.log_rows),encoding='utf-8')

    def event(self,slot,iteration,name,seed,outcome='',env='bach_dv'):
        row=dict(name=name,at=50+slot,env=env,iteration=iteration,rsim='rsim',outcome=outcome)
        if seed is not None:
            row['seed']=seed
        (self.events/('{}-{}-{}.json'.format(env,slot,iteration))).write_text(json.dumps(row))

    def collect(self):
        history.collect(self.folder,self.rec)
        return history.read_json(self.folder/'case-history.json')['rows']

    def test_late_partial_sources_and_pruned_files(self):
        self.table([('cgen sim scene gseed=101 sseed=11','PASS','PASS','UNRUN','')])
        self.event(1,1,'scene',11)
        self.assertEqual(len(self.collect()),1)
        self.event(1,1,'scene',11,'pass')
        self.event(2,1,'another',2,'fail checker')
        self.table([('cgen sim third sseed=3','PASS','PASS','PASS','')])
        expected={'scene':'PASS','another':'FAIL','third':'PASS'}
        for _ in range(2):
            rows=self.collect()
            self.assertEqual(len(rows),3)
            self.assertEqual({r['name']:r['result'] for r in rows},expected)
            self.assertEqual(next(r['stages'][-1] for r in rows if r['name']=='scene'),'PASS')
        self.log.unlink()
        (self.events/'bach_dv-2-1.json').unlink()
        rows=self.collect()
        self.assertEqual(len(rows),3)
        self.assertEqual({r['name']:r['result'] for r in rows},expected)

    def test_identical_reproduction_commands_are_two_rtl_iterations(self):
        cmd='cgen sim scene gseed=12 sseed=0'
        table=[(cmd,'PASS','PASS','PASS',''),(cmd,'-','-','FAIL','checker')]
        self.table(table)
        self.table(table)
        self.event(4,1,'scene',0,'pass')
        self.event(4,2,'scene',0,'fail checker')
        for _ in range(2):
            rows=self.collect()
            self.assertEqual([(r['result'],r.get('iteration')) for r in rows],[('PASS',1),('FAIL',2)])

    def test_updated_event_reuses_occurrence_without_seed(self):
        self.event(1,1,'alpha',None)
        first=self.collect()[0]
        self.assertEqual(first['result'],'UNKNOWN')
        self.event(1,1,'alpha',None,'pass')
        self.table([('cgen sim alpha','PASS','PASS','UNRUN','')])
        rows=self.collect()
        self.assertEqual([(r['name'],r['result']) for r in rows],[('alpha','PASS')])
        self.assertEqual(rows[0]['occurrenceId'],first['occurrenceId'])

    def test_occurrence_identity_survives_reorder_and_duplicate_iterations(self):
        self.event(1,1,'alpha',12,'pass')
        self.event(1,2,'alpha',12,'fail checker')
        original={r['iteration']:r['occurrenceId'] for r in self.collect()}
        self.assertEqual(len(set(original.values())),2)
        self.table([('cgen sim beta sseed=3','PASS','PASS','PASS','')])
        rows=self.collect()
        self.assertEqual({r['iteration']:r['occurrenceId'] for r in rows if r['name']=='alpha'},original)
        self.log.unlink()
        self.assertEqual({r['iteration']:r['occurrenceId'] for r in self.collect() if r['name']=='alpha'},original)

    def test_run_labels_and_seeds_match_once(self):
        for n in (1,2):
            self.event(1,n,'alpha_run_'+str(n),n,'pass')
        self.table([('cgen sim alpha gseed=1 sseed=1','PASS','PASS','PASS',''),
                    ('cgen sim alpha gseed=2 sseed=2','PASS','PASS','PASS','')])
        rows=self.collect()
        self.assertEqual([r['name'] for r in rows],['alpha_run_1','alpha_run_2'])
        self.assertEqual(len(self.collect()),2)

    def test_cross_environment_and_ambiguous_event(self):
        self.table([('cgen sim_only bach_dv same lst=special.lst sseed=12','-','-','UNRUN',''),
                    ('cgen sim same gseed=1 sseed=12','PASS','PASS','UNRUN','')])
        self.event(1,1,'same',12,'fail checker')
        rows=self.collect()
        self.assertEqual([r['result'] for r in rows],['UNRUN','UNRUN'])
        self.assertTrue(all('eventFile' not in row for row in rows))
        self.event(2,1,'same',77,'pass','rvcore_dv')
        self.assertEqual(len(self.collect()),3)

    def test_partial_report_native_label_and_late_html(self):
        native='cgen sim_only bach_dv test_cmd lst=special.lst sseed=8'
        reports={'cases':{'rows':[['bach_dv','-','-','PASS',{'command':native}]]},
                 'meta':{'id':'b'*64},'versions':[]}
        self.table([(native,'-','-','PASS',''),('cgen sim other sseed=6','PASS','PASS','PASS','')])
        self.event(1,1,'test_cmd',8,'pass')
        self.assertEqual(len(self.collect()),2)
        (self.folder/'report.id').write_text('a'*64)
        (self.folder/'workbench-report.html').write_text('synthetic')
        (self.folder/'report.html').write_text('late native')
        synthetic={'versions':[['请求号',self.rec['request']]],'cases':{'rows':[['fake','PASS','PASS','PASS','']]}}
        with mock.patch.object(history.w3_reports,'read',return_value=synthetic), mock.patch.object(history.w3_reports,'parse',return_value=reports):
            rows=self.collect()
        self.assertEqual([r['name'] for r in rows],['test_cmd','other'])

    def test_partial_table_cannot_lend_an_ambiguous_event_to_the_only_visible_source(self):
        scene=dict(path='st/pre_sim/test/demo/scene.lst',env='bach_dv')
        manual=dict(path='st/pre_sim/test/demo/special.lst',env='bach_dv',lst='special.lst',rsim='rsim',kind='native')
        (self.folder/'case-context.json').write_text(json.dumps(dict(scenes={'same':scene},nativeSources={'same':[manual]})))
        self.table([('cgen sim same gseed=9 sseed=12','PASS','PASS','UNRUN','')])
        self.event(1,1,'same',12,'fail checker')
        rows=self.collect()
        self.assertEqual([(r['sourceKind'],r['result']) for r in rows],[('scene','UNRUN')])
        self.table([('cgen sim_only bach_dv same lst=special.lst sseed=12','-','-','FAIL','checker')])
        for _ in range(2):
            rows=self.collect()
            self.assertEqual([(r['sourceKind'],r['result']) for r in rows],[('scene','UNRUN'),('native','FAIL')])


if __name__=='__main__':
    unittest.main()
