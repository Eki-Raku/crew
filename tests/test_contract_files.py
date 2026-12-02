import hashlib
import multiprocessing
import os
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest
import uuid
from contextlib import closing, contextmanager
from unittest.mock import patch

from crew import core, task_engine
from crew.workspace import SCHEMA_VERSION, Workspace


def _hold_until_killed(path, ready):
    with core.lock(path):
        ready.set()
        time.sleep(30)


def _init_workspace(path, waiting, start):
    # Both clients reach the production initialization lock with an uninitialized DB.
    original = core.lock

    @contextmanager
    def synchronized_lock(*args, **kwargs):
        waiting.set()
        if not start.wait(10):
            raise TimeoutError('initialization barrier')
        with original(*args, **kwargs):
            yield

    with patch.object(core, 'lock', synchronized_lock):
        Workspace(path)


class FileContract(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / '工作 区#'
        self.root.mkdir()
        self.path = self.root / '文件 #.txt'
        self.ctx = multiprocessing.get_context('spawn')

    def child(self, target, *args):
        child = self.ctx.Process(target=target, args=args)
        child.start()

        def cleanup():
            if child.is_alive():
                child.kill()
            child.join(5)
            child.close()
        self.addCleanup(cleanup)
        return child

    def test_contract_lock_contention_and_abnormal_exit(self):
        ready = self.ctx.Event()
        holder = self.child(_hold_until_killed, self.path, ready)
        self.assertTrue(ready.wait(10))
        start = time.monotonic()
        with self.assertRaisesRegex(core.Error, 'Busy'):
            with core.lock(self.path, timeout=.15):
                self.fail('two owners')
        self.assertLess(time.monotonic() - start, 3)
        holder.kill()
        holder.join(5)
        self.assertIsNotNone(holder.exitcode)
        with core.lock(self.path):
            core.atomic(self.path, 'recovered')
        self.assertEqual(core.read_text(self.path), 'recovered')

    def test_contract_concurrent_workspace_initialization(self):
        start = self.ctx.Event()
        waiting = [self.ctx.Event(), self.ctx.Event()]
        children = [self.child(_init_workspace, self.path, event, start) for event in waiting]
        try:
            for event in waiting:
                self.assertTrue(event.wait(10))
        finally:
            start.set()
        for child in children:
            child.join(10)
            self.assertEqual(child.exitcode, 0)
        with closing(sqlite3.connect(self.path.as_uri() + '?mode=ro', uri=True)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (SCHEMA_VERSION,))
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone(), ('ok',))
            self.assertEqual(db.execute('SELECT count(*) FROM projects').fetchone(), (0,))

    def test_contract_publish_read_and_remove(self):
        target = self.root / '子 目录#' / self.path.name
        core.atomic(target, '一')
        core.atomic(target, '二')
        with core.directory_fd(target.parent) as parent:
            with os.fdopen(core.open_regular_at(parent, target.name), 'rb') as stream:
                self.assertEqual(stream.read(), '二'.encode())
            for name in ('../escape', '.', '..', '', str(target)):
                with self.subTest(name=name), self.assertRaises(core.Error):
                    core.open_regular_at(parent, name)
        core.remove_file(target)
        self.assertEqual(list(target.parent.iterdir()), [])

    def test_contract_rule_digest_reopens_same_file_object(self):
        self.path.write_bytes(b'original')
        version, digest = task_engine._windows_rule_file(self.path, read_digest=True)
        self.assertEqual(task_engine._windows_rule_file(self.path), (version, None))
        self.assertEqual(digest, hashlib.sha256(b'original').hexdigest())

        original_digest = task_engine._rule_digest

        def replace_after_read(stream, deadline):
            digest = original_digest(stream, deadline)
            replacement = self.root / 'replacement'
            replacement.write_bytes(b'original')
            # Windows can rename a delete-shared open file to an unused name.
            self.path.rename(self.root / 'previous')
            replacement.rename(self.path)
            return digest

        with patch.object(task_engine, '_rule_digest', side_effect=replace_after_read):
            with self.assertRaisesRegex(OSError, 'rule changed'):
                task_engine._windows_rule_file(self.path, read_digest=True)

    def test_contract_temp_collision_keeps_existing_file(self):
        token = uuid.uuid4()
        other = self.path.with_name(f'.{self.path.name}.{token.hex}')
        other.write_bytes(b'existing')
        with patch.object(core.uuid, 'uuid4', return_value=token):
            with self.assertRaises(FileExistsError):
                core.atomic(self.path, 'new')
        self.assertEqual(other.read_bytes(), b'existing')
        self.assertFalse(self.path.exists())

    def test_contract_flush_failure_preserves_original_and_cleans_temp(self):
        core.atomic(self.path, 'original')
        with patch.object(os, 'fsync', side_effect=OSError('flush failed')):
            with self.assertRaisesRegex(OSError, 'flush failed'):
                core.atomic(self.path, 'new')
        self.assertEqual(core.read_text(self.path), 'original')
        self.assertEqual(list(self.root.iterdir()), [self.path])
