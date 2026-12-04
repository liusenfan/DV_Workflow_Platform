"""Run one source-qualified Case with its own Slurm allocation and DV work tree."""
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import socket
import subprocess
import sys
import tempfile
import time

from case_sources import CASE_ROOTS, definitions
from regression_options import private_checkout


def bind_job_cpus():
    """Fastone allocates CPUs with cons_tres but its task/none plugin does not pin them."""
    allowed = os.sched_getaffinity(0)
    count = int(os.environ['SLURM_CPUS_ON_NODE'])
    if len(allowed) > count:
        job = os.environ['SLURM_JOB_ID']
        node = os.environ.get('SLURMD_NODENAME') or socket.gethostname().split('.')[0]
        details = subprocess.check_output(['scontrol', 'show', 'job', '-dd', job], timeout=8).decode()
        match = re.search(r'\bNodes=' + re.escape(node) + r'\s+CPU_IDs=([\d,-]+)(?=\s|$)', details)
        if not match:
            raise ValueError('Slurm 未返回本作业在 {} 上分配的 CPU。'.format(node))
        slots = []
        for part in match[1].split(','):
            first, _, last = part.partition('-')
            slots.extend(range(int(first), int(last or first) + 1))
        if len(slots) != count:
            raise ValueError('Slurm 的 CPU 编号与本作业分配数量不一致。')
        # scontrol reports abstract slots. Convert hwloc processing units to OS CPU IDs.
        physical = subprocess.check_output(
            ['hwloc-calc', '--physical-output', '--intersect', 'PU'] + ['PU:{}'.format(i) for i in slots],
            timeout=8).decode().strip()
        cpus = {int(i) for i in physical.split(',')}
        if len(cpus) != count or not cpus <= allowed:
            raise ValueError('分配到的 CPU 与当前节点的进程亲和性不一致。')
        os.sched_setaffinity(0, cpus)
    actual = sorted(os.sched_getaffinity(0))
    print('Case Linux CPU affinity: '+','.join(map(str, actual)), flush=True)


def select(repo, rel, name):
    if (not isinstance(rel, str) or not any(rel.startswith(root + '/') for root in CASE_ROOTS) or '/demo_test/' in rel or not re.fullmatch(r'(?:[\w.-]+/)+[\w.-]+\.lst', rel)
            or any(p in ('.', '..') for p in rel.split('/'))
            or not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', name)):
        raise ValueError('Case 名称或定义路径无效。')
    source = repo / rel
    if source.resolve() != source or not source.is_file():
        raise ValueError('个人工作区中找不到所选定义文件。')
    raw = source.read_bytes()
    row = next((d for d in definitions(rel, raw.decode('utf-8-sig', 'replace')) if d['name'] == name), None)
    if not row:
        raise ValueError('个人工作区的这份清单中没有所选 Case。')
    target = dict(row, path=rel, sha=hashlib.sha256(raw).hexdigest())
    if row['kind'] == 'native':
        if rel.startswith(('st/bach_dv/rsim/case_lst/', 'st/rvcore_dv/rsim/case_lst/')):
            sim = repo.joinpath(*Path(rel).parts[:3])
        elif source.parent.name == 'case_lst':
            sim = source.parent.parent
        elif rel == 'st/rv32imca_rvtest/rvtest_support/rvtest.lst':
            sim = repo / 'st/rvcore_dv/rsim'
        else:
            raise ValueError('该清单未配置单跑环境。')
        if not (sim / 'env_cfg/single.cfg').is_file():
            raise ValueError('个人工作区缺少所选环境的 env_cfg/single.cfg。')
        target['sim'] = str(sim.relative_to(repo))
    return target


def run(repo, target, cli):
    name = target['name']
    source = repo / target['path']
    if target['kind'] == 'scene':
        # command_sim uses find_case for generation, publishing and RTL dispatch.
        # Scope all three lookups to the selected manifest within this process.
        _, cases = cli.catalog_paths([str(source)])
        cli.find_case = cases.__getitem__
        return cli.command_sim([name])
    sim = repo / target['sim']
    lists = sim / 'case_lst'
    temp = None
    try:
        if source.parent != lists:
            with tempfile.NamedTemporaryFile(dir=str(lists), prefix='w3_single_', suffix='.lst', delete=False) as out:
                temp = Path(out.name)
                out.write(source.read_bytes())
        entry = dict(dv=sim.parent.name, rsim=sim.name, sim_dir=str(sim), lst=(temp or source).name)
        if target['sim'] in ('st/rvcore_dv/rsim', 'st/bach_dv/rsim'):
            return cli.run_registered_case(entry, name)
        started = time.time()
        subprocess.run([sys.executable, str(repo / 'verify_tools/script/regression'), 'cmd=single',
                        'case=' + name, 'lst=' + entry['lst']], cwd=str(sim), check=True)
        cli.scene_flow.verify_single_result(str(sim / 'sim_single'), started, target['sim'])
        return 0
    finally:
        if temp is not None:
            temp.unlink()


if __name__ == '__main__':
    folder = Path(os.environ['CGEN_W3_JOB_DIR'])
    receipt = json.loads((folder / 'receipt.json').read_text())
    target = receipt['caseTarget']
    stage = '作业资源分配'
    try:
        if sys.argv[1:] != ['--run']:
            os.umask(0o077)
            bind_job_cpus()
            stage = '工作区准备'
            root = Path(tempfile.mkdtemp(prefix='work-', dir=str(folder)))
            repo = private_checkout(Path(receipt['repo']), root)
            stage = '环境加载'
            env = dict(os.environ, LOCAL=str(repo.parent), PYTHONDONTWRITEBYTECODE='1')
            bootstrap = 'source {}\nif ($status != 0) exit 125\nexec python3 -B {} --run'.format(
                shlex.quote(str(repo/'st/bach_dv/env_setup.sh')), shlex.quote(str(Path(__file__).resolve())))
            code = subprocess.call(['/bin/csh', '-f', '-c', bootstrap], cwd=str(repo), env=env)
            if code == 125:
                raise ValueError('无法加载单 Case 私有工作区的仿真环境。')
            sys.exit(code if code >= 0 else 128-code)
        stage = '环境加载'
        repo = Path(os.environ['BACH_DV_REPO']).resolve()
        if repo.parent.parent != folder or repo != Path.cwd():
            raise ValueError('仿真环境没有指向本任务的私有工作区。')
        stage = 'Case 定义校验'
        if select(repo, target['path'], target['name']) != target:
            raise ValueError('排队期间定义文件已变化，请核对源码后重新提交。')
        stage = '环境加载'
        sys.path.insert(0, str(repo / 'st/pre_sim/generator/script'))
        import test_cli
        if receipt.get('simulation'):
            import sim_policy
            sim_policy.install(repo,folder)
        stage = target.get('sim', 'CGen')
        code = run(repo, target, test_cli)
        if target['kind'] == 'scene':
            sys.exit(code)
        if code:
            raise ValueError('仿真退出码 {}'.format(code))
        result, reason = 'PASS', ''
    except Exception as exc:
        result, reason = 'FAIL', str(exc)
    print('CGEN RESULT: {}\n====================\nCase: {}\nStage: {}\nReason: {}'.format(
        result, target['name'], stage, reason))
    sys.exit(int(result == 'FAIL'))
