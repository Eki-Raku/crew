CREATE TABLE IF NOT EXISTS channel_sample_state (
    project_id TEXT NOT NULL REFERENCES projects(id),
    channel_id TEXT NOT NULL REFERENCES channels(id),
    source TEXT NOT NULL,
    observation_scope_key TEXT NOT NULL,
    latest_attempt_at TEXT NOT NULL,
    last_success_at TEXT,
    last_error_code TEXT CHECK(last_error_code IN (
        'auth_expired','request_failed','parse_failed','not_signed_in',
        'cli_missing','rate_limited','tos_blocked','disabled','keychain_denied','credential_incomplete'
    )),
    last_error_at TEXT,
    last_success_event_id TEXT,
    binding_revision INTEGER,
    binding_identity TEXT NOT NULL,
    account_ref TEXT,
    keychain_denied_at TEXT,
    PRIMARY KEY(project_id,channel_id,source,observation_scope_key),
    FOREIGN KEY(project_id,last_success_event_id) REFERENCES events(project_id,event_id),
    FOREIGN KEY(channel_id,binding_revision) REFERENCES channel_bindings(channel_id,revision),
    CHECK((last_error_code IS NULL) = (last_error_at IS NULL)),
    CHECK((last_success_at IS NULL) = (last_success_event_id IS NULL))
);

CREATE TABLE IF NOT EXISTS channel_collector_settings (
    channel_id TEXT PRIMARY KEY NOT NULL REFERENCES channels(id),
    web_read_enabled INTEGER NOT NULL CHECK(web_read_enabled IN (0,1)),
    disabled_reason TEXT CHECK(disabled_reason IN ('tos_blocked','user')),
    CHECK(web_read_enabled=0 OR disabled_reason IS NULL)
);

CREATE TABLE IF NOT EXISTS quota_collector_settings (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    interval_minutes INTEGER NOT NULL CHECK(typeof(interval_minutes)='integer' AND interval_minutes BETWEEN 5 AND 1440)
);

CREATE TABLE IF NOT EXISTS usage_scan_checkpoints (
    provider TEXT NOT NULL,
    file_identity TEXT NOT NULL,
    root_key TEXT NOT NULL,
    path_key TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size>=0),
    mtime_ns INTEGER NOT NULL,
    byte_offset INTEGER NOT NULL CHECK(byte_offset>=0 AND byte_offset<=size),
    head_digest TEXT NOT NULL,
    offset_digest TEXT NOT NULL,
    parser_state TEXT NOT NULL CHECK(json_valid(parser_state)),
    revision INTEGER NOT NULL CHECK(revision>0),
    tombstone INTEGER NOT NULL CHECK(tombstone IN (0,1)),
    PRIMARY KEY(provider,file_identity)
);

CREATE UNIQUE INDEX IF NOT EXISTS usage_scan_active_path
    ON usage_scan_checkpoints(path_key) WHERE tombstone=0;

CREATE TABLE IF NOT EXISTS codex_run_usage_spans (
    project_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    native_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    PRIMARY KEY(project_id,event_id),
    FOREIGN KEY(project_id,event_id) REFERENCES events(project_id,event_id)
);
CREATE INDEX IF NOT EXISTS codex_run_usage_session
    ON codex_run_usage_spans(project_id,channel_id,native_id);

CREATE TABLE IF NOT EXISTS claude_usage_receipts (
    project_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    native_id TEXT NOT NULL,
    native_keys TEXT NOT NULL CHECK(json_type(native_keys)='array'),
    started_at TEXT,
    completed_at TEXT,
    PRIMARY KEY(project_id,event_id),
    FOREIGN KEY(project_id,event_id) REFERENCES events(project_id,event_id),
    CHECK((started_at IS NULL) = (completed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS claude_usage_receipt_session
    ON claude_usage_receipts(project_id,channel_id,native_id);
