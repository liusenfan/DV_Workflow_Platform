import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import run_diagnosis as d


@unittest.skipUnless(hasattr(os,'getuid'),'Fastone file ownership requires POSIX')
class FailureAnalysisTest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base=Path(temp.name)
        self.folder=base/('a'*32)
        self.folder.mkdir()
        self.rec=dict(request=self.folder.name,command='cgen sim example sseed=5',job='101')
        self.log=self.folder/'slurm-101.out'
        self.archive=base/'archives'
        self.archive.mkdir()
        p=patch.object(d.w3_reports,'ROOT',self.archive)
        p.start()
        self.addCleanup(p.stop)

    def result(self):
        return d.resolve(self.folder,self.rec,'FAILED')

    def test_rtl_sequence_without_report(self):
        self.log.write_text('CURRENT_PATH: /st/core_ref/ref_sim\nUVM_ERROR : 99\n'
                            'CURRENT_PATH: /st/bach_dv/rsim\nUVM_INFO @ 0: reporter [RNTST] Running test bach_core_full...\n'
                            '"/proj/ts_if.sv", 354: tb.bind.a_mu_stable: started at 11ps failed at 12ps\n'
                            "Offending '(ts2mucore_task_valid && $stable(payload))'\n"
                            'UVM_ERROR mon.sv(2) @ 13: env [BACH_CORE_INT] SCP exception interrupt\n'
                            'UVM_FATAL router.sv(7) @ 25: env [ROUTER_MSG] timeout waiting for DTE DataOut\n'
                            'UVM_ERROR : 1\nUVM_FATAL : 1\n',encoding='utf-8')
        task=self.result()['task']
        a=task['analysis']
        self.assertEqual(d.summary(task)['analysis'],a)
        self.assertIn('a_mu_stable',a['finding'])
        self.assertIn('12ps',a['check'])
        self.assertTrue(any('DTE DataOut' in s for s in a['facts']))
        self.assertNotIn('99',str(a))
        self.assertEqual(task['dut'],d.YES)
        self.assertNotIn('evidence',d.summary(task))

    def test_late_report_and_conflicting_seed(self):
        self.log.write_text('CGEN RESULT: FAIL\n====\nCase: example\nStage: CGen\nReason: test failure\n')
        key='b'*64
        meta=dict(id=key,verdict='FAIL')
        def archive(seed):
            value=dict(meta=meta,diagnosis=dict(note='分析结论：本次已复核。'),
                       cases=dict(rows=[['example','PASS','PASS','FAIL',{'command':'cgen sim example sseed='+seed}]]))
            d.w3_reports.write_atomic(self.archive/(key+'.json'),json.dumps(value).encode('utf-8'))
            (self.folder/'report.id').write_text(key)
        self.assertEqual(self.result()['task']['analysis']['source'],'执行记录')
        archive('4')
        self.assertEqual(self.result()['task']['analysis']['source'],'执行记录')
        archive('5')
        a=self.result()['task']['analysis']
        self.assertEqual((a['source'],a['finding']),('本次 W3 报告','本次已复核。'))

    def test_definition_check_and_unknown_failure(self):
        self.log.write_text('CGEN RESULT: FAIL\n====\nCase: example\nStage: CGen\nReason: 排队期间定义文件已变化。\n',encoding='utf-8')
        task=self.result()['task']
        self.assertEqual(task['dut'],d.NO)
        self.assertIn('提交快照',task['analysis']['finding'])
        self.log.write_text('')
        task=self.result()['task']
        self.assertEqual(task['dut'],d.MAYBE)
        self.assertIn('待确认',task['analysis']['finding'])


if __name__=='__main__':
    unittest.main()
