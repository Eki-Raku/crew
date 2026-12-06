package domain

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"time"
)

// SessionBinding records evidence from an independent host. A host reusing a native
// session supplies PreviousExecutionID only after verifying that execution has ended.
type SessionBinding struct {
	ProjectID, ExecutionID, PreviousExecutionID, EmployeeID, SessionID string
	RunnerID, Harness, ProviderScope, NativeID, UpstreamRef            string
}

type Ownership struct {
	ProjectID, ExecutionID, SessionID, Owner, PendingRequestID string
	Epoch                                                      int64
}

// Fact is trusted host/observer input. Reuse EventID on retry. OccurredAt may
// be nil for an unclocked source. SourceOffset preserves the source spelling.
type Fact struct {
	ProjectID, EventID, SourceKind, SourceRef string
	OccurredAt                                *time.Time
	Data                                      json.RawMessage
	SourceOffset, TimeBasis                   string
	reuseDeliveryFailureTime                  bool
	allowLegacyFailureBasis                   bool
}

func (s *Store) transaction(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func ownerAt(ctx context.Context, q queryer, project, session string) (Ownership, error) {
	var o Ownership
	err := q.QueryRowContext(ctx, `SELECT project_id,execution_id,session_id,owner,epoch,coalesce(pending_command,'')
        FROM session_owners WHERE project_id=? AND session_id=?`, project, session).Scan(&o.ProjectID, &o.ExecutionID, &o.SessionID, &o.Owner, &o.Epoch, &o.PendingRequestID)
	if errors.Is(err, sql.ErrNoRows) {
		err = reject("not_found", "No session binding in this project.")
	}
	return o, err
}

func (s *Store) SessionOwner(ctx context.Context, projectID, sessionID string) (Ownership, error) {
	return ownerAt(ctx, s.db, projectID, sessionID)
}

// BoundSession reads the current native identity for this exact execution.
func (s *Store) BoundSession(ctx context.Context, project, employee, run, session string) (SessionBinding, error) {
	b := SessionBinding{ProjectID: project, EmployeeID: employee, ExecutionID: run, SessionID: session}
	err := s.db.QueryRowContext(ctx, `SELECT runner_id,harness,provider_scope,native_id,upstream_ref
		FROM session_owners WHERE project_id=? AND employee_id=? AND execution_id=? AND session_id=?`,
		project, employee, run, session).Scan(&b.RunnerID, &b.Harness, &b.ProviderScope, &b.NativeID, &b.UpstreamRef)
	return b, noRows(err, "native session binding")
}

// WithDispatchAdmission serializes one actual launch against channel/employee policy.
// 'start' performs only the immediate effect; do not re-enter the Store from a callback.
// The host owns side-effect idempotency, delivery steps and launch reconciliation.
func (s *Store) WithDispatchAdmission(ctx context.Context, projectID, employeeID, channelID string, start func() error) error {
	if start == nil {
		return invalid("Missing launch callback.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		c, _, err := eligibility(ctx, tx, projectID, employeeID)
		if err != nil {
			return err
		}
		if c.ChannelID != channelID {
			return reject("ineligible", "Channel does not belong to the selected employee.")
		}
		var occupied int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM executions WHERE employee_id=? AND state NOT IN ('exited','failed','stopped')", employeeID).Scan(&occupied); err != nil {
			return err
		}
		if occupied != 0 {
			return reject("employee_busy", "A reserved execution requires its own admission ticket.")
		}
		return start()
	})
}

// WithAutomaticInput fences a single native write. Current work can continue on a
// disabled channel; only the bound execution and exact automation epoch may write.
func (s *Store) WithAutomaticInput(ctx context.Context, projectID, executionID, sessionID string, epoch int64, send func() error) error {
	if send == nil {
		return invalid("Missing input callback.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		o, err := ownerAt(ctx, tx, projectID, sessionID)
		if err != nil {
			return err
		}
		if o.ExecutionID != executionID || o.Epoch != epoch {
			return reject("revision_conflict", "Stale execution or owner epoch.")
		}
		if o.Owner != "automation" {
			return reject("human_owned", "Automatic input is suspended.")
		}
		var closed bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM executions WHERE project_id=? AND id=? AND state IN ('stop_requested','exited','failed','stopped'))", projectID, executionID).Scan(&closed); err != nil {
			return err
		}
		if closed {
			return reject("ineligible", "Automatic input is closed for this execution.")
		}
		return send()
	})
}

// WithGitPolicy serializes the project's controlled Git action with settings.update.
// The host checks the actual index and outgoing commit set under this policy.
func (s *Store) WithGitPolicy(ctx context.Context, apply func(allowUpload bool) error) error {
	if apply == nil {
		return invalid("Missing Git policy callback.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		var allowed bool
		if err := tx.QueryRowContext(ctx, "SELECT allow_upload FROM settings WHERE singleton=1").Scan(&allowed); err != nil {
			return err
		}
		return apply(allowed)
	})
}

func (s *Store) BindSession(ctx context.Context, b SessionBinding) error {
	if slices.Contains([]string{b.ProjectID, b.ExecutionID, b.EmployeeID, b.SessionID, b.RunnerID, b.ProviderScope, b.NativeID, b.UpstreamRef}, "") ||
		!slices.Contains([]string{"codex", "claude", "antigravity", "grokbot"}, b.Harness) {
		return invalid("Incomplete native execution binding.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		managed, bindErr := bindDomainRun(ctx, tx, b)
		if bindErr != nil {
			return bindErr
		}
		var err error
		if !managed {
			var occupied int
			if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM executions WHERE employee_id=? AND state NOT IN ('exited','failed','stopped')", b.EmployeeID).Scan(&occupied); err != nil {
				return err
			}
			if occupied != 0 {
				return reject("employee_busy", "Employee has another reserved execution.")
			}
			var scope, harness string
			err = tx.QueryRowContext(ctx, `SELECT CASE WHEN p.level='global' AND EXISTS(SELECT 1 FROM mvp_projects WHERE project_id=?)
				THEN ? ELSE coalesce(p.project_id,'') END,c.app_id FROM employees e JOIN positions p ON e.position_id=p.id
            JOIN channels c ON c.id=e.channel_id WHERE e.id=?`, b.ProjectID, b.ProjectID, b.EmployeeID).Scan(&scope, &harness)
			if errors.Is(err, sql.ErrNoRows) {
				return reject("not_found", "Unknown execution employee.")
			}
			if err != nil {
				return err
			}
			if scope != b.ProjectID || harness != b.Harness {
				return reject("ineligible", "Execution employee and native binding disagree.")
			}
		}
		var old SessionBinding
		var owner string
		var epoch int64
		err = tx.QueryRowContext(ctx, `SELECT project_id,execution_id,employee_id,runner_id,harness,provider_scope,native_id,upstream_ref,owner,epoch
            FROM session_owners WHERE session_id=?`, b.SessionID).Scan(&old.ProjectID, &old.ExecutionID, &old.EmployeeID, &old.RunnerID, &old.Harness, &old.ProviderScope, &old.NativeID, &old.UpstreamRef, &owner, &epoch)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			if b.PreviousExecutionID != "" {
				return reject("revision_conflict", "Previous binding is missing.")
			}
			epoch = 1
			owner = "automation"
			_, err = tx.ExecContext(ctx, "INSERT INTO session_owners VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)", b.SessionID, b.ProjectID, b.ExecutionID, b.EmployeeID, b.RunnerID, b.Harness, b.ProviderScope, b.NativeID, b.UpstreamRef, owner, epoch)
		case err != nil:
			return err
		default:
			if old.ProjectID != b.ProjectID || old.EmployeeID != b.EmployeeID || old.RunnerID != b.RunnerID || old.Harness != b.Harness || old.ProviderScope != b.ProviderScope || old.NativeID != b.NativeID {
				return reject("revision_conflict", "Stored native identity differs.")
			}
			if old.ExecutionID == b.ExecutionID {
				if old.UpstreamRef != b.UpstreamRef {
					return reject("revision_conflict", "Upstream run reference changed.")
				}
				return nil
			}
			if b.PreviousExecutionID != old.ExecutionID || owner != "automation" {
				return reject("revision_conflict", "Session is owned or bound to another run.")
			}
			epoch++
			_, err = tx.ExecContext(ctx, "UPDATE session_owners SET execution_id=?,upstream_ref=?,epoch=? WHERE session_id=?", b.ExecutionID, b.UpstreamRef, epoch, b.SessionID)
		}
		if err != nil {
			return err
		}
		session := object{"id": b.SessionID, "runner_id": b.RunnerID, "harness": b.Harness, "provider_scope": b.ProviderScope, "native_id": b.NativeID, "owner": owner, "owner_epoch": epoch}
		return appendLocal(ctx, tx, b.ProjectID, "bind:"+b.ExecutionID, "execution.started", "runner", b.RunnerID, object{
			"execution_id": b.ExecutionID, "session": session, "runner_id": b.RunnerID, "upstream_ref": b.UpstreamRef})
	})
}

func changeOwner(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a struct {
		Project string `json:"project_id"`
		Session string `json:"session_id"`
		Epoch   int64  `json:"expected_epoch"`
	}
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	if a.Epoch < 1 || a.Epoch >= 9007199254740991 {
		return "", invalid("Invalid owner epoch.")
	}
	o, err := ownerAt(ctx, tx, a.Project, a.Session)
	if err != nil {
		return "", err
	}
	if o.Epoch != a.Epoch {
		return "", reject("revision_conflict", "Owner epoch changed.")
	}
	from, to := "automation", "human"
	var pending any
	if r.Op == "session.handback" {
		from, to = "human", "reconciling"
		pending = r.ID
	}
	if o.Owner != from {
		return "", reject("revision_conflict", "Ownership transition is not available.")
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO owner_commands VALUES(?,?,?,?,?,?)", r.ID, a.Project, o.ExecutionID, a.Session, a.Epoch, r.Op)
	if err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, "UPDATE session_owners SET owner=?,epoch=epoch+1,pending_command=? WHERE session_id=?", to, pending, a.Session)
	if err != nil {
		return "", err
	}
	return a.Session, appendOwner(ctx, tx, o, to, r.ID, "user")
}
func appendOwner(ctx context.Context, tx *sql.Tx, o Ownership, owner, key, sourceKind string) error {
	epoch := o.Epoch + 1
	return appendLocal(ctx, tx, o.ProjectID, "owner:"+key+":"+strconv.FormatInt(epoch, 10), "session.owner", sourceKind, key, object{
		"session_id": o.SessionID, "owner": owner, "owner_epoch": epoch, "request_id": key})
}

func appendLocal(ctx context.Context, tx *sql.Tx, project, key, kind, sourceKind, sourceRef string, data any) error {
	b, err := json.Marshal(data)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	return appendFact(ctx, tx, kind, Fact{ProjectID: project, EventID: key, SourceKind: sourceKind, SourceRef: sourceRef, OccurredAt: &now, Data: b})
}
func wireTime(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.UTC().Format(time.RFC3339Nano)
}
func appendFact(ctx context.Context, tx *sql.Tx, kind string, f Fact) error {
	if err := validFactTime(f); err != nil {
		return err
	}
	var seq int64
	if err := tx.QueryRowContext(ctx, "SELECT coalesce(max(seq),0)+1 FROM events WHERE project_id=?", f.ProjectID).Scan(&seq); err != nil {
		return err
	}
	e := object{"version": contractVersion, "kind": "event", "project_id": f.ProjectID, "event_id": f.EventID, "seq": seq, "event": kind, "occurred_at": wireTime(f.OccurredAt), "recorded_at": time.Now().UTC().Format(time.RFC3339Nano), "source": source{f.SourceKind, f.SourceRef}, "data": f.Data}
	if f.SourceOffset != "" {
		e["source_offset"] = f.SourceOffset
	}
	if f.TimeBasis != "" {
		e["time_basis"] = f.TimeBasis
	}
	raw, err := json.Marshal(e)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO events VALUES(?,?,?,?)", f.ProjectID, seq, f.EventID, string(raw))
	return err
}

// knownFact compares the source and payload, excluding the database-assigned cursor and receipt time.
func knownFact(ctx context.Context, tx *sql.Tx, kind string, f Fact) (bool, error) {
	var saved []byte
	err := tx.QueryRowContext(ctx, "SELECT body FROM events WHERE project_id=? AND event_id=?", f.ProjectID, f.EventID).Scan(&saved)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var got struct {
		Event        string          `json:"event"`
		Source       source          `json:"source"`
		OccurredAt   *time.Time      `json:"occurred_at"`
		Data         json.RawMessage `json:"data"`
		SourceOffset string          `json:"source_offset"`
		TimeBasis    string          `json:"time_basis"`
	}
	if err := json.Unmarshal(saved, &got); err != nil {
		return false, err
	}
	normalize := func(raw json.RawMessage) ([]byte, error) {
		var data any
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(&data); err != nil {
			return nil, err
		}
		return json.Marshal(data)
	}
	one, err := normalize(got.Data)
	if err != nil {
		return false, err
	}
	two, err := normalize(f.Data)
	if err != nil {
		return false, err
	}
	if got.Event != kind || got.Source != (source{f.SourceKind, f.SourceRef}) || !bytes.Equal(one, two) {
		return false, reject("idempotency_conflict", "Event identity already identifies a different observation.")
	}
	if f.reuseDeliveryFailureTime {
		return true, nil
	}
	legacyBasis := f.allowLegacyFailureBasis && got.TimeBasis == "" && f.TimeBasis == "host_confirmed" && f.SourceOffset == ""
	if wireTime(got.OccurredAt) != wireTime(f.OccurredAt) || got.SourceOffset != f.SourceOffset || got.TimeBasis != f.TimeBasis && !legacyBasis {
		return false, reject("idempotency_conflict", "Event identity already identifies a different observation.")
	}
	return true, nil
}
