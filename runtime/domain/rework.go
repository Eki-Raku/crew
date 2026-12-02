package domain

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

type reworkRound struct {
	Decision   string     `json:"decision_event_id"`
	Objective  versionRef `json:"objective"`
	Work       step       `json:"work_step"`
	Acceptance step       `json:"acceptance_step"`
}

// StepReceipt looks up the immutable decision even after a newer step revision
// has replaced it in the current task. Event IDs are scoped to their project.
func (s *Store) StepReceipt(ctx context.Context, projectID, eventID string) (Fact, bool, error) {
	f := Fact{ProjectID: projectID, EventID: eventID}
	var data []byte
	var at *string
	err := s.db.QueryRowContext(ctx, `SELECT json_extract(body,'$.source.kind'),json_extract(body,'$.source.ref'),json_extract(body,'$.occurred_at'),json_extract(body,'$.data') FROM events WHERE project_id=? AND event_id=? AND json_extract(body,'$.event')='step.recorded'`, projectID, eventID).Scan(&f.SourceKind, &f.SourceRef, &at, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return f, false, nil
	}
	if err != nil {
		return f, false, err
	}
	if at != nil {
		v, err := time.Parse(time.RFC3339Nano, *at)
		if err != nil {
			return f, false, err
		}
		f.OccurredAt = &v
	}
	f.Data = data
	return f, true, nil
}

func userReturned(st step) bool {
	return st.Kind == "acceptance" && st.State == "failed" && slices.ContainsFunc(st.Evidence, func(e evidence) bool { return e.Source.Kind == "user" })
}

// Invalidate precisely the producer of the reviewed candidate and every step
// depending on it. Independent work and its immutable receipts stay usable.
func reopenWork(t *task, failed step, eventID string, candidateRun string) error {
	if failed.Input == nil {
		return invalid("Returned work must identify the reviewed candidate.")
	}
	foundUserFailure := false
	for _, e := range failed.Evidence {
		if e.Source.Kind != "user" {
			continue
		}
		if e.Outcome != "failed" || e.Artifact != *failed.Input || strings.TrimSpace(e.Summary) == "" || strings.TrimSpace(e.Source.Ref) == "" {
			return invalid("User rejection requires the concrete missing item and the reviewed version.")
		}
		foundUserFailure = true
	}
	if !foundUserFailure {
		return invalid("Missing user rejection evidence.")
	}
	var producer *step
	for _, id := range failed.Depends {
		d := findStep(t, id)
		if d == nil || d.Kind != "work" || d.State != "succeeded" || d.Execution == nil || d.Output == nil || *d.Output != *failed.Input || (candidateRun != "" && *d.Execution != candidateRun) {
			continue
		}
		if producer != nil {
			return conflict("Identify the exact producing execution for this candidate.")
		}
		producer = d
	}
	if producer == nil {
		return conflict("Rejected candidate differs from the current work output.")
	}
	round := reworkRound{Decision: eventID, Objective: t.Objective, Work: *producer, Acceptance: failed}
	affected := map[string]bool{producer.ID: true}
	for added := true; added; {
		added = false
		for _, s := range t.Steps {
			if !affected[s.ID] && slices.ContainsFunc(s.Depends, func(dep string) bool { return affected[dep] }) {
				affected[s.ID] = true
				added = true
			}
		}
	}
	for i, st := range t.Steps {
		if affected[st.ID] {
			t.Steps[i] = step{ID: st.ID, Kind: st.Kind, Revision: st.Revision + 1, Depends: st.Depends, State: "pending", Evidence: []evidence{}}
		}
	}
	t.Rework = append(t.Rework, round)
	t.State = "running"
	return nil
}

func (t task) stepInstructions(st step) string {
	var out strings.Builder
	out.WriteString(t.Instructions)
	for _, r := range t.Rework {
		if r.Objective != t.Objective || (st.ID != r.Work.ID && st.ID != r.Acceptance.ID) {
			continue
		}
		for _, e := range r.Acceptance.Evidence {
			if e.Source.Kind == "user" && e.Outcome == "failed" {
				fmt.Fprintf(&out, "\n\n用户退回 %s（%s），需要修正：%s", e.Artifact.Locator, e.Artifact.Version, e.Summary)
			}
		}
	}
	return out.String()
}

func persistRework(ctx context.Context, tx *sql.Tx, t task, failed step, f Fact, candidateRun string) error {
	if err := reopenWork(&t, failed, f.EventID, candidateRun); err != nil {
		return err
	}
	if err := saveTask(ctx, tx, t); err != nil {
		return err
	}
	return appendLocal(ctx, tx, t.Project, eventKey("task-reopened", f.EventID), "task.state", f.SourceKind, f.SourceRef, object{"task_id": t.ID, "objective": t.Objective, "state": t.State, "evidence": failed.Evidence})
}
