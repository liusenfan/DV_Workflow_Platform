"""Export the project fields approved for the workbench reader view."""
import json
import os
import sys

sys.path.insert(0, os.environ.get("WORKBENCH_SAMPLER", "/var/tmp/fastone-monitor-2045"))
import project_bugs as bugs


# PyYAML is installed for the Fastone system Python used by Bug Tool.
READER = """
import hashlib,json,re,sys,tarfile,yaml
envs=json.loads(sys.argv[1])
records=[]
fields={'occurrences':['date','author'], 'analyses':['date','author','analysis'],
        'escape_analyses':['date','author','analysis','reason'],
        'resolutions':['date','author','disposition','reason','additional_analysis']}
archive=tarfile.open(mode='r|',fileobj=sys.stdin)
for file in archive:
    match=re.match(r'^bug_db/([A-Za-z0-9_-]+)/bugs/(BUG-[0-9]{4})[.]yaml$',file.name)
    if not file.isfile() or not match or match.group(1) not in envs: continue
    raw=archive.extractfile(file).read()
    item=yaml.safe_load(raw)
    if item.get('bug_id')!=match.group(2):raise ValueError('Bug ID mismatch')
    record=dict(env=match.group(1),id=item['bug_id'],module=item.get('module',''),
                status=item['status'],issue=item.get('fail_info',item.get('issue','')),
                version=hashlib.sha256(raw).hexdigest())
    for name,keys in fields.items():
        record[name]=[{key:x[key] for key in keys if key in x and not isinstance(x[key],(list,dict))}
                      for x in (item.get(name) or []) if isinstance(x,dict)]
    authors=[x.get('author') for x in record['occurrences'] if x.get('author')]
    record['creator']=authors[0] if authors else ''
    record['people']=sorted(set(x['author'] for name in fields for x in record[name] if x.get('author')))
    records.append(record)
print(json.dumps(records,default=str))
"""

with bugs.locked():
    mirror, commit = bugs.repository("--refresh" in sys.argv[1:])
environments = sorted(bugs.environments(mirror, commit))
archive = bugs.git(mirror, "archive", commit, "bug_db")
records = bugs.run(["/usr/bin/python", "-B", "-c", READER, json.dumps(environments)], stdin=archive)
print(json.dumps(dict(commit=commit, envs=environments, records=json.loads(records.decode()))))
