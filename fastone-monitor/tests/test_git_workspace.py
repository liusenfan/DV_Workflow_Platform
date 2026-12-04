"""HTTP dispatch regression, isolated from Git and Slurm."""
import ast,io,json,subprocess,unittest
from pathlib import Path
from types import SimpleNamespace

class GitWorkspace(unittest.TestCase):
    def test_dispatch_uses_request_workspace_in_both_modes(self):
        source=Path(__file__).resolve().parents[1]/'intranet/agent.py'
        tree=ast.parse(source.read_text(encoding='utf-8'))
        agent=next(n for n in tree.body if isinstance(n,ast.ClassDef) and n.name=='Agent')
        post=next(n for n in agent.body if isinstance(n,ast.FunctionDef) and n.name=='handle_post')
        block=next(n for n in post.body if isinstance(n,ast.If) and any(isinstance(c,ast.Str) and c.s=='/api/git-launch' for c in ast.walk(n.test)))
        wrapper=ast.parse('def dispatch(self):\n    pass\n');wrapper.body[0].body=[block]
        for mode in ('daily','full'):
            for action in ('branches','preview','update','submit'):
                seen=[];repo='/fastone/users/alice/project/bach_core/dv_bachcore'
                options=SimpleNamespace(DEFAULT_REPO='~/wrong/dv_bachcore',workspace=lambda p:seen.append(p) or Path(p))
                def launch(path,b):
                    self.assertEqual(str(path),repo);self.assertEqual(b['mode'],mode);return 200,{'ok':True}
                ns=dict(json=json,subprocess=subprocess,session=SimpleNamespace(reg_options=options),launch_git_regression=launch,VersionConfirmationRequired=RuntimeError)
                exec(compile(wrapper,str(source),'exec'),ns)
                raw=json.dumps(dict(mode=mode,action=action,repo=repo)).encode();replies=[]
                handler=SimpleNamespace(path='/api/git-launch',headers={'Content-Length':str(len(raw))},rfile=io.BytesIO(raw),authorized=lambda *a:True,send_data=lambda *a:replies.append(a))
                ns['dispatch'](handler);self.assertEqual(seen,[repo]);self.assertEqual(replies[0][0],200)

if __name__=='__main__':unittest.main()
