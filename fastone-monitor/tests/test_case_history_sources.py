"""Isolated source-attribution tests using CGen's Scene, sim_only and event formats."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

if os.name=='posix':
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    import case_history as history


@unittest.skipUnless(os.name=='posix','The account-private history service runs on Fastone')
class CaseSources(unittest.TestCase):
    name='packet_test'
    scene='st/pre_sim/test/path/sample/scene.lst'
    listing='st/pre_sim/test/native/rsim/case_lst/manual.lst'

    def setUp(self):
        self.native=dict(kind='native',env='rvcore_dv',lst='manual.lst',rsim='rsim',path=self.listing)
        self.ctx=dict(scenes={self.name:dict(kind='scene',mode='normal',path=self.scene)},
                      nativeSources={self.name:[self.native]})

    def resolve(self,command='',ctx=None,rec=None,**values):
        row=dict(name=self.name,command=command,scene=dict(path=self.scene))
        row.update(values)
        source=history.case_source(row,self.ctx if ctx is None else ctx,rec or {})
        return row['sourceKind'],source.get('path'),row.get('case_name')

    def test_same_name_executes_under_each_actual_definition(self):
        self.assertEqual(self.resolve('cgen sim packet_test sseed=111'),('scene',self.scene,None))
        cmd='cgen sim_only rvcore_dv packet_test lst=manual.lst'
        self.assertEqual(self.resolve(cmd),('native',self.listing,None))
        self.assertEqual(self.resolve(cmd.replace('manual','wrong')),('unresolved',None,None))
        self.assertEqual(self.resolve(cmd+' rsim=rsim_other'),('unresolved',None,None))
        self.native['path']='st/rvcore_dv/rsim/case_lst/manual.lst'
        self.assertEqual(self.resolve(cmd),('native',self.native['path'],None))

    def test_event_and_synthetic_command_require_unambiguous_input(self):
        self.assertEqual(self.resolve(env='rvcore_dv'),('native',self.listing,None))
        self.assertEqual(self.resolve(env='bach_dv'),('scene',self.scene,None))
        self.assertEqual(self.resolve(),('unresolved',None,None))
        self.assertEqual(self.resolve('cgen sim packet_test',env='rvcore_dv',stages=['-','-','PASS']),
                         ('native',self.listing,None))
        self.assertEqual(self.resolve(ctx={'scenes':self.ctx['scenes']},env='rvcore_dv'),
                         ('unresolved',None,None))
        self.assertEqual(self.resolve('cgen sim_only rvcore_dv packet_test lst=manual.lst',
                                     ctx={'scenes':self.ctx['scenes']}),('unresolved',None,None))
        self.assertEqual(self.resolve('cgen sim packet_test',name='packet_test_run_2'),
                         ('scene',self.scene,self.name))

    def test_explicit_native_single_has_its_own_source_without_a_batch_snapshot(self):
        target=dict(self.native,name=self.name)
        self.assertEqual(self.resolve('case-run single packet_test '+self.listing,ctx={},
                                     rec=dict(caseTarget=target)),('native',self.listing,None))

    def test_generated_legacy_record_without_snapshot_can_use_unique_scene_catalog_entry(self):
        self.assertEqual(self.resolve('cgen sim packet_test gseed=1 sseed=2',ctx={}),('scene',None,None))
        self.assertEqual(self.resolve('cgen sim packet_test',ctx={},stages=['PASS','PASS','PASS']),
                         ('scene',None,None))
        self.assertEqual(self.resolve('cgen sim packet_test sseed=2',ctx={},stages=['-','-','PASS']),
                         ('unresolved',None,None))
        self.ctx['scenes'][self.name]['path']='st/other/scene.lst'
        self.assertEqual(self.resolve('cgen sim packet_test gseed=1'),('unresolved',None,None))

    def test_read_and_recollect_old_single_and_pre_dut_fallback(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)
            rec=dict(job='123',request=folder.name,time=42,repo=temp,command='cgen sim '+self.name)
            row=dict(name=self.name,result='PASS',reason='',command=rec['command'],scene=dict(path=self.scene))
            archive=folder/'case-history.json'
            history.atomic(archive,dict(job=rec['job'],request=folder.name,kind='单跑',rows=[row]))
            diagnostic=Mock()
            diagnostic.resolve.return_value={}
            diagnostic.json_file.return_value={}
            import execution_facts
            with patch.object(history,'receipts',return_value=[(folder,rec)]), patch.object(history,'sync_history'), \
                    patch.object(execution_facts.rd,'resolve',side_effect=lambda *a,**k:diagnostic.resolve.return_value):
                def current():
                    stored=next(history.history_files())[1]['rows'][0]
                    return stored['sourceKind'],stored['scene'].get('path'),stored['result']
                self.assertEqual(current(),('scene',self.scene,'PASS'))
                history.collect(folder,rec)
                self.assertEqual(current(),('scene',self.scene,'PASS'))
                archive.unlink()
                rec.update(command='case-run single '+self.name+' '+self.listing,
                           caseTarget=dict(self.native,name=self.name))
                diagnostic.resolve.return_value=dict(verdict='FAIL',cases=[])
                self.assertEqual(current(),('native',self.listing,'FAIL'))
                rec.pop('caseTarget')
                rec['command']='cgen sim '+self.name
                self.assertEqual(current(),('scene',None,'FAIL'))

    def test_freezes_batch_simulation_list_identity_and_all_filters(self):
        with tempfile.TemporaryDirectory() as loc:
            repo=Path(loc)
            path=repo/self.listing
            path.parent.mkdir(parents=True)
            path.write_text('- case_name = packet_test\n- case_name = generated\n')
            target=dict(dv='rvcore_dv',lst='manual.lst',rsim='rsim',path=str(path))
            cli=Mock()
            cli.parse_case_blocks.return_value=path.read_text().splitlines()
            cli.case_block_name.side_effect=lambda line:line.split()[-1]
            named=history.batch_native_sources(repo,[target],cli)
            self.assertEqual(set(named),{self.name,'generated'})
            self.assertEqual(named[self.name][0]['path'],self.listing)
            plan=dict(manual=[dict(case=self.name,source=self.listing,dv='rvcore_dv')])
            self.assertEqual(list(history.batch_native_sources(repo,[target],cli,plan)),[self.name])
            self.assertEqual(history.batch_native_sources(repo,[],cli),{})


if __name__=='__main__':
    unittest.main()
