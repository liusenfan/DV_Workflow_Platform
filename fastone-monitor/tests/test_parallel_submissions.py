"""Exercise the real submission and batch wrapper with temporary Git trees and a stand-in for sbatch."""
import concurrent.futures
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

BASE = Path(__file__).resolve().parents[1]
if os.name == 'posix':
    sys.path.insert(0, str(BASE))
    import session


@unittest.skipUnless(os.name == 'posix' and shutil.which('rsync'), 'Fastone uses POSIX and rsync')
class ParallelSubmissionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.jobs = self.root / 'jobs'
        self.dv = self.root / 'dv_bachcore'
        self.rtl = self.root / 'ai_core_50p_temp'
        for repo in (self.dv, self.rtl):
            subprocess.run(['git', 'init', '-q', str(repo)], check=True)
            (repo/'input').write_text('committed')
        scripts = self.dv/'st/pre_sim/generator/script'
        scripts.mkdir(parents=True)
        lists = self.dv/'st/bach_dv/rsim/case_lst'
        lists.mkdir(parents=True)
        (lists/'source.lst').write_text('published case list')
        sim = scripts/'cgen'
        sim.write_text(
            '#!/bin/sh\nset -eu\n'
            'test "$1" = sim_batch\ntest "$2" = smoke\ntest "$3" = rsim=rsim_team\n'
            'test "$(pwd -P)" = "$(cd "$LOCAL/dv_bachcore" && pwd -P)"\n'
            'test "$(cat input)" = "local edit"\ntest "$(cat new_input)" = "untracked input"\n'
            'test "$(cat "$LOCAL/ai_core_50p_temp/input")" = "rtl edit"\n'
            'test "$(cat st/bach_dv/rsim_team/env_cfg/job.cfg)" = "local config"\n'
            'test ! -e st/bach_dv/rsim_team/sim_batch/previous\n'
            'printf %s "$SLURM_JOB_ID" > st/bach_dv/rsim_team/case_lst/source.lst\n'
            'mkdir -p st/bach_dv/rsim_team/sim_batch\n'
            'printf %s "$SLURM_JOB_ID" > st/bach_dv/rsim_team/sim_batch/output\n'
            'pwd -P > "$CGEN_W3_JOB_DIR/test-workspace"\n', encoding='utf8')
        sim.chmod(0o755)
        (scripts/'test_cli.py').write_text(
            'class Config:\n    def batch_scene_entries(self, name): return []\n'
            'def load_cgen_config(required=True): return Config()\n')
        for repo in (self.dv, self.rtl):
            subprocess.run(['git','add','.'], cwd=str(repo), check=True)
            subprocess.run(['git','-c','user.name=Fixture','-c','user.email=test@invalid.example',
                            'commit','-qm','initial'], cwd=str(repo), check=True)
        (self.dv/'input').write_text('local edit')
        (self.dv/'new_input').write_text('untracked input')
        (self.rtl/'input').write_text('rtl edit')
        named = self.dv/'st/bach_dv/rsim_team'
        (named/'env_cfg').mkdir(parents=True)
        (named/'env_cfg/job.cfg').write_text('local config')
        (named/'case_lst').symlink_to(lists, target_is_directory=True)
        (named/'sim_batch').mkdir()
        (named/'sim_batch/previous').write_text('unrelated active run')
        self.calls = {}
        self.patch(session, 'REGRESSIONS', self.jobs)
        self.patch(session.reg_options, 'workspace', lambda spec: self.dv)
        self.patch(session.reg_options, 'partitions', lambda: [dict(name='compute', maxCores=64)])
        self.patch(session.reg_options, 'inputs', lambda *args: dict(
            cases=['one'], batches=['smoke'], batch={'run': 2, 'sim': 2}, batchRoute={}))

    def patch(self, module, key, value):
        p = patch.object(module, key, value)
        p.start()
        self.addCleanup(p.stop)

    def submit(self, rid):
        req = dict(request=rid, repo=str(self.dv), mode='sim_batch', name='smoke', rsim='rsim_team', cores=2)
        return session.submit_regression(req)

    def sbatch(self, args, cwd, **kwargs):
        self.assertEqual(Path(args[0]).name, 'fastone-submit')
        rid = next(arg[len('--comment=w3-'):] for arg in args if arg.startswith('--comment=w3-'))
        self.assertNotIn(rid, self.calls)
        self.calls[rid] = (args, cwd)
        return subprocess.CompletedProcess(args, 0, stdout=str(int(rid[0], 16)+100), stderr='')

    def test_parallel_batches_and_idempotent_submission(self):
        ids = ['a'*32, 'b'*32]
        with patch.object(session.subprocess, 'run', side_effect=self.sbatch):
            with concurrent.futures.ThreadPoolExecutor(3) as pool:
                rows = list(pool.map(self.submit, [ids[0], ids[1], ids[0]]))
        self.assertEqual(sorted(status for status, _ in rows), [200, 201, 201])
        self.assertEqual(set(self.calls), set(ids))
        for args, _ in self.calls.values():
            self.assertFalse(any(s.startswith('--dependency') for s in args))
            self.assertIn('--cpus-per-task=2', args)

        def simulate(rid):
            args, cwd = self.calls[rid]
            wrapper = next(s[len('--wrap='):] for s in args if s.startswith('--wrap='))
            job = json.loads((self.jobs/rid/'receipt.json').read_text())['job']
            env = dict(os.environ, SLURM_JOB_ID=job, SLURM_CPUS_ON_NODE=str(len(os.sched_getaffinity(0))))
            run = subprocess.run(['/bin/sh','-c',wrapper], cwd=cwd, env=env, stdout=subprocess.PIPE,
                                 stderr=subprocess.STDOUT, universal_newlines=True, timeout=45)
            self.assertEqual(run.returncode, 0, run.stdout)
            folder = self.jobs/rid
            working = Path((folder/'test-workspace').read_text().strip())
            self.assertIn(folder, working.parents)
            self.assertEqual((working/'st/bach_dv/rsim_team/sim_batch/output').read_text(), job)
            self.assertIn('+local edit', (folder/'dv.patch').read_text())
            self.assertIn('+rtl edit', (folder/'rtl.patch').read_text())
            self.assertEqual(json.loads((folder/'case-history.json').read_text())['rsim'], 'rsim_team')
            return working

        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            first, second = pool.map(simulate, ids)
        self.assertNotEqual(first, second)
        self.assertFalse((self.dv/'st/bach_dv/rsim_team/sim_batch/output').exists())
        self.assertEqual((self.dv/'st/bach_dv/rsim/case_lst/source.lst').read_text(), 'published case list')

    def test_other_entry_points_request_resources_immediately(self):
        common = dict(repo=str(self.dv), cores=2, name='one', mode='sim')
        runner = BASE/'intranet'
        with patch.object(session.subprocess, 'run', side_effect=self.sbatch):
            single = session.submit_regression(dict(common, request='c'*32))
            git_batch = session.submit_regression(dict(common, request='d'*32, mode='sim_batch', name='smoke'),
                                                  runner_dir=runner, git=dict(dv='0'*40, rtl='0'*40))
            case_target = dict(path='st/pre_sim/test/test_scene.lst', kind='scene', name='one')
            one_click = session.submit_regression(dict(common, request='e'*32), case_target, runner)
        self.assertTrue(all(status == 201 for status, _ in (single, git_batch, one_click)))
        for args, _ in self.calls.values():
            self.assertFalse(any(s.startswith('--dependency') for s in args))

    def test_recover_existing_receipt_with_legacy_name(self):
        import hashlib
        import time
        rid = 'a'*32
        folder = self.jobs/rid
        folder.mkdir(parents=True)
        name = 'bach-local-' + hashlib.sha256(str(self.dv).encode()).hexdigest()[:12]
        record = dict(request=rid, user=session.m.OWNER, repo=str(self.dv), time=int(time.time()))
        def queue(args, timeout):
            self.assertIn(name, args)
            return '123|{}|{}|w3-{}'.format(session.m.OWNER, name, rid)
        with patch.object(session.m, 'command', side_effect=queue):
            self.assertEqual(session.recover_job(folder, record)['job'], '123')


if __name__ == '__main__':
    unittest.main()
