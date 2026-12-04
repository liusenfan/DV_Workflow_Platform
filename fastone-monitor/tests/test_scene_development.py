import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('w5', Path(__file__).resolve().parents[1] / 'intranet/scene_development.py')
w5 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w5)


class SceneAuthoring(unittest.TestCase):
    def config(self):
        return dict(name='w5_test', description='测试', scene=dict(execution_mode='full', task_num=63),
                    tasks=[dict(unit='dte', program='ts/base/a.S')], extra=[])

    def test_task_count_and_alignment(self):
        text = w5.compose(self.config())
        self.assertIn('task_num=1', text)
        self.assertNotIn('task_num=63', text)
        self.assertEqual(len(set(line.index('=') for line in text.splitlines())), 1)

    def test_cannot_inject_new_scene(self):
        for field, value in [('name', '../other'), ('description', 'x\n- scene = other')]:
            cfg = self.config()
            cfg[field] = value
            with self.assertRaises(ValueError):
                w5.compose(cfg)

    def test_cannot_override_core_fields(self):
        cfg = self.config()
        for key in ['scene', 'subscene', 'scene_cfg', 'task.0']:
            cfg['extra'] = [dict(key=key, value='x')]
            with self.assertRaises(ValueError):
                w5.compose(cfg)

    def test_advanced_and_message_preserved(self):
        cfg = self.config()
        cfg['extra'] = [dict(key='task.0.params', value='size=256'),dict(key='datain_task',value='unit=dte, pid=1, program=ts/base/a.S')]
        cfg['usr_msg_cfg'] = dict(usr_num=1, msg_num=1, err_msg_num=0)
        text = w5.compose(cfg)
        self.assertIn('err_msg_num=0', text)
        self.assertIn('size=256', text)
        self.assertIn('datain_task', text)


if __name__ == '__main__':
    unittest.main()
