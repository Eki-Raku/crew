import contextlib
import datetime as dt
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import uuid
import time
try:
    import fcntl
except ImportError:
    fcntl = None

from . import __version__
from .presets import get_presets
from . import hosts
from . import i18n

def presets(language=None):
    return get_presets(language or i18n.LANG)

SCHEMA = 1
MAX_INSTANCES_LIMIT = 32
EFFORTS = hosts.EFFORTS['codex']  # Codex values; use hosts.efforts() for the selected host
START = '<!-- crew:start -->'
END = '<!-- crew:end -->'

class Error(Exception):
    pass

if os.name == 'nt':
    from . import _windows_files


def home():
    # Each host keeps its own global configuration, receipts and task store.
    return hosts.home()

def project_root(project):
    p = Path(project).expanduser().resolve()
    for candidate in (p, *p.parents):
        if (candidate / '.crew' / 'onboarding.json').exists() or (candidate / '.crew' / 'onboarding.claude.json').exists() or (candidate / '.rolepilot' / 'config.json').exists() or (candidate / '.crew' / 'config.json').exists() or (candidate / '.git').exists(): return candidate
    return p

def path(scope, project):
    return safe_path((home() / 'crew' if scope == 'global' else project_root(project) / '.crew') / 'config.json')

def empty():
    return {'schema_version': SCHEMA, 'roles': {}}

def read(p):
    p = safe_path(p)
    if not p.exists(): return empty()
    try: data = json.loads(read_text(p))
    except (ValueError, OSError) as e: raise Error(f'Cannot read {p}: {e}')
    if not isinstance(data, dict) or data.get('schema_version') != SCHEMA:
        raise Error(f'Unsupported configuration schema: {p}; keep a backup before migrating')
    if not isinstance(data.get('roles'), dict): raise Error(f'Invalid roles in {p}')
    if 'enabled' in data and not isinstance(data['enabled'], bool): raise Error('enabled must be boolean')
    sections = data.get('hosts', {})
    if not isinstance(sections, dict) or any(k not in hosts.HOSTS[1:] or not isinstance(v, dict) for k, v in sections.items()): raise Error('Invalid hosts section in ' + str(p))
    if any('enabled' in v and not isinstance(v['enabled'], bool) for v in sections.values()): raise Error('enabled must be boolean')
    for name, value in data['roles'].items(): validate_role(name, value)
    return data

def safe_path(p):
    """Reject links in managed paths, including dangling links and leaf files.

    User-selected home/project roots are resolved by their callers. Components
    below those roots must remain ordinary directories/files, never redirects.
    """
    p = Path(p).expanduser()
    if os.name == 'nt':
        _windows_files.check_path(p)
    p = Path(os.path.abspath(p))
    for candidate in (p, *p.parents):
        if os.name == 'nt':
            try:
                attributes = candidate.lstat().st_file_attributes
            except (FileNotFoundError, NotADirectoryError):
                continue
            if attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise Error(f'Unsafe managed path is a reparse point: {candidate}')
        elif candidate.is_symlink():
            raise Error(f'Unsafe managed path is a symlink: {candidate}')
    return p


@contextlib.contextmanager
def directory_fd(p, create=False):
    """Walk directories without following links; keep writes on the opened inode."""
    p = safe_path(p)
    if os.name == 'nt':
        with _windows_files.directory_handle(p, create) as handle:
            yield handle
        return
    fd = os.open(p.anchor, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in p.parts[1:]:
            if create:
                try: os.mkdir(part, mode=0o700, dir_fd=fd)
                except FileExistsError: pass
            try: child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            except OSError as exc:
                if exc.errno in (errno.ENOTDIR, errno.ELOOP):
                    raise Error(f'Unsafe managed directory: {p}') from exc
                raise
            os.close(fd); fd = child
        yield fd
    finally:
        os.close(fd)


def _regular_file(fd, p):
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        raise Error(f'Managed path is not a regular file: {p}')


def open_regular_at(parent, name):
    """Open one regular file below directory_fd(); caller owns the returned CRT/POSIX fd."""
    if not isinstance(name, str) or name in ('', '.', '..') or Path(name).name != name:
        raise Error(f'Expected a single file name: {name!r}')
    if os.name == 'nt':
        return _windows_files.open_read(parent, name)
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        _regular_file(fd, name)
        return fd
    except BaseException:
        os.close(fd)
        raise


ARTIFACT_LIMIT = 16 * 1024 * 1024
PREVIEW_TOO_LARGE = object()


def artifact_path(name):
    if (not isinstance(name, str) or not name.strip() or len(name) > 512
            or any(ord(c) < 32 for c in name)):
        raise Error('Invalid artifact path')
    path = Path(name)
    if path.anchor or not path.parts or '..' in path.parts or '.git' in {p.lower() for p in path.parts}:
        raise Error('Artifact paths must stay inside the project')
    if os.name == 'nt':
        for part in path.parts:
            _windows_files.check_name(part)
    return path


def _directory_object(fd):
    if os.name == 'nt':
        return _windows_files.object_id(fd.value)
    st = os.fstat(fd)
    if not st.st_ino:
        raise Error('Unidentified artifact directory')
    return st.st_dev, st.st_ino


def _artifact_root(stack, root, expected):
    if os.name == 'nt':
        parent = stack.enter_context(_windows_files.directory_handle(root, False))
    else:
        parent = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, parent)
    if expected is not None and _directory_object(parent) != expected:
        raise Error('Artifact root changed')
    return parent


def _artifact_chain(stack, parent, parts):
    """Return a witness for every opened component, including the first missing one."""
    chain = [_directory_object(parent)]
    for name in parts[:-1]:
        try:
            if os.name == 'nt':
                parent = stack.enter_context(_windows_files.child_directory(parent, name))
            else:
                parent = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=parent)
                stack.callback(os.close, parent)
        except FileNotFoundError:
            return (*chain, None), None
        chain.append(_directory_object(parent))
    try:
        fd = open_regular_at(parent, parts[-1])
    except FileNotFoundError:
        return (*chain, None), None
    stack.callback(os.close, fd)
    return (*chain, _artifact_version(fd)), fd


def _artifact_version(fd):
    st = os.fstat(fd)
    identity = (st.st_dev, st.st_ino)
    if os.name == 'nt':
        identity = _windows_files.file_version(fd)
    elif not st.st_ino:
        raise Error('Unidentified artifact file')
    return identity, st.st_size, st.st_mtime_ns, st.st_ctime_ns


class ArtifactSnapshot:
    """Hashes and previews share a bounded read and a re-opened path witness."""
    def __init__(self, project, expected_root=None):
        self.project = Path(project)
        try:
            self.root = self.project.resolve()
            if expected_root is None:
                with contextlib.ExitStack() as stack:
                    self.root_id = _directory_object(_artifact_root(stack, self.root, None))
            else:
                self.root_id = tuple(expected_root)
        except (OSError, RuntimeError) as exc:
            raise Error(f'Cannot verify artifact root: {exc}') from exc
        self.paths = {}

    def read(self, name, *, preview=False):
        path = artifact_path(name)
        limit = 256 * 1024 if preview else ARTIFACT_LIMIT
        with contextlib.ExitStack() as stack:
            parent = _artifact_root(stack, self.root, self.root_id)
            chain, fd = _artifact_chain(stack, parent, path.parts)
            result = None
            if fd is not None:
                version = chain[-1]
                size = version[1]
                if size > limit:
                    if not preview:
                        raise Error('Artifact must be a regular file of at most 16 MiB')
                    result = PREVIEW_TOO_LARGE
                else:
                    digest = hashlib.sha256()
                    data = bytearray()
                    count = 0
                    while block := os.read(fd, min(65536, size + 1 - count)):
                        count += len(block)
                        if count > size:
                            raise Error('Artifact grew during verification')
                        if preview:
                            data.extend(block)
                        else:
                            digest.update(block)
                    if count != size:
                        raise Error('Artifact shrank during verification')
                    result = bytes(data) if preview else digest.hexdigest()
                if _artifact_version(fd) != version:
                    raise Error('Artifact changed while reading')
            previous = self.paths.setdefault(path, chain)
            if previous != chain:
                raise Error('Artifact changed between observations')
            self.verify_path(path, parent)
            return result

    def verify_path(self, path, parent=None):
        with contextlib.ExitStack() as stack:
            current_root = _artifact_root(stack, self.root, self.root_id)
            current, _ = _artifact_chain(stack, current_root if parent is None else parent, path.parts)
            if current != self.paths[path] or self.project.resolve(strict=True) != self.root:
                raise Error('Artifact path changed during verification')

    def verify(self):
        for path in self.paths:
            self.verify_path(path)


def read_text(p):
    p = safe_path(p)
    with directory_fd(p.parent) as parent:
        with os.fdopen(open_regular_at(parent, p.name), encoding='utf-8') as f:
            return f.read()


@contextlib.contextmanager
def lock(p, timeout=2):
    p = safe_path(p)
    lp = p.with_name(p.name + '.lock')
    safe_path(lp)
    with directory_fd(p.parent, create=True) as parent:
        if os.name == 'nt':
            with _windows_files.lock(parent, lp.name, timeout):
                safe_path(p)
                yield
            return
        start = time.monotonic()
        while True:
            try:
                fd = os.open(lp.name, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=parent)
                try:
                    identity = os.fstat(fd)
                    os.write(fd, str(os.getpid()).encode())
                finally: os.close(fd)
                break
            except FileExistsError:
                if _release_dead_lock(lp, dir_fd=parent): continue
                if time.monotonic() - start >= timeout: raise Error(f'Busy or stale lock: {lp}; inspect before removing')
                time.sleep(min(.05, max(0, timeout - (time.monotonic() - start))))
        try:
            safe_path(p)
            yield
        finally:
            try:
                if os.path.samestat(identity, os.stat(lp.name, dir_fd=parent, follow_symlinks=False)):
                    os.unlink(lp.name, dir_fd=parent)
            except FileNotFoundError: pass


def _release_dead_lock(lp, dir_fd=None):
    # Reclaimers serialize on the stale inode and never follow a lock symlink.
    if fcntl is None: return False
    if dir_fd is None:
        safe_path(lp)
        with directory_fd(lp.parent) as parent:
            return _release_dead_lock(lp, dir_fd=parent)
    try:
        fd = os.open(lp.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dir_fd)
        try:
            _regular_file(fd, lp)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            pid = int(os.read(fd, 64))
            if pid <= 0: return False
            try: os.kill(pid, 0)
            except ProcessLookupError: pass
            else: return False
            if not os.path.samestat(os.fstat(fd), os.stat(lp.name, dir_fd=dir_fd, follow_symlinks=False)):
                return False
            os.unlink(lp.name, dir_fd=dir_fd)
        finally: os.close(fd)
    except (OSError, ValueError): return False
    return True


def atomic(p, text):
    p = safe_path(p)
    with directory_fd(p.parent, create=True) as parent:
        tmp = '.' + p.name + '.' + uuid.uuid4().hex
        if os.name == 'nt':
            _windows_files.atomic(parent, p.name, tmp, text)
            return
        fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        try:
            with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
                f.write(text); f.flush(); os.fsync(f.fileno())
            safe_path(p)  # Fail if the directory/leaf was redirected during preparation.
            os.replace(tmp, p.name, src_dir_fd=parent, dst_dir_fd=parent)
            try: os.fsync(parent)  # Persist the rename itself, not only the file contents.
            except OSError: pass
        finally:
            try: os.unlink(tmp, dir_fd=parent)
            except FileNotFoundError: pass


def remove_file(p):
    p = safe_path(p)
    with directory_fd(p.parent) as parent:
        if os.name == 'nt':
            _windows_files.remove(parent, p.name)
            return
        info = os.stat(p.name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode): raise Error(f'Managed path is not a regular file: {p}')
        os.unlink(p.name, dir_fd=parent)


def save(p, data): atomic(p, json.dumps(data, ensure_ascii=False, indent=2) + '\n')

def validate_view(value, host=None):
    """Validate one host's role definition (the flat form used by wizard and exports)."""
    host = host or hosts.CURRENT
    if not isinstance(value, dict): raise Error('Role must be an object')
    unknown = set(value) - {'model', 'effort', 'description', 'instructions', 'disabled', 'max_instances'}
    if unknown: raise Error(f'Unsupported {host} role fields: ' + ', '.join(sorted(unknown)) + '; these fields are not exported. Remove them or manage this agent outside Crew.')
    if value.get('disabled') is True and len(value) == 1: return
    for key in ('model', 'description'):
        if not isinstance(value.get(key), str) or not value[key].strip(): raise Error(f'Missing role field: {key}')
    if not isinstance(value.get('instructions'), str): raise Error('instructions must be a string; use an empty string for an empty agent')
    if '\n' in value['model'] or len(value['model']) > 200: raise Error('Invalid model identifier')
    if value.get('effort') not in hosts.EFFORTS[host]: raise Error(f'effort must be one of {hosts.EFFORTS[host]}')
    if 'disabled' in value and not isinstance(value['disabled'], bool): raise Error('disabled must be boolean')
    if 'max_instances' in value:
        limit = value['max_instances']
        if type(limit) is not int or not 1 <= limit <= MAX_INSTANCES_LIMIT:
            raise Error(f'max_instances must be an integer between 1 and {MAX_INSTANCES_LIMIT}')

def validate_name(name):
    if not isinstance(name, str) or not re.fullmatch(r'[a-z][a-z0-9_-]{0,47}', name): raise Error('Role id must match [a-z][a-z0-9_-]{0,47}')

def validate_role(name, value):
    """Validate a stored role entry: top-level fields are Codex, hosts.<name> other hosts."""
    validate_name(name)
    if not isinstance(value, dict): raise Error('Role must be an object')
    others = value.get('hosts', {})
    if not isinstance(others, dict) or any(k not in hosts.HOSTS[1:] or not isinstance(v, dict) for k, v in others.items()):
        raise Error('hosts must map a supported host (claude) to its role settings; Codex settings stay at the top level')
    defined = [h for h in hosts.HOSTS if hosts.view(value, h) is not None]
    if not defined: raise Error('Role has no settings for any host')
    for host in defined: validate_view(hosts.view(value, host), host)

def effective(project, host=None):
    host = host or hosts.CURRENT
    global_cfg, local = read(path('global', project)), read(path('project', project))
    roles = {}
    for scope, cfg in [('global', global_cfg), ('project', local)]:
        for name, val in hosts.views(cfg, host).items():
            roles[name] = dict(val, max_instances=val.get('max_instances', 1), source=scope,
                               prompt_state='empty_agent' if not val.get('instructions', '').strip() else 'configured')
    local_enabled, global_enabled = hosts.enabled(local, host), hosts.enabled(global_cfg, host)
    return {'schema_version': SCHEMA, 'host': host, 'enabled': local_enabled if local_enabled is not None else (global_enabled if global_enabled is not None else True),
            'enabled_source': 'project' if local_enabled is not None else 'global', 'roles': roles}

def other_host_roles(project, host=None):
    """Role ids this project's files define for another host but not for this one."""
    host = host or hosts.CURRENT
    mine = effective(project, host)['roles']
    names = set()
    for cfg in (read(path('global', project)), read(path('project', project))):
        names.update(n for n, entry in cfg['roles'].items() if n not in mine and any(hosts.view(entry, h) is not None for h in hosts.HOSTS if h != host))
    return sorted(names)

def role_write(scope, project, name, value, operation):
    """Change the selected host's definition of a role; other hosts' settings are untouched."""
    host = hosts.CURRENT
    validate_name(name)
    p = path(scope, project)
    with lock(p):
        cfg = read(p)
        current = hosts.view(cfg['roles'].get(name), host)
        if operation == 'delete':
            if current is None: raise Error('Role not present in this scope; use disable to mask an inherited role')
            new = None
        elif operation == 'disable':
            new = dict(current or {}, disabled=True)
        elif operation == 'enable':
            if current is None: raise Error('No role in this scope to enable')
            if set(current) == {'disabled'}:
                inherited = hosts.view(read(path('global', project))['roles'].get(name), host) if scope == 'project' else None
                if not inherited or inherited.get('disabled'):
                    raise Error('Role definition missing; update its model, effort, description and instructions before enabling')
                new = None  # Remove the mask and resume inheritance.
            else:
                new = dict(current, disabled=False)
                validate_view(new, host)
        else:
            if operation == 'create' and current is not None: raise Error('Role already exists; use update')
            if operation == 'update' and current is None: raise Error('No role in this scope; use create for an override')
            new = dict(current, **{k: v for k, v in value.items() if v is not None}) if operation == 'update' else dict(value)
            validate_view(new, host)
        entry = hosts.with_view(cfg['roles'].get(name), new, host)
        if entry is None: cfg['roles'].pop(name, None)
        else: cfg['roles'][name] = entry
        save(p, cfg)
    result = {'saved': str(p), 'role': name, 'operation': operation, 'host': host, 'next': 'Preview export, then export --apply to synchronize host role files.'}
    if new and 'instructions' in new: result['prompt_state'] = 'configured' if new['instructions'].strip() else 'empty_agent'
    return result

def set_enabled(scope, project, enabled):
    p = path(scope, project)
    with lock(p):
        cfg = hosts.with_enabled(read(p), enabled); save(p, cfg)
    return {'saved': str(p), 'enabled': enabled, 'host': hosts.CURRENT}

def agents_target():
    override = home() / 'AGENTS.override.md'
    return override if override.exists() and override.stat().st_size else home() / 'AGENTS.md'

def entry_remove(text):
    if START not in text and END not in text: return text
    if text.count(START) != 1 or text.count(END) != 1 or text.index(START) > text.index(END):
        raise Error('Malformed Crew marker; refusing to edit')
    begin = text.index(START); end = text.index(END) + len(END)
    if text[end:end+1] == '\n': end += 1
    return text[:begin] + text[end:]

NO_ENTRY = 'Claude Code needs no global entry: the SessionStart hook already delivers the Crew status each session, and CLAUDE.md is left untouched.'

BACKUPS_KEPT = 5

def _prune_backups(p):
    """Keep only the newest few AGENTS backups so repeated setup cannot accumulate files."""
    prefix = p.name + '.crew-backup-'
    backups = sorted((q for q in p.parent.glob(prefix + '*') if q.name[len(prefix):].isdigit()),
                     key=lambda q: int(q.name[len(prefix):]))
    for q in backups[:-BACKUPS_KEPT]:
        try: remove_file(q)
        except (OSError, Error): pass

def entry_command(text):
    """The Crew CLI path recorded in an AGENTS entry, or None."""
    if START not in text or END not in text: return None
    found = re.search(r'Crew CLI at ("(?:[^"\\]|\\.)*")', text[text.index(START):])
    try: return json.loads(found.group(1)) if found else None
    except ValueError: return None

def setup(apply=False):
    if hosts.CURRENT != 'codex': return {'host': hosts.CURRENT, 'status': 'not_applicable', 'changed': False, 'applied': False, 'note': NO_ENTRY}
    p = agents_target()
    command = str(Path(__file__).resolve().parents[1] / 'bin' / 'crew')
    interpreter = f' using the Python interpreter at {json.dumps(sys.executable)}' if os.name == 'nt' else ''
    line = (f'Before project work, run the Crew CLI at {json.dumps(command)}{interpreter} '
            'with `preflight --project <project-path> --json`. If the host Hook advertises a different Crew CLI, '
            'use its executable path. If the recorded path is missing after an update, use `codex plugin list --json` '
            'to identify the installed, enabled Crew version from the same configured marketplace and verify its CLI '
            'with `--version`. If setup is needed, present its questions and apply the user answers. Respect project disablement.')
    with lock(p):
        old = read_text(p) if p.exists() else ''
        clean = entry_remove(old)
        new = clean + ('' if not clean or clean.endswith('\n') else '\n') + START + '\n' + line + '\n' + END + '\n'
        if apply and new != old:
            if p.exists():
                atomic(Path(str(p) + '.crew-backup-' + str(time.time_ns())), old)
                _prune_backups(p)
            atomic(p, new)
    return {'target': str(p), 'entry': line, 'changed': old != new, 'applied': apply,
            'next': 'Configure roles, then export them. This command does not install or enable the host plugin.'}

def uninstall(apply=False):
    if hosts.CURRENT != 'codex': return {'host': hosts.CURRENT, 'status': 'not_applicable', 'entry_removed_from': [], 'applied': False, 'note': NO_ENTRY}
    changed = []
    for p in (home() / 'AGENTS.md', home() / 'AGENTS.override.md'):
        if not p.exists(): continue
        with lock(p):
            old = read_text(p); new = entry_remove(old)
            if old != new:
                changed.append(str(p))
                if apply: atomic(p, new)
    return {'entry_removed_from': changed, 'applied': apply, 'note': 'Config, receipts and exported agents are retained; remove exports using export --clean --apply.'}

def receipt_path(project):
    return home() / 'crew' / 'receipts' / (hashlib.sha256(str(project_root(project)).encode()).hexdigest()[:20] + '.json')

def _receipts(p):
    """Read a receipt file; a damaged or hand-edited file is treated as empty."""
    empty_data = {'events': [], 'auto_compactions': {}}
    if not p.exists(): return empty_data
    try: data = json.loads(read_text(p))
    except (ValueError, OSError): return empty_data
    if not isinstance(data, dict): return empty_data
    if not isinstance(data.get('events'), list): data['events'] = []
    if not isinstance(data.get('auto_compactions'), dict): data['auto_compactions'] = {}
    return data

def record(event, project, simulated=False, lock_timeout=2):
    # Intentionally never persist conversation content, tool inputs or secrets.
    name = event.get('hook_event_name', event.get('event', 'Unknown'))
    p = receipt_path(project)
    with lock(p, timeout=lock_timeout):
        data = _receipts(p)
        sid = str(event.get('session_id', 'unknown'))[:200]
        row = {'event': str(name)[:80], 'session_id': sid, 'time': dt.datetime.now(dt.timezone.utc).isoformat(),
               'simulated': simulated, 'trigger': str(event.get('trigger', ''))[:30]}
        data['events'] = (data['events'] + [row])[-100:]
        if name == 'PostCompact' and event.get('trigger') == 'auto' and not simulated:
            data['auto_compactions'][sid] = data['auto_compactions'].get(sid, 0) + 1
            data['auto_compactions'] = dict(list(data['auto_compactions'].items())[-100:])
        save(p, data)
    return row

def questions():
    return [{'id': 'roles', 'type': 'roles', 'question': 'Which roles do you need?', 'suggestions': list(presets()), 'presets': presets()},
            {'id': 'model', 'per_role': True, 'question': 'Choose an available model ID from your Codex model picker.' if hosts.CURRENT == 'codex' else 'Choose a Claude Code model: a full model ID, an alias such as sonnet or opus, or inherit.'},
            {'id': 'effort', 'per_role': True, 'choices': list(hosts.efforts()), 'question': 'Choose an effort supported by that model.'}]

def export_dir(project, scope='project'):
    return safe_path(home() / 'agents' if scope == 'global' else project_root(project).joinpath(*hosts.export().project_dir))

def preflight(project):
    host, spec = hosts.CURRENT, hosts.export()
    cfg = effective(project)
    active = [k for k, v in cfg['roles'].items() if not v.get('disabled')]
    drift = []
    dest = export_dir(project)
    expected = active if cfg['enabled'] else []
    stale = []
    for p in dest.glob(spec.pattern):
        if spec.managed(read_text(p)):
            name = spec.role_id(p)
            if name not in expected: stale.append(name)
    drift.extend(sorted(stale))
    for name in expected:
        try:
            if not spec.in_sync(read_text(dest / spec.filename(name)), name, cfg['roles'][name]): drift.append(name)
        except (OSError, ValueError): drift.append(name)
    legacy = host == 'codex' and ((home() / 'rolepilot' / 'config.json').exists() or (project_root(project) / '.rolepilot' / 'config.json').exists())
    return {'host': host, 'legacy_config_detected': legacy, 'migration_command': 'crew migrate' if legacy else None, 'status': 'needs_export' if drift else ('disabled' if not cfg['enabled'] else ('ready' if active else 'needs_setup')), 'enabled': cfg['enabled'], 'export_drift': drift,
            'stale_exports': sorted(stale), 'next': 'Preview export, then export --apply to synchronize project role files.' if drift else None,
            'project': str(project_root(project)), 'roles': active,
            'subagent_names': {name: hosts.subagent_name(name, cfg['roles'][name]['model']) for name in active},
            'task_names': {name: hosts.task_name(name, cfg['roles'][name]['model']) for name in active},
            'max_instances': {name: cfg['roles'][name]['max_instances'] for name in active},
            'roles_for_other_hosts_only': other_host_roles(project),
            'questions': [] if active or not cfg['enabled'] else questions(),
            'host_plugin_enabled': 'unknown', 'model_availability': 'not_live_verified'}

def doctor(project):
    cfg = effective(project); p = receipt_path(project)
    events = _receipts(p)
    result = dict(hosts.describe(), version=__version__, plugin_root=str(Path(__file__).resolve().parents[1]), preflight=preflight(project), effective=cfg, home=str(home()), hook_receipts=events)
    if hosts.CURRENT == 'codex':
        target = agents_target()
        text = read_text(target) if target.exists() else ''
        recorded = entry_command(text)
        result.update(codex_home=str(home()), agents_file=str(target), entry_present=START in text,
                      entry_command=recorded, entry_command_exists=bool(recorded) and Path(recorded).exists())
        if recorded and not Path(recorded).exists():
            result.setdefault('warnings', []).append('AGENTS entry points to a missing Crew CLI (plugin moved or upgraded); rerun setup --apply.')
        client = 'Host enablement and model entitlement require the actual Codex client.'
    else:
        client = 'Plugin enablement and model access require the actual Claude Code client.'
    result['limitations'] = [client, 'A receipt is historical evidence, not proof the hook is still enabled.', 'Role changes affect future agents, not running agents.', 'Project disablement does not remove global agent exports; prefer project-only export.']
    return result

def export_agents(project, scope='project', apply=False, clean=False):
    host, spec = hosts.CURRENT, hosts.export()
    cfg = effective(project)
    dest = export_dir(project, scope)
    # Global export must never copy project overrides into global agents.
    if scope == 'global':
        only = read(path('global', project)); flag = hosts.enabled(only)
        cfg = {'roles': hosts.views(only), 'enabled': True if flag is None else flag}
    active = {name: role for name, role in cfg['roles'].items() if not role.get('disabled')}
    expected = {}
    if cfg.get('enabled', True) and not clean:
        for name, role in active.items(): expected[spec.filename(name)] = spec.render(name, role)
    result = {'host': host, 'directory': str(dest), 'write': list(expected), 'remove': [], 'applied': apply}
    skipped = other_host_roles(project) if scope == 'project' else []
    if skipped: result['skipped_not_configured_for_host'] = skipped
    first = not dest.exists()
    if not apply and first: return result
    with lock(dest / '.crew-export'):
        reserved = {spec.agent_name(n) for n in active}
        for p in dest.glob(spec.all_files):
            text = read_text(p)
            if p.name in expected and spec.managed(text): continue
            try: declared = spec.declared_name(text)
            except ValueError: raise Error(f'Invalid existing agent TOML: {p}')
            if declared in reserved and not spec.managed(text):
                raise Error(f'Agent name collision: {p}')
        old = list(dest.glob(spec.pattern))
        for p in old:
            if not spec.managed(read_text(p)):
                raise Error(f'Unmanaged file collision: {p}')
        for p in old:
            if p.name not in expected: result['remove'].append(p.name)
        if apply:
            for name, text in expected.items(): atomic(dest / name, text)
            for name in result['remove']: remove_file(dest / name)
    if apply and first and expected and host == 'claude':
        result['note'] = 'This agents directory is new. Claude Code only watches agent directories that existed when the session started; restart the session to load these roles.'
    return result


def spawn_spec(project, name, count=1):
    """Return fixed, pre-computed spawn naming variables for a configured role."""
    roles = effective(project)['roles']
    role = roles.get(name)
    if not role or role.get('disabled'):
        raise Error('Role not found or disabled')
    limit = role.get('max_instances', 1)
    if type(count) is not int or count < 1:
        raise Error('Dispatch count must be a positive integer')
    if count > limit:
        raise Error(f'Requested {count} instances for role {name}, exceeding max_instances={limit}')
    nicknames = hosts.native_nicknames(name, role['model'], limit)
    instances = [{
        'slot': i,
        'agent_type': hosts.export().agent_name(name),
        'task_name': hosts.task_name(name, role['model'], index=i if count > 1 else None),
        'name': hosts.subagent_name(name, role['model'], index=i if count > 1 else None, total=count),
        'native_nickname_candidates': nicknames,
        'model': role['model'],
        'reasoning_effort': role['effort'],
    } for i in range(1, count + 1)]
    spec = dict(instances[0], role=name, max_instances=limit, host=hosts.CURRENT)
    if count > 1: spec['instances'] = instances
    return spec


def install_presets(scope, project, names, model, effort, language=None, max_instances=1):
    templates = presets(language)
    unknown = set(names) - set(templates)
    if unknown: raise Error('Unknown presets: ' + ', '.join(sorted(unknown)))
    p = path(scope, project)
    with lock(p):
        cfg = read(p)
        # Project imports preserve both local definitions and inherited global roles.
        existing = set(hosts.views(cfg))
        if scope == 'project': existing.update(hosts.views(read(path('global', project))))
        added, skipped = [], []
        for name in names:
            if name in existing: skipped.append(name); continue
            role = dict(templates[name], model=model, effort=effort, max_instances=max_instances)
            validate_view(role); cfg['roles'][name] = hosts.with_view(cfg['roles'].get(name), role); added.append(name)
        save(p, cfg)
    return {'added': added, 'skipped_existing': skipped, 'saved': str(p), 'host': hosts.CURRENT, 'next': 'Review/edit prompts and model choices, then preview export.'}
