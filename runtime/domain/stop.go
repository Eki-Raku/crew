package domain

import (
	"context"
	"database/sql"
	"errors"
)

// ErrStoppedBeforeLaunch identifies a user stop that prevented the native
// launch. The host still records the terminal outcome for this execution.
var ErrStoppedBeforeLaunch = errors.New("user stopped execution before launch")

// Only the caller that just consumed the unique launch attempt knows its
// callback has not run yet. A later observer must treat that attempt as unknown.
func launchDenial(ctx context.Context, tx *sql.Tx, e execution, ownsUnusedAttempt bool, fallback error) error {
	if e.State != "stop_requested" && e.State != "stopped" {
		return fallback
	}
	var proven bool
	err := tx.QueryRowContext(ctx, `SELECT (launch_attempted=0 OR ?) AND EXISTS
		(SELECT 1 FROM events WHERE project_id=? AND json_extract(body,'$.event')='execution.state'
		AND json_extract(body,'$.source.kind')='user' AND json_extract(body,'$.data.execution_id')=?
		AND json_extract(body,'$.data.state')='stop_requested') FROM executions WHERE id=?`,
		ownsUnusedAttempt, e.Project, e.ID, e.ID).Scan(&proven)
	if err != nil {
		return err
	}
	if proven {
		return errors.Join(ErrStoppedBeforeLaunch, fallback)
	}
	return fallback
}

// A stop receipt acknowledges the user's request. Only the host can report
// that the original process has exited. A completed run keeps its outcome.
func requestStop(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a struct {
		Project string `json:"project_id"`
		Run     string `json:"execution_id"`
	}
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	e, err := runByID(ctx, tx, a.Project, a.Run)
	if err != nil {
		return "", err
	}
	if terminal(e.State) || e.State == "stop_requested" {
		return e.ID, nil
	}
	e.State = "stop_requested"
	if err = saveRun(ctx, tx, e); err != nil {
		return "", err
	}
	return e.ID, appendLocal(ctx, tx, e.Project, eventKey("execution.stop", r.ID), "execution.state", "user", r.ID, object{"execution_id": e.ID, "state": e.State, "detail": "User requested this execution to stop.", "evidence": []evidence{}})
}
