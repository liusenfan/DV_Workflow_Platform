"""Isolated launch-contract checks: never invokes Git, Slurm or a simulation."""
import ast
import re
import unittest
import fcntl
import json
import shlex
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace


class DailyCores(unittest.TestCase):
    def setUp(self):
        source = Path(__file__).resolve().parents[1] / 'intranet/agent.py'
        if not source.exists():
            source = Path(__file__).with_name('agent.py')
        tree = ast.parse(source.read_text())
        function = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'launch_git_regression')
        self.config = dict(batch=dict(run_batch_proc=2, sim_batch_proc=4))
        self.captured = []
        self.policies = []
        def submit(request, **kwargs):
            self.captured.append(request)
            self.policies.append(kwargs['git'].get('cgenConcurrency'))
            return 200, request
        options = SimpleNamespace(inputs=lambda *a: self.config, git_plan=lambda *a: self.config,
            daily_git_plan=lambda *a, **k: dict(self.config, freshness={}),
            partitions=lambda: [dict(name='compute', maxCores=32)])
        self.options = options
        namespace = dict(session=SimpleNamespace(reg_options=options, submit_regression=submit),
                         re=re, Path=Path, __file__=str(source), freshness_check=lambda *a: 'c'*64,
                         VersionConfirmationRequired=ValueError)
        # Compile the existing function in isolation; do not import the agent server.
        module = ast.parse('')
        module.body = [function]
        exec(compile(module, str(source), 'exec'), namespace)
        self.launch = namespace['launch_git_regression']
        self.body = dict(mode='daily', action='submit', name='smoke', dv='a'*40, rtl='b'*40,
                         refs=dict(dv='HEAD', rtl='HEAD'), check='c'*64, request='d'*32)

    def test_explicit_allocation_reaches_submit(self):
        for cores in (1, 2, 4, 8, 16, 64):
            status, req = self.launch(Path('/isolated/dv_bachcore'), dict(self.body, cores=cores))
            self.assertEqual((status, req['cores'], req['partition']), (200, cores, 'compute'))
            self.assertEqual(self.policies[-1],dict(policy='allocation-v1',run_batch_proc=cores,sim_batch_proc=cores))

    def test_fixed_two_core_default_and_full_unchanged(self):
        self.assertEqual(self.launch(Path('/isolated'), self.body)[1]['cores'], 2)
        self.assertEqual(self.launch(Path('/isolated'), dict(self.body, mode='full', name='all', cores=16))[1]['cores'], 4)
        for minimum in (1,2):
            self.config['batch']=dict(run_batch_proc=minimum,sim_batch_proc=minimum)
            self.assertEqual(self.launch(Path('/isolated'), self.body)[1]['cores'], 2)

    def test_invalid_allocations_do_not_submit(self):
        for cores in (None, True, '8', 8.5, 0, -1, 65):
            with self.subTest(cores=cores), self.assertRaises(ValueError):
                self.launch(Path('/isolated'), dict(self.body, cores=cores))
        self.assertEqual(self.captured, [])

    def test_daily_and_full_forward_all_simulation_settings(self):
        policy=dict(proc=3,wave=1,cov=0,maxQuit=5,verbosity='UVM_HIGH',vcsLog=0,covDutPath='tb_top.u_bach_core')
        for mode,name in [('daily','smoke'),('full','all')]:
            status,req=self.launch(Path('/isolated'),dict(self.body,mode=mode,name=name,cores=8,simulation=policy))
            self.assertEqual((status,req['cores'],req['mode'],req['name']),(200,8,'sim_batch',name))
            self.assertEqual(req['simulation'],policy)
            self.assertEqual(req['rsim'],'rsim_w3')
            self.assertEqual(self.launch(Path('/isolated'),dict(self.body,mode=mode,name=name,simulation=dict(proc='allocation')))[1]['cores'],2)
        # With a workbench override, the project's PROC=4 no longer forces four allocated cores.
        self.assertEqual(self.launch(Path('/isolated'),dict(self.body,mode='full',name='all',cores=1,simulation=dict(proc=1)))[1]['cores'],1)
        count=len(self.captured)
        for cores in (None,True,'8',8.5,0,-1,65):
            with self.subTest(cores=cores),self.assertRaises(ValueError):
                self.launch(Path('/isolated'),dict(self.body,mode='full',name='all',cores=cores,simulation=policy))
        self.assertEqual(len(self.captured),count)

    def test_preview_limits_from_locked_config_and_partition(self):
        for mode in ('daily','full'):
            _, plan = self.launch(Path('/isolated'), dict(self.body, mode=mode,action='preview'))
            self.assertEqual(plan['resources'], dict(partition='compute', minCores=1, maxCores=32,concurrencyLinked=True))
        self.options.partitions = lambda: []
        for mode in ('daily','full'):
            with self.assertRaises(ValueError):
                self.launch(Path('/isolated'), dict(self.body, mode=mode,action='preview'))

    def test_real_submit_function_builds_exact_cpu_argument(self):
        source = Path(__file__).resolve().parents[1] / 'session.py'
        if not source.exists():
            source = Path(__file__).with_name('session.py')
        tree = ast.parse(source.read_text())
        module = ast.parse('')
        module.body = [next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'submit_regression')]
        captured = []
        def capture_command(cmd, **kwargs):
            captured.append(cmd)
            return SimpleNamespace(stdout='123456\n', stderr='', returncode=0)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            options = SimpleNamespace(SINGLE_CORES=1, DEFAULT_PARTITION='compute', NAME=re.compile(r'\w+'),
                workspace=lambda spec: root/'dv_bachcore', partitions=lambda: [dict(name='compute',maxCores=32)],
                inputs=lambda *a: dict(batchRoute={}, batches=['smoke'], batch=dict(run_batch_proc=2,sim_batch_proc=2)),
                __file__=str(source), definitions=lambda: None)
            namespace = dict(reg_options=options, re=re, REGRESSIONS=root/'jobs', ROOT=root,
                Path=Path, json=json, fcntl=fcntl, time=time, shlex=shlex, sys=sys,
                m=SimpleNamespace(OWNER='isolated'), case_history=SimpleNamespace(__file__=str(source)),
                w3_reports=SimpleNamespace(__file__=str(source)),
                case_progress=SimpleNamespace(__file__=str(source)),
                save_regression=lambda path,data: path.write_text(json.dumps(data)),
                subprocess=SimpleNamespace(run=capture_command,DEVNULL=-3,PIPE=-1,TimeoutExpired=TimeoutError))
            exec(compile(module,str(source),'exec'),namespace)
            request=dict(request='a'*32,mode='sim_batch',name='smoke',repo='/isolated/dv_bachcore',cores=8,partition='compute')
            status,receipt=namespace['submit_regression'](request,git=dict(dv='b'*40,rtl='c'*40))
            self.assertEqual(status,201)
            self.assertEqual(receipt['cores'],8)
            self.assertIn('--cpus-per-task=8',captured[0])
            status,_=namespace['submit_regression'](dict(request,cores=4),git=dict(dv='b'*40,rtl='c'*40))
            self.assertEqual(status,409)
            status,_=namespace['submit_regression'](dict(request,request='d'*32,cores=33))
            self.assertEqual(status,400)
            self.assertEqual(len(captured),1)
            helper=source.with_name('cgen_parallel.py')
            (root/'cgen_parallel.py').write_bytes(helper.read_bytes())
            linked=dict(dv='b'*40,rtl='c'*40,daily={'refs':{}},cgenConcurrency=dict(policy='allocation-v1',run_batch_proc=1,sim_batch_proc=1))
            status,receipt=namespace['submit_regression'](dict(request,request='e'*32,cores=1),git=linked)
            self.assertEqual(status,201)
            self.assertIn('--cpus-per-task=1',captured[-1])
            self.assertIn('cgen_parallel.py',captured[-1][-1])
            self.assertEqual((root/'jobs'/('e'*32)/'cgen_parallel.py').read_bytes(),helper.read_bytes())
            status,_=namespace['submit_regression'](dict(request,request='f'*32,cores=2),git=linked)
            self.assertEqual(status,400)
            import sim_policy
            namespace['sim_policy']=sim_policy
            policy=dict(wave=1,cov=0,maxQuit=3)
            status,receipt=namespace['submit_regression'](dict(request,request='9'*32,cores=1,simulation=policy))
            self.assertEqual(status,201)
            self.assertEqual(receipt['simulation']['maxQuit'],3)
            self.assertIn('sim_policy.py',captured[-1][-1])
            self.assertEqual((root/'jobs'/('9'*32)/'sim_policy.py').read_bytes(),Path(sim_policy.__file__).read_bytes())
            count=len(captured)
            status,_=namespace['submit_regression'](dict(request,request='8'*32,cores=2,simulation=dict(proc=4)))
            self.assertEqual(status,400);self.assertEqual(len(captured),count)
            status,receipt=namespace['submit_regression'](dict(request,request='8'*32,cores=8,simulation=dict(proc=2)))
            self.assertEqual(status,201);self.assertEqual(receipt['simulation']['proc'],2)
            self.assertIn('--cpus-per-task=8',captured[-1])

    def test_runtime_uses_actual_allocation_after_pending_resize(self):
        source=Path(__file__).resolve().parents[1]/'cgen_parallel.py'
        if not source.exists():source=Path(__file__).with_name('cgen_parallel.py')
        scope={'__name__':'isolated'}
        exec(compile(source.read_text(),str(source),'exec'),scope)
        record=dict(cores=8,git=dict(daily={'refs':{}},cgenConcurrency=dict(policy='allocation-v1',run_batch_proc=8,sim_batch_proc=8)))
        original=dict(run_batch_proc=2,sim_batch_proc=2,allow_partial_gen=1)
        for actual in (1,2,4,8,16):
            result=scope['effective_config'](record,original,actual)
            self.assertEqual(result,dict(run_batch_proc=actual,sim_batch_proc=actual,allow_partial_gen=1))
        self.assertEqual(original['run_batch_proc'],2)
        for actual in (0,65,True,'4'):
            with self.assertRaises(ValueError):scope['effective_config'](record,original,actual)


if __name__ == '__main__':
    unittest.main()
