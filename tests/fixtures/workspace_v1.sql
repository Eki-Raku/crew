-- Frozen workspace schema from a3617ce.

CREATE TABLE IF NOT EXISTS projects (
    project_id TEXT PRIMARY KEY, name TEXT NOT NULL, root TEXT NOT NULL,
    scope_key TEXT NOT NULL UNIQUE, route_source TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_paths (
    path TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects
);
CREATE INDEX IF NOT EXISTS project_paths_project ON project_paths(project_id);
CREATE TABLE IF NOT EXISTS roles (
    role_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, group_name TEXT NOT NULL,
    role_type TEXT NOT NULL, avatar_id TEXT NOT NULL, runtime_id TEXT,
    max_instances INTEGER NOT NULL, scope TEXT NOT NULL, template TEXT,
    overlay TEXT NOT NULL, overlay_version INTEGER NOT NULL, archived INTEGER NOT NULL,
    revision INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
    project_id TEXT NOT NULL REFERENCES projects, role_id TEXT NOT NULL REFERENCES roles,
    PRIMARY KEY(project_id,role_id)
);
CREATE TABLE IF NOT EXISTS role_revisions (
    role_id TEXT NOT NULL REFERENCES roles, revision INTEGER NOT NULL,
    template_version TEXT NOT NULL, default_prompt TEXT NOT NULL, overlay TEXT NOT NULL,
    overlay_version INTEGER NOT NULL, display_name TEXT NOT NULL, PRIMARY KEY(role_id,revision)
);
CREATE TABLE IF NOT EXISTS role_avatars (
    avatar_id TEXT PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL
);


CREATE TABLE IF NOT EXISTS runtimes (
  installation_id TEXT PRIMARY KEY, adapter TEXT NOT NULL, path TEXT NOT NULL,
  profile TEXT NOT NULL DEFAULT 'default', profile_dir TEXT, version TEXT,
  capabilities TEXT NOT NULL DEFAULT '{}', fingerprint TEXT, probed_at TEXT,
  UNIQUE(adapter,path,profile)
);
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY, installation_id TEXT NOT NULL REFERENCES runtimes(installation_id),
  native_id TEXT NOT NULL, workdir TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'unknown',
  observed_at TEXT, UNIQUE(installation_id,native_id)
);
CREATE TABLE IF NOT EXISTS session_links (
  project_id TEXT NOT NULL REFERENCES projects(project_id), task_id TEXT NOT NULL REFERENCES tasks(task_id),
  role_id TEXT NOT NULL REFERENCES roles(role_id), session_id TEXT NOT NULL REFERENCES sessions(session_id),
  PRIMARY KEY(project_id,task_id,role_id,session_id)
);
CREATE TABLE IF NOT EXISTS bindings (
  binding_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(project_id),
  role_id TEXT NOT NULL REFERENCES roles(role_id), source TEXT NOT NULL, session_id TEXT REFERENCES sessions(session_id),
  UNIQUE(project_id,source)
);
CREATE TABLE IF NOT EXISTS runtime_openings (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id), ticket TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runtime_terminals (
  session_id TEXT PRIMARY KEY REFERENCES runtime_openings(session_id) ON DELETE CASCADE,
  tty TEXT NOT NULL, pid INTEGER NOT NULL, process_start TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runtime_starts (
  start_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(project_id), task_id TEXT NOT NULL REFERENCES tasks(task_id),
  role_id TEXT NOT NULL REFERENCES roles(role_id), installation_id TEXT NOT NULL REFERENCES runtimes(installation_id),
  session_id TEXT REFERENCES sessions(session_id), request_id TEXT NOT NULL, workdir TEXT NOT NULL, state TEXT NOT NULL,
  model TEXT, effort TEXT, prompt TEXT, policy_revision INTEGER, detail TEXT, created_at TEXT NOT NULL,
  UNIQUE(project_id,request_id)
);
CREATE TABLE IF NOT EXISTS runtime_launches (
  attempt_id TEXT PRIMARY KEY REFERENCES attempts(attempt_id), session_id TEXT NOT NULL REFERENCES sessions(session_id),
  state TEXT NOT NULL, created_at TEXT NOT NULL, observed_at TEXT NOT NULL,
  model TEXT, effort TEXT, packet TEXT, detail TEXT
);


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

CREATE TABLE IF NOT EXISTS workspace_requests (
    scope TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    result TEXT NOT NULL, PRIMARY KEY (scope, request_id)
);
PRAGMA user_version=1;
