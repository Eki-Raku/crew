"""Process identity observations. A missing birth record cannot identify an old PID."""
import ctypes
import errno
import json
import os
from pathlib import Path
import struct
import sys
from .workspace_base import now

MATCH = 'matching'
GONE = 'gone_or_reused'
UNKNOWN = 'unverifiable'


def windows_interpreter_image():
    """The running CPython image, even when sys.executable names a venv redirector."""
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    path = ctypes.create_unicode_buffer(32768)
    length = kernel.GetModuleFileNameW(None, path, len(path))
    if not 0 < length < len(path):
        raise ctypes.WinError(ctypes.get_last_error())
    return path.value


def windows_child_identity(process):
    """The Popen handle retains creation time even if a very short-lived host already exited."""
    from ctypes import wintypes as w
    times = [w.FILETIME() for _ in range(4)]
    kernel = ctypes.WinDLL('kernel32',use_last_error=True)
    if not kernel.GetProcessTimes(w.HANDLE(int(process._handle)),*(ctypes.byref(t) for t in times)):
        return dict(platform=sys.platform,pid=process.pid,collected_at=now(),reason=str(ctypes.WinError(ctypes.get_last_error())))
    return dict(platform=sys.platform,pid=process.pid,collected_at=now(),domain=None,
                birth=str(times[0].dwHighDateTime << 32 | times[0].dwLowDateTime))


def _windows(pid, *, terminate_birth=None):
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.restype = w.HANDLE
    access = 0x100000 | 0x1000  # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    handle = kernel.OpenProcess(access | (1 if terminate_birth else 0), False, pid)
    if not handle:
        if ctypes.get_last_error() == 87:
            raise ProcessLookupError
        raise ctypes.WinError(ctypes.get_last_error())
    handle = w.HANDLE(handle)
    try:
        times = [w.FILETIME() for _ in range(4)]
        if not kernel.GetProcessTimes(handle, *(ctypes.byref(t) for t in times)):
            raise ctypes.WinError(ctypes.get_last_error())
        wait = kernel.WaitForSingleObject(handle, 0)
        if wait == 0:
            raise ProcessLookupError
        if wait != 258:
            raise ctypes.WinError(ctypes.get_last_error())
        birth = str(times[0].dwHighDateTime << 32 | times[0].dwLowDateTime)
        if terminate_birth and birth == terminate_birth:
            if not kernel.TerminateProcess(handle,1):
                raise ctypes.WinError(ctypes.get_last_error())
        return birth, None
    finally:
        kernel.CloseHandle(handle)


def _birth(pid):
    if sys.platform == 'win32':
        return _windows(pid)
    if sys.platform.startswith('linux'):
        boot_file = Path('/proc/sys/kernel/random/boot_id')
        try:
            boot = boot_file.read_text(encoding='utf-8').strip()
        except FileNotFoundError as exc:
            raise ValueError('unavailable Linux boot identity') from exc
        if not boot:
            raise ValueError('empty Linux boot identity')
        data = Path(f'/proc/{pid}/stat').read_bytes().rsplit(b')', 1)[1].split()
        if data[0] in (b'Z', b'X'):
            raise ProcessLookupError
        return str(int(data[19])), boot
    if sys.platform == 'darwin':
        # struct proc_bsdinfo ends in two uint64_t time fields (seconds and microseconds).
        buf = ctypes.create_string_buffer(136)
        lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
        if lib.proc_pidinfo(pid, 3, 0, buf, len(buf)) != len(buf):
            error = ctypes.get_errno()
            if error == errno.ESRCH:
                raise ProcessLookupError
            raise OSError(error, 'proc_pidinfo unavailable')
        if struct.unpack_from('=I', buf.raw, 4)[0] == 5:
            raise ProcessLookupError
        sec, usec = struct.unpack_from('=QQ', buf.raw, 120)
        if not sec:
            raise ValueError('missing process birth')
        size = ctypes.c_size_t(64)
        domain = ctypes.create_string_buffer(size.value)
        result = ctypes.CDLL(None).sysctlbyname(b'kern.bootsessionuuid',domain,ctypes.byref(size),None,0)
        return f'{sec}.{usec:06}', domain.value.decode('ascii') if result == 0 else None
    raise ValueError('unsupported process platform')


def capture(pid):
    result = dict(platform=sys.platform, pid=pid, collected_at=now())
    try:
        if type(pid) is not int or not 0 < pid <= 0x7fffffff:
            raise ValueError('invalid process ID')
        result['birth'], result['domain'] = _birth(pid)
    except (FileNotFoundError, ProcessLookupError):
        result['reason'] = 'absent'
    except (ValueError, OSError, IndexError) as exc:
        result['reason'] = str(exc)
    return result


def compare(saved):
    if not isinstance(saved, dict) or not saved.get('birth') or saved.get('platform') != sys.platform:
        return UNKNOWN
    current = capture(saved.get('pid'))
    if current.get('reason') == 'absent':
        return GONE
    if not current.get('birth'):
        return UNKNOWN
    if saved.get('domain') and not current.get('domain'):
        return UNKNOWN
    if saved.get('domain') and current['domain'] != saved['domain']:
        return GONE
    return MATCH if current['birth'] == saved['birth'] else GONE


def stop_windows_host(record):
    if isinstance(record,dict) and record.get('platform') == 'win32' and record.get('birth'):
        try:
            _windows(record['pid'],terminate_birth=record['birth'])
        except OSError:
            pass


def group_state(leader):
    state = compare(leader)
    if not leader or not leader.get('birth') or not hasattr(os, 'getpgid'):
        return UNKNOWN
    try:
        if state == MATCH:
            return MATCH if os.getpgid(leader['pid']) == leader['pid'] else UNKNOWN
        os.killpg(leader['pid'], 0)
    except ProcessLookupError:
        return GONE
    except OSError:
        pass
    return UNKNOWN


def observations(raw):
    evidence = json.loads(raw or '{}')
    if not isinstance(evidence, dict) or evidence.get('v') != 1:
        return {'worker': UNKNOWN}
    states = {key: compare(evidence[key]) for key in ('worker', 'launcher', 'host') if key in evidence}
    if 'group' in evidence:
        states['group'] = group_state(evidence['group'].get('leader'))
    return states or {'worker': UNKNOWN}
