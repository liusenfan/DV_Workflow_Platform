"""Run binding-state migration and crash recovery using only private fixtures."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

INTRANET = Path(__file__).resolve().parents[1] / 'intranet'
sys.path.insert(0, str(INTRANET))
if sys.platform.startswith('linux'):
    import prepare_environment_state as migrate


@unittest.skipUnless(sys.platform.startswith('linux'), 'Linux file ownership and directory descriptors')
class MigrationTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir='/tmp')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        settings = self.root / '.config'
        settings.mkdir()
        settings.chmod(0o775)
        self.old = settings / 'workbench'
        self.old.mkdir(mode=0o700)
        self.new = self.root / '.bach-dv-execution'
        self.source = self.old / 'bindings.json'
        self.target = self.new / 'bindings.json'
        self.seed = b'{ "admin" : 2001 }\n'
        self.source.write_bytes(self.seed)
        self.source.chmod(0o640)

    def run_prepare(self):
        migrate.prepare(self.old, self.new)

    def fail_after_copy(self):
        original = migrate.synced_write
        def interrupted(folder, directory, name, data):
            original(folder, directory, name, data)
            if name == migrate.MAP:
                raise OSError('simulated interruption')
        with patch.object(migrate, 'synced_write', interrupted), self.assertRaises(OSError):
            self.run_prepare()

    def test_initial_migration_and_idempotent_live_updates(self):
        unrelated = self.old / 'other-config'
        unrelated.write_bytes(b'fixture')
        self.run_prepare()
        self.assertEqual(self.old.parent.stat().st_mode & 0o777, 0o775)
        self.assertEqual(self.new.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o600)
        self.assertFalse((self.new / unrelated.name).exists())
        self.assertEqual(self.target.read_bytes(), self.seed)
        self.assertEqual(os.readlink(str(self.source)), str(self.target))
        self.target.write_bytes(b'{"admin":2001,"qa":2002}\n')
        inode = self.target.stat().st_ino
        self.run_prepare()
        self.assertEqual(self.target.stat().st_ino, inode)
        self.assertEqual(json.loads(self.source.read_text())['qa'], 2002)

    def test_interruption_before_legacy_link_is_retryable(self):
        self.fail_after_copy()
        self.assertFalse(self.source.is_symlink())
        self.assertEqual(self.target.read_bytes(), self.seed)
        self.run_prepare()
        self.assertTrue(self.source.is_symlink())

    def test_interruption_after_legacy_link_is_retryable(self):
        original = migrate.write_marker
        def interrupted(config, fd, record, phase):
            if phase == 'ready':
                raise OSError('simulated interruption')
            return original(config, fd, record, phase)
        with patch.object(migrate, 'write_marker', interrupted), self.assertRaises(OSError):
            self.run_prepare()
        self.assertEqual(os.readlink(str(self.source)), str(self.target))
        self.run_prepare()
        self.assertEqual(json.loads((self.new / migrate.MARKER).read_text())['phase'], 'ready')

    def test_conflict_at_either_copy_fails_without_overwriting(self):
        self.fail_after_copy()
        other = b'{"unrelated":2007}\n'
        self.target.write_bytes(other)
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        self.assertEqual(self.target.read_bytes(), other)
        self.target.write_bytes(self.seed)
        self.source.write_bytes(other)
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        self.assertEqual(self.source.read_bytes(), other)
        self.assertEqual(self.target.read_bytes(), self.seed)
        self.assertFalse(self.source.is_symlink())

    def test_refuses_unsafe_legacy_object_and_unrecognized_target(self):
        self.source.chmod(0o660)
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        self.source.chmod(0o640)
        hardlink = self.old / 'alias'
        os.link(str(self.source), str(hardlink))
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        hardlink.unlink()
        self.source.unlink()
        self.source.symlink_to(self.root / 'outside')
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        self.source.unlink()
        self.source.write_bytes(self.seed)
        self.source.chmod(0o600)
        self.target.write_bytes(b'{}')
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        self.assertFalse(self.source.is_symlink())
        self.assertEqual(self.target.read_bytes(), b'{}')

    def test_refuses_replaced_link_or_canonical_file_after_success(self):
        self.run_prepare()
        self.source.unlink()
        self.source.write_bytes(self.seed)
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        self.source.unlink()
        sentinel = self.root / 'sentinel'
        sentinel.write_bytes(b'{}')
        self.source.symlink_to(sentinel)
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        self.source.unlink()
        self.source.symlink_to(self.target)
        self.target.unlink()
        self.target.symlink_to(sentinel)
        with self.assertRaises(RuntimeError):
            self.run_prepare()
        self.assertEqual(sentinel.read_bytes(), b'{}')

    def test_legacy_ancestor_replacement_cannot_redirect_write(self):
        other = self.root / 'other'
        other.mkdir(mode=0o700)
        victim = other / 'bindings.json'
        victim.write_bytes(b'{"unrelated":17}')
        original = migrate.migrate
        def swapped(*args):
            self.old.rename(self.old.with_name('old-location'))
            self.old.symlink_to(other, target_is_directory=True)
            return original(*args)
        with patch.object(migrate, 'migrate', swapped), self.assertRaises(OSError):
            self.run_prepare()
        self.assertEqual(victim.read_bytes(), b'{"unrelated":17}')
        self.assertFalse(victim.is_symlink())

    def test_bad_binding_data_and_insecure_canonical_parent(self):
        self.source.write_bytes(b'{"qa":2001,"qa":2002}')
        with self.assertRaises(ValueError):
            self.run_prepare()
        self.assertFalse(self.target.exists())
        self.root.chmod(0o775)
        try:
            with self.assertRaises(RuntimeError):
                self.run_prepare()
        finally:
            self.root.chmod(0o700)

    def test_concurrent_gateway_preparations(self):
        if not os.getuid():
            self.skipTest('the production entry point requires an unprivileged gateway')
        args = [sys.executable, '-EsB', str(INTRANET / 'prepare_environment_state.py'),
                '--legacy', str(self.old), '--config', str(self.new)]
        workers = [subprocess.Popen(args) for _ in range(4)]
        self.assertEqual([worker.wait(timeout=10) for worker in workers], [0] * len(workers))
        self.assertEqual(self.target.read_bytes(), self.seed)
        self.assertTrue(self.source.is_symlink())


if __name__ == '__main__':
    unittest.main()
