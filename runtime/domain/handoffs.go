package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
)

type handoff struct {
	From       string     `json:"from_execution_id"`
	To         string     `json:"to_employee_id"`
	Objective  versionRef `json:"objective"`
	Workspace  string     `json:"workspace_id"`
	Progress   string     `json:"progress"`
	Artifacts  []artifact `json:"artifacts"`
	Evidence   []evidence `json:"evidence"`
	Remaining  []string   `json:"remaining"`
	OldSession *string    `json:"old_session_id"`
}

func taskArtifacts(ctx context.Context, tx *sql.Tx, t task) ([]artifact, error) {
	result := append([]artifact{}, t.Inputs...)
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT a.locator,a.version FROM artifacts a JOIN executions e ON e.id=a.execution_id WHERE e.project_id=? AND e.task_id=? ORDER BY a.locator,a.version`, t.Project, t.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var a artifact
		if err = rows.Scan(&a.Locator, &a.Version); err != nil {
			return nil, err
		}
		if !slices.Contains(result, a) {
			result = append(result, a)
		}
	}
	return result, rows.Err()
}

func makeHandoff(ctx context.Context, tx *sql.Tx, t task, from execution, to string) (handoff, error) {
	h := handoff{From: from.ID, To: to, Objective: t.Objective, Workspace: t.Workspace.ID, Progress: t.State, OldSession: from.Session, Remaining: []string{}, Evidence: []evidence{}}
	var err error
	h.Artifacts, err = taskArtifacts(ctx, tx, t)
	if err != nil {
		return h, err
	}
	var latest string
	err = tx.QueryRowContext(ctx, `SELECT json_extract(body,'$.data.detail') FROM events WHERE project_id=? AND json_extract(body,'$.event')='execution.state' AND json_extract(body,'$.data.execution_id')=? ORDER BY seq DESC LIMIT 1`, t.Project, from.ID).Scan(&latest)
	if err == nil {
		h.Progress = latest
	} else if !errors.Is(err, sql.ErrNoRows) {
		return h, err
	}
	for _, st := range t.Steps {
		if st.State != "succeeded" {
			h.Remaining = append(h.Remaining, st.ID)
		}
		h.Evidence = append(h.Evidence, st.Evidence...)
	}
	for _, round := range t.Rework {
		h.Evidence = append(h.Evidence, round.Acceptance.Evidence...)
	}
	rows, err := tx.QueryContext(ctx, `SELECT proof.value FROM events ev
        JOIN executions e ON e.id=json_extract(ev.body,'$.data.execution_id') AND e.project_id=ev.project_id
        JOIN json_each(ev.body,'$.data.evidence') proof
        WHERE e.project_id=? AND e.task_id=? AND json_extract(ev.body,'$.event')='execution.state'
        ORDER BY ev.seq, proof.key`, t.Project, t.ID)
	if err != nil {
		return h, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		var entry evidence
		if err = rows.Scan(&raw); err != nil {
			return h, err
		}
		if err = json.Unmarshal(raw, &entry); err != nil {
			return h, err
		}
		if !slices.Contains(h.Evidence, entry) {
			h.Evidence = append(h.Evidence, entry)
		}
	}
	return h, rows.Err()
}

func savedHandoff(ctx context.Context, tx *sql.Tx, t task, from, to string) (handoff, string, error) {
	var h handoff
	var key string
	var raw []byte
	err := tx.QueryRowContext(ctx, `SELECT event_id,json_extract(body,'$.data') FROM events WHERE project_id=? AND json_extract(body,'$.event')='handoff.recorded'
        AND json_extract(body,'$.data.from_execution_id')=? AND json_extract(body,'$.data.to_employee_id')=?
        AND json_extract(body,'$.data.objective.id')=? AND json_extract(body,'$.data.objective.revision')=? ORDER BY seq DESC LIMIT 1`, t.Project, from, to, t.Objective.ID, t.Objective.Revision).Scan(&key, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return h, "", nil
	}
	if err == nil {
		err = json.Unmarshal(raw, &h)
	}
	return h, key, err
}

func persistHandoff(ctx context.Context, tx *sql.Tx, p, key string, h handoff) error {
	if err := saveMaterial(ctx, tx, p, "local", "handoff", key, 1, h); err != nil {
		return err
	}
	return appendLocal(ctx, tx, p, key, "handoff.recorded", "coordinator", key, h)
}

func recordHandoff(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a struct {
		Project string  `json:"project_id"`
		H       handoff `json:"handoff"`
	}
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	h := a.H
	from, err := runByID(ctx, tx, a.Project, h.From)
	if err != nil {
		return "", err
	}
	t, err := taskByID(ctx, tx, a.Project, from.Task)
	if err != nil {
		return "", err
	}
	if h.Objective != t.Objective || h.Workspace != t.Workspace.ID || !sameJSON(h.OldSession, from.Session) {
		return "", conflict("Handoff does not match the current task, workspace and original session.")
	}
	if err = employeeScope(ctx, tx, h.To, a.Project); err != nil {
		return "", err
	}
	known, err := makeHandoff(ctx, tx, t, from, h.To)
	if err != nil {
		return "", err
	}
	for _, v := range h.Artifacts {
		if !slices.Contains(known.Artifacts, v) {
			return "", conflict("Handoff artifact version does not belong to the task.")
		}
	}
	for _, entry := range h.Evidence {
		if !slices.Contains(known.Evidence, entry) {
			return "", conflict("Handoff evidence must match an original receipt for this task.")
		}
	}
	return h.From, persistHandoff(ctx, tx, a.Project, eventKey("handoff", r.ID), h)
}

// Internally link successive executions for changed runtime-bound settings even
// when the caller has no previous run ID on the first attempt of the next step.
func dispatchHandoff(ctx context.Context, tx *sql.Tx, t task, a *dispatchArgs, c config, b ChannelBinding, quotaFrom string) (json.RawMessage, bool, error) {
	var prev execution
	var err error
	if a.Previous != nil {
		prev, err = runByID(ctx, tx, t.Project, *a.Previous)
		if err != nil {
			return nil, false, err
		}
		if prev.Task != t.ID || !terminal(prev.State) {
			return nil, false, conflict("Previous execution is unrelated or still active.")
		}
	} else {
		prev, err = fetchJSON[execution](ctx, tx, "SELECT body FROM executions WHERE project_id=? AND task_id=? AND employee_id=? ORDER BY rowid DESC LIMIT 1", t.Project, t.ID, a.Employee)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, false, nil
		}
		if err != nil {
			return nil, false, err
		}
	}
	previousAttempt := prev.ID
	if quotaFrom != "" && quotaFrom != previousAttempt {
		prev, err = runByID(ctx, tx, t.Project, quotaFrom)
		if err != nil {
			return nil, false, err
		}
		if prev.Task != t.ID || !terminal(prev.State) {
			return nil, false, conflict("Quota recovery source is not settled for this task.")
		}
	}
	h, key, err := savedHandoff(ctx, tx, t, prev.ID, a.Employee)
	if err != nil {
		return nil, false, err
	}
	changed := prev.Employee == a.Employee && (prev.Config.Model != c.Model || prev.Config.Harness != c.Harness || prev.Config.ChannelID != c.ChannelID || prev.ChannelRevision != b.Revision)
	if key == "" && !changed {
		return nil, false, nil
	}
	if !terminal(prev.State) {
		return nil, false, conflict("Reconcile the original execution before accepting its handoff.")
	}
	if key == "" {
		h, err = makeHandoff(ctx, tx, t, prev, a.Employee)
		if err != nil {
			return nil, false, err
		}
		if err = persistHandoff(ctx, tx, t.Project, eventKey("config-handoff", prev.ID, a.Run), h); err != nil {
			return nil, false, err
		}
	}
	a.Previous = &previousAttempt
	auto := key == quotaHandoffKey(t, prev.ID, a.Employee)
	if auto {
		if err = allowQuotaHandoff(ctx, tx, prev.ID, b, c.Model); err != nil {
			return nil, false, err
		}
	}
	raw, err := json.Marshal(h)
	return raw, auto, err
}
