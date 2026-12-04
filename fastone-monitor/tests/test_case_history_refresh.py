import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

if os.name=='posix':
    import fcntl
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    import case_history as history
    import run_diagnosis


@unittest.skipUnless(os.name=='posix','Fastone uses POSIX file locks')
class RefreshTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder=Path(tmp.name)
        self.rec=dict(command='cgen sim_batch smoke',job='27',request='a'*32,repo=str(self.folder))
        self.records=[(self.folder,self.rec)]
        self.history=self.folder/'case-history.json'
        self.initial=dict(request=self.rec['request'],job=self.rec['job'],start=123,rows=[])
        self.history.write_text(json.dumps(self.initial))

    def test_late_evidence_and_external_writer_invalidate_persistent_marker(self):
        history.reconcile(self.records)
        unchanged=history.file_version(self.history)
        history.reconcile(self.records)
        self.assertEqual(history.file_version(self.history),unchanged)
        events=self.folder/'case-events'
        events.mkdir()
        event=events/'first.json'
        late=dict(env='bach_dv',name='foo',seed=70,iteration=1,outcome='pass')
        event.write_text(json.dumps(late))
        history.reconcile(self.records)
        self.assertEqual([x['result'] for x in history.read_json(self.history)['rows']],['PASS'])
        history.atomic(self.history,self.initial)
        history.reconcile(self.records)
        recovered=history.read_json(self.history)
        self.assertEqual(recovered['start'],123)
        self.assertEqual(len(recovered['rows']),1)
        unchanged=history.file_version(self.history)
        history.reconcile(self.records)
        self.assertEqual(history.file_version(self.history),unchanged)
        fingerprint=history.batch_evidence(self.folder,self.rec)
        event.write_text(json.dumps(dict(late,outcome='fail')))
        self.assertNotEqual(fingerprint,history.batch_evidence(self.folder,self.rec))

    def test_busy_reader_never_writes_a_completion_marker(self):
        with (self.folder/'case-history.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            history.reconcile(self.records)
            self.assertFalse((self.folder/'case-history-sync.json').exists())
        history.reconcile(self.records)
        self.assertTrue((self.folder/'case-history-sync.json').is_file())

    def test_cached_final_state_can_recover_missing_history_without_slurm(self):
        self.history.unlink()
        (self.folder/'slurm-final.json').write_text('{"state":"COMPLETED"}')
        with mock.patch.object(history.subprocess,'check_output',side_effect=AssertionError('unexpected scheduler call')):
            history.reconcile(self.records)
        self.assertTrue(self.history.exists())

    def test_diagnosis_uses_late_confirmed_rtl_result(self):
        row=dict(stages=['PASS','PASS','PASS'],result='PASS')
        table=[(['PASS','PASS','UNRUN'],'old summary',{})]
        result=run_diagnosis.batch_case(row,table,None)
        self.assertEqual(result['dut'],run_diagnosis.YES)
        self.assertEqual(result['reason'],'')
