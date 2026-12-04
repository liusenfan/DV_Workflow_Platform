"""Per-job simulation policy. No project source/config files are rewritten."""
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import subprocess
import sys
import time

FIELDS=('wave','cov','maxQuit','verbosity','vcsLog','covDutPath')
LEVELS=('UVM_NONE','UVM_LOW','UVM_MEDIUM','UVM_HIGH','UVM_FULL','UVM_DEBUG')

def validate(value):
    if not isinstance(value,dict) or set(value)-set(FIELDS)-{'proc','source'}:raise ValueError('仿真配置字段无效')
    out={k:value.get(k) for k in FIELDS}
    for k in ('wave','cov','vcsLog'):
        if out[k] is not None and (type(out[k]) is not int or out[k] not in (0,1)):raise ValueError(k+' 必须为 0 或 1')
    if out['maxQuit'] is not None and (type(out['maxQuit']) is not int or not 0<=out['maxQuit']<=1000000):raise ValueError('最大退出数须为 0–1000000 的整数')
    if out['verbosity'] is not None and out['verbosity'] not in LEVELS:raise ValueError('日志级别无效')
    if out['covDutPath'] is not None and (not isinstance(out['covDutPath'],str) or not re.fullmatch(r'[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*',out['covDutPath']) or len(out['covDutPath'])>240):raise ValueError('DUT 层次路径无效')
    workers=value.get('proc','allocation')
    if workers!='allocation' and (type(workers) is not int or not 1<=workers<=64):raise ValueError('PROC 须为 1–64 的整数，或跟随申请核数')
    out['proc']=workers;out['source']=str(value.get('source','本次提交'))[:40]
    return out

def concurrency(policy,cpus,single=False):
    if single:return 1
    return cpus if policy['proc']=='allocation' else min(policy['proc'],cpus)

def allocation():
    n=int(os.environ.get('SLURM_CPUS_PER_TASK','0'))
    if not 1<=n<=64:raise ValueError('未取得 Slurm 实际分配核数')
    return n

def install(repo,folder):
    """Redirect only this checkout's regression subprocess to our frozen launcher."""
    repo=Path(repo).resolve();folder=Path(folder).resolve()
    if folder not in repo.parents:raise ValueError('配置只能用于作业私有工作树')
    record=json.loads((folder/'receipt.json').read_text())
    policy=validate(record['simulation']);allocation()
    original=subprocess.Popen
    target=(repo/'verify_tools/script/regression').resolve()
    class PolicyProcess(original):
        def __init__(self,args,*a,**kw):
            if isinstance(args,(list,tuple)) and len(args)>1 and str(args[1])==str(target):
                args=[args[0],str(folder/'sim_policy.py'),'--regression',str(target)]+list(args[2:])
            super().__init__(args,*a,**kw)
    subprocess.Popen=PolicyProcess
    return policy

def apply(g,policy,cpus):
    """Highest-priority explicit values; None retains original config/Case behavior."""
    cfg=g['cfg_info'];inputs=g['input_info']
    for field,key in [('wave','WAVE'),('cov','COV'),('verbosity','UVM_VERBOSITY'),('vcsLog','VCS_LOG'),('covDutPath','COV_DUT_PATH')]:
        if policy[field] is not None:
            cfg[key]=policy[field]
            if key in ('COV','UVM_VERBOSITY','VCS_LOG'):inputs[key]=policy[field]
    workers=concurrency(policy,cpus,g['cmd_name']=='single')
    cfg['PROC']=workers;inputs['PROC']=workers
    if policy['maxQuit'] is not None:
        # Strip all conflicting occurrences, including Case SIM_FULL additions.
        for mapping in (cfg,g.get('caselist',{})):
            for key,value in list(mapping.items()):
                if isinstance(value,str) and 'UVM_MAX_QUIT_COUNT' in value:
                    mapping[key]=re.sub(r'\+UVM_MAX_QUIT_COUNT=[^\s+"\']+','',value)
        cfg['VCS_TB_ARGS']=str(cfg.get('VCS_TB_ARGS',''))+' +UVM_MAX_QUIT_COUNT='+str(policy['maxQuit'])

def instrument(g,policy,folder,cpus):
    reload=g['reload_config'];build=g['build_make_cmd'];proc=g['reload_proc_num']
    def configure():reload();apply(g,policy,cpus)
    def workers():
        g['input_info']['PROC']=concurrency(policy,cpus,g['cmd_name']=='single')
        proc()
    def command(*args):
        # Preserve the worker cap computed from the number of runnable Cases.
        count=g['cfg_info']['PROC'];apply(g,policy,cpus);g['cfg_info']['PROC']=count
        text=build(*args)
        row=dict(time=int(time.time()),pid=os.getpid(),phase='RTL',mode=g['cmd_name'],
                 directory=g['rsim_dir'],case=g['caselist'].get(args[0],''),iteration=args[2],
                 requested=policy,allocatedCores=cpus,effective={k:g['cfg_info'].get(k) for k in
                 ('PROC','WAVE','COV','VCS_TB_ARGS','UVM_VERBOSITY','VCS_LOG','COV_DUT_PATH')},command=text)
        evidence=folder/'simulation-effective';evidence.mkdir(exist_ok=True)
        path=evidence/('{}-{}-{}.json'.format(os.getpid(),args[0],args[2]))
        temp=path.with_suffix('.tmp');temp.write_text(json.dumps(row));os.replace(str(temp),str(path))
        return text
    g.update(reload_config=configure,reload_proc_num=workers,build_make_cmd=command)

def main():
    folder=Path(__file__).resolve().parent
    if Path(os.environ.get('CGEN_W3_JOB_DIR','')).resolve()!=folder:raise ValueError('作业目录不匹配')
    rec=json.loads((folder/'receipt.json').read_text());policy=validate(rec['simulation'])
    if sys.argv[1:2]==['--regression']:
        target=Path(sys.argv[2]).resolve()
        if folder not in target.parents or target.parts[-3:]!=('verify_tools','script','regression'):raise ValueError('非法回归入口')
        sys.argv=[str(target)]+sys.argv[3:]
        ns=runpy.run_path(str(target),run_name='workbench_regression')
        g=ns['main'].__globals__
        # User-facing cfg controls DUT only; CGen manages GEN/REF concurrency.
        if re.search(r'/st/(?:bach_dv|rvcore_dv)/[^/]+$',str(Path.cwd())):
            instrument(g,policy,folder,allocation())
        return g['main']()
    repo=folder/Path(rec['repo']).name
    if sys.argv[1:]!=['--ready']:
        command='source {}; exec {}'.format(shlex.quote(str(repo/'st/bach_dv/env_setup.sh')),
          ' '.join(shlex.quote(x) for x in (sys.executable,'-B',str(folder/'sim_policy.py'),'--ready')))
        os.execv('/bin/csh',['/bin/csh','-f','-c',command])
    if (Path(os.environ.get('VERIFY_REPO','')).resolve()!=repo.resolve()
            or Path(os.environ.get('PROJ_ROOT','')).resolve()!=(folder/'ai_core_50p_temp').resolve()):
        raise ValueError('未进入本轮私有 DV / RTL 环境')
    install(repo,folder);sys.path.insert(0,str(repo/'st/pre_sim/generator/script'))
    import test_cli
    argv=shlex.split(rec['command'])[1:]
    if argv[0]=='sim_batch':
        import cgen_compute
        cfg=test_cli.load_cgen_config(required=True).batch_config();original=dict(cfg);n=allocation()
        workers=concurrency(policy,n)
        cfg.update(run_batch_proc=workers,sim_batch_proc=workers)
        cgen_compute._allocation(n)
        (folder/'cgen-concurrency.json').write_text(json.dumps(dict(policy='allocation-v1' if policy['proc']=='allocation' else 'manual-proc-v1',
            job=os.environ['SLURM_JOB_ID'],time=int(time.time()),requestedCores=rec['cores'],
            requestedProc=policy['proc'],allocatedCores=n,original=original,effective=cfg)))
        print('WORKBENCH CGEN CONCURRENCY: allocated={} run_batch_proc={} sim_batch_proc={}'.format(n,workers,workers),flush=True)
        return cgen_compute.dispatch(test_cli,argv[1:],str(repo/'st/pre_sim/generator/script/cgen'),cfg,command_name='sim_batch',worker_entry='sim_batch')
    return test_cli.main(argv)

if __name__=='__main__':
    try:sys.exit(main())
    except Exception as exc:print('WORKBENCH SIM CONFIG: '+str(exc),file=sys.stderr);sys.exit(2)
