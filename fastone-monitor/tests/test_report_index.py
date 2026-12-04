import ast,json,tempfile,types,unittest
from pathlib import Path

class ReportIndexTest(unittest.TestCase):
    def test_metadata_does_not_query_task_state(self):
        import re
        source=Path(__file__).resolve().parents[1]/'intranet'/'agent.py'
        function=next(n for n in ast.parse(source.read_text()) .body if isinstance(n,ast.FunctionDef) and n.name=='report_index')
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);rid='a'*32;(root/rid).mkdir();(root/rid/'report.id').write_text('b'*64)
            session=types.SimpleNamespace(REGRESSIONS=root,m=types.SimpleNamespace(OWNER='alice'),
                recent_regressions=lambda limit:[dict(request=rid,user='alice'),dict(request='../bad',user='alice')],
                w3_reports=types.SimpleNamespace(catalog=lambda:[dict(id='b'*64)]))
            scope=dict(session=session,re=re,coverage_table=lambda key:dict(columns=[],rows=[]))
            module=ast.Module(body=[function]);exec(compile(module,'report_index','exec'),scope)
            data=scope['report_index']();self.assertEqual(data['rows'],[dict(request=rid,report='b'*64)])
            self.assertEqual(len(data['archives']),1);self.assertNotIn('state',data['rows'][0]);self.assertNotIn('result',data['rows'][0])

if __name__=='__main__':unittest.main()
