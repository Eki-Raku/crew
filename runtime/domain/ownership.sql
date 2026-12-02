CREATE TABLE session_owners (
    session_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects,
    execution_id TEXT UNIQUE NOT NULL,
    employee_id TEXT NOT NULL REFERENCES employees,
    runner_id TEXT NOT NULL,
    harness TEXT NOT NULL,
    provider_scope TEXT NOT NULL,
    native_id TEXT NOT NULL,
    upstream_ref TEXT NOT NULL,
    owner TEXT NOT NULL CHECK(owner IN ('automation','human','reconciling')),
    epoch INTEGER NOT NULL CHECK(epoch > 0),
    pending_command TEXT,
    UNIQUE(runner_id,harness,provider_scope,native_id)
);
CREATE TABLE owner_commands (
    request_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL, execution_id TEXT NOT NULL, session_id TEXT NOT NULL,
    received_epoch INTEGER NOT NULL, operation TEXT NOT NULL
);
CREATE TABLE observations (
    project_id TEXT NOT NULL REFERENCES projects,
    execution_id TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY(project_id,execution_id)
);
