"""Project-scoped, additive import of the host-specific Crew 0.5 stores."""
from collections import Counter
from contextlib import closing, contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
import re
from pathlib import Path
import sqlite3
import shutil
import subprocess
import tempfile

from . import core, hosts
from .context_store import project_scope
from .workspace_base import WorkspaceError, now

SCHEMA = """
CREATE TABLE IF NOT EXISTS workspace_cutovers (
    project_id TEXT PRIMARY KEY REFERENCES projects(project_id),
    mode TEXT NOT NULL DEFAULT 'legacy',
    source_digest TEXT NOT NULL,
    sources TEXT NOT NULL,
    backup_path TEXT NOT NULL,
    activated_at TEXT,
    activation_cursor INTEGER,
    rollback_path TEXT
);
CREATE TABLE IF NOT EXISTS workspace_imports (
    project_id TEXT NOT NULL REFERENCES projects(project_id),
    source_key TEXT NOT NULL, host TEXT NOT NULL, source TEXT NOT NULL,
    kind TEXT NOT NULL, legacy_key TEXT NOT NULL, payload TEXT NOT NULL,
    target_id TEXT, target_revision TEXT, present INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(project_id,source_key)
);
CREATE INDEX IF NOT EXISTS workspace_imports_lookup
    ON workspace_imports(project_id,host,kind,legacy_key);
"""


# Exact instruction fingerprints from the released crew/presets.py files.
# The tag identifies a reference copy, not the version installed by the user.
LEGACY_PRESETS = {
    ('coordinator', '7ecaed9448b97431f0fb71e8aa1e464cafd4ec28e1849a7415e5080fa81fdf82'): (None, 'en', 'v0.4.0'),
    ('coordinator', '8f59ed88c71f89ae736b825a9ac77c52f8aa342c42939c502ab51d7ec66ff98f'): (None, 'zh', 'v0.4.0'),
    ('coordinator', '4505f5624e7294c36378606dba1843c3496fe13d2df584b198785c60ae11e2f3'): ('codex', 'en', 'v0.4.2'),
    ('coordinator', '3c6bd8c71726afad0820879e9fd81a95066fb42354436e17b5c98dbd34045819'): ('codex', 'zh', 'v0.4.2'),
    ('coordinator', '895345124249b48eba05cd5a526c164d409d295527208a69028ab77c2fd8f57b'): ('claude', 'en', 'v0.5.0'),
    ('coordinator', 'ceaa9dd519c1091a1f94214d0cd2060ddbf8c32b3e204164526a9d04341d80cc'): ('claude', 'zh', 'v0.5.0'),
    ('coordinator', 'd392cbfb6bf9fa56e85289cc377da6a2edc3ad32300d3a80d599505182f62911'): ('codex', 'en', 'v0.5.0'),
    ('coordinator', 'a338b0b4533e79913166f40605f9cd5771fe58401ece70ea3bc80c4b6a101e51'): ('codex', 'zh', 'v0.5.0'),
    ('coordinator', 'bf8ea28f0bfac5b98cbc3f920bd192c6978183cf4a34442848bbbb6ec71497eb'): ('claude', 'en', 'v0.5.1'),
    ('coordinator', 'f3453f2f7672c8bbb2fbbe5c98939f1d599927477a0317bf46cffc10ed23e02a'): ('claude', 'zh', 'v0.5.1'),
    ('coordinator', '44053fa1fa192c92b159fe066bef4d707a137bdc6c1c3f181652e96bcc62ff71'): ('codex', 'en', 'v0.5.1'),
    ('coordinator', 'd3fbefc1a401327b5e411b9512801632047364f054086ba770eff1061d55a1c2'): ('codex', 'zh', 'v0.5.1'),
    ('documenter', '2450d6c1c3906526cb7e789a3aaabfcc42ff3e0ef7cee072319b8b3d1c21ca77'): (None, 'en', 'v0.5.1'),
    ('documenter', '4674af03387e956f8d86f892c5bb00d140859deebe56185192d1e0acb5bd23e9'): (None, 'zh', 'v0.5.1'),
    ('implementer', '13e4f0e885e737b84ef83f855f89a0bd0887b06c2d23b145681a67c8e48d1e6f'): (None, 'en', 'v0.4.0'),
    ('implementer', '26b0223890e8a7968912f34c27a8abf7cfe5e1fa19e778d731a53fd25f280bad'): (None, 'zh', 'v0.4.0'),
    ('researcher', '1b1e2085cb2540cf6d261dda4dbae3600fee83661196d7b9b56be1fd9ee22436'): (None, 'en', 'v0.4.0'),
    ('researcher', 'bce1265da7a1046ccd75ed0ac0acdaae62980199c07703a0622ef09bdbd99d34'): (None, 'zh', 'v0.4.0'),
    ('reviewer', '431b74e583172604decb544a1e60b139e728467a25645311e92b0879538bb4a3'): (None, 'en', 'v0.4.0'),
    ('reviewer', 'f73a266015df307fb27220c91905c8625e2aebbb5c5d73f9868f67a8af5d79a8'): (None, 'zh', 'v0.4.0'),
    ('tester', '912c1a023c52166ab2f85d38667d25d56411fea851bfeb887a3d045d9e60b14c'): (None, 'en', 'v0.4.0'),
    ('tester', '0e4262ca621c8ba21096e3bb6a1da1f12bf3bf392c70f3dd27b1bdfb213035a8'): (None, 'zh', 'v0.4.0'),
}


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'))


def _digest(value):
    return hashlib.sha256(_json(value).encode()).hexdigest()


@dataclass(frozen=True)
class SourceRecord:
    host: str
    path: str
    kind: str
    key: str
    data: dict

    @property
    def identity(self):
        scope = self.data.get('scope_id', self.data.get('scope'))
        return _digest((self.host, self.path, scope, self.kind, self.key))


def mode(db, project_id):
    row = db.execute('SELECT mode FROM workspace_cutovers WHERE project_id=?', (project_id,)).fetchone()
    return row[0] if row else 'legacy'


def has_legacy_project(db, project_id):
    """Check for legacy state tied to this project without importing any content."""
    project = db.execute('SELECT root FROM projects WHERE project_id=?', (project_id,)).fetchone()
    if not project:
        return False
    root = Path(project[0])
    if core.safe_path(root / '.crew' / 'config.json').exists():
        return True
    scope = project_scope(root)[0]
    for host, folders in _roots({}).items():
        filename = 'context.sqlite3' if host == 'codex' else 'context.claude.sqlite3'
        path = core.safe_path(Path(folders[1]) / filename)
        if path.exists():
            with closing(_read_db(path)) as old:
                if old.execute('PRAGMA user_version').fetchone()[0] != 1:
                    return True
                if old.execute('SELECT 1 FROM tasks WHERE scope_id=? LIMIT 1', (scope,)).fetchone():
                    return True
                if old.execute('SELECT 1 FROM decisions WHERE scope_id=? LIMIT 1', (scope,)).fetchone():
                    return True
    return False


def imported_task(db, project_id, host, legacy_task_id):
    rows = db.execute(
        "SELECT target_id FROM workspace_imports WHERE project_id=? AND host=? AND kind='task' "
        "AND legacy_key=? AND present=1", (project_id, host, legacy_task_id)
    ).fetchall()
    return rows[0][0] if len(rows) == 1 else None


def reconcile_source(db, task):
    """Identify one active imported task and its matching in-flight workflow snapshot."""
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_imports'").fetchone():
        return None
    tasks = db.execute("SELECT host,source,legacy_key,payload FROM workspace_imports "
                       "WHERE project_id=? AND target_id=? AND kind='task' AND present=1",
                       (task['project_id'], task['task_id'])).fetchall()
    if len(tasks) != 1:
        return None
    host, source, key, payload = tasks[0]
    rows = db.execute("SELECT payload FROM workspace_imports WHERE project_id=? AND host=? AND source=? "
                      "AND legacy_key=? AND kind='workflow' AND present=1",
                      (task['project_id'], host, source, key)).fetchall()
    if len(rows) != 1:
        return None
    try:
        old = json.loads(payload)
        snapshot = json.loads(rows[0][0])
    except (ValueError, TypeError):
        return None
    if (not isinstance(old, dict) or old.get('task_id') != key or old.get('status') != 'active'
            or not isinstance(snapshot, dict) or snapshot.get('task_id') != key):
        return None
    workflow = snapshot.get('data')
    if not isinstance(workflow, dict) or not workflow:
        return None
    try:
        _display_fields(SourceRecord(host, source, 'task', key, old), workflow)
    except WorkspaceError:
        return None
    if workflow.get('phase') in ('completed', 'cancelled'):
        return None
    return {'host': host, 'legacy_task_id': key, 'legacy_phase': workflow.get('phase'), 'source': source}


def _roots(p):
    roots = {}
    for host in ('codex', 'claude'):
        home = Path(p.get(host + '_home') or hosts.home(host)).expanduser()
        shared = p.get('legacy_data_home') or os.environ.get('CREW_DATA_HOME')
        home = home.resolve()
        data = Path(shared).expanduser() if shared else home / 'crew'
        data = core.safe_path(data.parent.resolve() / data.name)
        scope = p.get('legacy_scope')
        if scope and (not isinstance(scope, str) or not re.fullmatch(r'[a-f0-9]{64}', scope)):
            raise WorkspaceError('INVALID_INPUT', 'Supply the exact legacy project scope hash')
        roots[host] = [str(home), str(data), scope]
    return roots


def _record(host, path, kind, key, data):
    return SourceRecord(host, str(path), kind, str(key), data)


def _read_db(path):
    for candidate in (path, *(Path(str(path) + end) for end in ('-wal', '-shm', '-journal'))):
        core.safe_path(candidate)
        if candidate.exists() and not candidate.is_file():
            raise WorkspaceError('MIGRATION_SOURCE_INVALID', f'Expected regular file: {candidate}')
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2)
    try:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA query_only=ON')
    except BaseException:
        db.close()
        raise
    return db


def _backup(source, target):
    fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    with closing(sqlite3.connect(target)) as destination:
        source.backup(destination)
        destination.execute('PRAGMA journal_mode=DELETE')
        if destination.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise WorkspaceError('BACKUP_INVALID', f'Cannot verify backup: {target}')


def _backup_folder(db):
    filename = db.execute('PRAGMA database_list').fetchone()['file']
    if not filename:
        raise WorkspaceError('BACKUP_UNAVAILABLE', 'Migration requires a file-backed workspace')
    root = core.safe_path(Path(filename).parent / 'migration-backups')
    root.mkdir(mode=0o700, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix='snapshot-', dir=root))


@contextmanager
def _pending_backup(db):
    directory = _backup_folder(db)
    try:
        yield directory
    except BaseException as exc:
        try:
            shutil.rmtree(directory)
        except OSError as cleanup:
            exc.add_note(f"Backup cleanup failed at {directory}: {cleanup}")
        raise


def _checksums(folder):
    result = {}
    for file in folder.iterdir():
        if file.name == 'manifest.json':
            continue
        with core.safe_path(file).open('rb') as stream:
            result[file.name] = hashlib.file_digest(stream, 'sha256').hexdigest()
    return result


def _backup_intact(path, digest):
    if not path:
        return False
    folder = Path(path)
    try:
        manifest = json.loads(core.read_text(folder / 'manifest.json'))
        return manifest['source_digest'] == digest and manifest['checksums'] == _checksums(folder)
    except (OSError, ValueError, KeyError, core.Error):
        return False


def _save_text(folder, key, value):
    if folder:
        core.atomic(folder / key, value)


def _invalid(host, key, field):
    return WorkspaceError('MIGRATION_SOURCE_INVALID', f'{host} task {key}: invalid {field}')


def _decode_field(item, host, field):
    value = item.get(field)
    if value is None and field == 'state':
        return
    try:
        item[field] = json.loads(value)
    except (TypeError, ValueError) as exc:
        raise _invalid(host, item['task_id'], field) from exc
    if not isinstance(item[field], dict) and not (field == 'state' and item[field] is None):
        raise _invalid(host, item['task_id'], field)


def _old_rows(host, path, scope, backup):
    records, other = [], []
    core.safe_path(path)
    if not path.exists():
        return records, other
    with closing(_read_db(path)) as old:
        old.execute('BEGIN')
        version = old.execute('PRAGMA user_version').fetchone()[0]
        if version != 1:
            raise WorkspaceError('MIGRATION_SCHEMA', f'Unsupported legacy schema {version} in {path}')
        if backup:
            _backup(old, backup / (host + '.sqlite3'))
        other = [r[0] for r in old.execute(
            "SELECT DISTINCT scope_id FROM (SELECT scope_id FROM tasks UNION SELECT scope_id FROM decisions) "
            "WHERE scope_id NOT IN (?, 'global') ORDER BY scope_id", (scope,))]
        for r in old.execute('SELECT * FROM tasks WHERE scope_id=?', (scope,)):
            item = dict(r)
            if item.get('title') is not None and not isinstance(item['title'], str):
                raise _invalid(host, r['task_id'], 'title')
            _decode_field(item, host, 'state')
            records.append(_record(host, path, 'task', r['task_id'], item))
        for r in old.execute('SELECT * FROM sessions WHERE scope_id=?', (scope,)):
            records.append(_record(host, path, 'session', r['session_id'], dict(r)))
        for r in old.execute("SELECT * FROM decisions WHERE scope_id IN (?, 'global')", (scope,)):
            records.append(_record(host, path, 'decision', _json([r['scope_id'], r['key']]), dict(r)))
        tables = {r[0] for r in old.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if 'workflow_meta' in tables:
            schema = old.execute("SELECT value FROM workflow_meta WHERE key='schema'").fetchone()
            if schema and str(schema[0]) != '1':
                raise WorkspaceError('MIGRATION_SCHEMA', f'Unsupported workflow schema in {path}')
        if 'workflows' in tables:
            for r in old.execute('SELECT w.*, t.scope_id FROM workflows w JOIN tasks t USING(task_id) WHERE t.scope_id=?', (scope,)):
                item = dict(r)
                _decode_field(item, host, 'data')
                records.append(_record(host, path, 'workflow', r['task_id'], item))
    return records, other


def _receipt_worktrees(project, scope, identity):
    if not identity.startswith('git:'):
        return [project]
    # Legacy tasks share the common Git directory, but the old receipt writer
    # hashes each checkout root. Use Git's paths, never reverse-match receipt
    # filenames or try to infer a checkout from a native session ID.
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    try:
        result = subprocess.run(
            ['git', '-C', str(project), 'worktree', 'list', '--porcelain', '-z'],
            capture_output=True, check=True, timeout=5, env=env)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        raise WorkspaceError('MIGRATION_SOURCE_INVALID', f'Cannot list worktrees for {project}') from exc
    worktrees = {project}
    for field in result.stdout.split(b'\0'):
        if not field.startswith(b'worktree '):
            continue
        path = Path(os.fsdecode(field.removeprefix(b'worktree ')))
        # A stale entry can point at a now-unrelated checkout.
        if path.is_absolute() and (path / '.git').exists():
            path = path.resolve()
            if path not in worktrees and project_scope(path)[0] == scope:
                worktrees.add(path)
    return sorted(worktrees)


def _preset_template(host, role, instructions):
    digest = hashlib.sha256(instructions.encode()).hexdigest()
    match = LEGACY_PRESETS.get((role, digest))
    if match is None:
        return None
    adapter, language, reference = match
    if adapter is not None and adapter != host:
        return None
    return {'language': language, 'reference': reference, 'sha256': digest}


def _inventory(project, registered_scope, roots, backup=None):
    scope, identity = project_scope(project)
    # A registered linked checkout may have been replaced by another repo.
    # Explicit non-Git projects can have a different legacy root marker.
    directory_scope = hashlib.sha256(('directory:' + str(project)).encode()).hexdigest()
    if scope != registered_scope and (identity.startswith('git:') or directory_scope != registered_scope):
        raise WorkspaceError('MIGRATION_SOURCE_INVALID', f'Project scope changed at {project}; rebind the project first')
    records = []
    unknown = {}
    worktrees = _receipt_worktrees(project, scope, identity)
    receipt_files = []
    for host, (home_name, data_name, claimed_scope) in roots.items():
        home, data = Path(home_name), Path(data_name)
        path = data / ('context.sqlite3' if host == 'codex' else 'context.claude.sqlite3')
        rows, unknown[host] = _old_rows(host, path, claimed_scope or scope, backup)
        records.extend(rows)
        export_spec = hosts.export(host)
        for scope_name, directory, exports in (
            ('global', home / 'crew', home / 'agents'),
            ('project', project / '.crew', project.joinpath(*export_spec.project_dir)),
        ):
            config = core.safe_path(directory / 'config.json')
            if config.is_file():
                raw = core.read_text(config)
                settings = json.loads(raw)
                if not isinstance(settings, dict) or settings.get('schema_version') != core.SCHEMA or not isinstance(settings.get('roles'), dict):
                    raise WorkspaceError('MIGRATION_SCHEMA', f'Invalid role config: {config}')
                enabled = hosts.enabled(settings, host)
                records.append(_record(host, config, 'config', scope_name, {'enabled': enabled, 'scope': scope_name}))
                for name, role in hosts.views(settings, host).items():
                    core.validate_view(role, host)
                    item = {'scope': scope_name, **role}
                    template = _preset_template(host, name, role.get('instructions', ''))
                    if template is not None:
                        item['preset_template'] = template
                    records.append(_record(host, config, 'role', name, item))
                _save_text(backup, f'{host}-{scope_name}-config.json', raw)
            for export in sorted(core.safe_path(exports).glob(export_spec.pattern)):
                content = core.read_text(export)
                if export_spec.managed(content):
                    checksum = hashlib.sha256(content.encode()).hexdigest()
                    records.append(_record(host, export, 'export', export.name, {'scope': scope_name, 'sha256': checksum}))
                    _save_text(backup, f'{host}-{scope_name}-{export.name}', content)
        for worktree in worktrees:
            receipt_key = hashlib.sha256(str(worktree).encode()).hexdigest()[:20]
            receipt = core.safe_path(home / 'crew' / 'receipts' / (receipt_key + '.json'))
            if not receipt.is_file():
                continue
            raw = core.read_text(receipt)
            summary = json.loads(raw)
            if (not isinstance(summary, dict) or not isinstance(summary.get('auto_compactions', {}), dict)
                    or not isinstance(summary.get('events', []), list)):
                raise WorkspaceError('MIGRATION_SOURCE_INVALID', f'Invalid receipt file: {receipt}')
            receipt_files.append((str(receipt), hashlib.sha256(raw.encode()).hexdigest()))
            filename = f'{host}-receipts.json' if worktree == project else f'{host}-receipts-{receipt_key}.json'
            _save_text(backup, filename, raw)
            for sid, count in summary.get('auto_compactions', {}).items():
                if type(count) is not int or count < 0:
                    raise WorkspaceError('MIGRATION_SOURCE_INVALID', f'Invalid legacy counter: {receipt}')
                records.append(_record(host, receipt, 'compaction', sid, {'auto': count, 'precision': 'legacy_aggregate'}))
            for index, event in enumerate(summary.get('events', [])):
                if not isinstance(event, dict):
                    raise WorkspaceError('MIGRATION_SOURCE_INVALID', f'Invalid legacy receipt event: {receipt}')
                records.append(_record(host, receipt, 'receipt', str(index), event))
    records.sort(key=lambda r: r.identity)
    inventory = [(r.identity, r.data) for r in records]
    if receipt_files:
        inventory.append(('receipt_files', sorted(receipt_files)))
    fingerprint = _digest(inventory)
    return records, fingerprint, unknown


def _stats(records):
    return dict(sorted(Counter(r.kind for r in records).items()))


def _cursor(db, project):
    return db.execute('SELECT coalesce(max(seq),0) FROM events WHERE project_id=?', (project,)).fetchone()[0]


def _status(db, project):
    found = db.execute('SELECT * FROM workspace_cutovers WHERE project_id=?', (project,)).fetchone()
    result = dict(found) if found else {'project_id': project, 'mode': 'legacy', 'source_digest': None}
    if 'sources' in result:
        result['sources'] = json.loads(result['sources'])
    result['counts'] = dict(db.execute('SELECT kind,count(*) FROM workspace_imports '
                                       'WHERE project_id=? AND present=1 GROUP BY kind', (project,)).fetchall())
    return result


def _history(db, project, p):
    conditions = ['project_id=?']
    args = [project]
    for key in ('kind', 'host', 'legacy_key'):
        if p.get(key):
            conditions.append(key + '=?')
            args.append(p[key])
    rows = db.execute('SELECT * FROM workspace_imports WHERE ' + ' AND '.join(conditions)
                      + ' ORDER BY kind,host,source,legacy_key', args)
    result = []
    task = p.get('task_id') or p.get('task')
    legacy_ids = set()
    if task:
        legacy_ids = {(r['host'], r['source'], r['legacy_key']) for r in db.execute(
            "SELECT host, source, legacy_key FROM workspace_imports WHERE project_id=? AND kind='task' AND "
            "(legacy_key=? OR target_id=?)", (project, task, task))}
    for row in rows:
        item = dict(row)
        item['payload'] = json.loads(item['payload'])
        if task:
            old_task = item['payload'].get('task_id')
            if (item['host'], item['source'], old_task) not in legacy_ids:
                continue
        result.append(item)
    return {'items': result}


def _persist_record(db, project, row, target, version):
    db.execute('''INSERT INTO workspace_imports(project_id,source_key,host,source,kind,legacy_key,
                   payload,target_id,target_revision,present) VALUES(?,?,?,?,?,?,?,?,?,1)
                   ON CONFLICT(project_id,source_key) DO UPDATE SET payload=excluded.payload,
                     present=1,target_id=excluded.target_id,target_revision=excluded.target_revision''',
               (project, row.identity, row.host, row.path, row.kind, row.key,
                _json(row.data), target, version))


def _all(db, project):
    return {row['source_key']: dict(row) for row in db.execute(
        'SELECT * FROM workspace_imports WHERE project_id=?', (project,))}


def _runtime_ids(db, roots, hosts_needed):
    from . import runtime
    result = {}
    for host in hosts_needed:
        directory = roots[host][0]
        existing = db.execute("SELECT installation_id FROM runtimes WHERE adapter=? AND profile_dir=?",
                              (host, directory)).fetchall()
        if existing:
            if len(existing) == 1:
                result[host] = existing[0][0]
            continue
        executable = shutil.which(host)
        if not executable or not Path(executable).is_absolute() or not Path(directory).is_dir():
            continue
        profile = 'default' if Path(directory) == hosts.home(host) else 'import-' + _digest(directory)[:12]
        default = db.execute('SELECT 1 FROM runtimes WHERE adapter=? AND path=? AND profile=?',
                             (host, executable, profile)).fetchone()
        if default:
            profile = 'import-' + _digest(directory)[:12]
        result[host] = runtime.handle(db, 'runtime.register', {
            'adapter':host, 'path':executable, 'profile':profile, 'profile_dir':directory,
        })['installation_id']
    return result


def _known_owners(workflow, host, key):
    attempts = workflow.get('attempts')
    if attempts is not None and not isinstance(attempts, list):
        raise _invalid(host, key, 'workflow.attempts')
    slots = [('attempts', attempt) for attempt in attempts or []]
    slots.extend((field, workflow[field]) for field in ('attempt', 'delivery', 'review')
                 if workflow.get(field) is not None)
    result = {}
    for field, slot in slots:
        if not isinstance(slot, dict):
            raise _invalid(host, key, 'workflow.' + field)
        agent, role = slot.get('agent_id'), slot.get('role')
        if any(value is not None and not isinstance(value, str) for value in (agent, role)):
            raise _invalid(host, key, 'workflow.' + field)
        if agent and role:
            result.setdefault(agent, set()).add(role)
    return result


def _bind_known_sessions(db, project, rows, runtime_ids, workflows):
    from . import runtime
    for row in rows:
        if row.kind != 'session' or row.host not in runtime_ids or not runtime.SAFE_NATIVE.fullmatch(row.key):
            continue
        if row.data['provider'] != row.host or row.data.get('status') != 'active':
            continue
        old_task = row.data['task_id']
        workflow = workflows.get((row.host, row.path, old_task), {})
        role_names = _known_owners(workflow, row.host, old_task).get(row.key, set())
        if len(role_names) != 1:
            continue
        candidate = db.execute("SELECT i.target_id FROM workspace_imports i JOIN memberships m ON "
                            "m.project_id=i.project_id AND m.role_id=i.target_id WHERE i.project_id=? AND host=? "
                            "AND kind='role' AND legacy_key=? AND present=1", (project, row.host, next(iter(role_names)))).fetchall()
        if len(candidate) != 1:
            continue
        task = imported_task(db, project, row.host, old_task)
        if not task:
            continue
        session = runtime.handle(db, 'session.bind', {'project_id':project,'task_id':task,'role_id':candidate[0][0],
                  'runtime':runtime_ids[row.host], 'native_id':row.key})
        db.execute('UPDATE workspace_imports SET target_id=? WHERE project_id=? AND source_key=?',
                   (session['session_id'], project, row.identity))


def _import(db, project, rows, snapshot, roots, displays):
    runtime_ids = _runtime_ids(db, roots, {r.host for r in rows if r.kind in ('role','session')})
    previous = _all(db, project)
    old_workflows = {(r['host'], r['source'], r['legacy_key']): json.loads(r['payload'])['data']
                     for r in previous.values() if r['kind'] == 'workflow' and r['present']}
    defaults = {}
    for r in rows:
        if r.kind == 'role' and r.data['scope'] == 'project':
            defaults[r.host, r.key] = r.identity
    workflows = {(r.host, r.path, r.key): r.data['data'] for r in rows if r.kind == 'workflow'}
    db.execute('UPDATE workspace_imports SET present=0 WHERE project_id=?', (project,))
    for row in sorted(rows, key=lambda r: r.kind != 'role'):
        old = previous.pop(row.identity, None)
        target = old['target_id'] if old else None
        version = old['target_revision'] if old else None
        unchanged = old and old['present'] and old['payload'] == _json(row.data)
        if row.kind == 'role':
            shadowed = defaults.get((row.host, row.key), row.identity) != row.identity
            if shadowed:
                if target:
                    db.execute('DELETE FROM memberships WHERE project_id=? AND role_id=?', (project, target))
            else:
                target, version = _import_role(db, project, row, target, unchanged, version, runtime_ids.get(row.host))
        elif row.kind == 'task':
            workflow = workflows.get((row.host, row.path, row.key))
            # The workflow can change independently of its associated context.
            old_workflow = old_workflows.get((row.host, row.path, row.key))
            if not unchanged or old_workflow != workflow:
                target, version = _import_task(db, project, row, workflow, displays[row.identity], target, version, snapshot)
            else:
                version = _repair_display(db, project, row, displays[row.identity], target, version)
        _persist_record(db, project, row, target, version)
    _bind_known_sessions(db, project, rows, runtime_ids, workflows)
    for old in previous.values():
        if not old['present'] or not old['target_id']:
            continue
        if old['kind'] == 'role':
            db.execute('DELETE FROM memberships WHERE project_id=? AND role_id=?', (project, old['target_id']))
        elif old['kind'] == 'task':
            # Pruned sources retain their imported snapshot and last stable identity.
            db.execute("UPDATE tasks SET phase='archived' WHERE task_id=? AND revision=?",
                       (old['target_id'], old['target_revision']))


def _sources_changed(project, registered_scope, data):
    _, digest, _ = _inventory(project, registered_scope, json.loads(data['sources']))
    if digest != data['source_digest']:
        raise WorkspaceError('MIGRATION_SOURCE_CHANGED', 'Legacy sources changed. Pause legacy writers and rerun workspace migrate --apply.')


def _workspace_backup(db, folder):
    filename = db.execute('PRAGMA database_list').fetchone()['file']
    # The workspace service holds the write reservation. A separate reader sees
    # the complete committed state at this boundary without backing up its own writer.
    with closing(_read_db(Path(filename))) as source:
        _backup(source, folder / 'workspace.sqlite3')


def handle(db, command, p):
    project_id = p.get('project_id')
    project = db.execute('SELECT root,scope_key FROM projects WHERE project_id=?', (project_id,)).fetchone()
    if not project:
        raise WorkspaceError('NOT_FOUND', 'Select a registered project to migrate')
    root = Path(project[0])
    try:
        return _run(db, command, p, project_id, root, project['scope_key'])
    except WorkspaceError:
        raise
    except (core.Error, OSError, sqlite3.Error, ValueError) as exc:
        raise WorkspaceError('MIGRATION_FAILED', str(exc)) from exc


def _run(db, command, p, project_id, root, registered_scope):
    if command == 'workspace.status':
        return _status(db, project_id)
    if command == 'workspace.history':
        return _history(db, project_id, p)
    current = db.execute('SELECT * FROM workspace_cutovers WHERE project_id=?', (project_id,)).fetchone()
    if command == 'workspace.migrate':
        roots = _roots(p)
        records, digest, unknown = _inventory(root, registered_scope, roots)
        workflows = {(r.host, r.path, r.key): r.data['data'] for r in records if r.kind == 'workflow'}
        tasks = {r.identity: r for r in records if r.kind == 'task'}
        displays = {key: _display_fields(r, workflows.get((r.host, r.path, r.key))) for key, r in tasks.items()}
        result = {'generated_title_count': sum(not (r.data.get('title') or '').strip() for r in tasks.values()),
                  'project_id': project_id, 'mode': mode(db, project_id), 'source_digest': digest,
                  'counts': _stats(records), 'unclaimed_scopes': unknown, 'applied': False}
        if not p.get('apply'):
            return result
        same_source = current and current['source_digest'] == digest and json.loads(current['sources']) == roots
        if same_source and _backup_intact(current['backup_path'], digest):
            repaired = _repair_mapped_tasks(db, project_id, tasks, displays)
            return {**result, 'applied': True, 'unchanged': not repaired, 'backup_path': current['backup_path']}
        if current and current['mode'] == 'workspace' and not same_source:
            raise WorkspaceError('MIGRATION_ACTIVE', 'The workspace is already active; reconcile legacy writes before replacing imported state.')
        with _pending_backup(db) as folder:
            records, saved_digest, _ = _inventory(root, registered_scope, roots, folder)
            if saved_digest != digest:
                raise WorkspaceError('MIGRATION_SOURCE_CHANGED', 'Sources changed during backup. Pause legacy writers and retry.')
            if same_source:
                _repair_mapped_tasks(db, project_id, tasks, displays)
            else:
                _import(db, project_id, records, digest, roots, displays)
            _save_text(folder, 'manifest.json', _json({'project_id': project_id, 'sources': roots,
                       'source_digest': digest, 'counts': result['counts'], 'created_at': now(), 'checksums': _checksums(folder)}))
            db.execute('''INSERT INTO workspace_cutovers(project_id,source_digest,sources,backup_path) VALUES(?,?,?,?)
                          ON CONFLICT(project_id) DO UPDATE SET source_digest=excluded.source_digest,
                          sources=excluded.sources, backup_path=excluded.backup_path''',
                       (project_id, digest, _json(roots), str(folder)))
            return {**result, 'applied': True, 'unchanged': False, 'backup_path': str(folder)}
    if command == 'workspace.rollback' or command == 'workspace.activate' and current and current['rollback_path']:
        from .tickets import guard_idle
        guard_idle(db, project_id)
    if command == 'workspace.activate':
        if current and current['mode'] == 'workspace':
            return _status(db, project_id)
        if not current:
            roots = _roots(p)
            records, digest, _ = _inventory(root, registered_scope, roots)
            if records:
                raise WorkspaceError('MIGRATION_REQUIRED', 'Review and import existing legacy sources before activation.')
            db.execute('INSERT INTO workspace_cutovers(project_id,source_digest,sources,backup_path) VALUES(?,?,?,?)',
                       (project_id, digest, _json(roots), ''))
        else:
            _sources_changed(root, registered_scope, current)
            if current['backup_path'] and not _backup_intact(current['backup_path'],current['source_digest']):
                raise WorkspaceError('BACKUP_INVALID', 'Legacy backup cannot be verified. Rerun workspace migrate --apply.')
        db.execute("UPDATE workspace_cutovers SET mode='workspace',activated_at=?,activation_cursor=? WHERE project_id=?",
                   (now(), _cursor(db, project_id), project_id))
        return _status(db, project_id)
    if command == 'workspace.rollback':
        if not current or current['mode'] == 'legacy':
            return _status(db, project_id)
        with _pending_backup(db) as folder:
            _workspace_backup(db, folder)
            events = [dict(row) for row in db.execute('SELECT * FROM events WHERE project_id=? AND seq>? ORDER BY seq',
                                                      (project_id, current['activation_cursor']))]
            deliveries = [dict(row) for row in db.execute(
                'SELECT d.* FROM deliveries d JOIN tasks t USING(task_id) WHERE t.project_id=?', (project_id,))]
            _save_text(folder, 'workspace-events.json', _json({'project_id': project_id,
                       'after': current['activation_cursor'], 'events': events, 'deliveries': deliveries}))
            db.execute("UPDATE workspace_cutovers SET mode='legacy',rollback_path=? WHERE project_id=?",
                       (str(folder), project_id))
            return {**_status(db, project_id), 'events_exported': len(events),
                    'retained': 'Workspace-only changes remain in the workspace database and its backup.'}
    raise WorkspaceError('INVALID_INPUT', 'Unknown workspace migration action')


def snapshot(db, project_id, host, kind, legacy_key):
    rows = db.execute(
        'SELECT payload FROM workspace_imports WHERE project_id=? AND host=? AND kind=? AND legacy_key=? AND present=1',
        (project_id, host, kind, legacy_key)).fetchall()
    return json.loads(rows[0][0]) if len(rows) == 1 else None


def legacy_session_task(db, project_id, host, native_session_id):
    row = snapshot(db, project_id, host, 'session', native_session_id)
    if row and row.get('status') == 'active':
        return imported_task(db, project_id, host, row['task_id'])
    return None


def legacy_compactions(db, project_id, session_id):
    """Return a distinct historic aggregate only for the exact source profile."""
    row = db.execute('SELECT s.native_id,r.adapter,r.profile_dir,c.sources,c.activated_at FROM sessions s '
                     'JOIN runtimes r USING(installation_id) JOIN workspace_cutovers c ON c.project_id=? '
                     'WHERE s.session_id=?', (project_id, session_id)).fetchone()
    if not row or not row['profile_dir']:
        return None
    home = json.loads(row['sources']).get(row['adapter'])
    if not home or Path(home[0]) != Path(row['profile_dir']):
        return None
    aggregate = snapshot(db, project_id, row['adapter'], 'compaction', row['native_id'])
    if aggregate:
        return {**aggregate, 'cutover_at': row['activated_at']}
    return None


def host_enabled(db, project_id, host):
    rows = db.execute("SELECT payload FROM workspace_imports WHERE project_id=? AND host=? AND kind='config' AND present=1",
                      (project_id, host)).fetchall()
    settings = {item['scope']: item['enabled'] for row in rows
                if (item := json.loads(row[0])).get('enabled') is not None}
    return settings.get('project', settings.get('global', True))


def _role_values(row):
    data = row.data
    prompt = data.get('instructions', '')
    known = 'preset_template' in data
    return {
        'role_type': row.key,
        'group': 'coordination' if row.key == 'coordinator' else 'execution',
        'display_name': row.key,
        'template': prompt if known else '', 'overlay': '' if known else prompt,
        'scope': data['scope'], 'disabled': bool(data.get('disabled')),
        'max_instances': data.get('max_instances', 1),
    }


def _role_version(db, role):
    row = db.execute('SELECT * FROM roles WHERE role_id=?', (role,)).fetchone()
    if row is None:
        raise WorkspaceError('MIGRATION_TARGET_CHANGED', 'Imported role was removed. Reconcile its source mapping.')
    return _digest(dict(row))


def _import_role(db, project, row, target, unchanged, version, runtime_id):
    from . import catalog
    values = _role_values(row)
    if runtime_id:
        values['runtime_id'] = runtime_id
    if target is None and row.data['scope'] == 'global':
        shared = db.execute("SELECT target_id,target_revision,payload FROM workspace_imports "
                            "WHERE source_key=? AND present=1 AND target_id IS NOT NULL LIMIT 1",
                            (row.identity,)).fetchone()
        if shared:
            target, version = shared[0], shared[1]
            unchanged = shared[2] == _json(row.data)
    if target:
        # Another project may have already applied this same global definition.
        if values['scope'] == 'global' and not unchanged:
            shared = db.execute('SELECT target_revision FROM workspace_imports WHERE source_key=? AND target_id=? '
                                'AND present=1 AND payload=?', (row.identity, target, _json(row.data))).fetchone()
            if shared and shared[0] == _role_version(db, target):
                unchanged, version = True, shared[0]
        db.execute('INSERT OR IGNORE INTO memberships(project_id,role_id) VALUES(?,?)', (project, target))
        if not unchanged:
            if version != _role_version(db, target):
                raise WorkspaceError('MIGRATION_TARGET_CHANGED', 'Both the imported role and legacy definition changed.')
            catalog.handle(db, 'role.update', {**values, 'project_id': project, 'role_id': target})
        else:
            return target, version
    else:
        target = catalog.handle(db, 'role.create', {**values, 'project_id': project})['role_id']
    return target, _role_version(db, target)


def _display_fields(row, workflow):
    from . import task_engine

    def text(value, field):
        if value is None:
            return ''
        if isinstance(value, list) and all(isinstance(item, str) for item in value):
            value = '\n'.join(value)
        if not isinstance(value, str):
            raise _invalid(row.host, row.key, field)
        return value.strip()[:4096].rstrip()

    title = row.data.get('title')
    if title is not None and not isinstance(title, str):
        raise _invalid(row.host, row.key, 'title')
    title = text(title, 'title')
    if not title:
        title = f'迁入任务（{row.host} / {row.key}）'
        if len(title) > 4096:
            suffix = '…' + _digest((row.host, row.key)) + '）'
            title = title[:4096 - len(suffix)] + suffix
    state = row.data.get('state')
    if state is None:
        state = {}
    if not isinstance(state, dict):
        raise _invalid(row.host, row.key, 'state')
    if workflow is None:
        workflow = {}
    if not isinstance(workflow, dict):
        raise _invalid(row.host, row.key, 'workflow.data')
    if workflow.get('phase') is not None and not isinstance(workflow['phase'], str):
        raise _invalid(row.host, row.key, 'workflow.phase')
    _known_owners(workflow, row.host, row.key)
    workflow_goal = text(workflow.get('goal'), 'workflow.goal')
    context_goal = text(state.get('goal'), 'state.goal')
    goal = workflow_goal or context_goal or title
    summary = text(state.get('summary'), 'state.summary') or goal
    acceptance = workflow.get('acceptance')
    try:
        acceptance = task_engine.strings([] if acceptance is None else acceptance, 'acceptance')
    except WorkspaceError as exc:
        raise _invalid(row.host, row.key, 'workflow.acceptance') from exc
    return title, goal, summary, acceptance


def _repair_display(db, project, row, fields, target, version):
    task = db.execute('SELECT title,goal,revision FROM tasks WHERE project_id=? AND task_id=?',
                      (project, target)).fetchone()
    if task and task['title'].strip() and task['goal'].strip():
        return version
    if not task or str(task['revision']) != version:
        raise WorkspaceError('MIGRATION_TARGET_CHANGED', f'Imported task {row.key} changed or was removed')
    db.execute('UPDATE tasks SET title=?,goal=?,summary=?,revision=revision+1 WHERE task_id=?',
               (*fields[:3], target))
    return str(task['revision'] + 1)


def _repair_mapped_tasks(db, project_id, tasks, displays):
    repaired = False
    for mapping in db.execute("SELECT * FROM workspace_imports WHERE project_id=? AND kind='task' AND present=1",
                              (project_id,)):
        key = mapping['source_key']
        if key not in tasks:
            raise WorkspaceError('MIGRATION_TARGET_CHANGED', 'Task mapping does not match the source snapshot')
        version = _repair_display(db, project_id, tasks[key], displays[key],
                                  mapping['target_id'], mapping['target_revision'])
        if version != mapping['target_revision']:
            db.execute('UPDATE workspace_imports SET target_revision=? WHERE project_id=? AND source_key=?',
                       (version, project_id, key))
            repaired = True
    return repaired


def _import_task(db, project, row, workflow, fields, target, version, digest):
    from . import task_engine
    data = row.data
    state = data.get('state') or {}
    workflow = workflow or {}
    title, goal, summary, acceptance = fields
    phase = data['status'] if data['status'] != 'active' else 'todo'
    if phase == 'todo' and workflow:
        phase = {'cancelled': 'cancelled', 'completed': 'completed'}.get(workflow.get('phase'), 'needs_reconcile')
    if target:
        found = db.execute('SELECT * FROM tasks WHERE project_id=? AND task_id=?', (project, target)).fetchone()
        if not found or str(found['revision']) != version:
            raise WorkspaceError('MIGRATION_TARGET_CHANGED', 'Imported task and legacy context diverged. Inspect both snapshots.')
        db.execute('UPDATE tasks SET revision=revision+1, title=?, goal=?, acceptance_json=? WHERE task_id=?',
                   (title, goal, _json(acceptance), target))
    else:
        task = task_engine.handle(db, 'task.create', {
            'project_id': project, 'title': title, 'goal': goal, 'acceptance': acceptance,
            'workflow': 'independent_review' if workflow else 'simple', 'source': 'legacy_import',
        })
        target = task['task_id']
    db.execute('UPDATE tasks SET phase=?, summary=?, context_json=? WHERE task_id=?', (phase, summary, _json(state), target))
    task = db.execute('SELECT * FROM tasks WHERE task_id=?', (target,)).fetchone()
    task_engine.add_event(db, task, 'task.imported', {'host': row.host, 'legacy_task_id': row.key,
        'legacy_version': data['version'], 'legacy_phase': workflow.get('phase'), 'source_digest': digest,
        'history': 'snapshot_only'}, source='legacy_import')
    return target, str(task['revision'])


def _legacy_tasks(db, project_id, host, old_id=None):
    sql = """SELECT i.legacy_key,i.payload,i.target_id,i.target_revision,t.revision,t.phase
             FROM workspace_imports i LEFT JOIN tasks t ON t.task_id=i.target_id AND t.project_id=i.project_id
             WHERE i.project_id=? AND i.host=? AND i.kind='task' AND i.present=1"""
    args = [project_id, host]
    if old_id is not None:
        sql += " AND i.legacy_key=?"
        args.append(old_id)
    return db.execute(sql, args)


def _workspace_changed(imported):
    return imported['revision'] is None or str(imported['revision']) != imported['target_revision']


def _context_read(db, project_id, host, args):
    from .context_store import ConflictError, DeletedTaskError, NotFoundError, _identifier, _version
    task_id = _identifier(args.task, 'task_id')
    if args.since is not None:
        _version(args.since)
    candidates = list(_legacy_tasks(db, project_id, host, task_id))
    if not candidates:
        current = db.execute('SELECT 1 FROM tasks WHERE project_id=? AND task_id=?', (project_id, task_id)).fetchone()
        if current:
            raise WorkspaceError('WORKSPACE_ONLY', f'This is a workspace task ID. Use crew task get --task {task_id}.')
        raise NotFoundError('Task not found in this project scope')
    if len(candidates) != 1:
        raise WorkspaceError('AMBIGUOUS_TARGET', 'Multiple imports match the legacy ID. Inspect crew workspace history.')
    row = candidates[0]
    data = json.loads(row['payload'])
    if row['phase'] in ('trashed', 'deleted'):
        raise DeletedTaskError('Task was deleted; use an explicit workspace restore before reading it.')
    if _workspace_changed(row):
        target = row['target_id']
        raise WorkspaceError(
            'WORKSPACE_REVISION_CHANGED',
            f'Legacy context version {data["version"]} is an import snapshot. The workspace task has changed. '
            f'Use crew task get --task {target} for the current state or crew workspace history --task {target} '
            'for the imported snapshot. Legacy --since versions apply only to the imported context.'
        )
    if data['status'] == 'trashed':
        raise DeletedTaskError('Task was deleted; use an explicit workspace restore before reading it.')
    result = {key: data.get(key) for key in ('task_id', 'title', 'version', 'status')}
    state = data.get('state') or {}
    if args.since is None:
        return dict(result, state=state, mode='full')
    if args.since > data['version']:
        raise ConflictError(args.since, data['version'])
    versions = json.loads(data['field_versions'])
    changed = {key for key, revision in versions.items() if revision > args.since}
    return dict(result, mode='delta', since=args.since,
                changes={key: state[key] for key in sorted(changed) if key in state},
                removed=sorted(changed - state.keys()))


def _context_list(db, project_id, host, args):
    from .context_store import ContextStore
    session_counts = Counter(json.loads(r[0])['task_id'] for r in db.execute(
        "SELECT payload FROM workspace_imports WHERE project_id=? AND host=? AND kind='session' AND present=1",
        (project_id, host)))
    result = []
    for row in _legacy_tasks(db, project_id, host):
        data = json.loads(row['payload'])
        if not args.include_archived and (
                data['status'] != 'active' or row['phase'] in ('archived','trashed','deleted')):
            continue
        item = ContextStore._brief({'title': None, **data})
        item['session_count'] = session_counts[data['task_id']]
        if _workspace_changed(row):
            # Metadata above belongs to one vintage. Identify the current task
            # separately so consumers never use its revision as a legacy cursor.
            item.update(snapshot_only=True, workspace_task_id=row['target_id'])
        result.append(item)
    return sorted(result, key=lambda item: (-item['updated_at'], item['task_id']))


def legacy_context(db, project_id, host, args):
    """Read the migrated host projection while retaining the 0.5 context API."""
    if args.action == 'read':
        return _context_read(db, project_id, host, args)
    if args.action == 'list':
        return _context_list(db, project_id, host, args)
    if args.action != 'decisions' or args.scope not in ('project', 'global'):
        raise WorkspaceError('INVALID_INPUT', 'Select project or global decision scope')
    result = []
    for row in db.execute("SELECT payload FROM workspace_imports WHERE project_id=? AND host=? "
                          "AND kind='decision' AND present=1", (project_id, host)):
        data = json.loads(row[0])
        if (data['scope_id'] == 'global') != (args.scope == 'global'):
            continue
        deleted = bool(data['deleted'])
        if deleted and not args.include_deleted:
            continue
        item = dict(key=data['key'], version=data['version'], scope=args.scope, deleted=deleted)
        if not deleted:
            item['value'] = data['value']
        result.append(item)
    return sorted(result, key=lambda item: item['key'])
