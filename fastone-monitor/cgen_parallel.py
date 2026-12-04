"""Workbench-owned launcher: override CGen concurrency without editing the checkout."""
import hashlib
import json
import os
from pathlib import Path
import shlex
import sys
import time


def effective_config(record, original, allocated):
    policy = record.get('git', {}).get('cgenConcurrency', {})
    requested = record.get('cores')
    if (policy.get('policy') != 'allocation-v1' or not record.get('git', {}).get('daily')
            or type(requested) is not int or not 1 <= requested <= 64
            or any(type(policy.get(k)) is not int or policy[k] != requested
                   for k in ('run_batch_proc', 'sim_batch_proc'))):
        raise ValueError('Invalid daily Git concurrency contract')
    if type(allocated) is not int or not 1 <= allocated <= 64:
        raise ValueError('Missing or invalid Slurm CPU allocation')
    result = dict(original)
    result.update(run_batch_proc=allocated, sim_batch_proc=allocated)
    return result


def main():
    directory = Path(__file__).resolve().parent
    if Path(os.environ.get('CGEN_W3_JOB_DIR', '')).resolve() != directory:
        raise ValueError('Launcher must run from its own archived job directory')
    record = json.loads((directory / 'receipt.json').read_text())
    repo = directory / Path(record['repo']).name
    design = directory / 'ai_core_50p_temp'
    scripts = repo / 'st/pre_sim/generator/script'
    if sys.argv[1:] != ['--ready']:
        if sys.argv[1:]:
            raise ValueError('Unexpected launcher arguments')
        setup = repo / 'st/bach_dv/env_setup.sh'
        command = 'source {}; exec {}'.format(shlex.quote(str(setup)), ' '.join(
            shlex.quote(x) for x in (sys.executable, '-B', str(Path(__file__).resolve()), '--ready')))
        os.execv('/bin/csh', ['/bin/csh', '-f', '-c', command])
    if (Path(os.environ.get('VERIFY_REPO', '')).resolve() != repo.resolve()
            or Path(os.environ.get('PROJ_ROOT', '')).resolve() != design.resolve()):
        raise ValueError('CGen environment does not point to the locked private DV/RTL checkout')
    sys.path.insert(0, str(scripts))
    import cgen_compute
    import test_cli
    allocated = int(os.environ.get('SLURM_CPUS_PER_TASK', '0'))
    original = test_cli.load_cgen_config(required=True).batch_config()
    config = effective_config(record, original, allocated)
    # Validate actual ownership, node, allocation and cgroup before recording an effective policy.
    cgen_compute._allocation(allocated)
    cli = shlex.split(record['command'])
    if len(cli) not in (3, 4) or cli[:2] != ['cgen', 'sim_batch']:
        raise ValueError('Only daily sim_batch supports linked concurrency')
    test_cli.parse_batch_command(cli[2:], 'sim_batch')
    evidence = dict(policy='allocation-v1', job=os.environ['SLURM_JOB_ID'], time=int(time.time()),
                    requestedCores=record['cores'], allocatedCores=allocated,
                    original=original, effective=config,
                    dv=record['git']['dv'], rtl=record['git']['rtl'],
                    sources={name: hashlib.sha256((scripts/name).read_bytes()).hexdigest()
                             for name in ('cgen_compute.py', 'test_cli.py', 'cgen_config.py')})
    (directory / 'cgen-concurrency.json').write_text(json.dumps(evidence, indent=2)+'\n')
    print('WORKBENCH CGEN CONCURRENCY: job={} allocated={} run_batch_proc={} sim_batch_proc={} (runtime override; source unchanged)'.format(
        evidence['job'], allocated, config['run_batch_proc'], config['sim_batch_proc']), flush=True)
    return cgen_compute.dispatch(test_cli, cli[2:], str(scripts/'cgen'), config,
                                 command_name='sim_batch', worker_entry='sim_batch')


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print('WORKBENCH CGEN launcher failed: {}'.format(error), file=sys.stderr, flush=True)
        sys.exit(2)
