// Loaded in the intranet authentication worker alongside review().
async function deleteMember(req,db,b){
  const actor=await identity(req,db);
  if(!actor||actor.role!=='admin')fail(403,'需要管理员权限。');
  const name=b.username;
  if(typeof name!=='string'||!namePattern.test(name)||name===actor.username||name===OWNER)
    fail(400,'不能删除当前账号或站点所有者。');
  if(!Number.isSafeInteger(b.revision))fail(400,'账号版本无效。');
  const t=now(),marker=random(16);
  // Keep the username reserved so historical jobs and drafts cannot pass to a new account.
  const changed=q(db,`UPDATE accounts SET status='deleted',role='member',display='',team='',salt=?,
    digest='',reviewer=?,updated=?,revision=revision+1 WHERE username=? AND revision=? AND
    owner_identity IS NULL AND status<>'deleted' AND EXISTS(
      SELECT 1 FROM sessions s JOIN accounts a ON s.username=a.username AND s.revision=a.revision
      WHERE s.token=? AND s.expires>? AND a.status='active' AND a.role='admin')
    RETURNING username`,marker,actor.username,t,name,b.revision,actor.token,t);
  const guard="EXISTS(SELECT 1 FROM accounts WHERE username=? AND status='deleted' AND salt=?)";
  const [rows]=await db.batch([changed,
    q(db,'DELETE FROM sessions WHERE username=? AND '+guard,name,name,marker),
    q(db,'DELETE FROM github_bindings WHERE owner=? AND '+guard,name,name,marker),
    q(db,`UPDATE schedules SET status='cancelled',message='创建人账号已删除',lease=0
      WHERE owner=? AND status IN ('waiting','blocked','dispatching') AND `+guard,name,name,marker)]);
  if(!rows.length)fail(409,'账号或管理员权限已变更，请刷新后重试。');
  return reply({message:'已删除 '+name+'。'});
}
