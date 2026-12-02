"""Run a test CLI in a private Windows console and retain its Unicode transcript."""
import ctypes
from ctypes import wintypes as w
import msvcrt
import os
from pathlib import Path
import runpy
import sys


class KeyEvent(ctypes.Structure):
    # INPUT_RECORD containing a KEY_EVENT_RECORD (the largest union member).
    _fields_ = [('event', w.WORD), ('down', w.BOOL), ('repeat', w.WORD),
                ('key', w.WORD), ('scan', w.WORD), ('char', w.WCHAR), ('state', w.DWORD)]


def queue_input(keys):
    events = []
    for char in keys.replace('\n', '\r'):
        key = 13 if char == '\r' else 0
        events.extend(KeyEvent(1, down, 1, key, 0, char, 0) for down in (True, False))
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    fd = os.open('CONIN$', os.O_WRONLY)
    try:
        handle = w.HANDLE(msvcrt.get_osfhandle(fd))
        written = w.DWORD()
        records = (KeyEvent * len(events))(*events)
        if not kernel.WriteConsoleInputW(handle, records, len(events), ctypes.byref(written)):
            raise ctypes.WinError(ctypes.get_last_error())
        if written.value != len(events):
            raise IOError('Incomplete console input')
    finally:
        os.close(fd)


class Transcript:
    def __init__(self, console, log):
        self.console, self.log = console, log

    def write(self, text):
        self.log.write(text)
        return self.console.write(text)

    def __getattr__(self, name):
        return getattr(self.console, name)


if __name__ == '__main__':
    log_path, keys = sys.argv[1:3]
    sys.argv = sys.argv[3:]
    sys.stdin = open('CONIN$', encoding='utf-8')
    with open('CONOUT$', 'w', encoding='utf-8') as console, Path(log_path).open('w', encoding='utf-8') as log:
        original = sys.stdout
        try:
            sys.stdout = Transcript(console, log)
            queue_input(keys)
            runpy.run_path(sys.argv[0], run_name='__main__')
        finally:
            sys.stdout = original
