// Package domain owns the device-local Crew control database and project registry.
package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"modernc.org/sqlite"
)

//go:embed schema.sql
var schemaSQL string

//go:embed ownership.sql
var ownershipSQL string

//go:embed work.sql
var workSQL string

//go:embed monitor.sql
var monitorSQL string

//go:embed machine_quota.sql
var machineQuotaDDL string

const applicationID = 0x43525731 // CRW1
const schemaVersion = 19
const contractVersion = "crew.v1"

type ChannelProbeRequest struct {
	ChannelID      string `json:"channel_id"`
	AppID          string `json:"app_id"`
	Kind           string `json:"kind"`
	CredentialRef  string `json:"credential_ref"`
	CandidateScope string `json:"candidate_scope,omitempty"`
	ModelValue     string `json:"model_value,omitempty"`
}

// Models is nil when the adapter verified authentication but could not enumerate models.
type ChannelProbeResult struct {
	Connection                  string
	AuthMethod                  string
	Models                      []string
	Route                       *VerifiedRoute
	BillingSource, QuotaGroupID string
	// ModelEvidenceScope distinguishes the effective account and source, as
	// attested by the native verifier. Empty permits only this turn's model.
	ModelEvidenceScope string
}

// ChannelVerifier inspects the effective native identity. The request carries a reference, never a credential.
type ChannelVerifier func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error)

type Store struct {
	db     *sql.DB
	dir    string
	verify ChannelVerifier
}

func Open(machineDir string) (*Store, error) { return OpenWithVerifier(machineDir, nil) }

func OpenWithVerifier(machineDir string, verify ChannelVerifier) (*Store, error) {
	if machineDir == "" {
		return nil, errors.New("machine directory is required")
	}
	machine, err := filepath.Abs(machineDir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(machine, 0700); err != nil {
		return nil, err
	}
	machine, err = filepath.EvalSymlinks(machine)
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(machine, "crew-v1")
	if err := privateDir(dir); err != nil {
		return nil, err
	}
	db, err := openControlDB(filepath.Join(dir, "control.sqlite3"))
	if err != nil {
		return nil, err
	}
	store := &Store{db: db, dir: dir, verify: verify}
	if err := store.initialize(); err != nil {
		db.Close()
		return nil, err
	}
	// A project volume may be offline. Keep its projection queued and the
	// machine store readable; an explicit settings save reports outstanding errors.
	_ = store.refreshMaterialRules(context.Background(), "")
	return store, nil
}

func openControlDB(path string) (*sql.DB, error) {
	return openControlDBMode(path, "")
}

func openControlDBMode(path, mode string) (*sql.DB, error) {
	if info, err := os.Lstat(path); err == nil && !info.Mode().IsRegular() {
		return nil, errors.New("control database must be a regular file")
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	dbPath := filepath.ToSlash(path)
	if !strings.HasPrefix(dbPath, "/") {
		dbPath = "/" + dbPath
	}
	u := url.URL{Scheme: "file", Path: dbPath}
	q := u.Query()
	q.Add("_pragma", "busy_timeout(8000)")
	q.Add("_pragma", "foreign_keys(1)")
	q.Set("_txlock", "immediate")
	if mode != "" {
		q.Set("mode", mode)
	}
	u.RawQuery = q.Encode()
	return sql.Open("sqlite", u.String())
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) initialize() error {
	ctx := context.Background()
	read, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	_, ready, err := initializedControl(read)
	read.Rollback()
	if err != nil || ready {
		return err
	}
	return s.transaction(ctx, initializeControl)
}

func initializeControl(tx *sql.Tx) error {
	// Another process may have upgraded the database while we were waiting.
	version, ready, err := initializedControl(tx)
	if err != nil || ready {
		return err
	}
	if version < 9 {
		if err := upgradeControlToV9(tx, version); err != nil {
			return err
		}
	}
	// Version 10 already has the older CHECK constraint on sample errors.
	var migrateSampleState bool
	if version == 10 {
		err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema
			WHERE type='table' AND name='channel_sample_state')`).Scan(&migrateSampleState)
		if err != nil {
			return err
		}
		if migrateSampleState {
			if _, err := tx.Exec("ALTER TABLE channel_sample_state RENAME TO channel_sample_state_v10"); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec(mvpArchiveSchema); err != nil {
		return err
	}
	for _, statement := range []string{monitorSQL, taskEventIndexSQL, resourceHistoryIndexSQL, quotaProjectionSQL, machineQuotaDDL, machineQuotaIndexSQL} {
		if _, err := tx.Exec(statement); err != nil {
			return err
		}
	}
	if migrateSampleState {
		const columns = "project_id,channel_id,source,observation_scope_key,latest_attempt_at,last_success_at," +
			"last_error_code,last_error_at,last_success_event_id,binding_revision,binding_identity,account_ref"
		if _, err := tx.Exec("INSERT INTO channel_sample_state(" + columns + ") SELECT " + columns +
			" FROM channel_sample_state_v10; DROP TABLE channel_sample_state_v10"); err != nil {
			return err
		}
	}
	if err := initializeLocalUsage(tx); err != nil {
		return err
	}
	if version < 16 {
		if err := upgradeOrganizationV16(tx, version); err != nil {
			return err
		}
	}
	if err := upgradeCaseTimesV17(tx); err != nil {
		return err
	}
	// Global positions are identified by primary key; existing slot and employee references stay intact.
	if _, err := tx.Exec("DROP INDEX IF EXISTS mvp_position_active_name"); err != nil {
		return err
	}
	for _, statement := range []string{mvpMaterialLibrarySchema, mvpMaterialRefsSchema, mvpGlobalMemorySchema} {
		if _, err := tx.Exec(statement); err != nil {
			return err
		}
	}
	_, err = tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", schemaVersion))
	return err
}

func initializedControl(tx *sql.Tx) (int, bool, error) {
	version, err := controlVersion(tx)
	if err != nil || version != schemaVersion {
		return version, false, err
	}
	var ready bool
	err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='usage_scan_checkpoints') AND
		(SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN (
			'mvp_library_materials','mvp_task_material_sets','mvp_task_material_refs','mvp_execution_material_refs',
			'mvp_published_memory','mvp_project_memory'))=6 AND
		EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='quota_display_hourly') AND
		EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='codex_run_usage_spans') AND
		EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='claude_usage_receipts') AND
		EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='local_request_usage') AND
		(SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN (
			'mvp_archived_projects','teams','team_roles','team_members'))=4 AND
		(SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN (
			'machine_quota_samples','machine_quota_hourly','machine_channel_sample_state','machine_collector_settings'))=4`).Scan(&ready)
	return version, ready, err
}

func controlVersion(tx *sql.Tx) (int, error) {
	var id, version int
	if err := tx.QueryRow("PRAGMA application_id").Scan(&id); err != nil {
		return 0, err
	}
	if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return 0, err
	}
	if id == applicationID && version >= 1 && version <= schemaVersion {
		return version, nil
	}
	if id == 0 && version == 0 {
		var count int
		if err := tx.QueryRow("SELECT count(*) FROM sqlite_schema").Scan(&count); err != nil {
			return 0, err
		}
		if count != 0 {
			return 0, errors.New("unrecognized database in the Crew namespace")
		}
		return 0, nil
	}
	return 0, errors.New("unrecognized Crew database identity or format")
}

func upgradeControlToV9(tx *sql.Tx, version int) error {
	if version == 0 {
		if _, err := tx.Exec(schemaSQL); err != nil {
			return err
		}
		if _, err := tx.Exec(fmt.Sprintf("PRAGMA application_id = %d", applicationID)); err != nil {
			return err
		}
	}
	if version < 2 {
		if _, err := tx.Exec(ownershipSQL); err != nil {
			return err
		}
	}
	if version < 3 {
		if _, err := tx.Exec(workSQL); err != nil {
			return err
		}
	}
	if version < 4 {
		if _, err := tx.Exec("CREATE TABLE channel_bindings (channel_id TEXT NOT NULL REFERENCES channels(id), revision INTEGER NOT NULL CHECK(revision>0), body TEXT NOT NULL, PRIMARY KEY(channel_id,revision))"); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`CREATE TABLE IF NOT EXISTS quota_samples(project_id TEXT NOT NULL,event_id TEXT NOT NULL,channel_id TEXT NOT NULL,revision INTEGER NOT NULL,pool TEXT NOT NULL,sampled TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(project_id,event_id));
	CREATE INDEX IF NOT EXISTS quota_binding ON quota_samples(channel_id,revision,sampled);
	CREATE INDEX IF NOT EXISTS quota_pool ON quota_samples(pool,sampled);
	CREATE TABLE IF NOT EXISTS quota_exits(execution_id TEXT PRIMARY KEY REFERENCES executions(id),exit_time TEXT NOT NULL,successor TEXT UNIQUE REFERENCES executions(id));`); err != nil {
		return err
	}
	if version < 6 {
		if _, err := tx.Exec(`ALTER TABLE executions ADD COLUMN duty_prompt_mode TEXT NOT NULL DEFAULT 'unknown'
			CHECK(duty_prompt_mode IN ('unknown','at_launch','live'))`); err != nil {
			return err
		}
	}
	if version < 7 {
		if _, err := tx.Exec(`CREATE TABLE IF NOT EXISTS material_git_pending(project_id TEXT PRIMARY KEY REFERENCES projects(id));
		INSERT OR IGNORE INTO material_git_pending SELECT DISTINCT project_id FROM project_materials
		WHERE area='shared' AND (SELECT allow_upload FROM settings WHERE singleton=1);
		CREATE TRIGGER IF NOT EXISTS material_git_published AFTER INSERT ON project_materials
		WHEN NEW.area='shared' AND (SELECT allow_upload FROM settings WHERE singleton=1)
		BEGIN INSERT OR IGNORE INTO material_git_pending VALUES(NEW.project_id); END;`); err != nil {
			return err
		}
	}
	// Old named-provider observations lack a model and deadline. Keep their
	// original events, but do not let their projection grant shared capacity.
	if version < 8 {
		if _, err := tx.Exec(`DELETE FROM quota_samples WHERE channel_id IN
		(SELECT id FROM channels WHERE app_id='codex' AND kind IN ('api','relay') AND credential_ref GLOB 'codex-provider:?*');
		CREATE TABLE IF NOT EXISTS provider_quota_samples(
		channel_id TEXT NOT NULL, revision INTEGER NOT NULL, model TEXT NOT NULL,
		sampled TEXT NOT NULL, valid_until TEXT NOT NULL, status TEXT NOT NULL,
		PRIMARY KEY(channel_id,revision,model,sampled));`); err != nil {
			return err
		}
	}
	_, err := tx.Exec(mvpSchema + mvpCaseSchema)
	return err
}

type request struct {
	Version string          `json:"version"`
	Kind    string          `json:"kind"`
	ID      string          `json:"request_id"`
	Op      string          `json:"op"`
	Data    json.RawMessage `json:"data"`
}

type failure struct {
	Code   string `json:"code"`
	Detail string `json:"detail"`
}

func (f *failure) Error() string       { return f.Detail }
func reject(code, detail string) error { return &failure{code, detail} }
func invalid(detail string) error      { return reject("invalid_request", detail) }

func response(r request, data any, problem *failure) (json.RawMessage, error) {
	out := object{"version": contractVersion, "kind": "response", "request_id": r.ID, "op": r.Op, "ok": problem == nil}
	if problem != nil {
		out["error"] = problem
	} else {
		out["data"] = data
	}
	return json.Marshal(out)
}

func lookupReceipt(ctx context.Context, q queryer, key string, digest []byte) (json.RawMessage, error) {
	var saved, result []byte
	err := q.QueryRowContext(ctx, "SELECT digest,response FROM receipts WHERE request_id=?", key).Scan(&saved, &result)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !bytes.Equal(saved, digest) {
		return nil, reject("idempotency_conflict", "Request ID already identifies different parameters.")
	}
	return result, nil
}

func finish(r request, err error) (json.RawMessage, error) {
	var problem *failure
	if errors.As(err, &problem) {
		return response(r, nil, problem)
	}
	var constraint *sqlite.Error
	if errors.As(err, &constraint) && constraint.Code()&255 == 19 {
		return response(r, nil, &failure{"revision_conflict", "Identity, project root or unique role is already in use."})
	}
	return nil, err
}

func (s *Store) Call(ctx context.Context, raw json.RawMessage) (json.RawMessage, error) {
	var r request
	if err := json.Unmarshal(raw, &r); err != nil || r.ID == "" || r.Op == "" {
		return nil, errors.New("request must identify an operation and request_id")
	}
	if r.Version != contractVersion {
		return finish(r, reject("unsupported_version", "Expected crew.v1."))
	}
	if err := decode(raw, &r); err != nil {
		return finish(r, err)
	}
	if r.Kind != "request" {
		return finish(r, invalid("Expected a request envelope."))
	}
	readOnly := r.Op == "workspace.read" || r.Op == "project.read" || r.Op == "events.read"
	var normalized any
	reader := json.NewDecoder(bytes.NewReader(raw))
	reader.UseNumber()
	if err := reader.Decode(&normalized); err != nil {
		return nil, err
	}
	canonical, err := json.Marshal(normalized)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(canonical)
	// An already committed connect must also replay when its adapter is now offline.
	var probe ChannelProbeResult
	var probeErr error
	if r.Op == "channel.connect" || r.Op == "channel.reverify" {
		seen, err := lookupReceipt(ctx, s.db, r.ID, digest[:])
		if err != nil {
			return finish(r, err)
		}
		if seen != nil {
			return seen, nil
		}
		var a channelArgs
		if r.Op == "channel.reverify" {
			a, _, probeErr = reverifyInput(ctx, s.db, r.Data)
		} else {
			a, probeErr = channelInput(r.Data)
		}
		if probeErr == nil {
			probe, probeErr = s.probe(ctx, a)
		}
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: readOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if !readOnly {
		seen, err := lookupReceipt(ctx, tx, r.ID, digest[:])
		if err != nil {
			return finish(r, err)
		}
		if seen != nil {
			if err = tx.Commit(); err != nil {
				return nil, err
			}
			return s.materialResponse(ctx, r, seen)
		}
	}
	if probeErr != nil {
		return finish(r, probeErr)
	}
	if readOnly {
		data, err := s.read(ctx, tx, r)
		if err != nil {
			return finish(r, err)
		}
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		return response(r, data, nil)
	}
	target, err := s.write(ctx, tx, r, probe)
	if err != nil {
		var rejected *failure
		if errors.As(err, &rejected) && rejected.Code == "revision_conflict" && (r.Op == "goal.record" || r.Op == "loop.record" || r.Op == "goal.accept" || r.Op == "execution.dispatch" || r.Op == "employee.configure") {
			if rollback := tx.Rollback(); rollback != nil {
				return nil, rollback
			}
			if _, logErr := s.db.ExecContext(ctx, "INSERT OR IGNORE INTO work_conflicts VALUES(?,?,?,?,?)", r.ID, digest[:], r.Op, rejected.Code, rejected.Detail); logErr != nil {
				return nil, logErr
			}
		}
		return finish(r, err)
	}
	out, err := response(r, object{"target_id": target, "recorded_at": time.Now().UTC().Format(time.RFC3339Nano)}, nil)
	if err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO receipts VALUES(?,?,?)", r.ID, digest[:], []byte(out)); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return finish(r, err)
	}
	return s.materialResponse(ctx, r, out)
}

type queryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}
