import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

if os.name == 'posix':
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'intranet'))
    from case_sources import run_case_source


@unittest.skipUnless(os.name == 'posix', 'Fastone uses POSIX descriptors')
class RunCaseSourceTest(unittest.TestCase):
    request = 'a' * 32
    path = 'st/pre_sim/test/workload/example/scene_mpw.lst'
    name = 'unit_repeat'
    text = b'- scene = unit\n  description = base\n- subscene = repeat\n  description = repeat\n'

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.folder = self.root / self.request
        self.repo = self.folder / 'dv_bachcore'
        self.file = self.repo / self.path
        self.file.parent.mkdir(parents=True)
        self.file.write_bytes(self.text)
        self.digest = hashlib.sha256(self.text).hexdigest()
        self.receipt = dict(user='viewer', job='749149', request=self.request, privateWorkspace=True)
        self.save_receipt()
        scene = {'path': self.path, 'sha': self.digest}
        (self.folder / 'case-context.json').write_text(json.dumps(dict(scenes={self.name: scene})))

    def save_receipt(self):
        (self.folder / 'receipt.json').write_text(json.dumps(self.receipt))

    def read(self, owner='viewer', name=None, path=None):
        return run_case_source(self.root, owner, self.request, path or self.path, name or self.name)

    def test_batch_and_source_qualified_case(self):
        result = self.read()
        self.assertEqual((result['origin'], result['job'], result['revision']), ('run', '749149', self.digest))
        self.assertEqual([b['startLine'] for b in result['blocks']], [1, 3])
        (self.folder / 'work-one').mkdir()
        self.repo.rename(self.folder / 'work-one' / 'dv_bachcore')
        self.receipt['caseTarget'] = {'name': self.name, 'path': self.path}
        self.save_receipt()
        self.assertEqual(self.read()['blocks'], result['blocks'])

    def test_frozen_content_identity_and_owner(self):
        for query in [dict(owner='other'), dict(path=self.path.replace('_mpw', '')), dict(name='unit')]:
            with self.assertRaises(ValueError):
                self.read(**query)
        self.file.write_bytes(self.text + b'# edited')
        with self.assertRaises(ValueError):
            self.read()
        self.file.write_bytes(self.text)
        self.receipt.pop('privateWorkspace')
        self.save_receipt()
        with self.assertRaises(ValueError):
            self.read()

    def test_checkout_or_file_symlink_is_not_followed(self):
        external = self.root / 'other'
        self.repo.rename(external)
        self.repo.symlink_to(external, target_is_directory=True)
        with self.assertRaises(OSError):
            self.read()
        self.repo.unlink()
        external.rename(self.repo)
        self.file.rename(external)
        self.file.symlink_to(external)
        with self.assertRaises(OSError):
            self.read()
