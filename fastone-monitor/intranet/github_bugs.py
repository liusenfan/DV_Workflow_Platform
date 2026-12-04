"""Personal GitHub writes for the intranet Bug form. Credentials arrive only on stdin."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, HTTPRedirectHandler, Request

sys.path.insert(0, os.environ.get("WORKBENCH_SAMPLER", "/var/tmp/fastone-monitor-2045"))
import project_bugs as bugs

REPO = "/repos/perfechpitch/bach_core_bug_sys"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def github(path, token, payload=None):
    headers = {"Authorization": "Bearer " + token, "User-Agent": "bach-dv-workbench",
               "Accept": "application/vnd.github+json"}
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode()
    req = Request("https://api.github.com" + path, data=body, headers=headers,
                  method="GET" if body is None else "PUT")
    try:
        with build_opener(NoRedirect()).open(req, timeout=20) as res:
            return json.load(res)
    except HTTPError as e:
        msg = {401:"GitHub 授权已失效，请重新授权。",403:"GitHub 拒绝操作，请核对仓库写权限、组织审批和分支规则。",
               404:"GitHub 无法访问目标仓库或文件，请检查令牌所选仓库。",
               409:"仓库版本已变化，请刷新后重新打开表单。",
               422:"GitHub 未接受写入，请核对分支规则或刷新后重新提交。"}
        raise bugs.Problem(msg.get(e.code,"GitHub 请求未完成，请稍后重试。"), e.code if e.code in msg else 502)
    except (OSError, URLError, ValueError):
        raise bugs.Problem("GitHub 暂不可达，请保留表单后重试。",503)


def identity(token):
    user = github("/user",token)
    repo = github(REPO,token)
    if repo.get("full_name","").lower()!=REPO[7:].lower() or not repo.get("permissions",{}).get("push"):
        raise bugs.Problem("该 GitHub 账号没有目标 Bug 仓库的写权限。",403)
    return {"login":user["login"],"id":user["id"]}


def render(mirror, head, req, bug_id, raw, login, actor):
    code=bugs.git(mirror,"show",head+":tools/bugtool.py")
    if hashlib.sha256(code).hexdigest()!=bugs.TOOL_SHA256:
        raise bugs.Problem("仓库 Bug 工具已更新，需核对格式后再写入。",409)
    action=req["action"]
    answers=bugs.prompt(req,action)
    manual={}
    if action in ("create","reopen") or (action=="close" and req.get("disposition")=="fixed"):
        manual=dict(sim_dir=bugs.field(req,"rsim"),sim_cmd=bugs.field(req,"sim_cmd",False),
                    verify="unavailable",design="unavailable",source="workbench_manual")
    fix=None
    if action=="close" and req.get("disposition")=="fixed":
        kind=bugs.field(req,"fix_repo")
        if kind not in ("verify","design"):raise bugs.Problem("请选择修复仓库。")
        repo=bugs.VERIFY if kind=="verify" else Path(os.environ.get("WORKBENCH_DESIGN_REPO",str(bugs.VERIFY.parent/"ai_core_50p_temp")))
        before,after=(bugs.field(req,k) for k in ("before_commit","after_commit"))
        if not all(re.fullmatch("[a-fA-F0-9]{40}",s) for s in (before,after)):raise bugs.Problem("请填写发现及修复版本的完整 40 位提交号。")
        if not repo.is_dir():raise bugs.Problem("项目修复仓库暂不可读。",503)
        for sha in (before,after):
            if bugs.git(repo,"cat-file","-t",sha).strip()!=b"commit":raise bugs.Problem("该版本不是项目提交。")
        fix=dict(kind=kind,repo=str(repo),before=before.lower())
        manual[kind]=dict(available=True,commit=after.lower())
    with tempfile.TemporaryDirectory() as td:
        tmp=Path(td)
        (tmp/"bugtool.py").write_bytes(code)
        db=tmp/"db"; folder=db/"bugs";folder.mkdir(parents=True)
        out=folder/(bug_id+".yaml")
        if raw is not None: out.write_bytes(raw)
        context=dict(id=bug_id,author=login,workbench=actor,db=str(db),scene=manual,fix=fix,action=action,tool=bugs.TOOLS[action])
        (tmp/"context.json").write_text(json.dumps(context))
        # Use the repository's pinned form validation and YAML formatting on a single private file.
        # The driver has no GitHub credential. GitHub performs the actual commit as the token owner.
        bugs.run(["/usr/bin/python","-B","-c",DRIVER],cwd=tmp,stdin=answers,
                 env={"PATH":"/usr/bin:/bin","PYTHONIOENCODING":"utf-8","LANG":"en_US.UTF-8"})
        return out.read_bytes()


DRIVER = """
import json,sys,bugtool as t
c=json.load(open('context.json'))
t.BugStore.next_id=lambda self:c['id']
t.snapshot_from_args=lambda args:c['scene']
native_changes=t.collect_resolution_changes
def changes(old,snap,args,resolvers):
    fix=c['fix'];kind=fix['kind'];old=dict(old)
    if isinstance(old.get(kind),dict) and old[kind].get('commit') and old[kind]['commit']!=fix['before']:
        raise t.BugToolError('Original commit differs from the recorded failure.')
    old[kind]=dict(available=True,commit=fix['before'])
    setattr(args,kind+'_repo',fix['repo'])
    return native_changes(old,snap,args,resolvers)
t.collect_resolution_changes=changes
native_event=t.event
def event(author,payload):
    item=native_event(author,payload)
    item['workbench_user']=c['workbench']
    return item
t.event=event
sys.argv=[c['tool'],'--skip-update','--local-test','--db',c['db'],'--author',c['author']]
if c['action']!='create':sys.argv.append(c['id'])
sys.exit(t.main(c['tool']))
"""


def prepare(req,login,actor):
    action=bugs.field(req,"action");env=bugs.field(req,"env")
    if action not in bugs.TOOLS or not bugs.ENV_NAME.fullmatch(env):raise bugs.Problem("无效的 Bug 操作或环境。")
    with bugs.locked():
        mirror,head=bugs.repository(True)
    if env not in bugs.environments(mirror,head):raise bugs.Problem("未知的验证环境。")
    raw=None
    if action=="create":
        paths=bugs.git(mirror,"ls-tree","-r","--name-only",head,"bug_db/"+env+"/bugs").decode().splitlines()
        ids=[int(Path(p).stem[4:]) for p in paths if bugs.BUG_ID.fullmatch(Path(p).stem)]
        num=max(ids or [0])+1
        if num>9999: raise bugs.Problem("环境 Bug 编号已用完。",409)
        bug_id="BUG-%04d"%num
    else:
        bug_id=bugs.field(req,"id")
        path=bugs.key(env,bug_id)
        raw=bugs.git(mirror,"show",head+":"+path)
        if req.get("version")!=hashlib.sha256(raw).hexdigest():raise bugs.Problem("Bug 已更新，请重新打开详情。",409)
    target=bugs.key(env,bug_id)
    data=render(mirror,head,req,bug_id,raw,login,actor)
    update=dict(branch="main",message="Workbench "+action+" "+env+"/"+bug_id+" ("+actor+")\n\nWorkbench-Request: "+req["request"],
                content=base64.b64encode(data).decode())
    if raw is not None:
        update["sha"]=bugs.git(mirror,"rev-parse",head+":"+target).decode().strip()
    return dict(env=env,id=bug_id,path=target,update=update)


def save(path,obj):
    with tempfile.NamedTemporaryFile(dir=str(path.parent),mode="w",delete=False) as f:
        json.dump(obj,f);f.flush();os.fsync(f.fileno())
    os.replace(f.name,str(path))


def write(req,token,user,actor):
    rid=bugs.field(req,"request")
    if not re.fullmatch("[a-f0-9]{32}",rid):raise bugs.Problem("无效请求编号。")
    state=Path(os.environ["WORKBENCH_CONFIG"])/"github-bug-writes"
    state.mkdir(mode=0o700,exist_ok=True)
    key=hashlib.sha256((actor+"/"+str(user["id"])+"/"+rid).encode()).hexdigest()
    path=state/(key+".json");fingerprint=hashlib.sha256(json.dumps(req,sort_keys=True).encode()).hexdigest()
    with (state/(key+".lock")).open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        recovering=path.exists()
        if recovering:
            saved=json.loads(path.read_text())
            if saved["fingerprint"]!=fingerprint:raise bugs.Problem("该编号已经用于其他提交。",409)
            if "result" in saved:return saved["result"]
            intent=saved["intent"]
            commits=github(REPO+"/commits?sha=main&per_page=100&path="+intent["path"],token)
            done=next((c for c in commits if c["commit"]["message"]==intent["update"]["message"]
                       and (c.get("author") or {}).get("id")==user["id"]),None)
            if done:
                result=dict(env=intent["env"],id=intent["id"],commit=done["sha"])
                save(path,dict(fingerprint=fingerprint,result=result));return result
        else:
            intent=prepare(req,user["login"],actor)
            save(path,dict(fingerprint=fingerprint,intent=intent))
        try:
            response=github(REPO+"/contents/"+intent["path"],token,intent["update"])
        except bugs.Problem as e:
            if not recovering and e.status in (409,422):
                # The server definitively rejected this attempted change; a fresh retry may allocate a new ID.
                path.unlink()
            raise
        result=dict(env=intent["env"],id=intent["id"],commit=response["commit"]["sha"])
        save(path,dict(fingerprint=fingerprint,result=result));return result


if __name__=="__main__":
    os.umask(0o077)
    try:
        data=json.load(sys.stdin)
        if data["op"]=="connect":result=identity(data["token"])
        else:result=write(data["form"],data["token"],data["identity"],data["actor"])
        print(json.dumps({"status":200,"data":result}))
    except bugs.Problem as exc:
        print(json.dumps({"status":exc.status,"data":{"message":str(exc)}}))
    except Exception:
        print(json.dumps({"status":503,"data":{"message":"GitHub 提单暂未完成，请刷新项目库核对后重试。"}}))
