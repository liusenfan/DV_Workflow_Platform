"""Publish only the personal-agent runtime from the private deployment."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile


CORE_FILES = ('monitor.py', 'session.py', 'w3_reports.py', 'execution_facts.py', 'case_history.py',
              'run_diagnosis.py', 'failure_analysis.py', 'project_bugs.py',
              'regression_options.py', 'cgen_parallel.py', 'case_progress.py', 'sim_policy.py', 'index.html', 'fastone-submit')
APP_FILES = ('fastone-bind', 'environment_agent_runtime.py', 'environment_manager.py', 'environment_check.py', 'agent.py',
             'case_runner.py', 'case_sources.py', 'scene_development.py', 'job_view.py','history_evidence.py','storage_agent.py')


def checked_directory(folder):
    info = folder.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise ValueError('Unsafe published agent directory: {}'.format(folder))


def publish(core, app, public):
    try:
        public.mkdir(mode=0o755)
    except FileExistsError:
        pass
    else:
        public.chmod(0o755)
    checked_directory(public)
    if stat.S_IMODE(public.lstat().st_mode) != 0o755:
        raise ValueError('The public sampler directory must have mode 0755')
    files = {}
    digest = hashlib.sha256()
    for directory, names in ((core, CORE_FILES), (app, APP_FILES)):
        for name in names:
            source = directory / name
            if not stat.S_ISREG(source.lstat().st_mode):
                raise ValueError('Expected an ordinary source file: {}'.format(source))
            files[name] = source.read_bytes()
            digest.update(name.encode('ascii') + b'\x00' + hashlib.sha256(files[name]).digest())
    release = public / ('agent-' + digest.hexdigest()[:32])
    # Build a complete revision before switching the stable user command.
    with tempfile.TemporaryDirectory(prefix='.publish-agent-', dir=str(public)) as temp:
        staging = Path(temp)
        if not release.exists():
            contents = staging / 'contents'
            contents.mkdir()
            for name, data in files.items():
                path = contents / name
                path.write_bytes(data)
                path.chmod(0o755 if name in ('fastone-bind', 'fastone-submit') else 0o644)
            manifest=dict(protocol=1,release=release.name,files={name:hashlib.sha256(data).hexdigest() for name,data in files.items()},
                          notes=['个人环境诊断与 Git 状态','执行端网页更新、失败回退和自动恢复'])
            (contents/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False))
            (contents/'manifest.json').chmod(0o644)
            (contents / 'feed.sock').symlink_to('../feed.sock')
            contents.chmod(0o755)
            try:
                contents.rename(release)
            except OSError:
                if not release.is_dir():
                    raise
        checked_directory(release)
        link = staging / 'fastone-bind'
        link.symlink_to(release.name + '/fastone-bind')
        os.replace(str(link), str(public / 'fastone-bind'))
    return release.name


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--core', required=True, type=Path)
    parser.add_argument('--public', type=Path, default=Path('/var/tmp/fastone-monitor-2045'))
    args = parser.parse_args()
    print(publish(args.core, Path(__file__).resolve().parent, args.public))
