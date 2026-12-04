"""Build an initial finding from evidence belonging to one run or one batch row."""
import collections
import re


SECRETS = re.compile(r'(?i)\b(?:gh[pousr]_[\w]+|github_pat_[\w]+|Bearer\s+[\w./+=-]+|'
                     r'(?:password|token|secret)\s*[=:]\s*[^\s,;]+)')
PRIVATE_PATH = re.compile(r'(?:/fastone/users/|/home/|/var/tmp/|/tmp/|~/)[^\s,;，；]*')
ASSERTION = re.compile(r'^"[^"]*/([^/"]+)",\s*(\d+):\s*([\w.$:\[\]-]+):\s*started at \S+ failed at ([\d.]+[fpnum]?s)\b')
UVM_MESSAGE = re.compile(r'^UVM_(ERROR|FATAL)\b.*?\[([A-Za-z0-9_./:-]+)\]\s+(.+)')
SUMMARY = re.compile(r'^UVM_(ERROR|FATAL)\s*:\s*(\d+)\s*$')
SOURCE = re.compile(r'(?:^|\s)(?:\S*/)?([\w.-]+\.svh?)\((\d+)\)')


def shared_text(value):
    return PRIVATE_PATH.sub('[个人路径]', SECRETS.sub('[已隐藏]', str(value or '')))


def brief(source, finding, facts=(), check=''):
    return dict(source=source, finding=shared_text(finding)[:560],
                facts=[shared_text(x)[:380] for x in facts if x][:10], check=shared_text(check)[:390])


def observe(trace, line, number):
    """Only called within a core RTL simulation; line numbers use the same log."""
    if line.startswith('"') and 'failed at' in line and 'assertion' not in trace:
        m=ASSERTION.match(line)
        if m:
            name=m[3].rsplit('.',1)[-1]
            trace['assertion']=dict(name=name,site=m[1]+':'+m[2],at=m[4],line=number)
    elif line.startswith("Offending ") and trace.get('assertion',{}).get('line')==number-1:
        valid=re.search(r'\b(ts2[a-z0-9]+_task_valid)\b',line)
        if valid and '$stable(' in line:
            trace['assertion']['valid']=valid[1]
    elif line.startswith(('UVM_ERROR','UVM_FATAL')):
        count=SUMMARY.match(line)
        if count:
            trace.setdefault('totals',{})[count[1]]=int(count[2])
            return
        m=UVM_MESSAGE.match(line)
        if not m:
            return
        tags=trace.setdefault('tags',collections.Counter())
        if len(tags)<16 or m[2] in tags:
            tags[m[2]]+=1
        src=SOURCE.search(line)
        e=dict(kind=m[1],tag=m[2],message=m[3][:420],line=number,site=src[1]+':'+src[2] if src else '')
        trace.setdefault('first',e)
        if m[1]=='FATAL':
            trace.setdefault('fatal',e)
    elif line.startswith('UVM_INFO') and '[BACH_COMPLETION]' in line:
        counts=[label+' '+v+'/'+n for key,label in [('chain','chain'),('rvcore','RVCore'),('dsa','DSA')]
                for v,n in re.findall(r'\b'+key+r'=(\d+)/(\d+)\b',line) if int(n)>0]
        if counts:
            trace['progress']='，'.join(counts)


def location(event):
    return ('（'+event['site']+'）') if event.get('site') else ''


def runtime_analysis(trace):
    a=trace.get('assertion')
    first=trace.get('first')
    early=a and (not first or a['line']<first['line'])
    facts=[]
    if a:
        facts.append('断言 '+a['name']+location(a)+'，失败时刻 '+a['at'])
    if first:
        facts.append('首条 UVM_'+first['kind']+location(first)+' · ['+first['tag']+'] '+first['message'])
    fatal=trace.get('fatal')
    if fatal and first and fatal['line']!=first['line']:
        facts.append('后续 UVM_FATAL'+location(fatal)+' · ['+fatal['tag']+'] '+fatal['message'])
    totals=trace.get('totals',{})
    if totals:
        facts.append('RTL 汇总 · '+'，'.join('UVM_'+k+' '+str(totals[k]) for k in ('ERROR','FATAL') if k in totals))
    tags=trace.get('tags',{})
    if any(n>1 for n in tags.values()):
        facts.append('报错分布 · '+'，'.join('{} × {}'.format(k,n) for k,n in sorted(tags.items(),key=lambda x:-x[1])[:5]))
    if trace.get('progress'):
        facts.append('最后一次完成计数 · '+trace['progress'])
    if early:
        if a.get('valid'):
            port=a['valid'].split('_')[0]
            label={'ts2mucore':'TS→MU','ts2dtecore':'TS→DTE','ts2vucore':'TS→VU'}.get(port,port)
            finding='最早观察到的异常是 {} 任务接口的稳定性断言 {} 失败。'.format(label,a['name'])
            check='在 {} 对齐 {}、对应的 ready 和随路任务字段，找出最先失稳的信号。'.format(a['at'],a['valid'])
        else:
            finding='最早观察到的异常是断言 {} 失败。'.format(a['name'])
            check='在 {} 检查 {} 的触发条件及失败拍前后的信号。'.format(a['at'],a['site'])
    elif first:
        tag=first['tag']
        if tag=='ROUTER_TX_X' and 'header' in first['message'].lower():
            finding='Router 发送监视器在 TX header 中采到了 X/Z。'
            check='对齐第一笔报错的 TX 握手，找出 header 中最先变为 X/Z 的字段并回溯它的驱动。'
        elif tag=='BACH_CORE_INT' and 'SCP exception' in first['message']:
            finding='Core 状态监视器首先报出 SCP 异常中断。'
            check='从第一次中断置位回查异常来源及前一笔任务。'
        elif tag=='BACH_CHECK':
            finding='第一个 UVM 报错来自 Bach checker 的结果比对。'
            check='按首错中的 UID 和 TID，对照参考值与 DUT 输出，定位第一个不同的数据或字段。'
        else:
            finding='首个 UVM 报错由 [{}] 报出。'.format(tag)
            check='从首错的检查点回查其输入和期望值，并用同一笔事务核对上游信号。'
    else:
        return None
    return brief('本次 RTL 日志',finding,facts,check)


def stage_analysis(d, stages=()):
    stage,reason=d['stage'],d['reason']
    if '排队期间定义文件已变化' in reason:
        finding='工作台在启动仿真前重读 Case 定义，得到的内容与提交快照不一致，校验在这里终止。'
        check='核对所选 scene.lst 和 Case 名，确认当前定义后重新提交。'
    elif stage=='Case 定义校验':
        finding='用例定义校验失败，本次执行停在解析所选 Case 的步骤。'
        check='核对本轮提交的清单路径、Case 名称和运行方式。'
    elif stage in ('Slurm 提交','作业资源分配','工作区准备','环境加载'):
        finding='工作台记录的阻塞点是{}。'.format(stage)
        check={'Slurm 提交':'核对 Slurm 拒绝原因和本轮提交参数。','作业资源分配':'核对作业申请的核数与 Slurm 分配记录。',
               '工作区准备':'核对作业账号对本轮源码和运行目录的访问权限及可用空间。','环境加载':'核对环境脚本、依赖和作业账号的执行环境。'}[stage]
    elif stage=='CGen 生成' or stage=='REF 执行':
        finding='本例在{}阶段已有失败记录。'.format(stage)
        check='按这笔运行的 Case 和种子检查生成器的输入与首错。' if stage=='CGen 生成' else '用本例的生成产物和种子检查 REF 首错及其输入。'
    elif stage=='RTL 编译 / 链接' or stage=='RTL 仿真启动':
        finding='故障定位到{}阶段。'.format(stage)
        check='从编译器或链接器的首条错误核对源文件、行号和编译列表。' if stage=='RTL 编译 / 链接' else '核对本次仿真可执行文件、依赖、许可和启动时的 stderr。'
    elif stage in ('RTL 阶段','RTL 仿真运行'):
        finding='本轮记录把失败定位到 RTL 阶段，具体触发点待确认。'
        check='查看同一 Case、同一种子的 RTL 首条断言、UVM_ERROR 或 UVM_FATAL。'
    elif stage=='批次汇总':
        finding='本批次存在执行失败，各 Case 的首个失败阶段见逐例记录。'
        check='展开失败 Case，按该例的阶段和种子定位。'
    else:
        finding='本次失败的具体触发点待确认。'
        check='优先查本作业的调度退出信息和首个失败步骤的输出。'
    facts=['GEN {} / REF {} / RTL {}'.format(*stages)] if len(stages)==3 else []
    if reason:
        facts.append('本次记录 · '+reason)
    return brief('执行记录',finding,facts,check)


def archive_analysis(report):
    """Only pass shareable findings and aggregate facts to the workbench indexes."""
    section=report.get('diagnosis') or {}
    note=re.sub(r'^分析结论\s*[：:]\s*','',section.get('note') or '').strip()
    if not note or note in ('待定位','待定位。','暂无','—'):
        return None
    facts=[]
    for row in (section.get('table') or {}).get('rows',[]):
        if len(row)==2 and isinstance(row[1],str) and row[0] in ('阶段结果','UVM 汇总','错误分布','最终完成计数','UID 关联'):
            facts.append(row[0]+' · '+row[1])
        if len(row)==2 and row[0]=='本轮用例与种子' and isinstance(row[1],str):
            seeds=re.findall(r'\b[gs]seed=\d+\b',row[1])
            if seeds:
                facts.append('本轮种子 · '+'，'.join(seeds))
    return brief('本次 W3 报告',note,facts)


def single_report_matches(report, name, *commands):
    rows=(report.get('cases') or {}).get('rows',[])
    if len(rows)!=1 or len(rows[0])<5 or rows[0][0]!=name:
        return False
    repro=rows[0][4]
    report_command=repro.get('command','') if isinstance(repro,dict) else str(repro)
    seeds=dict(re.findall(r'\b([gs]seed)=(\d+)\b',report_command))
    return all(k not in seeds or seeds[k]==v for cmd in commands for k,v in re.findall(r'\b([gs]seed)=(\d+)\b',cmd))


def add_case_note(analysis, note, reason):
    if not note:
        return analysis
    finding,message=note
    facts=list(analysis['facts'])
    message=re.split(r';\s*(?:case logs?|log|batch log):',message,1,re.I)[0].strip()
    if message and message!=reason:
        facts.append('本例 W3 记录 · '+message)
    return brief('本次 W3 报告' if finding else analysis['source'],finding or analysis['finding'],facts,analysis['check'])


def case_findings(report):
    """Match per-case rows by the full reproduction command, including seeds and occurrences."""
    table=(report.get('analysis') or {}).get('table') or {}
    columns=table.get('columns',[])
    def column(*names):
        return next((columns.index(n) for n in names if n in columns),None)
    case=column('用例','复现命令')
    kind=column('定位','归类')
    note=column('现象 / 首错','本轮证据')
    found=collections.defaultdict(collections.deque)
    if case is None or note is None:
        return found
    for row in table.get('rows',[]):
        if len(row)!=len(columns):
            continue
        value=row[case]
        command=value.get('command','') if isinstance(value,dict) else value
        if not isinstance(command,str) or not command.startswith('cgen '):
            continue
        category=row[kind] if kind is not None else ''
        message=row[note] if isinstance(row[note],str) else ''
        finding=('报告归类为'+category+'。') if category and category not in ('待定位','未知','—') else ''
        found[' '.join(command.split())].append((finding,message))
    return found
