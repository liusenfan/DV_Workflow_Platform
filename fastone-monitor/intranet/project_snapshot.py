"""Project-only read model for the intranet workbench, independent of user agents."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, os.environ.get("WORKBENCH_SAMPLER", "/var/tmp/fastone-monitor-2045"))
import session

repo = Path(os.environ.get("WORKBENCH_SHARED_REPO", str(Path.home() / "proj_lsf/ai_core/dv_bachcore"))).resolve()


def fields(obj, names):
    return {name: obj[name] for name in names.split() if name in obj}


def shared_text(value):
    # Native failure reasons and scene notes can include a submitting user's full paths.
    return re.sub(r'(?:/fastone/users/|/home/|/tmp/|/var/tmp/|~/)[^\s,;，；]*',
                  '[个人路径]', value) if isinstance(value, str) else value


def public_table(table, names):
    if not table:
        return None
    indexes = [i for i, name in enumerate(table['columns']) if name in names]
    return dict(columns=[table['columns'][i] for i in indexes], rows=[
        [str(row[i].get('label', '') if isinstance(row[i], dict) else row[i]) for i in indexes]
        for row in table['rows'] if len(row) == len(table['columns'])])


def project_plans():
    p = subprocess.run(['crontab', '-l'], env=dict(os.environ, LC_ALL='C'), stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, universal_newlines=True, timeout=4)
    if p.returncode:
        return [], 'ok' if 'no crontab for' in p.stderr.lower() else 'unavailable'
    plans, zone = [], '节点时间'
    for line in p.stdout.splitlines():
        line = line.strip()
        if line.startswith('CRON_TZ='):
            zone = line[8:].strip('"').strip("'")
        parts = line.split(None, 1 if line.startswith('@') else 5)
        if not line or line.startswith('#') or len(parts) != (2 if line.startswith('@') else 6):
            continue
        command = parts[-1].replace('${HOME}', str(Path.home())).replace('$HOME', str(Path.home())).replace('~/', str(Path.home()) + '/')
        if not re.search(re.escape(str(repo)) + r"(?=/|\s|['\";]|$)", command):
            continue
        match = re.search(r'(?:^|[\s/;])(cgen\s+(?:git_regression|sim_batch|run_batch|sim)\b(?:\s+[\w.-]+)?)', command)
        if match:
            plans.append(dict(command=match[1], schedule=' '.join(parts[:-1]), zone=zone))
    return plans, 'ok'


def export():
    cat = session.task_catalog()
    jobs, cases, reports = [], [], {}
    for rec, data in session.case_history.history_files():
        if rec.get('repo') != str(repo):
            continue
        for row in data['rows']:
            item = fields(row, 'name result reason at timeType env sourceKind')
            item.update(fields(data, 'job kind rtl verify rsim node'))
            item.update(case_name=session.case_history.case_name(row), at=row.get('at') or data.get('start'),
                        scene=fields(row.get('scene') or {}, 'description base sub mode sceneMode sha'))
            src=(row.get('scene') or {}).get('path','')
            if src and not Path(src).is_absolute() and '..' not in Path(src).parts:
                item['scene']['path']=src
            cli=(row.get('command') or '').split()
            if not item.get('sourceKind') and cli[:1]==['cgen'] and len(cli)>1:
                if cli[1]=='sim_only':item['sourceKind']='native'
                elif cli[1] in ('sim','run','gen'):item['sourceKind']='scene'
            if 'reason' in item:
                item['reason'] = shared_text(item['reason'])
            if row.get('diagnosis'):
                item['diagnosis']=session.run_diagnosis.summary(row['diagnosis'])
            if 'description' in item['scene']:
                item['scene']['description'] = shared_text(item['scene']['description'])
            cases.append(item)
    for row in cat['rows']:
        if row.get('repo') != str(repo):
            continue
        job = fields(row, 'request job command cores time state result finished')
        if row.get('diagnosis'):
            job['diagnosis']=session.run_diagnosis.summary(row['diagnosis'])
        job['repo'] = repo.name
        job['progress'] = fields(row.get('progress') or {}, 'done total label')
        jobs.append(job)
        path = session.REGRESSIONS / row['request'] / 'report.id'
        if not path.is_file():
            continue
        key = path.read_text().strip()
        if not re.fullmatch('[0-9a-f]{64}', key):
            continue
        try:
            raw = session.w3_reports.read(key)
        except FileNotFoundError:
            continue
        job['report'] = key
        reports[key] = dict(meta=fields(raw['meta'], 'id run title verdict total passed failed unrun unknown rate'),
                            coverage=public_table(raw.get('coverage'), {'环境','SCORE','GROUP','LINE','TOGGLE','COND','FSM'}),
                            stages=public_table(raw.get('stages'), {'阶段或环境','PASS','FAIL','UNRUN'}),
                            cases=public_table(raw.get('cases'), {'用例','GEN','REF','RTL'}), versions=[],
                            preliminary=(job.get('diagnosis') or {}).get('analysis'))
    plans, status = project_plans()
    return dict(rows=jobs, cases=sorted(cases, key=lambda r:r.get('at') or 0, reverse=True),
                reports=reports, plans=plans, planStatus=status, time=cat['time'], host=cat['host'], producerUid=os.getuid())


if __name__ == '__main__':
    print(json.dumps(export()))
