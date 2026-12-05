package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"time"
)

func (s *Store) recordWorkFact(ctx context.Context, kind string, f Fact, replay func(*sql.Tx) error, apply func(*sql.Tx) error) error {
	if err := validFact(f, "runner", "native"); err != nil {
		return err
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		seen, err := knownFact(ctx, tx, kind, f)
		if err != nil {
			return err
		}
		if seen {
			if replay != nil {
				return replay(tx)
			}
			return nil
		}
		if err = appendFact(ctx, tx, kind, f); err != nil {
			return err
		}
		return apply(tx)
	})
}

// The start event preserves the original native identity even if its session
// was later reused for another run. A runner fact must match this run's claim.
func verifyRunSource(ctx context.Context, tx *sql.Tx, e execution, f Fact) error {
	if f.SourceKind == "runner" && e.Runner != nil && *e.Runner == f.SourceRef {
		return nil
	}
	if f.SourceKind == "native" && e.Session != nil {
		var n int
		err := tx.QueryRowContext(ctx, `SELECT count(*) FROM events WHERE project_id=? AND event_id=?
		  AND json_extract(body,'$.event')='execution.started'
		  AND ? IN (json_extract(body,'$.data.session.native_id'),json_extract(body,'$.data.upstream_ref'),json_extract(body,'$.data.session.id'))`,
			e.Project, "bind:"+e.ID, f.SourceRef).Scan(&n)
		if err != nil {
			return err
		}
		if n == 1 {
			return nil
		}
	}
	return conflict("Receipt source does not match the bound runner or native execution.")
}

// RecordDeliveryFailure retains the time from the first registration of a
// rejected delivery. A live host may observe the rejection at a different time
// from a later replay of the same delivery and archived evidence.
func (s *Store) RecordDeliveryFailure(ctx context.Context, f Fact) error {
	f.reuseDeliveryFailureTime = true
	return s.RecordExecutionState(ctx, f)
}

// RecordLegacyJournalFailure can classify a clocked host journal on first
// import without changing a receipt committed before time_basis existed.
func (s *Store) RecordLegacyJournalFailure(ctx context.Context, f Fact) error {
	f.allowLegacyFailureBasis = true
	return s.RecordExecutionState(ctx, f)
}

func (s *Store) RecordExecutionState(ctx context.Context, f Fact) error {
	var a struct {
		Run      string     `json:"execution_id"`
		State    string     `json:"state"`
		Detail   string     `json:"detail"`
		Evidence []evidence `json:"evidence"`
	}
	if err := decode(f.Data, &a); err != nil {
		return err
	}
	if (f.reuseDeliveryFailureTime || f.allowLegacyFailureBasis) && a.State != "failed" {
		return invalid("Failure replay requires a failed state.")
	}
	return s.recordWorkFact(ctx, "execution.state", f, nil, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, f.ProjectID, a.Run)
		if err != nil {
			return err
		}
		// A trusted host may close an unclaimed reservation without a native
		// receipt. The store itself knows its launch boundary was never entered.
		unstartedClose := (e.State == "reserved" || e.State == "stop_requested") && e.Runner == nil && f.SourceKind == "runner" && (a.State == "failed" || a.State == "stopped")
		if !unstartedClose {
			if err = verifyRunSource(ctx, tx, e, f); err != nil {
				return err
			}
		}
		if e.State == "stop_requested" && !terminal(a.State) {
			return conflict("A pending stop can only be settled with a terminal receipt.")
		}
		if terminal(e.State) || !slices.Contains([]string{"running", "waiting_input", "waiting_quota", "stop_requested", "exited", "failed", "stopped", "unknown"}, a.State) {
			return conflict("Unexpected run state transition.")
		}
		if a.State != "failed" && a.State != "stopped" && a.State != "unknown" {
			var attempted bool
			if err = tx.QueryRowContext(ctx, "SELECT launch_attempted FROM executions WHERE id=?", e.ID).Scan(&attempted); err != nil {
				return err
			}
			if !attempted {
				return conflict("Run has not entered the launch boundary.")
			}
		}
		if a.State == "running" {
			var exited bool
			if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM quota_exits WHERE execution_id=?)", e.ID).Scan(&exited); err != nil {
				return err
			}
			if exited {
				return conflict("The confirmed native exit requires a new execution.")
			}
		}
		if a.State == "waiting_quota" || e.State == "waiting_quota" && a.State == "running" {
			quota, err := executionQuota(ctx, tx, e.ID)
			if err != nil {
				return err
			}
			if (a.State == "waiting_quota" && quota != "exhausted") || (a.State == "running" && quota != "available") {
				return conflict("Quota transition needs a matching confirmed resource observation.")
			}
		}
		if err = registerEvidence(ctx, tx, e.Project, a.Evidence); err != nil {
			return err
		}
		at := time.Now().UTC().Format(time.RFC3339Nano)
		e.Confirmed = &at
		e.State = a.State
		if err = saveRun(ctx, tx, e); err != nil {
			return err
		}
		t, err := taskByID(ctx, tx, e.Project, e.Task)
		if err != nil {
			return err
		}
		st := findStep(&t, e.Step.ID)
		if st == nil || st.Execution == nil || *st.Execution != e.ID || (st.State != "claimed" && !(st.Kind == "merge" && st.State == "pending")) {
			return nil
		}
		switch e.State {
		case "failed", "stopped":
			st.State = "failed"
			t.State = "blocked"
		case "waiting_input", "waiting_quota", "unknown":
			t.State = "waiting"
		case "exited":
			t.State = "awaiting_acceptance"
		case "running":
			t.State = "running"
		}
		if e.State == "waiting_quota" {
			if _, err = chooseQuotaHandoff(ctx, tx, e, nil); err != nil {
				return err
			}
		}
		return saveTask(ctx, tx, t)
	})
}

func matchesArtifact(items []evidence, a *artifact, passed bool) bool {
	if a == nil {
		return false
	}
	return slices.ContainsFunc(items, func(e evidence) bool {
		return e.Artifact == *a && (e.Outcome == "passed" || (!passed && e.Outcome == "observed"))
	})
}
func validateOutcome(ctx context.Context, tx *sql.Tx, t task, e execution, st step) error {
	if d := t.GitDelivery; d != nil {
		source := "git:" + *t.Workspace.Branch + ":" + d.Artifact
		target := "git:" + *t.Workspace.Target + ":" + d.Artifact
		switch st.Kind {
		case "work":
			if st.Output == nil || st.Output.Locator != source {
				return conflict("Git output differs from the assigned work branch or expected artifact.")
			}
		case "review", "acceptance":
			if st.Input == nil || st.Input.Locator != source {
				return conflict("Git sign-off differs from the assigned candidate artifact.")
			}
		case "merge":
			if st.Input == nil || st.Input.Locator != source || st.Output == nil || st.Output.Locator != target || st.TargetBefore == nil || st.TargetBefore.Locator != "git:"+*t.Workspace.Target {
				return conflict("Git merge receipt differs from the assigned branches or expected artifact.")
			}
		case "verify_target":
			if st.Input == nil || st.Input.Locator != target {
				return conflict("Verify the artifact on the assigned Git target.")
			}
		}
	}
	if len(st.Evidence) == 0 {
		return invalid("A successful delivery must identify verified evidence.")
	}
	if st.Kind == "work" || st.Kind == "merge" {
		if st.Output == nil {
			return invalid("Work and merge need a versioned output.")
		}
		var n int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM artifacts WHERE project_id=? AND execution_id=? AND locator=? AND version=?", t.Project, e.ID, st.Output.Locator, st.Output.Version).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return reject("not_found", "Delivered output has not been registered against the execution.")
		}
		if !matchesArtifact(st.Evidence, st.Output, false) {
			return invalid("Evidence must describe the delivered output version.")
		}
	}
	if st.Kind == "work" {
		for _, r := range t.Rework {
			if r.Objective == t.Objective && r.Work.ID == st.ID && r.Work.Output != nil && r.Work.Output.Version == st.Output.Version {
				return conflict("Provide a new artifact version after rejection.")
			}
		}
		return nil
	}
	if st.Input == nil {
		return invalid("Signed step needs a versioned candidate.")
	}
	if st.Kind != "merge" && !matchesArtifact(st.Evidence, st.Input, true) {
		return invalid("Passed evidence must cover the candidate version.")
	}
	if st.Kind == "merge" && st.TargetBefore == nil {
		return invalid("Merge needs the original target reference.")
	}
	matched := slices.Contains(t.Inputs, *st.Input)
	directOutput, matchedOutput := false, false
	for _, id := range st.Depends {
		d := findStep(&t, id)
		if d == nil || d.State != "succeeded" {
			return conflict("A step dependency changed.")
		}
		if d.Output != nil {
			directOutput = true
			if *d.Output == *st.Input {
				matched = true
				matchedOutput = true
			}
		}
		if st.Kind == "merge" && (d.Kind == "review" || d.Kind == "acceptance") {
			if d.Input == nil || *d.Input != *st.Input {
				return conflict("Review and acceptance must cover the merged candidate.")
			}
			matched = true
		}
	}
	if !matched || directOutput && !matchedOutput {
		return conflict("Signed candidate differs from the task's inputs and delivery prerequisites.")
	}
	return nil
}

func (s *Store) RecordStep(ctx context.Context, f Fact) error {
	var a struct {
		Task         string     `json:"task_id"`
		Objective    versionRef `json:"objective"`
		Step         step       `json:"step"`
		CandidateRun string     `json:"candidate_execution_id,omitempty"`
	}
	if err := decode(f.Data, &a); err != nil {
		return err
	}
	st := a.Step
	if st.Execution == nil || st.Actor == nil || !slices.Contains([]string{"succeeded", "failed", "uncertain"}, st.State) {
		return invalid("Missing execution, actor or delivery outcome.")
	}
	replay := func(tx *sql.Tx) error {
		if !userReturned(st) {
			return nil
		}
		t, err := taskByID(ctx, tx, f.ProjectID, a.Task)
		if err != nil {
			return err
		}
		current := findStep(&t, st.ID)
		if t.State == "blocked" && t.Objective == a.Objective && current != nil && sameJSON(*current, st) {
			return persistRework(ctx, tx, t, st, f, a.CandidateRun)
		}
		return nil
	}
	return s.recordWorkFact(ctx, "step.recorded", f, replay, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, f.ProjectID, *st.Execution)
		if err != nil {
			return err
		}
		if e.Task != a.Task || e.Step != (versionRef{st.ID, st.Revision}) || e.Employee != *st.Actor || e.Objective.ID != a.Objective.ID || e.Runner == nil || e.State == "reserved" {
			return conflict("Delivery does not belong to this run and employee.")
		}
		if err = verifyRunSource(ctx, tx, e, f); err != nil {
			return err
		}
		if st.State == "succeeded" && e.State != "exited" && (e.Session == nil || !slices.Contains([]string{"running", "waiting_input", "waiting_quota"}, e.State)) {
			return conflict("Successful delivery requires a confirmed active or exited execution.")
		}
		var effective int
		if err = tx.QueryRowContext(ctx, "SELECT effective_revision FROM executions WHERE id=?", e.ID).Scan(&effective); err != nil {
			return err
		}
		if a.Objective.Revision != effective {
			return conflict("Delivery goal version was not effective on this execution.")
		}
		t, err := taskByID(ctx, tx, e.Project, e.Task)
		if err != nil {
			return err
		}
		planned := findStep(&t, st.ID)
		if planned == nil || planned.Kind != st.Kind || !slices.Equal(planned.Depends, st.Depends) {
			return conflict("Delivery changed the planned step.")
		}
		if err = registerEvidence(ctx, tx, t.Project, st.Evidence); err != nil {
			return err
		}
		if t.Objective == a.Objective && planned.Revision != st.Revision {
			return conflict("Step revision has been superseded.")
		}
		if t.Objective != a.Objective {
			// Evidence against a superseded goal stays in the journal; release only this
			// old claim, so the new version can be planned without inheriting its outcome.
			if planned.Execution != nil && *planned.Execution == e.ID && (planned.State == "claimed" || planned.Kind == "merge" && planned.State == "pending") {

				*planned = step{ID: planned.ID, Kind: planned.Kind, Revision: planned.Revision + 1, Depends: planned.Depends, State: "pending", Evidence: []evidence{}}
				t.State = "queued"
				return saveTask(ctx, tx, t)
			}
			return nil
		}
		if planned.Execution == nil || *planned.Execution != e.ID || (planned.State != "claimed" && !(planned.Kind == "merge" && planned.State == "pending")) {
			return conflict("Step was already signed or is controlled by another run.")
		}
		if st.State == "succeeded" {
			if err = validateOutcome(ctx, tx, t, e, st); err != nil {
				return err
			}
		}
		if userReturned(st) {
			return persistRework(ctx, tx, t, st, f, a.CandidateRun)
		}
		*planned = st
		complete := true
		hasAcceptance := false
		for _, d := range t.Steps {
			complete = complete && d.State == "succeeded"
			hasAcceptance = hasAcceptance || d.Kind == "acceptance"
		}
		switch {
		case complete && hasAcceptance:
			t.State = "completed"
		case st.State == "failed" || st.State == "uncertain":
			t.State = "blocked"
		default:
			t.State = "awaiting_acceptance"
		}
		if err = saveTask(ctx, tx, t); err != nil {
			return err
		}
		evidenceForTask := st.Evidence
		if t.State == "completed" {
			for _, d := range t.Steps {
				if d.Kind == "acceptance" {
					evidenceForTask = d.Evidence
					break
				}
			}
		}
		return appendLocal(ctx, tx, t.Project, eventKey("task-state", f.EventID), "task.state", f.SourceKind, f.SourceRef, object{"task_id": t.ID, "objective": t.Objective, "state": t.State, "evidence": evidenceForTask})
	})
}

// WorkContext reconstructs working memory from source records. A caller's generated
// summary is never an input to this method or to objective revisions.
func (s *Store) WorkContext(ctx context.Context, projectID, taskID string) (json.RawMessage, error) {
	var result json.RawMessage
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		t, err := taskByID(ctx, tx, projectID, taskID)
		if err != nil {
			return err
		}
		g, err := loadGoal(ctx, tx, projectID, t.Objective)
		if err != nil {
			return err
		}
		decisions, err := materialList(ctx, tx, projectID, "decision", true)
		if err != nil {
			return err
		}
		evidence, err := materialList(ctx, tx, projectID, "evidence", false)
		if err != nil {
			return err
		}
		pending := []string{}
		for _, d := range t.Steps {
			if d.State != "succeeded" {
				pending = append(pending, d.ID)
			}
		}
		out := object{"objective": g, "task": t, "decisions": decisions, "evidence": evidence, "pending_steps": pending}
		if g.Mode == "loop" {
			l, err := readLoop(ctx, tx, projectID, g.ID)
			if err != nil {
				return err
			}
			out["loop"] = l
		}
		result, err = json.Marshal(out)
		return err
	})
	return result, err
}
