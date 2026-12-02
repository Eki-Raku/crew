package domain

import (
	"context"
	"database/sql"
)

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
