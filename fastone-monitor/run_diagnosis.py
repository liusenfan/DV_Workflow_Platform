"""One evidence-based diagnosis per workbench attempt. Only read this job's artifacts."""
import collections
import json
import os
from pathlib import Path
import re
import stat
import tempfile
from functools import lru_cache
import failure_analysis as fa
import w3_reports


FINAL = {'COMPLETED', 'FAILED', 'CANCELLED', 'TIMEOUT', 'OUT_OF_MEMORY', 'NODE_FAIL',
         'PREEMPTED', 'BOOT_FAIL', 'DEADLINE', 'REVOKED', 'SPECIAL_EXIT', 'SUBMIT_FAILED'}
PREP = ('Slurm 提交', '作业资源分配', '工作区准备', '环境加载', 'Case 定义校验')
GEN, REF, BUILD, LAUNCH, RTL = 'CGen 生成', 'REF 执行', 'RTL 编译 / 链接', 'RTL 仿真启动', 'RTL 仿真运行'
UNKNOWN = '阶段待确认'
YES, NO, MAYBE = '已启动', '未启动', '未确认'
HIT, MISS = '已执行', '未执行'
TERMINATION = {'FAILED': 'Slurm 将作业标为 FAILED', 'OUT_OF_MEMORY': 'Slurm 报告作业内存耗尽',
               'NODE_FAIL': 'Slurm 报告计算节点故障', 'TIMEOUT': '作业达到 Slurm 运行时限',
               'BOOT_FAIL': 'Slurm 报告节点启动失败', 'DEADLINE': '作业超过 Slurm 截止时间',
               'PREEMPTED': 'Slurm 报告作业被抢占', 'CANCELLED': 'Slurm 报告作业已取消',
               'REVOKED': 'Slurm 报告作业已撤销', 'SPECIAL_EXIT': 'Slurm 报告作业异常退出'}
ERROR = re.compile(r'^(?:UVM_(?:ERROR|FATAL)\s+(?![:\d]+\s*$)|Error-\[|(?:fatal error|ERROR|FATAL):\s|'
                   r'(?:[^:\s]+:)?\s*(?:undefined reference to |cannot find -l)|(?:\S+):\d+(?::\d+)?: (?:fatal )?error:)')
COMPILE = re.compile(r'(?:^|\s)(?:\S*/)?(?:vcs|vlogan|vhdlan)(?:\s|$)')
EXEC = re.compile(r'(?:^|\s)(?:[^\s]*/)?simv(?:\s|$)')
LAUNCH_ERROR = re.compile(r'(?:simv.*(?:not found|No such file|Permission denied|cannot execute)|'
                          r'(?:cannot execute|No such file|Permission denied).*simv)', re.I)


def summary(d):
    return {k: d[k] for k in ('stage', 'reason', 'dut', 'stimulus','analysis') if k in d}


def text(value):
    value = re.split(r';\s*(?:case logs?|log|batch log):', str(value or ''), 1, re.I)[0]
    return fa.shared_text(value.strip())[:650]


def evidence(file, line, raw):
    return dict(file=file, line=line, text=fa.SECRETS.sub('[已隐藏]', raw.strip())[:850])


def diagnosis(stage='', reason='', dut=MAYBE, stimulus=MAYBE, proof=()):
    return dict(stage=stage, reason=text(reason), dut=dut, stimulus=MISS if dut == NO else stimulus,
                evidence=[e for e in proof if e][:5])


def stage_of(stage, reason):
    if stage in PREP or stage in (GEN, REF, BUILD, LAUNCH, RTL):
        return stage
    if any(s in reason for s in ('排队期间定义文件已变化', '个人工作区中找不到所选定义文件',
                                 '这份清单中没有所选 Case', 'Case 名称或定义路径无效')):
        return 'Case 定义校验'
    if re.search(r'env_setup\.sh.*(?:not found|No such file|Permission denied)|无法加载.*仿真环境',reason,re.I):
        return '环境加载'
    if re.search(r'工作区缺少 RTL 目录|not a git repository|failed to clone|cannot clone',reason,re.I):
        return '工作区准备'
    if LAUNCH_ERROR.search(reason):
        return LAUNCH
    if re.search(r'core_ref|\bref\b', stage, re.I):
        return REF
    if re.search(r'inst_generator|\bGEN\b', stage, re.I):
        return GEN
    if re.search(r'(?:compil(?:e|ation)|link(?:er|ing)?|编译|链接).{0,55}(?:failed|fail\b|error|失败)', reason, re.I):
        return BUILD if re.search(r'bach_dv|rvcore_dv|\bRTL\b', stage+' '+reason, re.I) else UNKNOWN
    return UNKNOWN


def read_owned(path, mode='r'):
    fd = os.open(str(path), os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
        os.close(fd)
        raise OSError('invalid workbench artifact')
    return os.fdopen(fd, mode) if 'b' in mode else os.fdopen(fd, mode, encoding='utf-8', errors='replace')


def json_file(path):
    try:
        with read_owned(path) as stream:
            return json.load(stream)
    except (OSError, ValueError):
        return {}


def context(line):
    if '/st/pre_sim/generator/inst_generator/' in line:
        return GEN
    if '/st/core_ref/' in line:
        return REF
    if re.search(r'/st/(?:bach_dv|rvcore_dv)/rsim(?:[\w-]*)(?:/|\s|$)', line):
        return 'core'
    return ''


def runtime_marker(line):
    return ('[RNTST] Running test' in line and line.startswith('UVM_INFO') or
            line.startswith(('UVM_INFO','UVM_FATAL','UVM_ERROR')) and
            '/uvm_tb/' in line and re.search(r'\s@\s*[1-9]\d*\s*:',line))


def scan(path, file, name, batch=False, initial=''):
    """A simulator process in GEN or REF is never evidence of a running core."""
    section = initial
    step = (LAUNCH if file.endswith('/sim.log') else BUILD) if initial == 'core' else initial
    obs = dict(errors={}, table=collections.defaultdict(list), trace={}, seeds={})
    record = None
    in_table = False
    traceback = False
    with read_owned(path) as lines:
        for n, raw in enumerate(lines, 1):
            line = raw.strip()
            if not line:
                continue
            if line.startswith('CGEN RESULT: '):
                record = {'result':line.split()[-1]}
                continue
            if line.startswith('CGEN BATCH RESULT: '):
                obs['batchResult'] = line.split()[-1]
            if record is not None and line.startswith(('Case: ', 'Stage: ', 'Reason: ')):
                key, value = line.split(': ', 1)
                record[key] = value
                if record.get('Case') == name:
                    obs['native'] = record
                    if key == 'Reason':
                        obs['reasonLine'] = evidence(file, n, line)
                continue
            if batch:
                if line.startswith('| CASE CMD'):
                    obs['table'].clear()
                    in_table = True
                elif line == 'SUMMARY':
                    in_table = False
                elif in_table and line.startswith('|'):
                    cells = [c.strip() for c in line.strip('|').split('|', 4)]
                    if len(cells) >= 4 and cells[0].startswith('cgen '):
                        obs['table'][cells[0]].append((cells[1:4], cells[4] if len(cells)>4 else '', evidence(file,n,line)))
                if line.startswith('Reason: '):
                    obs['batchReason'] = evidence(file,n,line)
                continue
            if re.match(r'^CURRENT_PATH\s*:', line):
                section = context(line)
                step = BUILD if section == 'core' else section
                obs.pop('exitReason',None)
                continue
            if line.startswith(('原因：','原因:')) and re.search(r'unknown (?:Scene|concrete case)',line,re.I):
                obs['native']=dict(Stage='Case 定义校验',Reason=line[3:].strip(),result='FAIL',Case=name)
                obs['reasonLine']=evidence(file,n,line)
                continue
            # A wrapper or the scheduler can exit before CGen ever prints its result block.
            if (re.match(r'(?:slurmstepd|srun|sbatch): error:',line,re.I) or
                re.search(r'(?:env_setup\.sh|/cgen): (?:No such file|Permission denied|not found)',line,re.I)):
                obs['exitReason'] = evidence(file,n,line)
            if line == 'Traceback (most recent call last):':
                traceback = True
            elif traceback and re.match(r'^(?:[\w.]*Error|[\w.]*Exception|SystemExit):\s*\S',line):
                obs['exitReason'] = evidence(file,n,line)
                traceback = False
            if line.startswith('UVM_INFO') and re.search(r'\[RNTST\] Running test (?:bach_core_|rvcore_)',line):
                section = 'core'
            if section in (GEN,'core') and '+ntb_random_seed=' in line and EXEC.search(line):
                seed=re.search(r'\+ntb_random_seed=(\d+)\b',line)
                if seed:
                    obs['seeds'][section]=seed[1]
            if section=='core':
                trace=obs['trace']
                fa.observe(trace,line,n)
                for key,ref in (('assertion','assertLine'),('fatal','fatalLine')):
                    if trace.get(key,{}).get('line')==n:
                        obs[ref]=evidence(file,n,line)
                if 'assertLine' in obs and 'start' not in obs:
                    obs['start']=obs['assertLine']
                    step=RTL
            if section == 'core' and COMPILE.search(line) and not line.startswith(('UVM_', 'Parsing')):
                step = BUILD
            elif section == 'core' and EXEC.search(line) and not line.startswith('UVM_') and step == BUILD:
                step = LAUNCH
            if section == 'core' and 'Chronologic VCS simulator copyright' in line and step == BUILD:
                step = LAUNCH
            if section == 'core' and runtime_marker(line):
                step = RTL
                if 'start' not in obs:
                    obs['start'] = evidence(file,n,line)
            if section == 'core' and line.startswith('UVM_INFO') and '[BACH_COMPLETION]' in line and 'stim' not in obs:
                m = re.search(r'\bchain=(\d+)/(\d+)\b', line)
                if m and 0 < int(m[1]) <= int(m[2]):
                    obs['stim'] = evidence(file,n,line)
                    step = RTL
                    obs.setdefault('start',obs['stim'])
            if (ERROR.search(line) and not re.match(r'^UVM_(ERROR|FATAL)\s*:\s*\d+',line)) or LAUNCH_ERROR.search(line):
                if section == 'core' and LAUNCH_ERROR.search(line) and 'start' not in obs:
                    step = LAUNCH
                if step and step not in obs['errors']:
                    obs['errors'][step] = evidence(file,n,line)
                continue
            prev = obs['errors'].get(step)
            if prev and prev['line'] == n-1 and prev['text'].startswith('Error-['):
                prev['text'] += ' '+fa.SECRETS.sub('[已隐藏]',line)[:240]
    return obs


def single(obs, row, state, result, archived=None, report_note=None):
    native = obs.get('native', {})
    exit_reason = obs.get('exitReason') or {}
    why = native.get('Reason') or row.get('reason','') or exit_reason.get('text','')
    stage = stage_of(native.get('Stage',''), why)
    phases = row.get('stages',[])
    if stage == UNKNOWN and len(phases)==3:
        if str(phases[0]).startswith('FAIL'):
            stage = GEN
        elif str(phases[1]).startswith('FAIL'):
            stage = REF
    errors = obs['errors']
    failed = result == 'FAIL' or state in TERMINATION
    rtl_pass = len(phases)==3 and phases[0] in ('PASS','UNRUN') and phases[2]=='PASS'
    dut = YES if obs.get('start') or rtl_pass else MAYBE
    proof = []
    if failed:
        if stage == UNKNOWN:
            if dut == YES:
                stage = RTL
            else:
                stage = next((s for s in (LAUNCH, BUILD, REF, GEN) if errors.get(s)), UNKNOWN)
        error = errors.get(stage)
        if error:
            # UVM paths contain the reporter location. Keep the message and component ID.
            value = re.sub(r'^UVM_(?:ERROR|FATAL).*?\s+(\[[^\]]+\]\s+)', r'\1', error['text'])
            why = value
            proof.append(error)
        if not why:
            why = TERMINATION.get(state,'原始记录未提供具体原因。')
        if dut != YES and (stage in PREP+(GEN, REF, BUILD) or stage==LAUNCH and LAUNCH_ERROR.search(why)):
            dut = NO
        for e in (obs.get('assertLine'),obs.get('fatalLine'),obs.get('reasonLine') or exit_reason):
            if e and e not in proof:
                proof.append(e)
    else:
        stage, why = '', ''
    proof.extend((obs.get('start'),obs.get('stim')))
    d=diagnosis(stage,why,dut,HIT if obs.get('stim') else MAYBE,proof)
    if result=='FAIL' or (state in TERMINATION and state not in ('CANCELLED','PREEMPTED','REVOKED')):
        a=archived
        if not a:
            a=fa.runtime_analysis(obs.get('trace',{})) if stage==RTL else None
            a=a or fa.stage_analysis(d,phases)
            seeds=obs.get('seeds',{})
            if seeds:
                a['facts'].append('仿真器种子 · '+'，'.join(label+' '+seeds[k] for k,label in ((GEN,'GEN'),('core','RTL')) if k in seeds))
            a=fa.add_case_note(a,report_note,why)
        d['analysis']=a
    return d


def batch_case(row, table, shared):
    where = ()
    why = row.get('reason','')
    stages = row.get('stages',[])
    if table:
        logged, msg, ref = table.pop(0)
        # A completed per-instance result can arrive after the log's UNRUN summary.
        if not stages or stages==logged:
            stages=logged
            why = msg or why
            where = (ref,)
    g, r, rtl = (list(stages)+['','',''])[:3]
    if str(g).startswith('FAIL') or str(r).startswith('FAIL'):
        return diagnosis(GEN if str(g).startswith('FAIL') else REF, why or '本例阶段结果为 FAIL。', NO, proof=where)
    if rtl == 'PASS':
        return diagnosis(dut=YES, proof=where)
    if str(rtl).startswith('FAIL') or row.get('result') == 'FAIL':
        stage = stage_of('RTL' if str(rtl).startswith('FAIL') else '', why)
        if stage == UNKNOWN and str(rtl).startswith('FAIL'):
            stage = 'RTL 阶段'
        return diagnosis(stage, why or '本例结果为 FAIL，记录未给出具体原因。',
                         NO if stage in (GEN, REF, BUILD, LAUNCH) else MAYBE, proof=where)
    if rtl == 'UNRUN' or row.get('result') == 'UNRUN':
        env=row.get('env')
        group=shared if shared and g=='PASS' and r=='PASS' and (
            (env in ('bach_dv','rvcore_dv') and '['+env+']' in shared['text']) or
            re.search(r'(?<![\w.-])'+re.escape(row['name'])+r'(?![\w.-])',shared['text'])) else None
        return diagnosis(BUILD if group else '未执行', why or (group['text'][8:] if group else '批次记录标记本例未执行。'),
                         NO, proof=where+((group,) if group else ()))
    return diagnosis()


def fingerprint(path):
    try:
        s = path.lstat()
        if stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid():
            return (s.st_ino, s.st_size, s.st_mtime_ns)
    except OSError:
        pass
    return ()


def sources(folder, receipt):
    job = receipt.get('job', '')
    if not re.fullmatch(r'[1-9]\d*', job):
        return []
    paths = [folder/('slurm-'+job+'.out')]
    if receipt.get('caseTarget'):
        # A private work tree belongs to one invocation. Never inspect the shared sim_single.
        trees = [p for p in folder.glob('work-*') if p.is_dir() and not p.is_symlink()]
        if len(trees) == 1:
            st = trees[0]/'dv_bachcore'/'st'
            bases=[base for env in ('bach_dv','rvcore_dv') for base in st.glob(env+'/rsim*/sim_single')
                   if base.resolve()==base and any(fingerprint(base/n) for n in ('compile.log','sim.log'))]
            if len(bases)==1:
                paths.extend(bases[0]/name for name in ('compile.log','sim.log'))
    return paths


def report_key(folder):
    try:
        with read_owned(folder/'report.id') as f:
            key=f.read(66).strip()
        if not re.fullmatch(r'[a-f0-9]{64}',key):return ''
        meta=json_file(w3_reports.ROOT/(key+'.json')).get('meta',{})
        # Generated projections must never become input to their own analysis.
        return meta.get('originalReport','') if meta.get('resultVersion') else key
    except OSError:
        return ''


def linked_report(folder,key):
    if key:
        raw=json_file(w3_reports.ROOT/(key+'.json'))
        if isinstance(raw,dict) and (raw.get('meta') or {}).get('id')==key:
            return raw
    try:
        with read_owned(folder/'report.html','rb') as f:
            raw=w3_reports.parse(f.read(w3_reports.MAX_BYTES+1))
        return raw if not key or raw['meta']['id']==key else {}
    except (OSError,ValueError,KeyError,TypeError):
        return {}


def resolve(folder, receipt, state='', result=''):
    if folder.is_symlink() or folder.name != receipt.get('request'):
        return {}
    history = folder/'case-history.json'
    if not state:
        state = json_file(folder/'slurm-final.json').get('state','')
    if receipt.get('rejected') and not receipt.get('job'):
        d=diagnosis(PREP[0], receipt.get('message','Slurm 拒绝提交。'), NO)
        d['analysis']=fa.stage_analysis(d)
        return dict(task=d,cases=[])
    if not result and state not in FINAL and not history.is_file():
        return {}
    paths = sources(folder, receipt)
    stats = [(str(p.relative_to(folder)),fingerprint(p)) for p in paths]
    facts = tuple((name,fp) for name,fp in stats if fp)
    rid=report_key(folder)
    archive=(rid,fingerprint(w3_reports.ROOT/(rid+'.json')) if rid else (),fingerprint(folder/'report.html'))
    key = (receipt.get('command',''), state or '', '' if state in FINAL else result or '', fingerprint(history), facts,archive)
    return resolved(str(folder), key)


@lru_cache(maxsize=512)
def resolved(directory, key):
    folder = Path(directory)
    command,state,result,_,facts,archive = key
    # A project snapshot is generated by a short-lived process. Reuse terminal results there too.
    cache = folder/'workbench-diagnosis-v2.json'
    signature = json.dumps(key,ensure_ascii=True)
    old = json_file(cache)
    if old.get('key') == signature and isinstance(old.get('value'),dict):
        return old['value']
    history = json_file(folder/'case-history.json')
    rows = history.get('rows',[])
    parts = command.split()
    batch = parts[:2] == ['cgen','sim_batch']
    name = parts[2] if len(parts)>2 else ''
    obs = dict(errors={}, table={})
    for file, _ in facts:
        try:
            local = '/' in file
            data = scan(folder/file,file,name,batch,'core' if local else '')
        except OSError:
            continue
        if local:
            for k in ('start','stim'):
                if k in data:
                    obs.setdefault(k,data[k])
            for k,v in data['errors'].items():
                obs['errors'].setdefault(k,v)
            # A copied sim.log can repeat all events from Slurm stdout. Use one time line.
            if (data['trace'].get('first') or data['trace'].get('assertion')) and not (
                obs.get('trace',{}).get('first') or obs.get('trace',{}).get('assertion')):
                for field in ('trace','assertLine','fatalLine'):
                    if field in data:
                        obs[field]=data[field]
        else:
            obs = data
    report=linked_report(folder,archive[0]) if archive[1] or archive[2] else {}
    archived=fa.archive_analysis(report)
    if batch:
        result = obs.get('batchResult') or result
        msg = obs.get('batchReason')
        shared = msg if msg and re.search(r'\[(?:bach_dv|rvcore_dv)\]',msg['text']) and stage_of('RTL',msg['text'])==BUILD else None
        notes=fa.case_findings(report)
        cases=[]
        for r in rows:
            cmd=r.get('command','')
            table=obs['table'].get(cmd)
            stages=r.get('stages') or (table[0][0] if table else [])
            d=batch_case(r,table,shared)
            if r.get('result')=='FAIL':
                a=fa.stage_analysis(d,stages)
                q=notes.get(' '.join(cmd.split()))
                seeds=re.findall(r'\b[gs]seed=\d+\b',cmd)
                if seeds:
                    a['facts'].append('本例种子 · '+'，'.join(seeds))
                a=fa.add_case_note(a,q.popleft() if q else None,d['reason'])
                d['analysis']=a
            cases.append(d)
        failed = [(r,d) for r,d in zip(rows,cases) if r.get('result')=='FAIL']
        if failed and all(summary(d)==summary(failed[0][1]) for _,d in failed) and len(failed)==len(rows):
            task = dict(failed[0][1])
        else:
            statuses = set(d['dut'] for d in cases)
            dut = YES if statuses=={YES} else NO if statuses=={NO} else '部分已启动' if YES in statuses else MAYBE
            bad = bool(failed or result=='FAIL' or obs.get('batchResult')=='FAIL' or state in TERMINATION)
            task = diagnosis(BUILD if shared else '批次汇总' if bad else '', (msg['text'][8:] if msg else
                             ('、'.join(dict.fromkeys(d['stage'] for _,d in failed)) or TERMINATION.get(state,'批次报告未提供原因。'))) if bad else '',
                             dut, proof=(msg,) if bad else ())
        if task['stage'] and (result=='FAIL' or failed or state in TERMINATION):
            groups=collections.Counter(d['stage'] for _,d in failed)
            counts=['{} · {} 例失败'.format(stage,n) for stage,n in sorted(groups.items())]
            task['analysis']=archived or (fa.brief('批次逐例记录','本批次 {} 例失败。'.format(len(failed)),counts,
                                           '展开失败的 Case，核对该例的阶段、报错和复现种子。') if counts else fa.stage_analysis(task))
        outcomes = [dict(name=r['name'],result=r['result'],**summary(d)) for r,d in zip(rows,cases) if d['stage']]
    else:
        row = rows[0] if rows else {}
        result = obs.get('native',{}).get('result') or result or row.get('result','')
        row_command=row.get('command','')
        same_case=fa.single_report_matches(report,name,command,row_command)
        note=None
        if same_case and not archived:
            q=fa.case_findings(report).get(' '.join(row_command.split()))
            note=q[0] if q else None
        if not report and row.get('name')==name and row.get('reason','').startswith(('分析结论：','分析结论:')):
            archived=fa.archive_analysis({'diagnosis':{'note':row['reason']}})
            same_case=True
        task=single(obs,row,state,result,archived if same_case else None,note)
        cases = [task for r in rows]
        outcomes = []
    verdict = result if result in ('PASS','FAIL') else None
    if not verdict and state in ('FAILED','OUT_OF_MEMORY','TIMEOUT','NODE_FAIL','BOOT_FAIL','DEADLINE','SPECIAL_EXIT'):
        verdict = 'FAIL'
    value = dict(task=task,cases=cases,affected=outcomes,verdict=verdict)
    if state in FINAL:
        try:
            with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=str(folder),delete=False) as out:
                json.dump(dict(key=signature,value=value),out,ensure_ascii=False)
            os.replace(out.name,str(cache))
        except OSError:
            pass
    return value
