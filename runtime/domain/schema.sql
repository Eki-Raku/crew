CREATE TABLE settings (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    quota_policy TEXT NOT NULL CHECK(quota_policy IN ('wait', 'find_employee')),
    allow_upload INTEGER NOT NULL CHECK(allow_upload IN (0, 1))
);
INSERT INTO settings VALUES (1, 'wait', 0);

CREATE TABLE channels (
    id TEXT PRIMARY KEY NOT NULL,
    app_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    credential_ref TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    auth_method TEXT,
    models TEXT NOT NULL,
    verified_at TEXT NOT NULL
);
CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    work_mode TEXT NOT NULL,
    roots TEXT NOT NULL,
    material_root TEXT UNIQUE NOT NULL,
    confirmation TEXT NOT NULL
);
CREATE UNIQUE INDEX one_daily ON projects(kind) WHERE kind = 'daily';
CREATE TABLE positions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT REFERENCES projects,
    parent_id TEXT REFERENCES positions DEFERRABLE INITIALLY DEFERRED,
    level TEXT NOT NULL,
    name TEXT NOT NULL
);
CREATE UNIQUE INDEX one_controller_position ON positions(level) WHERE level = 'controller';
CREATE TABLE employees (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    position_id TEXT NOT NULL REFERENCES positions,
    channel_id TEXT NOT NULL REFERENCES channels,
    config TEXT NOT NULL,
    hiring_source TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE receipts (
    request_id TEXT PRIMARY KEY NOT NULL,
    digest BLOB NOT NULL,
    response BLOB NOT NULL
);
CREATE TABLE events (
    project_id TEXT NOT NULL REFERENCES projects,
    seq INTEGER NOT NULL CHECK(seq > 0),
    event_id TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (project_id, seq),
    UNIQUE (project_id, event_id)
);
