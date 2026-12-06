CREATE TABLE IF NOT EXISTS machine_quota_samples (
    seq INTEGER PRIMARY KEY,
    event_id TEXT UNIQUE NOT NULL,
    channel_id TEXT NOT NULL CHECK(channel_id IN ('codex','claude','antigravity')),
    body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS machine_quota_hourly (
    event_id TEXT PRIMARY KEY NOT NULL REFERENCES machine_quota_samples(event_id)
);

CREATE TABLE IF NOT EXISTS machine_channel_sample_state (
    channel_id TEXT NOT NULL CHECK(channel_id IN ('codex','claude','antigravity')),
    source TEXT NOT NULL,
    observation_scope_key TEXT NOT NULL,
    latest_attempt_at TEXT NOT NULL,
    last_success_at TEXT,
    last_error_code TEXT CHECK(last_error_code IN (
        'auth_expired','request_failed','parse_failed','not_signed_in',
        'cli_missing','rate_limited','tos_blocked','disabled','keychain_denied','credential_incomplete'
    )),
    last_error_at TEXT,
    last_success_event_id TEXT REFERENCES machine_quota_samples(event_id),
    binding_revision INTEGER CHECK(binding_revision IS NULL),
    binding_identity TEXT NOT NULL,
    account_ref TEXT,
    keychain_denied_at TEXT,
    PRIMARY KEY(channel_id,source,observation_scope_key),
    CHECK((last_error_code IS NULL) = (last_error_at IS NULL)),
    CHECK((last_success_at IS NULL) = (last_success_event_id IS NULL))
);

CREATE TABLE IF NOT EXISTS machine_collector_settings (
    channel_id TEXT PRIMARY KEY NOT NULL CHECK(channel_id IN ('codex','claude','antigravity')),
    web_read_enabled INTEGER NOT NULL CHECK(web_read_enabled IN (0,1)),
    disabled_reason TEXT CHECK(disabled_reason IN ('tos_blocked','user')),
    CHECK(web_read_enabled=0 OR disabled_reason IS NULL)
);
