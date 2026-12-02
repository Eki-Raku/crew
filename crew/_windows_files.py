"""Native Windows file operations relative to verified directory handles."""
import contextlib
import ctypes as C
from ctypes import wintypes as W
import msvcrt
import os
import time

from .core import Error

HANDLE = W.HANDLE
ULONG = W.DWORD
P = C.POINTER
VOID = C.c_void_p
GENERIC_READ, GENERIC_WRITE, DELETE = 0x80000000, 0x40000000, 0x10000
READ_ATTRIBUTES, TRAVERSE, SYNCHRONIZE = 0x80, 0x20, 0x100000
SHARE_RW, SHARE_ALL = 3, 7
OPEN, CREATE, OPEN_IF = 1, 2, 3
DIRECTORY, NON_DIRECTORY = 1, 0x40
OPEN_REPARSE_POINT, SYNCHRONOUS_IO = 0x200000, 0x20


class UnicodeString(C.Structure):
    _fields_ = [('length', W.WORD), ('maximum', W.WORD), ('buffer', W.LPWSTR)]


class ObjectAttributes(C.Structure):
    _fields_ = [('length', ULONG), ('root', HANDLE), ('name', P(UnicodeString)),
                ('attributes', ULONG), ('security', VOID), ('qos', VOID)]


class IoStatus(C.Structure):
    _fields_ = [('status', VOID), ('information', C.c_size_t)]


class FileInfo(C.Structure):
    _fields_ = [('attributes', ULONG), ('creation', W.FILETIME), ('access', W.FILETIME),
                ('write', W.FILETIME), ('volume', ULONG), ('size_high', ULONG),
                ('size_low', ULONG), ('links', ULONG), ('index_high', ULONG), ('index_low', ULONG)]


class RenameInfo(C.Structure):
    _fields_ = [('replace', ULONG), ('root', HANDLE), ('length', ULONG), ('name', W.WCHAR * 1)]


class Overlapped(C.Structure):
    _fields_ = [('internal', C.c_size_t), ('internal_high', C.c_size_t),
                ('offset', ULONG), ('offset_high', ULONG), ('event', HANDLE)]


nt = C.WinDLL('ntdll')
kernel = C.WinDLL('kernel32', use_last_error=True)


def _bind(dll, name, result, *args):
    func = getattr(dll, name)
    func.restype, func.argtypes = result, args
    return func


_create = _bind(nt, 'NtCreateFile', W.LONG, P(HANDLE), ULONG, P(ObjectAttributes), P(IoStatus),
                VOID, ULONG, ULONG, ULONG, ULONG, VOID, ULONG)
_set = _bind(nt, 'NtSetInformationFile', W.LONG, HANDLE, P(IoStatus), VOID, ULONG, ULONG)
_error = _bind(nt, 'RtlNtStatusToDosError', ULONG, W.LONG)
_close = _bind(kernel, 'CloseHandle', W.BOOL, HANDLE)
_info = _bind(kernel, 'GetFileInformationByHandle', W.BOOL, HANDLE, P(FileInfo))
_type = _bind(kernel, 'GetFileType', ULONG, HANDLE)
_lock = _bind(kernel, 'LockFileEx', W.BOOL, HANDLE, ULONG, ULONG, ULONG, ULONG, P(Overlapped))


class DirectoryHandle:
    """Borrowed NT handle, intentionally distinct from a CRT file descriptor."""
    def __init__(self, value):
        self.value = value


def check_name(name):
    # NT relative opens bypass DOS device and stream name handling.
    stem = name.partition('.')[0].rstrip(' ').upper()
    if (not name or name.endswith((' ', '.')) or any(ord(c) < 32 or c in '<>:"/\\|?*' for c in name)
            or stem in {'CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$'}
            or (len(stem) == 4 and stem[:3] in ('COM', 'LPT') and stem[3] in '0123456789¹²³')):
        raise Error(f'Unsafe Windows file name: {name!r}')


def check_path(path):
    if path.drive.startswith(('\\\\?\\', '\\\\.\\')) or (path.anchor and not path.is_absolute()):
        raise Error(f'Unsafe Windows path: {path}')
    if path.drive.startswith('\\\\'):
        for part in path.drive[2:].split('\\'):
            check_name(part)
    parts = path.parts[1:] if path.anchor else path.parts
    for part in parts:
        check_name(part)


def _check(status):
    if status < 0:
        raise C.WinError(_error(status))


def _open(parent, name, access, disposition=OPEN, share=SHARE_ALL, directory=False):
    if parent is not None:
        check_name(name)
    length = len(name.encode('utf-16-le'))
    if length > 65532:
        raise Error('Windows path exceeds UNICODE_STRING limit')
    string = UnicodeString(length, length + 2, name)
    attrs = ObjectAttributes(C.sizeof(ObjectAttributes), parent.value if parent else None,
                             C.pointer(string), 0x40, None, None)  # OBJ_CASE_INSENSITIVE
    handle = HANDLE()
    options = OPEN_REPARSE_POINT | SYNCHRONOUS_IO | (DIRECTORY if directory else NON_DIRECTORY)
    _check(_create(C.byref(handle), access | READ_ATTRIBUTES | SYNCHRONIZE, C.byref(attrs),
                   C.byref(IoStatus()), None, 0, share, disposition, options, None, 0))
    try:
        info = FileInfo()
        if not _info(handle, C.byref(info)):
            raise C.WinError(C.get_last_error())
        if (_type(handle) != 1 or info.attributes & 0x400 or bool(info.attributes & 0x10) != directory
                or not info.volume or not (info.index_high or info.index_low)):
            raise Error(f'Unsafe or unidentified Windows file object: {name}')
        return handle.value
    except BaseException:
        _close(handle)
        raise


@contextlib.contextmanager
def directory_handle(path, create):
    anchor = path.anchor
    nt_anchor = ('\\??\\UNC\\' + anchor[2:] if anchor.startswith('\\\\') else '\\??\\' + anchor)
    with contextlib.ExitStack() as handles:
        # Deny rename/delete along the entire chain while the caller uses it.
        raw = _open(None, nt_anchor, TRAVERSE, share=SHARE_RW, directory=True)
        handles.callback(_close, raw)
        parent = DirectoryHandle(raw)
        for name in path.parts[1:]:
            raw = _open(parent, name, TRAVERSE, OPEN_IF if create else OPEN, SHARE_RW, directory=True)
            handles.callback(_close, raw)
            parent = DirectoryHandle(raw)
        yield parent


@contextlib.contextmanager
def child_directory(parent, name):
    raw = _open(parent, name, TRAVERSE, directory=True)
    try:
        yield DirectoryHandle(raw)
    finally:
        _close(raw)


def object_id(raw):
    info = FileInfo()
    if not _info(raw, C.byref(info)):
        raise C.WinError(C.get_last_error())
    return info.volume, info.index_high << 32 | info.index_low


class FileBasicInfo(C.Structure):
    _fields_ = [('creation', C.c_longlong), ('access', C.c_longlong), ('write', C.c_longlong),
                ('change', C.c_longlong), ('attributes', ULONG)]


_basic_info = _bind(kernel, 'GetFileInformationByHandleEx', W.BOOL, HANDLE, C.c_int, VOID, ULONG)


def file_version(fd):
    raw = msvcrt.get_osfhandle(fd)
    info = FileBasicInfo()
    if not _basic_info(raw, 0, C.byref(info), C.sizeof(info)):
        raise C.WinError(C.get_last_error())
    return (*object_id(raw), info.write, info.change)


def open_read(parent, name):
    handle = _open(parent, name, GENERIC_READ)
    try:
        return msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        _close(handle)
        raise


@contextlib.contextmanager
def lock(parent, name, timeout):
    handle = _open(parent, name, GENERIC_READ | GENERIC_WRITE, OPEN_IF, SHARE_RW)
    try:
        deadline = time.monotonic() + timeout
        offset = Overlapped()
        while not _lock(handle, 3, 0, 1, 0, C.byref(offset)):
            code = C.get_last_error()
            if code != 33:  # ERROR_LOCK_VIOLATION
                raise C.WinError(code)
            left = deadline - time.monotonic()
            if left <= 0:
                raise Error(f'Busy lock: {name}')
            time.sleep(min(.05, left))
        yield
    finally:
        _close(handle)  # Releases the kernel lock, keeping the stable directory entry.


def _delete(handle):
    pending = C.c_ubyte(1)
    _check(_set(handle, C.byref(IoStatus()), C.byref(pending), C.sizeof(pending), 13))  # FileDispositionInformation


def remove(parent, name):
    handle = _open(parent, name, DELETE)
    try:
        _delete(handle)
    finally:
        _close(handle)


def _replace(handle, parent, name):
    check_name(name)
    encoded = name.encode('utf-16-le')
    size = max(C.sizeof(RenameInfo), RenameInfo.name.offset + len(encoded))
    buf = C.create_string_buffer(size)
    info = RenameInfo.from_buffer(buf)
    info.replace, info.root, info.length = 1, parent.value, len(encoded)
    C.memmove(C.addressof(buf) + RenameInfo.name.offset, encoded, len(encoded))
    _check(_set(handle, C.byref(IoStatus()), buf, size, 10))  # FileRenameInformation


def atomic(parent, name, tmp, text):
    handle = _open(parent, tmp, GENERIC_WRITE | DELETE, CREATE, share=0)
    fd = None
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_WRONLY | os.O_BINARY)
        with os.fdopen(fd, 'w', encoding='utf-8', newline='', closefd=False) as stream:
            stream.write(text)
            stream.flush()
            os.fsync(fd)
        deadline = time.monotonic() + 1
        while True:
            try:
                try:
                    existing = _open(parent, name, READ_ATTRIBUTES)
                except FileNotFoundError:
                    pass
                else:
                    _close(existing)
                # Rename the open source object. Replacing a directory entry never follows its target.
                _replace(handle, parent, name)
                break
            except OSError as exc:
                # An open destination can also produce ACCESS_DENIED during rename.
                if exc.winerror not in (5, 32) or time.monotonic() >= deadline:
                    raise
                time.sleep(.025)
    except BaseException as exc:
        try:
            _delete(handle)
        except OSError as cleanup:
            exc.add_note(f'Could not remove temporary file {tmp}: {cleanup}')
        raise
    finally:
        if fd is None:
            _close(handle)
        else:
            os.close(fd)
