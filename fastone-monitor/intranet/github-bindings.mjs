import {constants,closeSync,fstatSync,linkSync,openSync,readFileSync,unlinkSync,writeFileSync,fsyncSync} from 'node:fs';
import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';

function readKey(file){
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)||st.size!==32)throw Error('Invalid GitHub binding key');
    return readFileSync(fd);
  }finally{closeSync(fd)}
}
function vaultKey(config,existing){
  const path=join(config,'github-bindings.key');
  try{return readKey(path)}catch(err){if(err.code!=='ENOENT'||existing)throw err}
  const tmp=path+'.'+randomUUID();
  const fd=openSync(tmp,'wx',0o600);
  try{
    try{writeFileSync(fd,randomBytes(32));fsyncSync(fd)}finally{closeSync(fd)}
    try{linkSync(tmp,path)}catch(err){if(err.code!=='EEXIST')throw err}
    return readKey(path);
  }finally{unlinkSync(tmp)}
}
export async function openGitBindings(db,config){
  const query=(sql,...args)=>db.prepare(sql).bind(...args);
  await query(`CREATE TABLE IF NOT EXISTS github_bindings (
    owner TEXT PRIMARY KEY REFERENCES accounts(username) ON DELETE CASCADE,
    github_id TEXT UNIQUE NOT NULL, login TEXT NOT NULL, secret TEXT, revision TEXT NOT NULL)`).run();
  const hasBinding=await query('SELECT 1 AS present FROM github_bindings LIMIT 1').first();
  const key=vaultKey(config,!!hasBinding);
  const aad=(owner,id)=>Buffer.from(JSON.stringify(['github-binding-v1',owner,String(id)]));
  async function bind(owner,identity,token){
    if(!Number.isSafeInteger(identity.id)||identity.id<=0||typeof identity.login!=='string'||!identity.login)
      throw Error('Invalid GitHub identity');
    const id=String(identity.id),iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(aad(owner,id));
    const encrypted=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
    const secret=Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
    // Unique by immutable GitHub user ID, including while its token needs renewal.
    const row=await query(`INSERT INTO github_bindings(owner,github_id,login,secret,revision)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM accounts WHERE username=? AND status='active')
      AND NOT EXISTS(SELECT 1 FROM github_bindings WHERE github_id=? AND owner<>?)
      ON CONFLICT(owner) DO UPDATE SET login=excluded.login,secret=excluded.secret,revision=excluded.revision
      WHERE github_bindings.github_id=excluded.github_id RETURNING owner`,
      owner,id,identity.login,secret,randomUUID(),owner,id,owner).first();
    return !!row;
  }
  async function credential(owner){
    const row=await query('SELECT github_id,login,secret,revision FROM github_bindings WHERE owner=?',owner).first();
    if(!row?.secret)return null;
    const packed=Buffer.from(row.secret,'base64');
    const cipher=createDecipheriv('aes-256-gcm',key,packed.subarray(0,12));
    cipher.setAAD(aad(owner,row.github_id));cipher.setAuthTag(packed.subarray(12,28));
    const token=Buffer.concat([cipher.update(packed.subarray(28)),cipher.final()]).toString('utf8');
    return {token,identity:{login:row.login,id:Number(row.github_id)},revision:row.revision};
  }
  const meta='SELECT owner,login,secret IS NOT NULL AS authorized FROM github_bindings';
  return {bind,credential,
    info:owner=>query(meta+' WHERE owner=?',owner).first(),
    members:async()=>new Map((await query(meta).all()).results.map(r=>[r.owner,{login:r.login,authorized:!!r.authorized}])),
    disconnect:owner=>query('DELETE FROM github_bindings WHERE owner=?',owner).run(),
    invalidate:(owner,revision)=>query('UPDATE github_bindings SET secret=NULL WHERE owner=? AND revision=?',owner,revision).run()};
}
