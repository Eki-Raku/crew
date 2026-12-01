import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from crew import core


@unittest.skipUnless(os.name == 'nt', 'requires native Windows file handles')
class WindowsFiles(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / '工作 区#'
        self.root.mkdir()

    def test_native_stable_lock_file(self):
        path = self.root / '配置'
        lock_file = path.with_name('配置.lock')
        with core.lock(path):
            original = lock_file.stat()
            with self.assertRaises(PermissionError):
                lock_file.unlink()
        with core.lock(path):
            self.assertTrue(os.path.samestat(original, lock_file.stat()))
        self.assertTrue(lock_file.exists())

    def test_native_directory_handle_pins_ancestor(self):
        parent = self.root / 'parent'
        child = parent / 'child'
        with core.directory_fd(child, create=True):
            with self.assertRaises(PermissionError):
                parent.rename(self.root / 'moved')
        parent.rename(self.root / 'moved')
        self.assertTrue((self.root / 'moved' / 'child').is_dir())

    def test_native_reject_junction(self):
        outside = self.root / '目标'
        outside.mkdir()
        junction = self.root / '入口'
        result = subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/j', str(junction), str(outside)],
                                capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        with self.assertRaises((core.Error, OSError)):
            core.atomic(junction / 'file', 'redirected')
        with self.assertRaises((core.Error, OSError)):
            core.atomic(junction, 'overwrite')
        self.assertEqual(list(outside.iterdir()), [])

    def test_native_reject_device_stream_and_ambiguous_paths(self):
        for name in ('NUL.txt', 'COM¹', 'file:stream', 'file.'):
            with self.subTest(name=name), self.assertRaises(core.Error):
                core.atomic(self.root / name, 'bad')
        for path in (r'C:relative', r'\rooted', r'\\.\NUL', r'\\?\C:\device'):
            with self.subTest(path=path), self.assertRaises(core.Error):
                core.read_text(path)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_native_sharing_conflict_preserves_target_then_retry_succeeds(self):
        path = self.root / '共享'
        core.atomic(path, 'before')
        with path.open('rb') as reader:  # CRT open denies delete sharing.
            with self.assertRaises(OSError):
                core.atomic(path, 'blocked')
            self.assertEqual(reader.read(), b'before')
            self.assertEqual(list(self.root.iterdir()), [path])
        core.atomic(path, 'after')
        self.assertEqual(core.read_text(path), 'after')
