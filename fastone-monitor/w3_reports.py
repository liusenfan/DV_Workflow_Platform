"""Account-private archives of the W3 HTML report emitted by CGen."""
import hashlib
import fcntl
from html import escape
import json
import os
import re
import tempfile
from functools import lru_cache
from html.parser import HTMLParser
from pathlib import Path
from xml.etree.ElementTree import Element, SubElement

ROOT = Path.home()/'.local/state/fastone-monitor/w3-reports'
MAX_BYTES = 8 * 1024 * 1024


class ReportText(HTMLParser):
    """Keep report structure and text only. Never load referenced resources."""
    tags = set('header h1 main section div h2 h3 p details summary table thead tbody tr td th '
               'strong span pre code dl dt dd'.split())

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Element('report')
        self.stack = [self.root]
        self.count = 0

    def handle_starttag(self, tag, attrs):
        if tag not in self.tags:
            return
        self.count += 1
        if self.count > 200000 or len(self.stack) > 64:
            raise ValueError('报告结构过大。')
        attrs = {k:v for k,v in attrs if k in ('id','class') and isinstance(v,str)}
        self.stack.append(SubElement(self.stack[-1],tag,attrs))

    def handle_endtag(self, tag):
        if tag in self.tags and self.stack[-1].tag==tag:
            self.stack.pop()

    def handle_data(self, data):
        if len(self.stack)>1:
            node=self.stack[-1]
            if len(node):
                node[-1].tail=(node[-1].tail or '')+data
            else:
                node.text=(node.text or '')+data


def words(node):
    return ''.join(node.itertext()).strip() if node is not None else ''


def read_table(table):
    if table is None:
        return None
    columns=[words(c) for c in table.findall('./thead/tr/th')]
    rows=[]
    for row in table.findall('./tbody/tr'):
        values=[]
        for cell in row.findall('./td'):
            disclosure=cell.find('details')
            if disclosure is None:
                values.append(words(cell))
            else:
                # Newer reports place a case name and a copyable command in one cell.
                values.append(dict(label=(cell.text or '')+''.join(words(c) for c in cell if c is not disclosure),
                                   summary=words(disclosure.find('summary')),command=words(disclosure.find('pre'))))
        rows.append(values)
    return dict(columns=columns,rows=rows)


def parse(raw):
    if not raw or len(raw)>MAX_BYTES:
        raise ValueError('请选择不超过 8 MiB 的 W3 HTML 报告。')
    parser=ReportText()
    parser.feed(raw.decode('utf-8-sig')); parser.close()
    tree=parser.root
    header=tree.find('header')
    match=re.search(r'\b(PASS|FAIL|INFRA_ERROR|CANCELLED|REPORT_BLOCKED)\s*·\s*CGen Run\s+([A-Za-z0-9_.-]+)',words(header))
    title=words(tree.find('.//header//h1'))
    results=tree.find('.//section[@id="results"]')
    if not match or results is None or not title:
        raise ValueError('未识别到 W3 回归报告的 Run ID、判定或结果区。')
    metrics={words(div.find('span')):words(div.find('strong')) for div in results.findall('.//div[@class="kpi"]')}
    keys=['Case 总例数' if 'Case 总例数' in metrics else 'RTL 总例数','通过','失败','未运行']
    if not all(re.fullmatch(r'\d+',metrics.get(k,'')) for k in keys):
        raise ValueError('RTL 汇总缺少总例数、通过、失败或未运行数。')
    total,passed,failed,unrun=[int(metrics[k]) for k in keys]
    unknown=int(metrics.get('未知','0'))
    if unknown<0 or total!=passed+failed+unrun+unknown:
        raise ValueError('报告中的 RTL 分类计数与总数不一致。')
    rate=re.search(r'RTL\s*通过率\s*(\d+(?:\.\d+)?%)',words(results))
    meta=dict(id=hashlib.sha256(raw).hexdigest(),run=match[2],verdict=match[1],title=title,
              total=total,passed=passed,failed=failed,unrun=unrun,unknown=unknown,rate=rate[1] if rate else None)
    tables=[read_table(t) for t in results.findall('.//table')]
    def table_with(column):
        return next((table for table in tables if column in table['columns']),None)
    def section(key):
        node=tree.find('.//section[@id="'+key+'"]')
        if node is None:
            return None
        return dict(title=words(node.find('h2')),note=words(node.find('p')),table=read_table(node.find('.//table')))
    cases=tree.find('.//details[@id="case-results"]')
    evidence=tree.find('.//section[@id="evidence"]/dl')
    versions=[] if evidence is None else [[words(k),words(v)] for k,v in zip(evidence.findall('dt'),evidence.findall('dd'))]
    return dict(meta=meta,coverage=table_with('SCORE'),stages=table_with('阶段或环境'),
                cases=read_table(cases.find('.//table')) if cases is not None else None,
                diagnosis=section('diagnosis'),analysis=section('bug-analysis'),exceptions=section('unrun'),versions=versions)


def archive(raw):
    report=parse(raw)
    ROOT.mkdir(mode=0o700,parents=True,exist_ok=True)
    path=ROOT/(report['meta']['id']+'.json')
    if not path.with_suffix('.html').exists():
        write_atomic(path.with_suffix('.html'),raw)
    if not path.exists():
        with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=str(ROOT),delete=False) as f:
            json.dump(report,f,ensure_ascii=False,separators=(',',':'))
        os.replace(f.name,str(path))
    return report['meta']


def write_atomic(path, content):
    with tempfile.NamedTemporaryFile(dir=str(path.parent),delete=False) as out:
        out.write(content)
    os.replace(out.name,str(path))


def finish_report(folder, rec, state, verdict, diagnosis):
    """Attach a fixed report using this request's evidence, including pre-DUT failures."""
    keyfile=folder/'report.id'
    if keyfile.is_file():
        return
    with (folder/'report.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if keyfile.is_file():
            return
        path=folder/'report.html'
        missing=''
        if path.is_file():
            try:
                meta=archive(path.read_bytes())
                write_atomic(keyfile,meta['id'].encode())
                return
            except (ValueError,UnicodeError) as exc:missing='原生 HTML 无法解析：'+str(exc)
        path=folder/'workbench-report.html'
        if not path.exists():
            history_path=folder/'case-history.json'
            hist=json.loads(history_path.read_text()) if history_path.is_file() else {}
            if hist.get('request')!=rec['request'] or hist.get('job')!=rec.get('job'):
                hist={}
            task=diagnosis.get('task') or {}
            rows=hist.get('rows',[])
            if not rows and rec['command'].startswith(('case-run single ','cgen sim ')) and task.get('dut')=='未启动':
                rows=[dict(name=rec['command'].split()[2],command=rec['command'],stages=['—','—','UNRUN'])]
            e=lambda v:escape(str(v or '—'))
            def table(headers,values):
                return '<table><thead><tr>'+''.join('<th>'+e(k)+'</th>' for k in headers)+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+e(x)+'</td>' for x in row)+'</tr>' for row in values)+'</tbody></table>'
            counts=dict.fromkeys(('PASS','FAIL','UNRUN','UNKNOWN'),0)
            cases=[]
            for r in rows:
                gen,ref,rtl=r.get('stages') or ['—','—',r.get('result','UNKNOWN')]
                if task.get('dut')=='未启动' and len(rows)==1:
                    rtl='UNRUN'
                counts[rtl if rtl in counts else 'UNKNOWN']+=1
                cases.append((r.get('name'),gen,ref,rtl,r.get('command')))
            outcome='CANCELLED' if state=='CANCELLED' else verdict if verdict in ('PASS','FAIL') else 'REPORT_BLOCKED'
            if outcome=='PASS' and (not cases or counts['PASS']!=len(cases)):
                outcome='REPORT_BLOCKED'
            metrics=dict(zip(['RTL 总例数','通过','失败','未运行','未知'],[len(rows)]+[counts[k] for k in ('PASS','FAIL','UNRUN','UNKNOWN')]))
            evidence={'请求号':rec['request'],'Slurm 作业':rec.get('job'),'调度状态':state,'运行命令':rec['command'],'Verify 基线':hist.get('verify'),'Design 基线':hist.get('rtl'),'作业日志':rec.get('log')}
            html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>W3 回归报告</title><header><h1>'+e(rec['command'])+'</h1> <p>'+outcome+' · CGen Run '+e(rec['request'])+'</p></header><main><section id="results"><h2>本轮结果</h2>'
            html+=''.join('<div class="kpi"><strong>'+str(v)+'</strong><span>'+k+'</span></div>' for k,v in metrics.items())
            html+='</section><section id="diagnosis"><h2>阶段与原因</h2><p>'+e(' · '.join(str(task[k]) for k in ('stage','dut','reason') if task.get(k)) or '没有已确认的失败原因')+'</p></section>'
            html+='<details id="case-results" open><summary>逐例结果</summary>'+table(['用例','GEN','REF','RTL','复现'],cases)+'</details>'
            gaps=['缺少同轮 Checker、VDB 和 URG 归属原件。']
            if missing:gaps.append(missing)
            if not rows:gaps.append('缺少逐例终态，实例分母尚未核实。')
            if not hist.get('rtl') or not hist.get('verify'):gaps.append('缺少完整的双仓版本记录。')
            html+='<section id="unrun"><h2>证据缺项</h2><p>'+e(' '.join(gaps))+'</p></section><section id="evidence"><h2>运行原件</h2><dl>'+''.join('<dt>'+k+'</dt><dd>'+e(v)+'</dd>' for k,v in evidence.items())+'</dl></section></main></html>'
            raw=html.encode()
            parse(raw)
            write_atomic(path,raw)
        meta=archive(path.read_bytes())
        write_atomic(keyfile,meta['id'].encode())


def publish_snapshot(folder, rec, facts, state):
    """Append a report version from canonical facts; never re-interpret evidence."""
    with (folder/'report.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        keyfile=folder/'report.id'
        previous=keyfile.read_text().strip() if keyfile.is_file() else ''
        old={}
        if re.fullmatch(r'[a-f0-9]{64}',previous):
            try:old=json.loads((ROOT/(previous+'.json')).read_text())
            except (OSError,ValueError):pass
        if old.get('meta',{}).get('resultVersion')==facts['resultVersion']:return previous
        original=old.get('meta',{}).get('originalReport','') if old.get('meta',{}).get('resultVersion') else previous
        if not original and (folder/'report.html').is_file():
            try:original=archive((folder/'report.html').read_bytes())['id']
            except (ValueError,UnicodeError):pass
        rows=facts['cases'];progress=facts.get('caseProgress') or {}
        counts={k:sum(r['result']==k for r in rows) for k in ('PASS','FAIL')}
        pending=len(rows)-counts['PASS']-counts['FAIL']
        outcome=facts.get('result') or ('CANCELLED' if state=='CANCELLED' else 'REPORT_BLOCKED')
        e=lambda v:escape(str(v if v is not None else '—'))
        # Parser-compatible totals, explicitly overall Case outcomes (not RTL-only outcomes).
        metrics=dict(zip(['Case 总例数','通过','失败','未运行','未知'],[len(rows),counts['PASS'],counts['FAIL'],0,pending]))
        html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><header><h1>'+e(rec['command'])+'</h1> <p>'+outcome+' · CGen Run '+rec['request']+'</p></header><main><section id="results"><h2>Case 整体结果（GEN / REF / RTL）</h2><p>统计单位为执行实例。总数包含待核对项；不将 REF 失败解释为 RTL 失败。完整计划：'+('已确认' if progress.get('exact',True) else '未确认')+'。结果版本 '+facts['resultVersion']+'</p>'
        html+=''.join('<div class="kpi"><strong>'+str(v)+'</strong><span>'+k+'</span></div>' for k,v in metrics.items())+'</section>'
        html+='<details id="case-results" open><summary>逐例结果</summary><table><thead><tr>'+''.join('<th>'+v+'</th>' for v in ('用例','结果','GEN','REF','RTL','原因','实例编号'))+'</tr></thead><tbody>'
        for r in rows:
            html+='<tr>'+''.join('<td>'+e(v)+'</td>' for v in [r['case_name'],r['result']]+r['stages']+[r.get('reason',''),r['occurrenceId']])+'</tr>'
        html+='</tbody></table></details><section id="diagnosis"><h2>统一分析</h2><p>'+e(facts.get('diagnosis',{}).get('reason',''))+'</p></section></main></html>'
        raw=html.encode();meta=archive(raw);path=ROOT/(meta['id']+'.json');report=json.loads(path.read_text())
        report['meta'].update(resultVersion=facts['resultVersion'],request=rec['request'],originalReport=original,
                              counting='case-overall',planned=progress.get('total',len(rows)),exact=progress.get('exact',True),pending=pending)
        report['preliminary']=facts.get('diagnosis',{}).get('analysis')
        if original:
            try:
                original_data=json.loads((ROOT/(original+'.json')).read_text())
                for field in ('coverage','versions'):report[field]=original_data.get(field)
            except (OSError,ValueError):pass
        write_atomic(path,json.dumps(report,ensure_ascii=False).encode())
        versions=folder/'report-versions.json'
        try:history=json.loads(versions.read_text())
        except (OSError,ValueError):history=[]
        if previous and not any(v['id']==previous for v in history):history.append(dict(id=previous,resultVersion=old.get('meta',{}).get('resultVersion')))
        if not any(v['id']==meta['id'] for v in history):history.append(dict(id=meta['id'],resultVersion=facts['resultVersion']))
        write_atomic(versions,json.dumps(history).encode())
        write_atomic(keyfile,meta['id'].encode())
        return meta['id']


def read(key):
    if not re.fullmatch(r'[0-9a-f]{64}',key):
        raise ValueError('无效报告编号。')
    return json.loads((ROOT/(key+'.json')).read_text(encoding='utf-8'))


@lru_cache(maxsize=256)
def summary(key,stamp):
    return read(key)['meta']


def catalog():
    rows=[summary(p.stem,p.stat().st_mtime_ns) for p in ROOT.glob('*.json') if re.fullmatch(r'[0-9a-f]{64}',p.stem)]
    return sorted(rows,key=lambda r:r['run'],reverse=True)


if __name__=='__main__':
    import sys
    directory=Path(sys.argv[1])
    with (directory/'report.html').open('rb') as source:
        meta=archive(source.read(MAX_BYTES+1))
    with tempfile.NamedTemporaryFile(mode='w',dir=str(directory),delete=False) as dest:
        dest.write(meta['id'])
    os.replace(dest.name,str(directory/'report.id'))
