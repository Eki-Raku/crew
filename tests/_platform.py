"""Exercise real filesystem capabilities on the volume used by each test."""
import os
import subprocess
import unittest


def make_link(link, target, *, directory=False):
    try:
        link.symlink_to(target, target_is_directory=directory)
    except OSError as exc:
        if os.name != 'nt' or exc.winerror != 1314:
            raise
        if not directory:
            raise unittest.SkipTest('symlink creation requires privilege (WinError 1314)') from exc
        subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/j', str(link), str(target)],
                       check=True, capture_output=True)


def remove_link(link):
    if os.name == 'nt' and link.is_dir():
        link.rmdir()
    else:
        link.unlink()
