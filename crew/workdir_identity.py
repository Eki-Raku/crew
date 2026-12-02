"""Identify a registered root and the actual working tree, independently of HEAD."""
from contextvars import ContextVar
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

from . import core
from .workspace_base import WorkspaceError, remaining_budget


def changed(reason):
    return WorkspaceError('WORKDIR_CHANGED', 'Verify the working directory before continuing',
                          dict(reason=reason, next_action='session.rebind'))


def selected_path(value):
    path = Path(value).expanduser().absolute()
    if os.name == 'nt':
        try:
            from . import _windows_files as win
            win.check_path(path)
            with win.directory_handle(path,False):
                pass
        except (core.Error,OSError) as exc:
            raise changed('unverified_windows_directory') from exc
    return path.resolve()


def directory(path):
    if os.name == 'nt':
        from . import _windows_files as win
        with win.directory_handle(path, False) as handle:
            info = win.FileInfo()
            if not win._info(handle.value, win.C.byref(info)):
                raise win.C.WinError(win.C.get_last_error())
            obj = [info.volume, info.index_high << 32 | info.index_low]
    else:
        stat = path.stat()
        obj = [stat.st_dev, stat.st_ino]
    if not all(obj) or not path.is_dir():
        raise changed('unidentified_directory')
    return dict(path=str(path), id=obj)


prepared_identity = ContextVar('prepared_identity',default=None)


def collect(project, root, cwd, *, deadline=None):
    remaining_budget(deadline, 2)
    prepared = prepared_identity.get()
    if prepared is not None:
        identity, markers = prepared
        if (project != identity['project_id'] or str(root) != identity['root']['path']
                or str(cwd) != identity['cwd']['path'] or witness(identity) != markers):
            raise changed('directory_changed_before_commit')
        return identity
    try:
        root, cwd = Path(root), Path(cwd)
        result = dict(v=1, project_id=project, platform=sys.platform, kind='directory',
                      root=directory(root), cwd=directory(cwd))
        for parent in (cwd, *cwd.parents):
            try:
                (parent / '.git').lstat()
            except FileNotFoundError:
                continue
            env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
            command = ['git', 'rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir']
            paths = subprocess.check_output(command, cwd=cwd, env=dict(env, LC_ALL='C'), timeout=remaining_budget(deadline, 2),
                                            stderr=subprocess.DEVNULL, encoding='utf-8').splitlines()
            if len(paths) != 3:
                raise changed('unverified_git_boundary')
            result.update(kind='git', **{key: directory(Path(path).resolve()) for key, path in
                                         zip(('toplevel', 'git_dir', 'common_dir'), paths)})
            break
        remaining_budget(deadline, 2)
        return result
    except WorkspaceError:
        raise
    except subprocess.TimeoutExpired as exc:
        if deadline is not None:
            raise WorkspaceError('HOOK_TIMEOUT', 'Git working directory verification timed out') from exc
        raise changed(str(exc)) from exc
    except (OSError, subprocess.SubprocessError, core.Error) as exc:
        raise changed(str(exc)) from exc


def verify(db, project, cwd, frozen, *, deadline=None):
    if not frozen:
        raise changed('missing_identity')
    root = db.execute('SELECT root FROM projects WHERE project_id=?', (project,)).fetchone()[0]
    try:
        expected = json.loads(frozen)
    except (TypeError,ValueError) as exc:
        raise changed('invalid_frozen_identity') from exc
    actual = collect(project, root, cwd, deadline=deadline)
    if actual != expected:
        raise changed('directory_or_git_boundary_changed')
    verify_owner(db, project, cwd, actual)
    return actual


def verify_owner(db, project, cwd, actual):
    from . import catalog
    is_git = actual['kind'] == 'git'
    scope = hashlib.sha256(('git:' + actual['common_dir']['path']).encode()).hexdigest() if is_git else ''
    owner = catalog._find_project(db, Path(cwd), scope, inherit=not is_git)
    if not owner or owner[0] != project:
        raise changed('project_scope_changed')

def witness(identity):
    """Cheap object/boundary checks between the external Git probe and the database commit."""
    markers = []
    cwd = Path(identity['cwd']['path'])
    for parent in (cwd,*cwd.parents):
        try:
            stat = (parent / '.git').lstat()
            markers.append((str(parent),stat.st_dev,stat.st_ino,stat.st_mtime_ns,stat.st_size))
        except FileNotFoundError:
            continue
        except OSError as exc:
            raise changed('unverified_git_boundary') from exc
    for key in ('root','cwd','toplevel','git_dir','common_dir'):
        if key in identity and directory(Path(identity[key]['path'])) != identity[key]:
            raise changed('directory_object_changed')
    return markers
