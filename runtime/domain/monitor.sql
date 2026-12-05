CREATE TABLE IF NOT EXISTS channel_sample_state (
    project_id TEXT NOT NULL REFERENCES projects(id),
    channel_id TEXT NOT NULL REFERENCES channels(id),
    source TEXT NOT NULL,
    observation_scope_key TEXT NOT NULL,
    latest_attempt_at TEXT NOT NULL,
    last_success_at TEXT,
    last_error_code TEXT CHECK(last_error_code IN (
        'auth_expired','request_failed','parse_failed','not_signed_in',
        'cli_missing','rate_limited','tos_blocked','disabled'
    )),
    last_error_at TEXT,
    last_success_event_id TEXT,
    binding_revision INTEGER,
    binding_identity TEXT NOT NULL,
    account_ref TEXT,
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
