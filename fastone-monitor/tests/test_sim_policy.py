"""Run on Fastone against the real regression command builder, never execute make."""
import hashlib,json,os,runpy,tempfile,unittest,sys,subprocess,ast,re,fcntl,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import sim_policy
import importlib.util
from types import SimpleNamespace
from unittest.mock import patch

PROJECT=Path('/fastone/users/senfan.liu/proj_lsf/ai_core/dv_bachcore')

class Policy(unittest.TestCase):
 def test_pending_resize_preserves_manual_proc_limit(self):
  source=Path(__file__).resolve().parents[1]/'session.py';tree=ast.parse(source.read_text())
  module=ast.parse('');module.body=[next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='resize_cpus')]
  for target in (1,4):
   with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp);rid='a'*32;folder=root/rid;folder.mkdir();path=folder/'receipt.json'
    path.write_text(json.dumps(dict(request=rid,user='sample',job='123',command='cgen sim_batch sample',cores=8,simulation=dict(proc=2))))
    row=dict(id='123',user='sample',cancellable=True,submitted='date',partition='compute')
    sample=dict(time=time.time(),nodes=[dict(name='compute-1',role='compute',total=64,activity=dict(queue=[row]))])
    commands=[];shapes=[('PENDING',8,1,1,8,'w3-'+rid),('PENDING',target,1,1,target,'w3-'+rid)]
    ns=dict(re=re,json=json,time=time,Path=Path,fcntl=fcntl,hashlib=hashlib,subprocess=subprocess,REGRESSIONS=root,
        m=SimpleNamespace(OWNER='sample',JOB_ID=re.compile(r'\d+'),command=lambda *a:commands.append(a)),
        feed=lambda _:json.dumps(sample).encode(),job_cpu_shape=lambda *a:shapes.pop(0),
        run_diagnosis=SimpleNamespace(json_file=lambda p:json.loads(p.read_text())),save_regression=lambda p,r:p.write_text(json.dumps(r)))
    exec(compile(module,str(source),'exec'),ns)
    with patch.object(Path,'home',return_value=root):status,result=ns['resize_cpus'](dict(job='123',node='compute-1',previous=8,target=target,submitted='date'))
    self.assertEqual(status,400 if target==1 else 200);self.assertEqual(len(commands),0 if target==1 else 1)
    self.assertEqual(json.loads(path.read_text())['simulation']['proc'],2)

 def test_batch_launcher_passes_manual_proc_to_real_cgen_dispatch(self):
  script=PROJECT/'st/pre_sim/generator/script/cgen_compute.py'
  spec=importlib.util.spec_from_file_location('isolated_compute',str(script));compute=importlib.util.module_from_spec(spec);spec.loader.exec_module(compute)
  for proc in (2,'allocation'):
   with self.subTest(proc=proc),tempfile.TemporaryDirectory() as tmp:
    folder=Path(tmp);repo=folder/'dv_bachcore';repo.mkdir()
    (folder/'receipt.json').write_text(json.dumps(dict(repo='/source/dv_bachcore',cores=8,command='cgen sim_batch example',simulation=dict(proc=proc))))
    config=SimpleNamespace(batch_config=lambda:dict(run_batch_proc=16,sim_batch_proc=16),batch_entries=lambda name:[])
    received=[];allocations=[]
    cli=SimpleNamespace(load_cgen_config=lambda **kw:config,parse_batch_command=lambda *a:('example','rsim'),
        roots=lambda:(str(repo/'st/pre_sim'),None),command_sim_batch=lambda argv,batch_cfg_override:received.append(batch_cfg_override))
    original=subprocess.Popen;paths=list(sys.path)
    try:
     with patch.object(sim_policy,'__file__',str(folder/'sim_policy.py')),patch.object(sys,'argv',['sim_policy.py','--ready']),patch.dict(os.environ,dict(CGEN_W3_JOB_DIR=tmp,VERIFY_REPO=str(repo),PROJ_ROOT=str(folder/'ai_core_50p_temp'),SLURM_CPUS_PER_TASK='8',SLURM_JOB_ID='1')),patch.dict(sys.modules,dict(test_cli=cli,cgen_compute=compute)),patch.object(compute,'_allocation',side_effect=lambda n:allocations.append(n)):
      self.assertEqual(sim_policy.main(),0)
     expected=2 if proc==2 else 8
     self.assertEqual(received,[dict(run_batch_proc=expected,sim_batch_proc=expected)])
     self.assertEqual(allocations,[8,expected])
     evidence=json.loads((folder/'cgen-concurrency.json').read_text())
     self.assertEqual(evidence['requestedProc'],proc);self.assertEqual(evidence['allocatedCores'],8)
     self.assertEqual(evidence['effective']['sim_batch_proc'],expected)
    finally:subprocess.Popen=original;sys.path[:]=paths

 def test_child_process_redirect_is_scoped(self):
  with tempfile.TemporaryDirectory() as tmp:
   folder=Path(tmp);repo=folder/'dv';target=repo/'verify_tools/script/regression';target.parent.mkdir(parents=True)
   cwd=repo/'st/bach_dv/rsim';cwd.mkdir(parents=True)
   (folder/'sim_policy.py').write_bytes(Path(sim_policy.__file__).read_bytes())
   (folder/'receipt.json').write_text(json.dumps(dict(simulation=dict(maxQuit=4,wave=1,cov=0))))
   target.write_text("import json\ncfg_info={};input_info={};caselist={1:'one'};cmd_name='batch';rsim_dir='isolated'\ndef reload_config():cfg_info.update(PROC=1,WAVE=0,COV=1)\ndef reload_proc_num():cfg_info['PROC']=min(input_info['PROC'],2)\ndef build_make_cmd(*a):return 'test only'\ndef main():\n reload_config();reload_proc_num();build_make_cmd(1,'one',0);print(json.dumps(cfg_info))\n")
   original=subprocess.Popen;old={k:os.environ.get(k) for k in ('SLURM_CPUS_PER_TASK','CGEN_W3_JOB_DIR')}
   try:
    os.environ.update(SLURM_CPUS_PER_TASK='8',CGEN_W3_JOB_DIR=tmp)
    sim_policy.install(repo,folder)
    actual=json.loads(subprocess.check_output([sys.executable,str(target)],cwd=str(cwd)).decode())
    self.assertEqual((actual['PROC'],actual['WAVE'],actual['COV']),(2,1,0))
    self.assertIn('UVM_MAX_QUIT_COUNT=4',actual['VCS_TB_ARGS'])
    self.assertEqual(subprocess.check_output([sys.executable,'-c','print("untouched")']).decode().strip(),'untouched')
   finally:
    subprocess.Popen=original
    for k,v in old.items():
     if v is None:os.environ.pop(k,None)
     else:os.environ[k]=v

 def test_validation(self):
  for p in ({'wave':True},{'cov':2},{'maxQuit':-1},{'maxQuit':1.5},{'proc':True},{'proc':0},{'proc':65},{'proc':'4'},{'proc':1.5},{'covDutPath':'x;echo bad'},{'unknown':1}):
   with self.assertRaises(ValueError):sim_policy.validate(p)
  self.assertEqual(sim_policy.validate({'maxQuit':0})['maxQuit'],0)
  self.assertEqual(sim_policy.validate({'proc':8})['proc'],8)
  self.assertEqual(sim_policy.concurrency(sim_policy.validate({'proc':8}),2),2)

 def test_real_single_and_batch_builders(self):
  files=[PROJECT/'verify_tools/script/regression']+list((PROJECT/'st/bach_dv/rsim/env_cfg').glob('*.cfg'))
  before={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in files}
  for mode in ('single','batch'):
   for inherit,proc in ((False,1),(False,4),(False,'allocation'),(True,'allocation')):
    with self.subTest(mode=mode,inherit=inherit,proc=proc), tempfile.TemporaryDirectory() as tmp:
     ns=runpy.run_path(str(files[0]),run_name='isolated_config_test');g=ns['main'].__globals__
     g.update(cmd_name=mode,rsim_dir=tmp,cfg_dir=str(PROJECT/'st/bach_dv/rsim/env_cfg'),cfg_name='batch.cfg',cfg_abs=str(PROJECT/'st/bach_dv/rsim/env_cfg/single.cfg'),run_case_sum=5,sim_dir=tmp,batch_simrpt_dir=tmp)
     g['read_config']();g['input_info'].update(DEBUG=0,GLITCH=0);g['cfg_info'].setdefault('PROFILE',0)
     policy=sim_policy.validate({} if inherit else dict(maxQuit=7,wave=1,cov=0,verbosity='UVM_HIGH',vcsLog=1,covDutPath='tb_top.u_bach_core'))
     policy['proc']=proc
     sim_policy.instrument(g,policy,Path(tmp),8)
     g['reload_config']();g['reload_proc_num']()
     g['caselist'].update({1:'sample','vcs_tb_args_sample':'+HELLO=1+UVM_MAX_QUIT_COUNT=99','sim_full_sample':'+UVM_MAX_QUIT_COUNT=88 +MORE=1'})
     command=g['build_make_cmd'](1,'sample',0)
     if inherit:
      self.assertIn('+UVM_MAX_QUIT_COUNT=99',command)
      self.assertIn('WAVE='+('1' if mode=='single' else '0'),command)
     else:
      self.assertEqual(command.count('UVM_MAX_QUIT_COUNT='),1)
      for part in ('+UVM_MAX_QUIT_COUNT=7','WAVE=1','COV=0','SIM_VERBOSITY=UVM_HIGH','VCS_LOG=1','+HELLO=1','+MORE=1'):self.assertIn(part,command)
     self.assertEqual(g['cfg_info']['PROC'],1 if mode=='single' else min(5,8 if proc=='allocation' else proc))
     evidence=json.loads(next((Path(tmp)/'simulation-effective').glob('*.json')).read_text())
     self.assertEqual(evidence['allocatedCores'],8);self.assertEqual(evidence['command'],command)
     # Repeated build must not append another MAX_QUIT argument.
     if not inherit:self.assertEqual(g['build_make_cmd'](1,'sample',1).count('UVM_MAX_QUIT_COUNT='),1)
  self.assertEqual(before,{str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in files})

if __name__=='__main__':unittest.main()
