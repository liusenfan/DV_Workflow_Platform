"""Move the legacy gateway binding map into its private execution-state directory."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile

from environment_pair import parse_bindings, trusted_directory


MAP = 'bindings.json'
MARKER = 'bindings-migration.json'
PENDING_LINK = '.bindings-migration.link'
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
READ = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW


@contextmanager
def legacy_directory(path, uid):
    # A legacy ancestor can be group-writable. Never traverse a symlink, and keep the actual
    # private directory open through replacement so renaming its parent cannot redirect a write.
    fd = os.open('/', DIRECTORY)
    try:
        for name in path.parts[1:]:
            child = os.open(name, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
            info = os.fstat(fd)
            if info.st_uid not in (0, uid) or (info.st_mode & 0o002 and not info.st_mode & stat.S_ISVTX):
                raise RuntimeError('Unsafe legacy directory ancestor')
        info = os.fstat(fd)
        if info.st_uid != uid or stat.S_IMODE(info.st_mode) != 0o700:
            raise RuntimeError('Legacy configuration must be a private owner directory')
        yield fd
    finally:
        os.close(fd)


def read_regular(directory, name, uid, private=True):
    expected = os.stat(name, dir_fd=directory, follow_symlinks=False)
    if not stat.S_ISREG(expected.st_mode):
        raise RuntimeError('Expected a regular migration file')
    fd = os.open(name, READ, dir_fd=directory)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(fd)
        mask = 0o077 if private else 0o022
        if (not os.path.samestat(expected, before) or not stat.S_ISREG(before.st_mode) or before.st_uid != uid
                or before.st_mode & mask or before.st_nlink != 1):
            raise RuntimeError('Unsafe migration file')
        data = stream.read(4 * 1024 * 1024 + 1)
        after = os.fstat(fd)
        if (len(data) > 4 * 1024 * 1024 or before.st_ctime_ns != after.st_ctime_ns
                or len(data) != after.st_size or after.st_nlink != 1):
            raise RuntimeError('Migration file changed or is too large')
        return data, before


def file_result(directory, name):
    try:
        return os.stat(name, dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        return None


def synced_write(folder, directory, name, data):
    fd, tmp = tempfile.mkstemp(dir=str(folder), prefix='.migration-')
    try:
        with os.fdopen(fd, 'wb') as record:
            record.write(data)
            record.flush()
            os.fsync(record.fileno())
        os.replace(tmp, name, dst_dir_fd=directory)
        os.fsync(directory)
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass


def write_marker(config, newfd, record, phase):
    record['phase'] = phase
    synced_write(config, newfd, MARKER, json.dumps(record, sort_keys=True).encode('utf-8'))


def verify_link(directory, name, uid, target):
    info = file_result(directory, name)
    if (not info or not stat.S_ISLNK(info.st_mode) or info.st_uid != uid or info.st_nlink != 1
            or os.readlink(name, dir_fd=directory) != target):
        raise RuntimeError('Unexpected legacy binding link')


def source_record(oldfd, uid):
    data, info = read_regular(oldfd, MAP, uid, private=False)
    parse_bindings(data.decode('utf-8'))
    return data, [info.st_dev, info.st_ino, info.st_ctime_ns, hashlib.sha256(data).hexdigest()]


def migrate(legacy, config, oldfd, newfd, uid):
    target = str(config / MAP)
    old_info = os.fstat(oldfd)
    origin = [str(legacy), old_info.st_dev, old_info.st_ino]
    old = file_result(oldfd, MAP)
    if old is None:
        raise RuntimeError('Missing legacy bindings')
    if file_result(newfd, MARKER) is None:
        if (not stat.S_ISREG(old.st_mode) or file_result(newfd, MAP) is not None
                or file_result(newfd, 'environment-pair.sqlite3') is not None):
            raise RuntimeError('Unexpected pre-existing binding state')
        _, source = source_record(oldfd, uid)
        record = dict(origin=origin, source=source)
        write_marker(config, newfd, record, 'copying')
    else:
        encoded, _ = read_regular(newfd, MARKER, uid)
        record = json.loads(encoded.decode('utf-8'))
        if (not isinstance(record, dict) or record.get('origin') != origin
                or record.get('phase') not in ('copying', 'ready')
                or not isinstance(record.get('source'), list) or len(record['source']) != 4):
            raise RuntimeError('Unexpected migration state')
    if stat.S_ISLNK(old.st_mode):
        verify_link(oldfd, MAP, uid, target)
        canonical, _ = read_regular(newfd, MAP, uid)
        parse_bindings(canonical.decode('utf-8'))
        if record['phase'] == 'copying':
            if hashlib.sha256(canonical).hexdigest() != record['source'][3]:
                raise RuntimeError('Conflicting canonical bindings during migration')
            os.fsync(oldfd)
            write_marker(config, newfd, record, 'ready')
        return
    if record['phase'] != 'copying':
        raise RuntimeError('The migrated legacy link has been replaced')
    data, source = source_record(oldfd, uid)
    if record['source'] != source:
        raise RuntimeError('The legacy binding map changed during migration')
    if file_result(newfd, MAP) is None:
        synced_write(config, newfd, MAP, data)
    existing, _ = read_regular(newfd, MAP, uid)
    if existing != data:
        raise RuntimeError('Conflicting canonical bindings during migration')
    if file_result(oldfd, PENDING_LINK) is None:
        os.symlink(target, PENDING_LINK, dir_fd=oldfd)
    verify_link(oldfd, PENDING_LINK, uid, target)
    if source_record(oldfd, uid)[1] != source:
        raise RuntimeError('The legacy binding map changed before linking')
    os.replace(PENDING_LINK, MAP, src_dir_fd=oldfd, dst_dir_fd=oldfd)
    os.fsync(oldfd)
    write_marker(config, newfd, record, 'ready')


def prepare(legacy, config):
    uid = os.geteuid()
    legacy, config = Path(os.path.abspath(str(legacy))), Path(os.path.abspath(str(config)))
    if legacy == config or config in legacy.parents or legacy in config.parents:
        raise RuntimeError('The legacy and canonical directories must be separate')
    trusted_directory(config.parent, uid)
    with legacy_directory(legacy, uid) as oldfd:
        try:
            config.mkdir(mode=0o700)
        except FileExistsError:
            pass
        trusted_directory(config, uid)
        parentfd = os.open(str(config.parent), DIRECTORY)
        try:
            os.fsync(parentfd)
        finally:
            os.close(parentfd)
        newfd = os.open(str(config), DIRECTORY)
        try:
            if stat.S_IMODE(os.fstat(newfd).st_mode) != 0o700:
                raise RuntimeError('Execution-state directory must be private')
            fd = os.open('bindings-migration.lock', os.O_RDWR | os.O_CREAT | os.O_NONBLOCK | os.O_NOFOLLOW,
                         0o600, dir_fd=newfd)
            with os.fdopen(fd, 'r+b') as lock:
                info = os.fstat(fd)
                if (not stat.S_ISREG(info.st_mode) or info.st_uid != uid or info.st_nlink != 1
                        or info.st_mode & 0o077):
                    raise RuntimeError('Unsafe migration lock')
                fcntl.flock(lock, fcntl.LOCK_EX)
                with legacy_directory(legacy, uid) as current:
                    if not os.path.samestat(os.fstat(oldfd), os.fstat(current)):
                        raise RuntimeError('Legacy configuration directory changed')
                migrate(legacy, config, oldfd, newfd, uid)
                with legacy_directory(legacy, uid) as current:
                    if not os.path.samestat(os.fstat(oldfd), os.fstat(current)):
                        raise RuntimeError('Legacy configuration directory changed')
        finally:
            os.close(newfd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--legacy', required=True)
    parser.add_argument('--config', default=str(Path.home() / '.bach-dv-execution'))
    args = parser.parse_args()
    if os.geteuid() == 0 or os.geteuid() != os.getuid():
        raise SystemExit('Run the migration as the unprivileged workbench gateway')
    os.umask(0o077)
    prepare(args.legacy, args.config)
