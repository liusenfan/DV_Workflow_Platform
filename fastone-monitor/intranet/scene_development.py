"""Personal W5 scene authoring. All validation uses this workspace's CGen parser."""
import ast
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = 'st/pre_sim/test'
PARSER = 'st/pre_sim/generator/scene_generator/scene_flow.py'


def parser(repo):
    spec = importlib.util.spec_from_file_location('w5_scene_flow', str(repo / PARSER))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def schema(repo):
    module = parser(repo)
    raw = (repo / PARSER).read_bytes()
    tree = ast.parse(raw.decode('utf-8'))
    keys = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in ('supported_scene_cfg', 'allowed', 'supported_cfg'):
                    try:
                        value = ast.literal_eval(node.value)
                        if isinstance(value, set):
                            keys.setdefault(target.id, set()).update(value)
                    except (ValueError, TypeError):
                        pass
    files = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ROOT], cwd=str(repo), timeout=20).decode().split('\0')
    programs, sequences = set(), []
    for rel in files:
        if '/output/' in rel or '/program/' not in rel and '/seq/' not in rel:
            continue
        path = repo / rel
        if not path.is_file() or path.is_symlink():
            continue
        tail = rel[len(ROOT) + 1:]
        if tail.endswith('.S') and '/program/' in tail:
            domain, rest = tail.split('/program/', 1)
            programs.add(domain + '/' + rest)
        if tail.endswith('.sv') and '/seq/' in tail:
            sequences.append(tail)
    return dict(repo=str(repo), dv=subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=str(repo)).decode().strip(),
                parser_sha256=hashlib.sha256(raw).hexdigest(), programs=sorted(programs), sequences=sorted(set(sequences)),
                modes=list(module.SCENE_MODE_VALUES), units=sorted(module.EXECUTE_UNITS), task_types=sorted(module.TASK_TYPES),
                execution_modes=['full', 'fast_boot', 'rvcore_only', 'rvcore_dsa', 'dsa'],
                scene_fields=sorted(keys.get('supported_scene_cfg', [])),
                advanced_fields=sorted(keys.get('allowed', set()) | {'scene.params', 'datain_task', 'datain_task.params', 'tb_event_cfg', 'usr_msg.0', 'usr.0.msg.0', 'task.0.params', 'task.0.program.params', 'rv_core_sim_args', 'inst_gen_args'}),
                message_fields=sorted(keys.get('supported_cfg', [])))


def scalar(value):
    if not isinstance(value, (str, int)) or isinstance(value, bool):
        raise ValueError('配置值必须为文字或整数。')
    value = str(value).strip()
    if not value or len(value) > 6000 or any(c in value for c in '\n\r\x00'):
        raise ValueError('配置值不能为空、换行或过长。')
    return value


def named(values):
    if not isinstance(values, dict) or len(values) > 60:
        raise ValueError('配置字段无效。')
    result = []
    for key, value in values.items():
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*', key):
            raise ValueError('配置字段名称无效。')
        if value != '' and value is not None:
            result.append(key + '=' + scalar(value))
    return ', '.join(result)


def compose(data):
    name = data.get('name', '')
    if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,95}', name):
        raise ValueError('场景名称须以字母开头，只能包含字母、数字和下划线（最多 96 位）。')
    fields = [('description', scalar(data.get('description', 'W5 测试场景')))]
    tasks = data.get('tasks', [])
    if not isinstance(tasks, list) or not 0 <= len(tasks) <= 64:
        raise ValueError('Task 数量必须为 0–64。')
    cfg = dict(data.get('scene', {}))
    if tasks:
        cfg['task_num'] = len(tasks)
    fields.append(('scene_cfg', named(cfg)))
    for index, task in enumerate(tasks):
        if not isinstance(task, dict):
            raise ValueError('Task 配置无效。')
        fields.append(('task.' + str(index), named(task)))
    for key in ('usr_msg_cfg', 'usr_base_msg'):
        if data.get(key):
            fields.append((key, named(data[key])))
    extra = data.get('extra', [])
    if not isinstance(extra, list) or len(extra) > 128:
        raise ValueError('高级字段数量无效。')
    seen = set(key for key, _ in fields)
    for row in extra:
        key = row.get('key', '')
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.]*', key) or key in seen or key in ('scene', 'subscene'):
            raise ValueError('高级字段重名或无效：' + str(key))
        seen.add(key)
        fields.append((key, scalar(row.get('value'))))
    width = max([len(k) for k, _ in fields] + [11])
    return '- scene' + ' ' * (width - 5) + ' = ' + name + '\n' + ''.join('  ' + key.ljust(width) + ' = ' + value + '\n' for key, value in fields)


def save(repo, data):
    ident = data.get('id', '')
    if not isinstance(ident, str) or not re.fullmatch('[a-f0-9]{32}', ident):
        raise ValueError('场景编号无效。')
    source = compose(data['config'])
    module = parser(repo)
    folder = repo / ROOT
    for part in ('w5', 'u' + str(os.getuid()), 's' + ident):
        folder = folder / part
        if folder.resolve() != folder:
            raise ValueError('W5 目录不能使用符号链接。')
        folder.mkdir(mode=0o700, exist_ok=True)
    target = folder / 'scene.lst'
    if target.is_symlink():
        raise ValueError('场景文件不能使用符号链接。')
    if target.exists() and target.read_text(encoding='utf-8') != source:
        raise ValueError('此场景版本已保存，修改后请另存新版本。')
    # Exclusive creation makes stored versions immutable, including concurrent requests.
    if not target.exists():
        with target.open('x', encoding='utf-8') as output:
            output.write(source)
    with contextlib.redirect_stdout(io.StringIO()):
        _, scenes = module.load_scenes(str(target), gseed='1')
        if len(scenes) != 1:
            raise ValueError('每次创建必须恰好包含一个基础场景。')
        concrete = module.resolve_concrete(scenes[0], emit_pair_warnings=False)
        routes = module._build_router_table(concrete['tasks'], concrete['credit_en'], '1', concrete['scene_name'])
    if len(scenes) != 1:
        raise ValueError('每次创建必须恰好包含一个基础场景。')
    scene = scenes[0]
    return dict(file=str(target.relative_to(repo)), source=source, name=data['config']['name'],
                sha256=hashlib.sha256(source.encode()).hexdigest(),
                parser_sha256=hashlib.sha256((repo / PARSER).read_bytes()).hexdigest(),
                repo=str(repo), tasks=len(scene['tasks']), validation='CGen load_scenes + resolve_concrete + router_table', validated_seed='1', routes=routes)


if __name__ == '__main__':
    try:
        data = json.load(sys.stdin)
        repo = Path(data['repo']).resolve()
        result = schema(repo) if data['action'] == 'options' else save(repo, data)
        print(json.dumps(result, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({'error': str(exc)}, ensure_ascii=False))
        sys.exit(1)
