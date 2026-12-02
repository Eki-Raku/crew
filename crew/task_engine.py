"""Project-scoped task state and append-only evidence, inside the caller's transaction."""

import hashlib
import json
import os
import re
import stat
import time
from pathlib import Path
from contextvars import ContextVar

from . import core
from .workflow import fingerprint
from .workspace_base import WorkspaceError, now, uid

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks (
 task_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(project_id),
 title TEXT NOT NULL, type TEXT NOT NULL, workflow TEXT NOT NULL, acceptance_mode TEXT NOT NULL, goal TEXT NOT NULL,
 acceptance_json TEXT NOT NULL, scope_json TEXT NOT NULL, context_json TEXT NOT NULL DEFAULT '{}',
 accountable_role_id TEXT, next_role_id TEXT, phase TEXT NOT NULL, revision INTEGER NOT NULL,
 policy_revision INTEGER NOT NULL, active_attempt_id TEXT, deliverable_id TEXT,
 summary TEXT NOT NULL, previous_phase TEXT, previous_next_role TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_by_phase ON tasks(project_id,phase,updated_at);
CREATE TABLE IF NOT EXISTS attempts (
 attempt_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id),
 role_id TEXT NOT NULL REFERENCES roles(role_id), session_id TEXT NOT NULL REFERENCES sessions(session_id),
 stage TEXT NOT NULL, status TEXT NOT NULL, run_state TEXT NOT NULL DEFAULT 'dispatch_pending', role_name TEXT NOT NULL,
 route_json TEXT NOT NULL, prompt_json TEXT NOT NULL, scope_json TEXT NOT NULL, policy_revision INTEGER NOT NULL,
 delivery_target TEXT, parent_attempt_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attempts_by_task ON attempts(task_id,created_at);
CREATE INDEX IF NOT EXISTS attempts_by_role ON attempts(role_id,status);
CREATE UNIQUE INDEX IF NOT EXISTS attempts_one_session ON attempts(session_id)
 WHERE run_state IN ('dispatch_pending','running','unknown','cancelling');
CREATE TABLE IF NOT EXISTS task_rule_sources (
 attempt_id TEXT PRIMARY KEY REFERENCES attempts(attempt_id), snapshot TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recovery_status (
 attempt_id TEXT PRIMARY KEY REFERENCES attempts(attempt_id), offered_revision INTEGER NOT NULL DEFAULT 0,
 fetched_revision INTEGER NOT NULL DEFAULT 0, needs_recovery INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS deliveries (
 deliverable_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id),
 attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id), policy_revision INTEGER NOT NULL,
 summary TEXT NOT NULL, evidence_json TEXT NOT NULL, files_json TEXT NOT NULL,
 workdir TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL,
 task_id TEXT NOT NULL REFERENCES tasks(task_id), type TEXT NOT NULL, source TEXT NOT NULL,
 actor_role_id TEXT, binding_id TEXT, attempt_id TEXT, session_id TEXT, source_event_key TEXT,
 occurred_at TEXT NOT NULL, recorded_at TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_page ON events(task_id,seq);
CREATE UNIQUE INDEX IF NOT EXISTS events_receipt ON events(task_id,attempt_id,source,source_event_key)
 WHERE source_event_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS compactions (
 session_id TEXT NOT NULL REFERENCES sessions(session_id), source_event_key TEXT NOT NULL,
 task_id TEXT, attempt_id TEXT, trigger TEXT NOT NULL, occurred_at TEXT NOT NULL,
 PRIMARY KEY(session_id,source_event_key)
);
CREATE TABLE IF NOT EXISTS compact_observation (
 session_id TEXT PRIMARY KEY REFERENCES sessions(session_id), unkeyed_callbacks INTEGER NOT NULL DEFAULT 0,
 started_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS compact_warnings (
 session_id TEXT NOT NULL, threshold INTEGER NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(session_id,threshold)
);
CREATE TABLE IF NOT EXISTS task_settings (
 scope TEXT PRIMARY KEY, compact_threshold INTEGER NOT NULL
);
"""

LIVE = ("dispatch_pending", "running", "unknown", "cancelling")
CLOSED = {"completed", "cancelled", "archived", "trashed", "deleted"}
RECOVERY_REQUIRED = 2  # 1 is the initial offer pending in existing workspace databases.
WORKFLOWS = {"simple", "consultation", "independent_review"}
ATTENTION_FILTERS = {
    "mine": "next_role_id IS NULL",
    "review": "phase='waiting_review'",
    "working": "phase IN ('working','reviewing')",
    "blocked": "(phase='paused' OR json_array_length(context_json,'$.blockers')>0)",
    "handoff": "phase IN ('todo','waiting_review','changes_requested')",
    "waiting": "phase IN ('paused','dispatch_pending','cancelling')",
    "verify": "phase='needs_reconcile'",
}


def fail(code, message):
    raise WorkspaceError(code, message)


def dump(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def unpack(row):
    data = dict(row)
    for k in tuple(data):
        if k.endswith("_json"):
            data[k[:-5]] = json.loads(data.pop(k))
    return data


def string(value, field, required=True, maximum=4096):
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        fail("INVALID_INPUT", f"{field} requires nonempty text up to {maximum} characters")
    return value.strip()


def integer(value, field, minimum=0):
    if type(value) is not int or value < minimum:
        fail("INVALID_INPUT", f"{field} requires an integer >= {minimum}")
    return value


def strings(value, field):
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list) or len(value) > 128:
        fail("INVALID_INPUT", f"{field} requires a list of strings")
    return [string(item, field) for item in value]


def object_field(value, name):
    if not isinstance(value, dict) or len(dump(value)) > 32000:
        fail("INVALID_INPUT", f"{name} requires a JSON object of at most 32000 characters")
    return value


def get_task(db, p):
    row = db.execute(
        "SELECT * FROM tasks WHERE task_id=? AND project_id=?", (p.get("task_id"), p.get("project_id"))
    ).fetchone()
    if not row:
        fail("NOT_FOUND", "Task is unavailable in this project")
    return row


def member(db, project, role_id):
    row = db.execute(
        """SELECT r.* FROM roles r JOIN memberships m USING(role_id)
        WHERE m.project_id=? AND r.role_id=? AND r.archived=0""",
        (project, role_id),
    ).fetchone()
    if not row:
        fail("NOT_FOUND", "Role is unavailable in this project")
    return row


def actor(db, project, p):
    actor_id, binding_id = p.get("actor_role_id"), p.get("binding_id")
    if binding_id:
        row = db.execute(
            "SELECT role_id FROM bindings WHERE project_id=? AND binding_id=?", (project, binding_id)
        ).fetchone()
        if not row or (actor_id and actor_id != row[0]):
            fail("STALE_ASSIGNMENT", "Calling role does not match its project binding")
        actor_id = row[0]
    if actor_id:
        member(db, project, actor_id)
    return actor_id


def add_event(
    db,
    task,
    event_type,
    payload,
    *,
    source="user",
    actor_role_id=None,
    binding_id=None,
    attempt_id=None,
    session_id=None,
    source_event_key=None,
    occurred_at=None,
):
    stamp = now()
    state = db.execute(
        """SELECT t.revision,b.source AS binding_source FROM tasks t
        LEFT JOIN bindings b ON b.binding_id=? AND b.project_id=t.project_id
        WHERE t.task_id=?""",
        (binding_id, task["task_id"]),
    ).fetchone()
    # Store the event snapshot in the existing JSON column so older workspaces can still read it.
    payload = {**payload, "_event": dict(state)}
    db.execute(
        """INSERT INTO events(event_id,project_id,task_id,type,source,actor_role_id,
        binding_id,attempt_id,session_id,source_event_key,occurred_at,recorded_at,payload_json)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            uid(),
            task["project_id"],
            task["task_id"],
            event_type,
            source,
            actor_role_id,
            binding_id,
            attempt_id,
            session_id,
            source_event_key,
            occurred_at or stamp,
            stamp,
            dump(payload),
        ),
    )


def event(db, task, p, name, payload, default_source="user"):
    add_event(
        db,
        task,
        name,
        payload,
        source=p.get("source") or default_source,
        actor_role_id=actor(db, task["project_id"], p),
        binding_id=p.get("binding_id"),
        session_id=p.get("session_id"),
        attempt_id=p.get("attempt_id"),
    )


def change(db, task_id, **fields):
    fields.update(updated_at=now())
    db.execute(
        "UPDATE tasks SET revision=revision+1," + ",".join(k + "=?" for k in fields) + " WHERE task_id=?",
        [*fields.values(), task_id],
    )


def check_version(task, p):
    if integer(p.get("expected_version"), "expected_version", 1) != task["revision"]:
        fail("VERSION_CONFLICT", f"Task revision is {task['revision']}; reload before retrying")


def check_phase(task, *phases):
    if task["phase"] not in phases:
        fail("INVALID_STATE", f"This operation is unavailable in phase {task['phase']}")


def current_attempt(db, task, p):
    a = db.execute(
        "SELECT * FROM attempts WHERE attempt_id=? AND task_id=?", (p.get("attempt_id"), task["task_id"])
    ).fetchone()
    if not a or a["session_id"] != p.get("session_id"):
        fail("STALE_ASSIGNMENT", "Attempt and session must match this task")
    return a


def worker(db, task, p, *, confirm=True):
    a = current_attempt(db, task, p)
    if a["attempt_id"] != task["active_attempt_id"] or a["role_id"] != p.get("role_id"):
        fail("STALE_ASSIGNMENT", "The active role, attempt or session has changed")
    if p.get("binding_id"):
        binding = db.execute(
            "SELECT role_id, session_id FROM bindings WHERE binding_id=? AND project_id=?",
            (p["binding_id"], task["project_id"]),
        ).fetchone()
        if (
            not binding
            or binding["role_id"] != a["role_id"]
            or binding["session_id"] not in (None, a["session_id"])
        ):
            fail("STALE_ASSIGNMENT", "Worker binding does not match this assignment")
    if integer(p.get("policy_revision"), "policy_revision", 1) != task["policy_revision"]:
        fail("STALE_POLICY", f"Recover policy revision {task['policy_revision']} before submitting")
    bound_actor = actor(db, task["project_id"], p)
    if bound_actor and bound_actor != a["role_id"]:
        fail("STALE_ASSIGNMENT", "Only the assigned worker may submit this delivery or review")
    if a["status"] not in ("running", "stopped"):
        fail("INVALID_STATE", "Observe the start of the assigned attempt first")
    packet = recovery(db, task, p)
    if packet["rule_sources_changed"]:
        fail("STALE_POLICY", "Instruction files changed. Review the new rules, then update the task policy.")
    if recovery_state(db, task, a, packet)["needs_recovery"]:
        fail("STALE_POLICY", "Run task recover from the assigned session before submitting. "
             "Manually opened sessions use their worker --binding-id.")
    revision = task["policy_revision"]
    if confirm and last_confirmed_revision(db, task, a["attempt_id"]) != revision:
        # The enclosing transaction also rolls this back if the worker action fails.
        add_event(
            db, task, "recovery.confirmed", {"policy_revision": revision}, source="worker",
            actor_role_id=a["role_id"], attempt_id=a["attempt_id"], session_id=a["session_id"],
        )
    return a


def _rule_digest(file, deadline):
    if deadline is None:
        return hashlib.file_digest(file, "sha256").hexdigest()
    digest = hashlib.sha256()
    while time.monotonic() < deadline:
        block = file.read(65536)
        if not block:
            return digest.hexdigest()
        digest.update(block)
    fail("HOOK_TIMEOUT", "Rule verification timed out")


rule_versions = ContextVar('rule_versions',default=None)


def _file_version(st):
    return st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns, st.st_size


def _rule_stat(path):
    if os.name == 'nt':
        info = path.lstat()
        if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise core.Error(f'Unsafe rule file is a reparse point: {path}')
        return info
    return path.stat()


def _windows_rule_file(path, *, read_digest=False, deadline=None):
    # Use one kind of handle for all witnesses. The CRT fstat and path.stat
    # implementations on Windows do not report interchangeable file identities.
    with core.directory_fd(path.parent) as parent:
        with os.fdopen(core.open_regular_at(parent, path.name), 'rb') as file:
            version = core._artifact_version(file.fileno())
            if not read_digest:
                return version, None
            digest = _rule_digest(file, deadline)
            with os.fdopen(core.open_regular_at(parent, path.name), 'rb') as current:
                if (core._artifact_version(file.fileno()) != version or
                        core._artifact_version(current.fileno()) != version):
                    raise OSError('rule changed while being read')
            return version, digest


def rules(workdir, *, global_root=None, deadline=None):
    directory = Path(workdir).resolve()
    roots = ([Path(global_root).resolve()] if global_root else []) + [*reversed(directory.parents), directory]
    sources = {}
    for folder in dict.fromkeys(roots):
        for name in ("AGENTS.override.md", "AGENTS.md"):
            path = folder / name
            try:
                before = _rule_stat(path)
                if (versions := rule_versions.get()) is not None:
                    versions[path] = _file_version(before)
            except FileNotFoundError:
                if (versions := rule_versions.get()) is not None:
                    versions[path] = None
                continue
            except (OSError, core.Error) as exc:
                raise WorkspaceError('INVALID_EVIDENCE', 'Cannot inspect project rules', dict(path=str(path))) from exc
            if not stat.S_ISREG(before.st_mode):
                continue
            try:
                if os.name == 'nt':
                    version, digest = _windows_rule_file(path, read_digest=True, deadline=deadline)
                    if (versions := rule_versions.get()) is not None:
                        versions[path] = version
                    sources[str(path)] = digest
                    break
                with path.open("rb") as file:
                    opened = os.fstat(file.fileno())
                    digest = _rule_digest(file, deadline)
                    after = os.fstat(file.fileno())
                if any(_file_version(st) != _file_version(before) for st in (opened, after, path.stat())):
                    raise OSError('rule changed while being read')
            except (OSError, core.Error) as exc:
                raise WorkspaceError('INVALID_EVIDENCE', 'Cannot verify project rules', dict(path=str(path))) from exc
            sources[str(path)] = digest
            break
    return sources


prepared_rules = ContextVar('prepared_rules', default=None)


def prepare_rule_read(db, project, session_id, stack, *, deadline=None, projection=False):
    from . import workdir_identity
    versions = {}
    stack.callback(rule_versions.reset, rule_versions.set(versions))
    try:
        snapshot = rule_snapshot(db, project, session_id, deadline=deadline)
    except WorkspaceError as exc:
        if not projection:
            raise
        # A task's operational history can still be shown with a diagnostic.
        snapshot = exc
    else:
        frozen = db.execute('SELECT workdir_identity FROM sessions WHERE session_id=?',(session_id,)).fetchone()[0]
        objects = json.loads(frozen)
        token = workdir_identity.prepared_identity.set((objects,workdir_identity.witness(objects)))
        stack.callback(workdir_identity.prepared_identity.reset,token)
    stack.callback(prepared_rules.reset,prepared_rules.set(snapshot))


def rule_snapshot(db, project, session_id, *, deadline=None):
    from . import workdir_identity
    cached = prepared_rules.get()
    if isinstance(cached,WorkspaceError):
        raise cached
    row = db.execute("""SELECT s.*,r.adapter,r.profile_dir FROM sessions s JOIN runtimes r USING(installation_id)
                        WHERE session_id=?""",(session_id,)).fetchone()
    if not row:
        fail('STALE_ASSIGNMENT', 'Session is unavailable')
    home = row['profile_dir'] if row['adapter'] == 'codex' else None
    if row['adapter'] == 'codex' and not home:
        fail('ROUTE_CONFLICT', 'Register this Codex installation with an explicit profile directory')
    context = dict(adapter=row['adapter'],installation_id=row['installation_id'],global_root=home,
                   cwd=row['workdir'],identity_rev=row['identity_rev'])
    workdir_identity.verify(db, project, row['workdir'], row['workdir_identity'], deadline=deadline)
    if cached is not None:
        if cached['context'] != context:
            fail('VERSION_CONFLICT','Rule context changed before commit')
        for path,observed in (rule_versions.get() or {}).items():
            try:
                info = _rule_stat(path)
                if os.name == 'nt' and stat.S_ISREG(info.st_mode):
                    current, _ = _windows_rule_file(path)
                else:
                    current = _file_version(info)
            except FileNotFoundError:
                current = None
            except (OSError, core.Error) as exc:
                raise WorkspaceError('INVALID_EVIDENCE','Cannot verify project rules',dict(path=str(path))) from exc
            if observed != current:
                fail('VERSION_CONFLICT','Rule sources changed during confirmation')
        return cached
    return dict(schema=1,context=context,sources=rules(row['workdir'],global_root=home,deadline=deadline))


def rule_digest(snapshot):
    return hashlib.sha256(dump(snapshot).encode('utf-8')).hexdigest()


def rules_changed(db, a, current=None):
    saved = db.execute("SELECT snapshot,project_id FROM task_rule_sources JOIN attempts USING(attempt_id) "
                       "JOIN tasks USING(task_id) WHERE attempt_id=?", (a['attempt_id'],)).fetchone()
    if not saved:
        return False
    try:
        snapshot = json.loads(saved['snapshot'])
    except (TypeError,ValueError) as exc:
        raise WorkspaceError('INVALID_EVIDENCE','Invalid rule snapshot') from exc
    if current is None:
        current = rule_snapshot(db,saved['project_id'],a['session_id'])
    def digests(value):
        return isinstance(value,dict) and all(isinstance(v,str) and re.fullmatch(r'[0-9a-f]{64}',v) for v in value.values())
    if digests(snapshot):
        return snapshot != current['sources']
    if (not isinstance(snapshot,dict) or type(snapshot.get('schema')) is not int or snapshot['schema'] != 1
            or not digests(snapshot.get('sources'))
            or not isinstance(snapshot.get('context'),dict)):
        fail('INVALID_EVIDENCE','Unrecognized rule snapshot')
    return snapshot != current


def mark(db, attempt_id, status):
    db.execute("UPDATE attempts SET status=?,updated_at=? WHERE attempt_id=?", (status, now(), attempt_id))


def task_view(db, row, detail=True, *, include_rules=False):
    value = unpack(row)
    next_role = value.pop("next_role_id")
    value["next_actor"] = (
        None
        if value["phase"] in CLOSED
        else ({"kind": "role", "id": next_role} if next_role else {"kind": "user", "id": None})
    )
    participants = db.execute(
        """SELECT DISTINCT r.role_id,r.display_name,r.avatar_id
        FROM roles r WHERE r.role_id=? OR r.role_id IN (SELECT role_id FROM attempts WHERE task_id=?)""",
        (value["accountable_role_id"], value["task_id"]),
    )
    value["participants"] = [dict(r) for r in participants]
    display_attempt = db.execute(
        """SELECT a.attempt_id,a.role_id,a.session_id,a.stage,
        coalesce(r.display_name,a.role_name) AS role_name,r.avatar_id
        FROM attempts a LEFT JOIN roles r USING(role_id)
        WHERE a.task_id=? ORDER BY (a.attempt_id=?) DESC,a.rowid DESC LIMIT 1""",
        (value["task_id"], value["active_attempt_id"]),
    ).fetchone()
    if value["phase"] == "needs_reconcile" and not value["active_attempt_id"] and not display_attempt:
        from .workspace_migration import reconcile_source
        source = reconcile_source(db, row)
        if source:
            value.update(reconcile_target="legacy_import", reconcile_source=source)
    value["display_attempt"] = dict(display_attempt) if display_attempt else None
    last = db.execute(
        "SELECT seq,type,source,recorded_at FROM events WHERE task_id=? ORDER BY seq DESC LIMIT 1",
        (value["task_id"],),
    ).fetchone()
    summary = db.execute(
        """SELECT seq,type,source FROM events WHERE task_id=? AND type IN (
        'task.created','task.delivered','task.reviewed','task.accepted','task.pause','task.resume',
        'task.changes_requested','task.cancel','task.reconcile','task.imported','task.progress')
        ORDER BY seq DESC LIMIT 1""",
        (value["task_id"],),
    ).fetchone()
    value["last_activity"] = dict(last) if last else None
    value["summary_event"] = dict(summary) if summary else None
    if detail:
        attempts = db.execute("SELECT * FROM attempts WHERE task_id=? ORDER BY rowid", (value["task_id"],))
        value["attempts"] = [unpack(a) for a in attempts]
        if (
            value["attempts"]
            and db.execute("SELECT 1 FROM sqlite_master WHERE name='runtime_launches'").fetchone()
        ):
            from . import runtime
            for attempt in value["attempts"]:
                attempt["launch"] = runtime.launch_status(db, attempt["attempt_id"])
        value["active_attempt"] = next(
            (a for a in value["attempts"] if a["attempt_id"] == value["active_attempt_id"]), None
        )
        delivery = db.execute(
            "SELECT * FROM deliveries WHERE deliverable_id=?", (value["deliverable_id"],)
        ).fetchone()
        value["latest_delivery"] = unpack(delivery) if delivery else None
        value["compactions"] = [
            compact_info(db, sid[0], value["project_id"], value["task_id"], include_rules=include_rules)
            for sid in db.execute(
                "SELECT DISTINCT session_id FROM attempts WHERE task_id=?", (value["task_id"],)
            )
        ]
    return value


def create(db, p):
    project = p.get("project_id")
    title = string(p.get("title"), "title")
    workflow = p.get("workflow", "simple")
    if workflow not in WORKFLOWS:
        fail("INVALID_INPUT", "Unknown task workflow")
    auto = "review" if workflow == "independent_review" else "delivery"
    acceptance_mode = p.get("acceptance_mode", "human" if workflow == "independent_review" else auto)
    if acceptance_mode not in ("human", auto):
        fail("INVALID_INPUT", f"This workflow supports human or {auto} acceptance")
    owner = p.get("accountable_role_id")
    if owner:
        member(db, project, owner)
    task_id, stamp = uid(), now()
    scope = object_field(p.get("scope", {}), "scope")
    acceptance = strings(p.get("acceptance", []), "acceptance")
    context = object_field(p.get("context", {}), "context")
    db.execute(
        """INSERT INTO tasks(task_id,project_id,title,type,workflow,acceptance_mode,goal,acceptance_json,scope_json,
        context_json,accountable_role_id,next_role_id,phase,revision,policy_revision,summary,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'todo',1,1,?,?,?)""",
        (
            task_id,
            project,
            title,
            string(p.get("type", "backend_fix"), "type"),
            workflow,
            acceptance_mode,
            string(p.get("goal", title), "goal"),
            dump(acceptance),
            dump(scope),
            dump(context),
            owner,
            owner,
            title,
            stamp,
            stamp,
        ),
    )
    task = get_task(db, {"project_id": project, "task_id": task_id})
    event(db, task, p, "task.created", {"title": title, "workflow": workflow})
    return task_view(db, task)


def list_tasks(db, p):
    clauses, args = ["project_id=?"], [p["project_id"]]
    if p.get("state") or p.get("phase"):
        clauses.append("phase=?")
        args.append(p.get("state") or p["phase"])
    elif not p.get("include_archived"):
        clauses.append("phase NOT IN ('archived','trashed','deleted')")
    if p.get("role_id"):
        clauses.append(
            "(accountable_role_id=? OR next_role_id=? OR EXISTS (SELECT 1 FROM attempts a WHERE a.task_id=tasks.task_id AND a.role_id=?))"
        )
        args.extend([p["role_id"]] * 3)
    if p.get("attention") is not None:
        attention = string(p["attention"], "attention")
        if attention not in ATTENTION_FILTERS:
            fail("INVALID_INPUT", "Unknown attention filter: " + attention)
        clauses.append(ATTENTION_FILTERS[attention])
        if attention in ("mine", "blocked"):
            clauses.append("phase NOT IN (" + ",".join("?" for _ in CLOSED) + ")")
            args.extend(sorted(CLOSED))
    if p.get("search"):
        term = string(p["search"], "search").strip()
        clauses.append("""(instr(lower(title),lower(?))>0 OR instr(lower(goal),lower(?))>0
          OR instr(lower(summary),lower(?))>0 OR EXISTS (
            SELECT 1 FROM roles r WHERE instr(lower(r.display_name),lower(?))>0 AND
            (r.role_id IN (tasks.accountable_role_id,tasks.next_role_id) OR EXISTS (
              SELECT 1 FROM attempts a WHERE a.task_id=tasks.task_id AND a.role_id=r.role_id))))""")
        args.extend([term] * 4)
    order = "updated_at DESC, task_id"
    if p.get("order") == "attention":
        order = """CASE WHEN phase='waiting_acceptance' THEN 0 WHEN phase='needs_reconcile' THEN 1
          WHEN phase IN ('todo','waiting_review','changes_requested') THEN 2
          WHEN phase IN ('completed','cancelled','archived','trashed','deleted') THEN 4 ELSE 3 END, """ + order
    limit = min(integer(p.get("limit", 100), "limit", 1), 500)
    after = integer(p.get("after", 0), "after")
    rows = db.execute(
        "SELECT * FROM tasks WHERE "
        + " AND ".join(clauses)
        + " ORDER BY " + order + " LIMIT ? OFFSET ?",
        [*args, limit + 1, after],
    ).fetchall()
    return {
        "items": [task_view(db, row, False) for row in rows[:limit]],
        "next_cursor": after + limit if len(rows) > limit else None,
    }


def overview(db, p):
    scope = (p['project_id'],)
    visible = "project_id=? AND phase NOT IN ('archived','trashed','deleted')"
    active = "phase NOT IN ('completed','cancelled')"
    handoff = "phase IN ('todo','waiting_review','changes_requested') AND next_role_id IS NOT NULL"
    working = "phase IN ('working','reviewing')"
    waiting = "phase IN ('dispatch_pending','paused','cancelling')"
    counts = dict(db.execute(f"""SELECT count(*) FILTER (WHERE {active}) AS active_count,
        count(*) FILTER (WHERE NOT ({active})) AS closed_count,
        count(*) FILTER (WHERE {active} AND next_role_id IS NULL) AS mine,
        count(*) FILTER (WHERE phase='needs_reconcile') AS verify,
        count(*) FILTER (WHERE {handoff}) AS handoff, count(*) FILTER (WHERE {working}) AS working,
        count(*) FILTER (WHERE {waiting}) AS waiting FROM tasks WHERE {visible}""", scope).fetchone())
    db.create_function('has_blockers', 1, lambda value: bool(json.loads(value).get('blockers')), deterministic=True)
    rows = db.execute(f"""SELECT * FROM tasks WHERE {visible} AND {active} ORDER BY CASE
        WHEN phase='needs_reconcile' THEN 0 WHEN phase='waiting_acceptance' OR next_role_id IS NULL THEN 1
        WHEN {handoff} THEN 2 WHEN {working} AND has_blockers(context_json) THEN 3 WHEN {working} THEN 4
        WHEN {waiting} THEN 5 ELSE 6 END, updated_at DESC, task_id ASC LIMIT 5""", scope)
    return dict(counts,items=[task_view(db,row,False) for row in rows])


def events(db, task, p):
    after = integer(p.get("after", 0), "after")
    limit = min(integer(p.get("limit", 100), "limit", 1), 500)
    rows = db.execute(
        """SELECT e.*,b.source AS binding_source FROM events e
        LEFT JOIN bindings b ON b.binding_id=e.binding_id AND b.project_id=e.project_id
        WHERE e.task_id=? AND e.seq>? ORDER BY e.seq LIMIT ?""",
        (task["task_id"], after, limit),
    ).fetchall()
    items = []
    for row in rows:
        item = unpack(row)
        snapshot = item["payload"].pop("_event", {})
        item["revision"] = snapshot.get("revision")
        item["binding_source"] = snapshot.get("binding_source", item["binding_source"])
        items.append(item)
    return {"items": items, "next_cursor": rows[-1]["seq"] if rows else after}


def dispatch(db, task, p):
    from . import catalog, runtime
    from .workspace_migration import host_enabled

    check_phase(task, "todo", "changes_requested", "waiting_review")
    role = member(db, task["project_id"], p.get("role_id"))
    session = db.execute(
        """SELECT s.session_id,s.workdir,i.adapter,s.installation_id FROM session_links l
        JOIN sessions s USING(session_id) JOIN runtimes i USING(installation_id)
        WHERE l.project_id=? AND l.task_id=? AND l.role_id=? AND l.session_id=?""",
        (task["project_id"], task["task_id"], role["role_id"], p.get("session_id")),
    ).fetchone()
    if not session:
        fail("STALE_ASSIGNMENT", "Bind the exact session to this task and role before dispatch")
    if not host_enabled(db, task["project_id"], session["adapter"]):
        fail("HOST_DISABLED", "The selected host is disabled for this project")
    if role["runtime_id"] and role["runtime_id"] != session["installation_id"]:
        fail("ROUTE_CONFLICT", "Session belongs to a different installation than the selected role")
    runtime.runtime_auth.capacity(db,role["role_id"],session["session_id"])
    snapshot = rule_snapshot(db, task["project_id"], session["session_id"])
    review = task["phase"] == "waiting_review"
    if review:
        wrote = db.execute(
            """SELECT 1 FROM deliveries d JOIN attempts a USING(attempt_id)
            WHERE d.task_id=? AND (a.role_id=? OR a.session_id=?)""",
            (task["task_id"], role["role_id"], session["session_id"]),
        ).fetchone()
        if not task["deliverable_id"] or wrote:
            fail("INDEPENDENT_REVIEW_REQUIRED", "Choose a different reviewer role and session")
    route = catalog.handle(
        db,
        "route.explain",
        {
            "project_id": task["project_id"],
            "type": "review" if review else task["type"],
            "role_id": role["role_id"],
        },
    )
    if not route.get("adapter") or route["adapter"] != session["adapter"]:
        fail("ROUTE_CONFLICT", "Selected session does not match the routing rule")
    prompt = catalog.handle(db, "role.prompt", {"project_id": task["project_id"], "role_id": role["role_id"]})
    attempt, stamp = uid(), now()
    stage = "review" if review else "implementation"
    last = db.execute(
        "SELECT attempt_id FROM attempts WHERE task_id=? ORDER BY rowid DESC LIMIT 1", (task["task_id"],)
    ).fetchone()
    db.execute(
        """INSERT INTO attempts(attempt_id,task_id,role_id,session_id,stage,status,role_name,route_json,
        prompt_json,scope_json,policy_revision,delivery_target,parent_attempt_id,created_at,updated_at)
        VALUES(?,?,?,?,?,'dispatch_pending',?,?,?,?,?,?,?,?,?)""",
        (
            attempt,
            task["task_id"],
            role["role_id"],
            session["session_id"],
            stage,
            role["display_name"],
            dump(route),
            dump(prompt),
            task["scope_json"],
            task["policy_revision"],
            task["deliverable_id"] if review else None,
            last[0] if last else None,
            stamp,
            stamp,
        ),
    )
    db.execute("INSERT INTO task_rule_sources VALUES(?,?)", (attempt, dump(snapshot)))
    db.execute("INSERT INTO recovery_status(attempt_id) VALUES(?)", (attempt,))
    change(
        db, task["task_id"], phase="dispatch_pending", active_attempt_id=attempt, next_role_id=role["role_id"]
    )
    event(
        db,
        task,
        {**p, "attempt_id": attempt},
        "attempt.dispatched",
        {
            **({"reason": string(p["reason"], "reason")} if p.get("reason") else {}),
            "stage": stage,
            "role_id": role["role_id"],
            "display_name": role["display_name"],
            "route_digest": route.get("digest"),
            "policy_revision": task["policy_revision"],
        },
    )
    if p.get("launch") is True or p.get("execute") is True:
        # Packet construction is read-only. The assigned worker must acknowledge
        # recovery through its normal entry point.
        assignment = {**p, "attempt_id": attempt}
        packet = recovery(db, get_task(db, assignment), assignment)
        runtime.reserve_attempt(db, attempt, packet=packet)
    return {"attempt_id": attempt}


def observe(db, task, p, *, process_exited=False, never_started=False):
    from . import runtime, tickets

    a = current_attempt(db, task, p)
    kind = p.get("type") or p.get("event_type")
    kind = {
        "started": "attempt.started",
        "stopped": "attempt.stopped",
        "failed": "attempt.failed",
        "unknown": "attempt.unknown",
    }.get(kind, kind)
    if kind not in {"attempt.started", "attempt.stopped", "attempt.failed", "attempt.unknown"}:
        fail("INVALID_INPUT", "Unsupported host receipt")
    source = string(p.get("source", "host_hook"), "source")
    key = string(p.get("source_event_key"), "source_event_key", False)
    if key:
        old = db.execute(
            """SELECT type,session_id FROM events WHERE task_id=? AND attempt_id=?
            AND source=? AND source_event_key=?""",
            (task["task_id"], a["attempt_id"], source, key),
        ).fetchone()
        if old:
            if old["type"] != kind or old["session_id"] != a["session_id"]:
                fail("RECEIPT_CONFLICT", "Receipt key already describes a different event")
            return {"duplicate": True, "applied": False}
    data = object_field(p.get("payload", {}), "payload")
    run_state = {
        "attempt.started": "running",
        "attempt.stopped": "stopped",
        "attempt.failed": "failed",
        "attempt.unknown": "unknown",
    }[kind]
    launch = db.execute("SELECT * FROM runtime_launches WHERE attempt_id=?", (a["attempt_id"],)).fetchone()
    if (
        a["run_state"] in LIVE
        and run_state in ("stopped", "failed")
        and launch
        and not process_exited
        and (not launch['authorized_at'] or 'host' not in tickets.observed(launch)
             or any(state != runtime.processes.GONE for state in tickets.observed(launch).values()))
    ):
        fail("RECONCILE_REQUIRED", "The dispatch worker or native process is still active")
    status = a["status"]
    current = a["attempt_id"] == task["active_attempt_id"]
    applied = False
    phase = task["phase"]
    next_phase = phase
    new_status = None
    if current and phase not in CLOSED and a["run_state"] in LIVE:
        if kind == "attempt.started" and status in ("dispatch_pending", "unknown"):
            new_status = "running"
            next_phase = "reviewing" if a["stage"] == "review" else "working"
        elif kind == "attempt.stopped" and status in LIVE:
            new_status = "cancelled" if status == "cancelling" else "stopped"
            next_phase = (
                ("cancelled" if phase == "cancelling" else "changes_requested")
                if status == "cancelling"
                else ("reviewing" if a["stage"] == "review" else "working")
            )
        elif kind == "attempt.failed" and status in LIVE:
            new_status = "cancelled" if status == "cancelling" else "failed"
            next_phase = (
                ("cancelled" if phase == "cancelling" else "changes_requested")
                if new_status == "cancelled"
                else ("waiting_review" if a["stage"] == "review" else "changes_requested")
            )
        elif kind == "attempt.unknown" and status in ("running", "dispatch_pending"):
            new_status, next_phase = "unknown", "needs_reconcile"
    if new_status:
        mark(db, a["attempt_id"], new_status)
        fields = {}
        if phase == "paused":
            fields["previous_phase"] = next_phase
        else:
            fields["phase"] = next_phase
        if new_status in ("cancelled", "failed"):
            fields["active_attempt_id"] = None
            fields["previous_next_role" if phase == "paused" else "next_role_id"] = task[
                "accountable_role_id"
            ]
        change(db, task["task_id"], **fields)
        applied = True
    if a["run_state"] in LIVE and (run_state != "running" or a["run_state"] in ("dispatch_pending", "unknown")):
        if a["run_state"] != run_state:
            db.execute("UPDATE attempts SET run_state=? WHERE attempt_id=?", (run_state, a["attempt_id"]))
            applied = True
        if not never_started and run_state != "unknown":
            native_state = "stopped" if run_state == "failed" else run_state
            db.execute("UPDATE sessions SET state=?,observed_at=? WHERE session_id=?",
                       (native_state, now(), a["session_id"]))
        if launch:
            detail = data.get("message")
            terminal = run_state in ("stopped", "failed")
            db.execute(
                """UPDATE runtime_launches SET state=?,revision=revision+1,detail=?,observed_at=?,
                   finished_at=coalesce(finished_at,?), packet=CASE WHEN ? THEN NULL ELSE packet END WHERE attempt_id=?""",
                (run_state, detail if isinstance(detail, str) else None, now(),
                 now() if terminal else None, terminal or launch["state"] == "reserved", a["attempt_id"]),
            )
    add_event(
        db,
        task,
        kind,
        {"applied": applied, "detail": data},
        source=source,
        attempt_id=a["attempt_id"],
        session_id=a["session_id"],
        source_event_key=key,
        occurred_at=string(p.get("occurred_at"), "occurred_at", False),
    )
    return {"duplicate": False, "applied": applied}


prepared_artifacts = ContextVar('prepared_artifacts', default=None)


def session_artifact_root(db, session_id, workdir):
    row = db.execute('SELECT workdir_identity FROM sessions WHERE session_id=?', (session_id,)).fetchone()
    identity = json.loads(row[0] or 'null') if row else None
    cwd = (identity or {}).get('cwd', {})
    if cwd.get('path') != workdir or not cwd.get('id'):
        fail("INVALID_EVIDENCE", "Cannot verify the registered delivery directory")
    return tuple(cwd['id'])


def recorded_artifact_root(db, delivery):
    event = db.execute("""SELECT payload_json FROM events WHERE task_id=? AND attempt_id=?
                          AND type='task.delivered' AND json_extract(payload_json,'$.deliverable_id')=?""",
                       (delivery['task_id'], delivery['attempt_id'], delivery['deliverable_id'])).fetchone()
    root_id = json.loads(event[0]).get('root_id') if event else None
    if root_id:
        return tuple(root_id)
    session = db.execute('SELECT session_id FROM attempts WHERE attempt_id=?', (delivery['attempt_id'],)).fetchone()
    return session_artifact_root(db, session[0], delivery['workdir'])


def files_for_scope(workdir, files, scope, root_id=None, *, prepare=False):
    if files is None or files == []:
        return {}
    files = strings(files, "files")
    allowed = scope.get("allowed_paths")
    if allowed is not None:
        roots = [Path(item) for item in strings(allowed, "allowed_paths")]
        if any(not any(Path(f).is_relative_to(root) for root in roots) for f in files):
            fail("OUTSIDE_SCOPE", "One or more delivery paths are outside the current task scope")
    try:
        key = (workdir, root_id, tuple(files))
        cached = prepared_artifacts.get()
        if cached is not None:
            cached_key, snapshot, result = cached
            if key != cached_key:
                fail("VERSION_CONFLICT", "Delivery inputs changed during verification")
            snapshot.verify()
            return result
        snapshot = core.ArtifactSnapshot(workdir, root_id)
        result = fingerprint(workdir, files, snapshot=snapshot)
        return (key, snapshot, result) if prepare else result
    except WorkspaceError:
        raise
    except (core.Error, OSError, RuntimeError) as exc:
        fail("INVALID_EVIDENCE", str(exc))


def preview_delivery_file(db, task, p):
    delivery = db.execute("SELECT * FROM deliveries WHERE task_id=? AND deliverable_id=?",
                          (task["task_id"], string(p.get("deliverable_id"), "deliverable_id"))).fetchone()
    name = string(p.get("path"), "path", maximum=512)
    files = json.loads(delivery["files_json"]) if delivery else {}
    relative = Path(name)
    if name not in files or relative.is_absolute() or ".." in relative.parts or not relative.parts:
        fail("NOT_FOUND", "这份交付中没有该文件。")
    full = Path(delivery["workdir"]) / relative
    result = {"path": str(full), "name": name}
    if files[name] is None:
        return {**result, "notice": "这份交付记录了该文件的删除。"}
    try:
        snapshot = core.ArtifactSnapshot(delivery["workdir"], recorded_artifact_root(db, delivery))
        data = snapshot.read(name, preview=True)
    except (core.Error, OSError, RuntimeError):
        fail("INVALID_EVIDENCE", "无法读取原交付位置，请向工程师核对文件。")
    if data is None:
        fail("STALE_DELIVERY", "文件在交付后已删除，请重新核对交付。")
    if data is core.PREVIEW_TOO_LARGE:
        return {**result, "notice": "文件较大，请从本机项目目录打开。"}
    if hashlib.sha256(data).hexdigest() != files[name]:
        fail("STALE_DELIVERY", "文件在交付后已有修改，请重新核对交付。")
    try:
        content = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        content = None
    if content is None or any(ord(c) < 32 and c not in "\t\n\r" for c in content):
        return {**result, "notice": "这是非文本文件，请从本机项目目录打开。"}
    return {**result, "content": content}


def delivery_inputs(db, task, p, *, confirm=True):
    a = worker(db, task, p, confirm=confirm)
    check_phase(task, "working")
    if a["stage"] != "implementation":
        fail("STALE_ASSIGNMENT", "Implementation delivery requires the implementation attempt")
    summary = string(p.get("summary"), "summary")
    evidence = strings(p.get("evidence", []), "evidence")
    if not evidence:
        fail("INVALID_EVIDENCE", "Supply the check performed and its result")
    workdir = db.execute("SELECT workdir FROM sessions WHERE session_id=?", (a["session_id"],)).fetchone()[0]
    root_id = session_artifact_root(db, a["session_id"], workdir) if p.get("files") else None
    return a, summary, evidence, workdir, root_id


def deliver(db, task, p):
    a, summary, evidence, workdir, root_id = delivery_inputs(db, task, p)
    files = files_for_scope(workdir, p.get("files"), json.loads(task["scope_json"]), root_id)
    delivery = uid()
    db.execute(
        """INSERT INTO deliveries(deliverable_id,task_id,attempt_id,policy_revision,summary,
        evidence_json,files_json,workdir,created_at) VALUES(?,?,?,?,?,?,?,?,?)""",
        (
            delivery,
            task["task_id"],
            a["attempt_id"],
            task["policy_revision"],
            summary,
            dump(evidence),
            dump(files),
            workdir,
            now(),
        ),
    )
    phase = "waiting_review" if task["workflow"] == "independent_review" else "waiting_acceptance"
    if task["acceptance_mode"] == "delivery":
        phase = "completed"
    mark(db, a["attempt_id"], "delivered")
    change(
        db,
        task["task_id"],
        phase=phase,
        active_attempt_id=None,
        deliverable_id=delivery,
        next_role_id=task["accountable_role_id"] if phase == "waiting_review" else None,
        summary=summary,
    )
    event(
        db,
        task,
        {**p, "actor_role_id": a["role_id"]},
        "task.delivered",
        {
            "deliverable_id": delivery,
            "summary": summary,
            "evidence": evidence,
            "files": files,
            "root_id": root_id,
            "policy_revision": task["policy_revision"],
        },
        "worker",
    )
    return {"deliverable_id": delivery}


def current_delivery(db, task):
    row = db.execute(
        "SELECT * FROM deliveries WHERE deliverable_id=? AND task_id=?",
        (task["deliverable_id"], task["task_id"]),
    ).fetchone()
    if not row:
        fail("STALE_DELIVERY", "The current delivery is unavailable")
    if row["policy_revision"] != task["policy_revision"]:
        fail("STALE_POLICY", "Current delivery predates the task's latest policy")
    return row


def verify_delivery(db, task):
    row = current_delivery(db, task)
    files = json.loads(row["files_json"])
    root_id = recorded_artifact_root(db, row) if files else None
    if files_for_scope(row["workdir"], list(files), json.loads(task["scope_json"]), root_id) != files:
        fail("STALE_DELIVERY", "A delivered artifact changed after the recorded delivery")
    return row


def review_inputs(db, task, p, *, confirm=True):
    a = worker(db, task, p, confirm=confirm)
    check_phase(task, "reviewing")
    delivery = p.get("deliverable_id")
    if (
        a["stage"] != "review"
        or not delivery
        or delivery != task["deliverable_id"]
        or delivery != a["delivery_target"]
    ):
        fail("STALE_DELIVERY", "Review the exact delivery associated with this review attempt")
    verdict = p.get("verdict")
    if verdict not in ("pass", "changes"):
        fail("INVALID_INPUT", "Review verdict must be pass or changes")
    summary = string(p.get("summary") or p.get("reason"), "summary")
    return a, delivery, verdict, summary


def review(db, task, p):
    a, delivery, verdict, summary = review_inputs(db, task, p)
    if verdict == "pass":
        verify_delivery(db, task)
    mark(db, a["attempt_id"], "reviewed")
    phase = "waiting_acceptance" if verdict == "pass" else "changes_requested"
    if verdict == "pass" and task["acceptance_mode"] == "review":
        phase = "completed"
    change(
        db,
        task["task_id"],
        phase=phase,
        active_attempt_id=None,
        summary=summary,
        next_role_id=None if verdict == "pass" else task["accountable_role_id"],
    )
    event(
        db,
        task,
        {**p, "actor_role_id": a["role_id"]},
        "task.reviewed",
        {
            "deliverable_id": delivery,
            "verdict": verdict,
            "summary": summary,
            "policy_revision": task["policy_revision"],
        },
        "worker",
    )


def check_acceptance(task, p):
    check_phase(task, "waiting_acceptance")
    require_human_acceptance(p)
    if p.get("deliverable_id") and p["deliverable_id"] != task["deliverable_id"]:
        fail("STALE_DELIVERY", "Acceptance refers to a different delivery")


def prepare_artifacts(db, command, p, stack):
    task = get_task(db, p)
    check_version(task, p)
    if command == 'task.deliver':
        _, _, _, workdir, root_id = delivery_inputs(db, task, p, confirm=False)
        files = p.get('files')
    else:
        if command == 'task.review':
            _, _, verdict, _ = review_inputs(db, task, p, confirm=False)
            if verdict != 'pass':
                return
        else:
            check_acceptance(task, p)
        row = current_delivery(db, task)
        files = list(json.loads(row['files_json']))
        workdir = row['workdir']
        root_id = recorded_artifact_root(db, row) if files else None
    if files:
        observed = files_for_scope(workdir, files, json.loads(task['scope_json']), root_id, prepare=True)
        stack.callback(prepared_artifacts.reset, prepared_artifacts.set(observed))


def finish(db, task, p):
    check_acceptance(task, p)
    verify_delivery(db, task)
    summary = string(p.get("summary") or task["summary"], "summary")
    change(db, task["task_id"], phase="completed", summary=summary, next_role_id=None)
    event(db, task, p, "task.accepted", {"deliverable_id": task["deliverable_id"], "summary": summary})


def require_human_acceptance(p):
    if p.get("binding_id") or p.get("actor_role_id"):
        fail("HUMAN_ACCEPTANCE_REQUIRED", "Record the decision from the user entry point")


def request_changes(db, task, p):
    check_phase(task, "waiting_acceptance")
    require_human_acceptance(p)
    delivery = string(p.get("deliverable_id"), "deliverable_id")
    reason = string(p.get("reason"), "reason")
    if delivery != task["deliverable_id"]:
        fail("STALE_DELIVERY", "The decision refers to a different delivery")
    implementation = db.execute(
        """SELECT a.role_id FROM deliveries d JOIN attempts a USING(attempt_id)
        WHERE d.task_id=? AND d.deliverable_id=? AND a.task_id=d.task_id AND a.stage='implementation'""",
        (task["task_id"], delivery),
    ).fetchone()
    if not implementation:
        fail("STALE_DELIVERY", "The current delivery is unavailable")
    role = db.execute(
        """SELECT r.role_id FROM roles r JOIN memberships m USING(role_id)
        WHERE m.project_id=? AND r.archived=0 AND r.role_id IN (?,?)
        ORDER BY (r.role_id=?) DESC LIMIT 1""",
        (task["project_id"], implementation["role_id"], task["accountable_role_id"], implementation["role_id"]),
    ).fetchone()
    next_role = role["role_id"] if role else None
    change(db, task["task_id"], phase="changes_requested", summary=reason, next_role_id=next_role)
    event(
        db, task, p, "task.changes_requested",
        {"deliverable_id": delivery, "reason": reason, "next_role_id": next_role},
    )


def progress(db, task, p):
    check_phase(task, "working", "reviewing")
    a = worker(db, task, p)
    summary = string(p.get("summary"), "summary")
    details = object_field(p.get("context", {}), "context")
    if details.keys() - {"progress", "next", "blockers", "decisions"}:
        fail("INVALID_INPUT", "Progress can update milestones, next steps, blockers and decisions")
    patch = {key: strings(value, key) for key, value in details.items()}
    merged = json.loads(task["context_json"])
    merged.update(patch)
    evidence = strings(p.get("evidence", []), "evidence")
    change(db, task["task_id"], summary=summary, context_json=dump(object_field(merged, "context")))
    event(
        db,
        task,
        {**p, "actor_role_id": a["role_id"]},
        "task.progress",
        {"summary": summary, "context": patch, "evidence": evidence},
        "worker",
    )


def policy(db, task, p):
    if task["phase"] in CLOSED or task["phase"] == "cancelling":
        fail("INVALID_STATE", "Policy cannot change on a closed or cancelling task")
    fields = {}
    if "scope" in p:
        fields["scope_json"] = dump(object_field(p["scope"], "scope"))
    if "acceptance" in p:
        fields["acceptance_json"] = dump(strings(p["acceptance"], "acceptance"))
    if "goal" in p:
        fields["goal"] = string(p["goal"], "goal")
    if "context" in p:
        fields["context_json"] = dump(object_field(p["context"], "context"))
    if not fields and not p.get('acknowledge_rules'):
        fail("INVALID_INPUT", "Supply scope, acceptance, context or goal")
    pure_ack = not fields
    fields["policy_revision"] = task["policy_revision"] + 1
    # A delivered artifact or reviewer cannot certify work under a later policy. Keep its history.
    actual = task["previous_phase"] if task["phase"] == "paused" else task["phase"]
    active = db.execute("SELECT * FROM attempts WHERE attempt_id=?", (task["active_attempt_id"],)).fetchone()
    if active:
        snapshot = rule_snapshot(db,task['project_id'],active['session_id'])
        if p.get('expected_rules_digest') and p['expected_rules_digest'] != rule_digest(snapshot):
            fail('VERSION_CONFLICT','Rules changed since the confirmation preview')
        if pure_ack and not rules_changed(db,active,snapshot):
            return
        db.execute("UPDATE task_rule_sources SET snapshot=? WHERE attempt_id=?", (dump(snapshot),active['attempt_id']))
        require_recovery(db, active["attempt_id"])
    if pure_ack and not active:
        fail('INVALID_INPUT', 'No active assignment to confirm')
    reviewing = active and active["stage"] == "review"
    if actual in ("waiting_acceptance", "waiting_review", "reviewing") or reviewing:
        if reviewing and active["status"] in LIVE:
            # The old reviewer still occupies its session until its stop is confirmed.
            mark(db, active["attempt_id"], "cancelling")
            if task["phase"] == "paused":
                fields["previous_phase"] = "needs_reconcile"
            else:
                fields["phase"] = "needs_reconcile"
        else:
            fields["active_attempt_id"] = None
            if task["phase"] == "paused":
                fields["previous_phase"] = "changes_requested"
            else:
                fields["phase"] = "changes_requested"
            if active:
                mark(db, active["attempt_id"], "superseded")
        fields["previous_next_role" if task["phase"] == "paused" else "next_role_id"] = task[
            "accountable_role_id"
        ]
    change(db, task["task_id"], **fields)
    event(
        db,
        task,
        p,
        "policy.updated",
        {
            "policy_revision": fields["policy_revision"],
            "reason": p.get("reason"),
            "changes": {
                k: json.loads(v) if k.endswith("_json") else v
                for k, v in fields.items()
                if k in ("scope_json", "context_json", "goal", "acceptance_json")
            },
        },
    )


def control(db, task, p, op):
    phase, reason = task["phase"], string(p.get("reason"), "reason")
    fields = {"summary": reason}
    if op == "reconcile":
        reconcile(db, task, p, reason)
        return
    if op == "restore":
        check_phase(task, "archived", "trashed", "deleted")
        restored = task["previous_phase"] or "todo"
        change(
            db,
            task["task_id"],
            phase=restored,
            next_role_id=(task["previous_next_role"] if task["previous_phase"] else
                          task["previous_next_role"] or task["accountable_role_id"]),
            previous_phase=None,
            previous_next_role=None,
        )
        event(db, task, p, "task.restored", {"reason": reason, "phase": restored})
        return
    if op == "archive":
        check_phase(task, "todo", "completed", "cancelled", "waiting_acceptance", "changes_requested")
        change(
            db,
            task["task_id"],
            phase="archived",
            previous_phase=phase,
            previous_next_role=task["next_role_id"],
            next_role_id=None,
        )
        event(db, task, p, "task.archived", {"reason": reason, "from": phase})
        return
    if phase in CLOSED:
        fail("INVALID_STATE", "This task is already closed")
    if op == "pause":
        if phase in ("paused", "cancelling"):
            fail("INVALID_STATE", "Task cannot be paused in this phase")
        fields.update(
            phase="paused",
            previous_phase=phase,
            previous_next_role=task["next_role_id"],
            next_role_id=p.get("next_role_id"),
        )
        if p.get("next_role_id"):
            member(db, task["project_id"], p["next_role_id"])
    elif op == "resume":
        check_phase(task, "paused")
        fields.update(
            phase=task["previous_phase"],
            next_role_id=task["previous_next_role"],
            previous_phase=None,
            previous_next_role=None,
        )
    elif op == "cancel":
        a = db.execute("SELECT * FROM attempts WHERE attempt_id=?", (task["active_attempt_id"],)).fetchone()
        if a and a["status"] in LIVE:
            mark(db, a["attempt_id"], "cancelling")
            fields.update(phase="cancelling", next_role_id=task["accountable_role_id"])
        else:
            if a:
                mark(db, a["attempt_id"], "cancelled")
            fields.update(phase="cancelled", active_attempt_id=None, next_role_id=None)
        fields.update(previous_phase=None, previous_next_role=None)
    change(db, task["task_id"], **fields)
    event(
        db,
        task,
        p,
        "task." + op,
        {"reason": reason, "phase": fields["phase"], "disposition": p.get("disposition")},
    )


def reconcile(db, task, p, reason, *, ticket_decision=False):
    from . import runtime

    disposition = p.get("disposition")
    if disposition not in ("not_started", "stopped"):
        fail("INVALID_INPUT", "Provide the verified or explicitly resolved stop disposition")
    if p.get("target") not in (None, "legacy_import"):
        fail("INVALID_INPUT", "Unknown reconciliation target")
    if p.get("target") == "legacy_import":
        from .workspace_migration import reconcile_source
        if p.get("attempt_id") is not None or p.get("session_id") is not None:
            fail("STALE_ASSIGNMENT", "An imported workflow has no local attempt or session selector")
        require_human_acceptance(p)
        check_phase(task, "needs_reconcile")
        if task["active_attempt_id"] or db.execute("SELECT 1 FROM attempts WHERE task_id=? LIMIT 1",
                                                   (task["task_id"],)).fetchone():
            fail("STALE_ASSIGNMENT", "Select the local attempt")
        source = reconcile_source(db, task)
        if not source:
            fail("STALE_ASSIGNMENT", "A unique in-flight legacy workflow is required")
        if disposition != "stopped":
            fail("INVALID_INPUT", "Confirm the legacy host has stopped")
        role = db.execute("SELECT role_id FROM memberships JOIN roles USING(role_id) "
                          "WHERE project_id=? AND role_id=? AND archived=0",
                          (task["project_id"], task["accountable_role_id"])).fetchone()
        change(db, task["task_id"], phase="changes_requested", next_role_id=role[0] if role else None,
               summary=reason)
        add_event(db, task, "task.reconcile", {**source, "target": "legacy_import", "disposition": disposition,
                                               "phase": "changes_requested", "reason": reason})
        return
    attempt_id = p.get("attempt_id") if p.get("attempt_id") is not None else task["active_attempt_id"]
    a = db.execute(
        "SELECT * FROM attempts WHERE task_id=? AND attempt_id=?", (task["task_id"], attempt_id)
    ).fetchone()
    if not a or (p.get("session_id") is not None and p["session_id"] != a["session_id"]):
        fail("STALE_ASSIGNMENT", "Select the exact attempt whose host state was verified")
    active = attempt_id == task["active_attempt_id"]
    phase = task["phase"]
    if active and not ticket_decision:
        check_phase(task, "needs_reconcile", "dispatch_pending", "cancelling")
    elif a["run_state"] not in LIVE:
        fail("INVALID_STATE", "This attempt has already released its session")
    launch = db.execute("SELECT * FROM runtime_launches WHERE attempt_id=?", (attempt_id,)).fetchone()
    if launch and not ticket_decision:
        from . import tickets
        return tickets.task_reconcile(db, task, a, p, reason)
    if disposition == "not_started" and (
        a["run_state"] == "running" or a["status"] in ("delivered", "reviewed")
        or db.execute("SELECT 1 FROM events WHERE attempt_id=? AND type='attempt.started'", (attempt_id,)).fetchone()
    ):
        fail("INVALID_INPUT", "Verify that the started host has stopped")
    if a["run_state"] in LIVE:
        db.execute("UPDATE attempts SET run_state='stopped' WHERE attempt_id=?", (attempt_id,))
        if disposition == "stopped":
            db.execute("UPDATE sessions SET state='stopped',observed_at=? WHERE session_id=?",
                       (now(), a["session_id"]))
        if launch:
            db.execute("""UPDATE runtime_launches SET state=?,packet=NULL,detail=?,observed_at=?,finished_at=?
                          WHERE attempt_id=?""", (disposition, reason, now(), now(), attempt_id))
    if active:
        new_phase = "cancelled" if phase == "cancelling" else (
            "waiting_review" if a["stage"] == "review" else "changes_requested"
        )
        mark(db, attempt_id, "cancelled" if phase == "cancelling" else "superseded")
        change(db, task["task_id"], phase=new_phase, active_attempt_id=None,
               next_role_id=task["accountable_role_id"], summary=reason)
    else:
        new_phase = phase
    event(
        db, task, {**p, "attempt_id": attempt_id, "session_id": a["session_id"]}, "task.reconcile",
        {"reason": reason, "phase": new_phase, "disposition": disposition},
    )


def threshold(db, scope_key):
    for scope in (("*",) if scope_key == "*" else (scope_key, "*")):
        row = db.execute("SELECT compact_threshold FROM task_settings WHERE scope=?", (scope,)).fetchone()
        if row is not None:
            return row[0]
    return 3


def settings(db, p):
    if p.get("scope") not in (None, "project", "global"):
        fail("INVALID_INPUT", "Choose project or global scope")
    scope = "*" if p.get("scope") == "global" else p["project_id"]
    if "threshold" in p:
        value = integer(p["threshold"], "threshold")
        db.execute(
            """INSERT INTO task_settings VALUES(?,?) ON CONFLICT(scope) DO UPDATE
            SET compact_threshold=excluded.compact_threshold""",
            (scope, value),
        )
    return {"threshold": threshold(db, scope), "scope": scope}


def compact_info(db, sid, project, task_id, *, include_rules=False):
    from .workspace_migration import legacy_compactions

    row = db.execute("SELECT * FROM compact_observation WHERE session_id=?", (sid,)).fetchone()
    task = get_task(db, {"task_id": task_id, "project_id": project})
    active = db.execute(
        "SELECT * FROM attempts WHERE attempt_id=? AND session_id=?", (task["active_attempt_id"], sid)
    ).fetchone()
    session_count, task_count = db.execute(
        """SELECT COUNT(*),COUNT(CASE WHEN attempt_id=? THEN 1 END)
        FROM compactions WHERE session_id=?""",
        (active["attempt_id"] if active else None, sid),
    ).fetchone()
    latest = db.execute(
        "SELECT trigger,occurred_at FROM compactions WHERE session_id=? ORDER BY occurred_at DESC,rowid DESC LIMIT 1",
        (sid,),
    ).fetchone()
    observed = bool(session_count or (row and not row["unkeyed_callbacks"]))
    state = {"offered_revision": None, "fetched_revision": None, "needs_recovery": None}
    if active:
        try:
            packet = recovery(db, task, dict(active))
            state = recovery_state(db, task, active, packet)
            if include_rules:
                state.update({key: packet[key] for key in ('rule_sources', 'rules_digest', 'rule_sources_changed')})
        except WorkspaceError as exc:
            if exc.code not in ('WORKDIR_CHANGED','INVALID_EVIDENCE','ROUTE_CONFLICT'):
                raise
            state.update(needs_recovery=True,error_code=exc.code,reason=exc.message)
    return {
        "session_id": sid,
        "attempt_id": active["attempt_id"] if active else None,
        **state,
        "confirmed_policy_revision": last_confirmed_revision(db, task, active["attempt_id"]) if active else None,
        "observed_count": session_count if observed else None,
        "task_count": task_count if observed and active else None,
        "trigger": latest["trigger"] if latest else None,
        "at": latest["occurred_at"] if latest else None,
        "observation": ("partial" if row["unkeyed_callbacks"] else "observed") if row else "unknown",
        "warned": bool(
            db.execute(
                "SELECT 1 FROM compact_warnings WHERE session_id=? AND threshold=?",
                (sid, threshold(db, project)),
            ).fetchone()
        ),
        "unkeyed_callbacks": row["unkeyed_callbacks"] if row else None,
        "started_at": row["started_at"] if row else None,
        "threshold": threshold(db, project),
        "legacy_aggregate": legacy_compactions(db, project, sid),
    }


def require_recovery(db, attempt_id):
    db.execute(
        "UPDATE recovery_status SET needs_recovery=?,fetched_revision=0 WHERE attempt_id=?",
        (RECOVERY_REQUIRED, attempt_id),
    )


def compact(db, task, p):
    sid = p.get("session_id")
    if not db.execute(
        "SELECT 1 FROM session_links WHERE project_id=? AND task_id=? AND session_id=?",
        (task["project_id"], task["task_id"], sid),
    ).fetchone():
        fail("STALE_ASSIGNMENT", "Session is not bound to this task")
    a = current_attempt(db, task, p) if p.get("attempt_id") else None
    active = bool(a and a["attempt_id"] == task["active_attempt_id"] and a["status"] in (*LIVE, "stopped"))
    key = string(p.get("source_event_key"), "source_event_key", False)
    trigger = p.get("trigger", "unspecified")
    if trigger not in ("auto", "manual", "unspecified"):
        fail("INVALID_INPUT", "Unknown compaction trigger")
    if p.get("simulated"):
        fail("INVALID_INPUT", "Simulated receipts cannot count as host compactions")
    stamp = now()
    db.execute(
        """INSERT INTO compact_observation VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE
        SET unkeyed_callbacks=unkeyed_callbacks+excluded.unkeyed_callbacks""",
        (sid, int(not key), stamp),
    )
    if not key:
        exists = db.execute(
            "SELECT 1 FROM events WHERE session_id=? AND type='context.compaction_unverified' LIMIT 1", (sid,)
        ).fetchone()
        if not exists and active:
            event(db, task, p, "context.compaction_unverified", {"trigger": trigger}, "host_hook")
        if active:
            require_recovery(db, a["attempt_id"])
        return {"compaction": compact_info(db, sid, task["project_id"], task["task_id"]), "counted": False}
    old = db.execute(
        "SELECT * FROM compactions WHERE session_id=? AND source_event_key=?", (sid, key)
    ).fetchone()
    if old:
        if old["trigger"] != trigger:
            fail("RECEIPT_CONFLICT", "Compaction key describes a different trigger")
        return {
            "duplicate": True,
            "counted": False,
            "compaction": compact_info(db, sid, task["project_id"], task["task_id"]),
        }
    db.execute(
        "INSERT INTO compactions VALUES(?,?,?,?,?,?)",
        (sid, key, task["task_id"] if active else None, a["attempt_id"] if active else None, trigger, stamp),
    )
    if active:
        require_recovery(db, a["attempt_id"])
    info = compact_info(db, sid, task["project_id"], task["task_id"])
    if active:
        event(
            db,
            task,
            p,
            "context.compacted",
            {"trigger": trigger, "at": stamp, "observed_count": info["observed_count"], "source_event_key": key},
            "host_hook",
        )
    warn = False
    if info["threshold"] and info["observed_count"] >= info["threshold"]:
        warn = bool(
            db.execute(
                "INSERT OR IGNORE INTO compact_warnings VALUES(?,?,?)", (sid, info["threshold"], stamp)
            ).rowcount
        )
    if warn:
        info["warned"] = True
        if active:
            event(db, task, p, "context.compaction_warning", info, "crew")
    return {"counted": True, "warning": warn, "compaction": info}


def large_recovery(task, packet=None):
    content_size = sum(len(task[k].encode("utf-8")) for k in ("scope_json", "goal", "acceptance_json", "context_json"))
    return content_size > 6000 or (packet is not None and len(dump(packet).encode("utf-8")) > 7500)


def last_confirmed_revision(db, task, attempt_id):
    confirmed = db.execute(
        """SELECT json_extract(payload_json,'$.policy_revision') FROM events
        WHERE task_id=? AND attempt_id=? AND type='recovery.confirmed' ORDER BY seq DESC LIMIT 1""",
        (task["task_id"], attempt_id),
    ).fetchone()
    return confirmed[0] if confirmed else None


def recovery_state(db, task, attempt, packet=None):
    state = db.execute(
        "SELECT * FROM recovery_status WHERE attempt_id=?", (attempt["attempt_id"],)
    ).fetchone()
    offered = (state["offered_revision"] or None) if state else None
    fetched = (state["fetched_revision"] or None) if state else None
    revision = task["policy_revision"]
    required = bool(
        (state and state["needs_recovery"] == RECOVERY_REQUIRED)
        or (packet and packet["rule_sources_changed"])
    )
    fetched_receipt = fetched and db.execute(
        """SELECT 1 FROM events WHERE task_id=? AND attempt_id=? AND type='recovery.fetched'
        AND json_extract(payload_json,'$.policy_revision')=? LIMIT 1""",
        (task["task_id"], attempt["attempt_id"], fetched),
    ).fetchone()
    if not fetched_receipt:
        fetched = None
    if not required and fetched != revision:
        # Older workspaces may have cleared the flag on an offer alone. Require
        # a new receipt for a revised policy or a recorded compaction.
        invalidated = attempt["policy_revision"] != revision or db.execute(
            """SELECT 1 FROM events WHERE task_id=? AND attempt_id=?
            AND type IN ('context.compacted','context.compaction_unverified') LIMIT 1""",
            (task["task_id"], attempt["attempt_id"]),
        ).fetchone()
        if invalidated:
            inline = state and not state["needs_recovery"] and db.execute(
                """SELECT 1 FROM events WHERE task_id=? AND attempt_id=? AND type='recovery.offered'
                AND json_extract(payload_json,'$.policy_revision')=?
                AND json_extract(payload_json,'$.delivered')=1 LIMIT 1""",
                (task["task_id"], attempt["attempt_id"], revision),
            ).fetchone()
            required = not inline
    if large_recovery(task, packet):
        required = required or fetched != revision
    return {"offered_revision": offered, "fetched_revision": fetched, "needs_recovery": required}


def fetch_recovery(db, task, p):
    packet = recovery(db, task, p)
    role, sid, aid = (packet[key] for key in ("role_id", "session_id", "attempt_id"))
    caller = actor(db, task["project_id"], p)
    if packet["rule_sources_changed"] or p.get("role_id") not in (None, role) or caller not in (None, role):
        return packet
    if p.get("binding_id"):
        bound = db.execute(
            "SELECT session_id FROM bindings WHERE binding_id=?", (p["binding_id"],)
        ).fetchone()
        assigned = bound[0] == sid
    else:
        assigned = os.environ.get("CREW_ATTEMPT_ID") == aid
    if assigned:
        revision = task["policy_revision"]
        state = recovery_state(db, task, current_attempt(db, task, p), packet)
        if state["needs_recovery"] or state["fetched_revision"] != revision:
            db.execute(
                "UPDATE recovery_status SET fetched_revision=?,needs_recovery=0 WHERE attempt_id=?",
                (revision, aid),
            )
            add_event(
                db, task, "recovery.fetched", {"policy_revision": revision, "policy_digest": packet["policy_digest"]},
                source="worker", actor_role_id=role, binding_id=p.get("binding_id"),
                attempt_id=aid, session_id=sid,
            )
    return packet


def recovery(db, task, p, *, sources=None):
    a = current_attempt(db, task, p)
    if a["attempt_id"] != task["active_attempt_id"]:
        fail("STALE_ASSIGNMENT", "Task has a newer assignment")
    s = db.execute("SELECT workdir FROM sessions WHERE session_id=?", (a["session_id"],)).fetchone()
    context = json.loads(task["context_json"])
    result = {
        "task_id": task["task_id"],
        "attempt_id": a["attempt_id"],
        "role_id": a["role_id"],
        "session_id": a["session_id"],
        "workdir": s[0],
        "phase": task["phase"],
        "goal": task["goal"],
        "scope": json.loads(task["scope_json"]),
        "acceptance": json.loads(task["acceptance_json"]),
        "policy_revision": task["policy_revision"],
        "revision": task["revision"],
        "context": context,
        "last_summary": task["summary"],
        "deliverable_id": task["deliverable_id"],
    }
    result["policy_digest"] = hashlib.sha256(
        dump([result[k] for k in ("goal", "scope", "acceptance")]).encode()
    ).hexdigest()
    snapshot = rule_snapshot(db, task['project_id'], a['session_id']) if sources is None else sources
    result['rules_digest'] = rule_digest(snapshot)
    result['rule_context'] = snapshot['context']
    result["rule_sources"] = snapshot['sources']
    result["rule_sources_changed"] = rules_changed(db, a, snapshot)
    return result


ACTIONS = {
    "dispatch": dispatch,
    "deliver": deliver,
    "review": review,
    "finish": finish,
    "request-changes": request_changes,
    "policy": policy,
    "progress": progress,
}


def handle(db, command, p):
    op = command.removeprefix("task.")
    if op == "create":
        return create(db, p)
    if op == "overview":
        return overview(db,p)
    if op == "list":
        return list_tasks(db, p)
    if op == "settings":
        return settings(db, p)
    task = get_task(db, p)
    if op == "get":
        return task_view(db, task, include_rules=p.get("read_only") is True)
    if op == "preview-file":
        return preview_delivery_file(db, task, p)
    if op == "events":
        return events(db, task, p)
    if op == "recover":
        return fetch_recovery(db, task, p)
    if op == "compact":
        return compact(db, task, p)
    if op == "observe":
        result = observe(db, task, p)
    else:
        check_version(task, p)
        if op in ACTIONS:
            result = ACTIONS[op](db, task, p)
        elif op in ("pause", "resume", "cancel", "reconcile", "archive", "restore"):
            result = control(db, task, p, op)
        else:
            fail("INVALID_INPUT", "Unknown task action")
    return {**task_view(db, get_task(db, p)), **(result or {})}
