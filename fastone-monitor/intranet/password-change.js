// This handler is loaded in the authentication worker alongside its login helpers.
async function changePassword(request, db, body) {
  const actor = await identity(request, db);
  if (!actor) fail(401, '登录已失效，请重新登录。');
  const [, oldPassword] = credentials({username: actor.username, password: body.currentPassword}, false);
  const [, newPassword] = credentials({username: actor.username, password: body.newPassword}, true);
  if (newPassword !== body.confirmation) fail(400, '两次输入的新密码不一致。');
  await limit(db, 'password-change:'+actor.username, 20, 900);
  const account = await q(db, 'SELECT salt,digest,revision FROM accounts WHERE username=?', actor.username).first();
  if (!account || !same(await passwordHash(oldPassword, account.salt), account.digest))
    fail(403, '当前密码不正确。');
  if (oldPassword === newPassword) fail(400, '新密码与当前密码相同。');
  const salt = random(16), digest = await passwordHash(newPassword, salt), t = now();
  // Incrementing the revision invalidates existing sessions in the same update.
  const updated = await q(db, `UPDATE accounts SET salt=?,digest=?,revision=revision+1,updated=?
    WHERE username=? AND revision=? AND status='active'
      AND EXISTS(SELECT 1 FROM sessions WHERE token=? AND username=accounts.username
        AND revision=accounts.revision AND expires>?) RETURNING username`,
    salt,digest,t,actor.username,account.revision,actor.token,t).first();
  if (!updated) fail(409, '账号或会话已变更，请重新登录后再试。');
  return reply({message:'密码已修改，请使用新密码重新登录。'});
}
