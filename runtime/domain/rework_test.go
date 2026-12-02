package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"testing"
)

func readTask(t *testing.T, s *Store, id string) task {
	t.Helper()
	var v struct{ Tasks []task }
	if err := json.Unmarshal(asJSON(t, view(t, s)), &v); err != nil {
		t.Fatal(err)
	}
	for _, job := range v.Tasks {
		if job.ID == id {
			return job
		}
	}
	t.Fatal("missing task", id)
	return task{}
}

func TestRejectedCandidateReopensWorkAndRequiresFreshAcceptance(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	g := makeGoal("g", "fixed", "Keep the original acceptance criteria.")
	putGoal(t, s, "g", g, 0, "")
	job := makeTask("j", g, dir)
	job.Steps = append(job.Steps, step{ID: "independent", Revision: 1, Kind: "work", State: "pending", Depends: []string{}, Evidence: []evidence{}})
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": job}, "")
	dispatch := func(index int, run string) {
		req(t, s, run, "execution.dispatch", dispatchRequest(job, index, run), "")
	}
	first := artifactFile(t, dir, "first content")
	dispatch(2, "other")
	commitStage(t, s, job, 2, "other", first)
	dispatch(0, "work1")
	commitStage(t, s, job, 0, "work1", first)
	dispatch(1, "check1")
	host := exitTestRun(t, s, job, "check1")
	decision := func(run string, product artifact, state, proofID string) Fact {
		st := job.Steps[1]
		st.Execution = &run
		st.Actor = ptr(worker)
		st.Input = &product
		st.State = state
		outcome := "failed"
		if state == "succeeded" {
			outcome = "passed"
		}
		proof := makeProof(proofID, product, outcome)
		proof.Source = source{"user", "user:decision-" + proofID}
		proof.Summary = "Add the missing Linux check."
		st.Evidence = []evidence{proof}
		return fact(t, proofID, host, object{"task_id": job.ID, "objective": job.Objective, "step": st})
	}
	reject := decision("check1", first, "failed", "return1")
	bad := decision("check1", artifact{first.Locator, "not-shown"}, "failed", "mismatch")
	assertCode(t, s.RecordStep(ctx, bad), "revision_conflict")
	if err := s.RecordStep(ctx, reject); err != nil {
		t.Fatal(err)
	}
	if err := s.RecordStep(ctx, reject); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, dir, nil)
	job = readTask(t, s, job.ID)
	if job.State != "running" || len(job.Rework) != 1 || job.Rework[0].Decision != "return1" || *job.Rework[0].Work.Execution != "work1" || *job.Rework[0].Acceptance.Execution != "check1" || job.Steps[0].Revision != 2 || job.Steps[1].Revision != 2 || job.Steps[2].Revision != 1 || job.Steps[2].State != "succeeded" {
		t.Fatal(job)
	}
	old, ok, err := s.StepReceipt(ctx, proj, "return1")
	if err != nil || !ok || old.SourceRef != host {
		t.Fatal(old, ok, err)
	}
	if err = s.RecordStep(ctx, old); err != nil {
		t.Fatal(err)
	}
	// Reproduce an already-saved blocked task from the preceding domain version.
	// Exact replay of its existing receipt repairs it through the normal entry.
	previous := job
	previous.Steps = append([]step{}, job.Steps...)
	previous.Steps[0], previous.Steps[1] = job.Rework[0].Work, job.Rework[0].Acceptance
	previous.Rework = nil
	previous.State = "blocked"
	if err = s.transaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec("DELETE FROM events WHERE project_id=? AND event_id=?", proj, eventKey("task-reopened", "return1")); err != nil {
			return err
		}
		return saveTask(ctx, tx, previous)
	}); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordStep(ctx, old); err != nil {
		t.Fatal(err)
	}
	job = readTask(t, s, job.ID)
	if job.State != "running" || len(job.Rework) != 1 {
		t.Fatal(job)
	}
	early := dispatchRequest(job, 1, "check-early")
	req(t, s, "premature", "execution.dispatch", early, "ineligible")
	dispatch(0, "work2")
	in, err := s.ExecutionIntent(ctx, proj, "work2")
	if err != nil || !strings.Contains(in.Instructions, "Add the missing Linux check.") || !strings.Contains(string(in.Objective), g.Original) {
		t.Fatal(in, err)
	}
	second := artifactFile(t, dir, "second content with Linux check")
	commitStage(t, s, job, 0, "work2", second)
	dispatch(1, "check2")
	host = exitTestRun(t, s, job, "check2")
	assertCode(t, s.RecordStep(ctx, decision("check2", first, "succeeded", "attempt-old")), "revision_conflict")
	if err = s.RecordStep(ctx, decision("check2", second, "failed", "return2")); err != nil {
		t.Fatal(err)
	}
	job = readTask(t, s, job.ID)
	if len(job.Rework) != 2 || job.Rework[1].Decision != "return2" || job.Steps[0].Revision != 3 {
		t.Fatal(job)
	}
	dispatch(0, "work3")
	host = exitTestRun(t, s, job, "work3")
	publish := func(a artifact, key string) error {
		if err := s.RegisterArtifact(ctx, ArtifactBinding{proj, "work3", key, a.Locator, a.Version}); err != nil {
			return err
		}
		st := job.Steps[0]
		st.Execution = ptr("work3")
		st.Actor = ptr(worker)
		st.Output = &a
		st.State = "succeeded"
		st.Evidence = []evidence{makeProof(key, a, "passed")}
		return s.RecordStep(ctx, fact(t, key, host, object{"task_id": job.ID, "objective": job.Objective, "step": st}))
	}
	assertCode(t, publish(first, "reused-first"), "revision_conflict")
	assertCode(t, publish(second, "reused-second"), "revision_conflict")
	third := artifactFile(t, dir, "third content with all checks")
	if err = publish(third, "third-output"); err != nil {
		t.Fatal(err)
	}
	dispatch(1, "check3")
	host = exitTestRun(t, s, job, "check3")
	if err = s.RecordStep(ctx, decision("check3", third, "succeeded", "accept3")); err != nil {
		t.Fatal(err)
	}
	if got := readTask(t, s, job.ID); got.State != "completed" || len(got.Rework) != 2 {
		t.Fatal(got)
	}
	sig := signoff{proj, job.Objective, source{"user", "user:sign"}, []acceptedItem{{g.Acceptance[0], job.ID, versionRef{"check", 1}, "check1", first, "return1"}}}
	req(t, s, "stale-sign", "goal.accept", sig, "revision_conflict")
	sig.Items[0] = acceptedItem{g.Acceptance[0], job.ID, versionRef{"check", 3}, "check3", third, "accept3"}
	req(t, s, "sign", "goal.accept", sig, "")
}
func TestGoalSignoffCannotBorrowUncoveredCondition(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	g := makeGoal("g", "fixed", "Verify both platforms")
	g.Acceptance = []string{"macOS", "Linux"}
	putGoal(t, s, "goal", g, 0, "")
	var items []acceptedItem
	for _, condition := range g.Acceptance {
		job := makeTask("task-"+condition, g, dir)
		job.Acceptance = []string{condition}
		req(t, s, "plan-"+condition, "task.plan", object{"project_id": proj, "task": job}, "")
		a := artifactFile(t, dir, condition)
		for i, st := range job.Steps {
			run := condition + "-" + st.ID
			req(t, s, run, "execution.dispatch", dispatchRequest(job, i, run), "")
			commitStage(t, s, job, i, run, a)
			if st.Kind == "acceptance" {
				items = append(items, acceptedItem{condition, job.ID, versionRef{st.ID, 1}, run, a, "proof-" + run})
			}
		}
	}
	wrong := []acceptedItem{items[0], items[0]}
	wrong[1].Condition = "Linux"
	sig := signoff{proj, versionRef{g.ID, 1}, source{"user", "signoff"}, wrong}
	req(t, s, "wrong", "goal.accept", sig, "revision_conflict")
	sig.Items = items
	req(t, s, "right", "goal.accept", sig, "")
}
