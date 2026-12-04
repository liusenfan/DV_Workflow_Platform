"""Initialize a NEW empty deployment. Never modifies an existing account database."""
import getpass
import hashlib
import os
from pathlib import Path
import secrets
import sys
import time

def main():
    os.umask(0o077)
    root=Path(__file__).resolve().parent.parent
    os.environ.setdefault('WORKBENCH_SOURCE',str(root/'base'))
    config=Path(os.environ['WORKBENCH_CONFIG']);db_path=Path(os.environ['WORKBENCH_DB'])
    binding=Path(os.environ['WORKBENCH_BINDING_DIR'])
    if db_path.exists():raise SystemExit('Database already exists; initialization refused.')
    password=getpass.getpass('Initial administrator password (3-128 characters): ')
    if not 3<=len(password)<=128 or password!=getpass.getpass('Repeat password: '):raise SystemExit('Invalid password or mismatch.')
    for directory in (config,db_path.parent,binding,config/'tls'):
        directory.mkdir(parents=True,exist_ok=True);directory.chmod(0o700)
    sys.path.insert(0,str(root/'fastone-monitor/intranet'))
    from database import open_database
    db=open_database();salt=secrets.token_hex(16);key=password.encode()
    for prefix in ('bach-dv-pw-v1','bach-dv-pw-v1-final'):
        key=hashlib.pbkdf2_hmac('sha512',key,(prefix+':'+salt).encode(),100000,32)
    now=int(time.time())
    with db:
        db.execute('INSERT INTO accounts(username,display,team,salt,digest,status,role,created,updated,owner_identity) VALUES(?,?,?,?,?,?,?,?,?,?)',
                   ('senfan.liu','Administrator','',salt,key.hex(),'active','admin',now,now,'local-bootstrap'))
    db.close()
    # The gateway verifies/migrates the legacy map on first startup.
    for path,contents in ((config/'bindings.json','{}'),):
        if not path.exists():
            with path.open('x') as stream:stream.write(contents)
    activation=config/'activation.sha256'
    if not activation.exists():
        with activation.open('x') as stream:stream.write(hashlib.sha256(secrets.token_bytes(32)).hexdigest())
    print('Initialized empty database. Administrator: senfan.liu. No jobs or credentials imported.')

if __name__=='__main__':main()
