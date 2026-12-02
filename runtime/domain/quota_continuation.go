package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// QuotaExitReceipt identifies a durable source_exit_observed from an independent
// host. NativeID is the provider's ID, SessionID the bound Crew session ID.
type QuotaExitReceipt struct {
	ProjectID, ExecutionID, SessionID, NativeID, RunnerID, ReceiptID string
	ObservedAt                                                       time.Time
}

// ReserveQuotaContinuation replays a confirmed native exit. Empty means wait.
// Closing the original run and reserving its successor commit together. Only
// the independent host may launch the returned ID, using the normal claim.
func (s *Store) ReserveQuotaContinuation(ctx context.Context, exit QuotaExitReceipt) (string, error) {
	if exit.ReceiptID != "source_exit_observed" || exit.SessionID == "" || exit.NativeID == "" || exit.RunnerID == "" || exit.ObservedAt.IsZero() || exit.ObservedAt.After(time.Now()) {
		return "", invalid("A confirmed, timed native process exit is required.")
	}
	var next string
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, exit.ProjectID, exit.ExecutionID)
		if err != nil {
			return err
		}
		if e.Session == nil || *e.Session != exit.SessionID || e.Runner == nil || *e.Runner != exit.RunnerID {
			return conflict("Native exit differs from the original execution binding.")
		}
		var native string
		if err = tx.QueryRowContext(ctx, `SELECT json_extract(body,'$.data.session.native_id') FROM events WHERE project_id=? AND event_id=? AND json_extract(body,'$.event')='execution.started'`, e.Project, "bind:"+e.ID).Scan(&native); err != nil {
			return err
		}
		var launched string
		if err = tx.QueryRowContext(ctx, "SELECT json_extract(body,'$.occurred_at') FROM events WHERE project_id=? AND event_id=?", e.Project, eventKey("launch", e.ID)).Scan(&launched); err != nil {
			return err
		}
		if instantKey(exit.ObservedAt.UTC().Format(time.RFC3339Nano)) < instantKey(launched) {
			return conflict("Native exit predates its execution launch.")
		}
		if native != exit.NativeID {
			return conflict("Native exit identifies another provider session.")
		}
		stamp := exit.ObservedAt.UTC().Format(time.RFC3339Nano)
		var recorded string
		var successor sql.NullString
		err = tx.QueryRowContext(ctx, "SELECT exit_time,successor FROM quota_exits WHERE execution_id=?", e.ID).Scan(&recorded, &successor)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil {
			if recorded != stamp {
				return reject("idempotency_conflict", "The process exit differs from its original receipt.")
			}
			if successor.Valid {
				next, err = s.reconcileQuotaSuccessor(ctx, tx, e, successor.String)
				return err
			}
		}
		if e.State != "waiting_quota" {
			return nil
		}
		if errors.Is(err, sql.ErrNoRows) {
			if _, err = tx.ExecContext(ctx, "INSERT INTO quota_exits(execution_id,exit_time) VALUES(?,?)", e.ID, stamp); err != nil {
				return err
			}
		}
		if err = automaticSession(ctx, tx, e); err != nil {
			var f *failure
			if errors.As(err, &f) && f.Code == "human_owned" {
				return nil
			}
			return err
		}
		status, err := executionQuota(ctx, tx, e.ID)
		if err != nil {
			return err
		}
		var to string
		switch status {
		case "available":
			to = e.Employee
		case "exhausted":
			to, err = chooseQuotaHandoff(ctx, tx, e, nil)
			if err != nil {
				return err
			}
		}
		if to == "" {
			return nil
		}
		c, _, ready, err := readyQuotaEmployee(ctx, tx, e.Project, to)
		if err != nil || !ready {
			return err
		}
		t, err := taskByID(ctx, tx, e.Project, e.Task)
		if err != nil {
			return err
		}
		st := findStep(&t, e.Step.ID)
		if t.Objective.ID != e.Objective.ID || t.State != "waiting" || st == nil || st.Revision != e.Step.Revision || st.Execution == nil || *st.Execution != e.ID {
			return nil
		}
		e.State = "exited"
		e.Confirmed = &stamp
		if err = saveRun(ctx, tx, e); err != nil {
			return err
		}
		if err = appendLocal(ctx, tx, e.Project, eventKey("quota-exit", e.ID), "execution.state", "runner", exit.RunnerID, object{"execution_id": e.ID, "state": "exited", "detail": "Native quota-denied process exit confirmed by " + exit.ReceiptID + " at " + stamp + ".", "evidence": []evidence{}}); err != nil {
			return err
		}
		next, err = s.reserveAfterQuotaExit(ctx, tx, t, e, e, to, c.Revision)
		return err
	})
	if err != nil {
		return "", err
	}
	return next, nil
}

func automaticSession(ctx context.Context, tx *sql.Tx, e execution) error {
	if e.Session == nil {
		return conflict("No original session is bound.")
	}
	o, err := ownerAt(ctx, tx, e.Project, *e.Session)
	if err != nil {
		return err
	}
	if o.Owner != "automation" || o.ExecutionID != e.ID {
		return reject("human_owned", "Original native session is no longer available for automatic continuation.")
	}
	return nil
}

// Ownership and capacity may change between reserving and launching.
func checkContinuationStart(ctx context.Context, tx *sql.Tx, e execution, b ChannelBinding) error {
	var from string
	err := tx.QueryRowContext(ctx, "SELECT execution_id FROM quota_exits WHERE successor=?", e.ID).Scan(&from)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	old, err := runByID(ctx, tx, e.Project, from)
	if err != nil {
		return err
	}
	if err = automaticSession(ctx, tx, old); err != nil {
		return err
	}
	if old.Employee != e.Employee {
		return allowQuotaHandoff(ctx, tx, old.ID, b, e.Config.Model)
	}
	origin, err := executionQuota(ctx, tx, old.ID)
	if err != nil {
		return err
	}
	_, capacity, err := quotaAt(ctx, tx, b, e.Config.Model)
	if err == nil && (capacity != "available" || origin != "available") {
		return reject("ineligible", "Continuation requires confirmed channel capacity.")
	}
	return err
}

// A policy edit cannot change the employee pinned to an earlier reservation.
// Once the original capacity returns, supersede only a provably unstarted
// replacement. The historical replacement and its execution ID remain intact.
func (s *Store) reconcileQuotaSuccessor(ctx context.Context, tx *sql.Tx, old execution, successor string) (string, error) {
	pending, err := runByID(ctx, tx, old.Project, successor)
	if err != nil {
		return "", err
	}
	if pending.State == "stop_requested" || pending.State == "stopped" {
		return "", nil
	}
	if pending.State != "reserved" && pending.State != "failed" {
		return successor, nil
	}
	var attempted, requestedStop bool
	var policy string
	err = tx.QueryRowContext(ctx, `SELECT launch_attempted,(SELECT quota_policy FROM settings WHERE singleton=1),
        EXISTS(SELECT 1 FROM events WHERE project_id=? AND json_extract(body,'$.event')='execution.state'
        AND json_extract(body,'$.data.execution_id')=? AND json_extract(body,'$.data.state')='stop_requested')
        FROM executions WHERE id=?`, old.Project, pending.ID, pending.ID).Scan(&attempted, &policy, &requestedStop)
	if err != nil {
		return "", err
	}
	if requestedStop {
		return "", nil
	}
	if attempted {
		return successor, nil
	}
	if err = automaticSession(ctx, tx, old); err != nil {
		var f *failure
		if errors.As(err, &f) && f.Code == "human_owned" {
			return "", nil
		}
		return "", err
	}
	origin, err := executionQuota(ctx, tx, old.ID)
	if err != nil {
		return "", err
	}
	if pending.Employee == old.Employee || origin != "available" {
		if pending.Employee == old.Employee && origin == "available" ||
			pending.Employee != old.Employee && policy == "find_employee" && origin == "exhausted" {
			c, rev, ready, err := readyQuotaEmployee(ctx, tx, old.Project, pending.Employee)
			if err != nil || !ready || c != pending.Config || rev != pending.ChannelRevision {
				return "", err
			}
			return pending.ID, nil
		}
		return "", nil
	}
	c, _, ready, err := readyQuotaEmployee(ctx, tx, old.Project, old.Employee)
	if err != nil || !ready {
		return "", err
	}
	var busy bool
	if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM executions WHERE employee_id=? AND state NOT IN ('exited','failed','stopped'))", old.Employee).Scan(&busy); err != nil || busy {
		return "", err
	}
	t, err := taskByID(ctx, tx, old.Project, old.Task)
	if err != nil {
		return "", err
	}
	st := findStep(&t, pending.Step.ID)
	if t.State == "stopped" || t.State == "completed" || st == nil || st.Revision != pending.Step.Revision || st.Execution == nil || *st.Execution != pending.ID || (st.State != "pending" && st.State != "claimed" && st.State != "failed") {
		return "", nil
	}
	if !terminal(pending.State) {
		at := time.Now().UTC().Format(time.RFC3339Nano)
		pending.State = "stopped"
		pending.Confirmed = &at
		if err = saveRun(ctx, tx, pending); err != nil {
			return "", err
		}
		if err = appendLocal(ctx, tx, old.Project, eventKey("quota-superseded", pending.ID), "execution.state", "coordinator", pending.ID, object{"execution_id": pending.ID, "state": "stopped", "detail": "Unstarted replacement released after the user selected wait and the original channel recovered.", "evidence": []evidence{}}); err != nil {
			return "", err
		}
	}
	return s.reserveAfterQuotaExit(ctx, tx, t, old, pending, old.Employee, c.Revision)
}

func (s *Store) reserveAfterQuotaExit(ctx context.Context, tx *sql.Tx, t task, origin, previous execution, to string, revision int) (string, error) {
	if _, key, err := savedHandoff(ctx, tx, t, origin.ID, to); err != nil {
		return "", err
	} else if key == "" {
		h, err := makeHandoff(ctx, tx, t, origin, to)
		if err != nil {
			return "", err
		}
		if err = persistHandoff(ctx, tx, t.Project, eventKey("quota-recovery", origin.ID, previous.ID, to), h); err != nil {
			return "", err
		}
	}
	st := findStep(&t, previous.Step.ID)
	st.State = "failed"
	t.State = "blocked"
	if err := saveTask(ctx, tx, t); err != nil {
		return "", err
	}
	nextID := "quota-" + hash([]byte(previous.ID))
	args := dispatchArgs{Project: t.Project, Run: nextID, Task: t.ID, Step: previous.Step, Employee: to, ConfigRevision: revision, Objective: t.Objective, Previous: &previous.ID}
	data, err := json.Marshal(args)
	if err != nil {
		return "", err
	}
	if _, err = s.reserve(ctx, tx, request{ID: eventKey("quota-reserve", previous.ID), Op: "execution.dispatch", Data: data}, origin.ID); err != nil {
		return "", err
	}
	_, err = tx.ExecContext(ctx, "UPDATE quota_exits SET successor=? WHERE execution_id=?", nextID, origin.ID)
	return nextID, err
}

func readyQuotaEmployee(ctx context.Context, tx *sql.Tx, project, employee string) (config, int, bool, error) {
	c, b, err := eligibility(ctx, tx, project, employee)
	if err != nil {
		var f *failure
		if errors.As(err, &f) && (f.Code == "ineligible" || f.Code == "unavailable") {
			return c, 0, false, nil
		}
		return c, 0, false, err
	}
	_, status, err := quotaAt(ctx, tx, b, c.Model)
	return c, b.Revision, status == "available", err
}
