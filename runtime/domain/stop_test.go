package domain

import (
	"context"
	"sync"
	"testing"
)

func TestStopRequestOwnsExactRunAndPreservesTerminalReceipt(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	g := makeGoal("fixed", "fixed", "Complete exact candidate")
	putGoal(t, s, "goal", g, 0, "")
	for _, id := range []string{"before", "race"} {
		job := makeTask("task-"+id, g, dir)
		req(t, s, "plan-"+id, "task.plan", object{"project_id": proj, "task": job}, "")
		req(t, s, "dispatch-"+id, "execution.dispatch", dispatchRequest(job, 0, id), "")
		stop := object{"project_id": proj, "execution_id": id}
		req(t, s, "wrong-"+id, "execution.stop", object{"project_id": "other", "execution_id": id}, "not_found")
		if id == "before" {
			first := req(t, s, "stop-before", "execution.stop", stop, "")
			s.Close()
			s = openStore(t, dir, nil)
			if replay := req(t, s, "stop-before", "execution.stop", stop, ""); !sameJSON(first, replay) {
				t.Fatal("changed stop receipt")
			}
			req(t, s, "repeat-before", "execution.stop", stop, "")
			if claim, err := s.ClaimExecution(ctx, proj, id, "host"); err == nil || claim.Fresh {
				t.Fatal("stopped reservation was claimable")
			}
			var n int
			if err := s.db.QueryRow("SELECT count(*) FROM events WHERE json_extract(body,'$.data.state')='stop_requested' AND json_extract(body,'$.data.execution_id')=?", id).Scan(&n); err != nil || n != 1 {
				t.Fatal(n, err)
			}
			if err := s.RecordExecutionState(ctx, fact(t, "stopped", "host", object{"execution_id": id, "state": "stopped", "detail": "Confirmed before launch.", "evidence": []evidence{}})); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if _, err := s.ClaimExecution(ctx, proj, id, "host"); err != nil {
			t.Fatal(err)
		}
		if err := s.WithExecutionAdmission(ctx, proj, id, "host", func() error { return nil }); err != nil {
			t.Fatal(err)
		}
		var wg sync.WaitGroup
		wg.Add(2)
		go func() { defer wg.Done(); req(t, s, "stop-race", "execution.stop", stop, "") }()
		go func() {
			defer wg.Done()
			if err := s.RecordExecutionState(ctx, fact(t, "actual-exit", "host", object{"execution_id": id, "state": "exited", "detail": "Process exited.", "evidence": []evidence{}})); err != nil {
				t.Error(err)
			}
		}()
		wg.Wait()
		req(t, s, "stop-finished", "execution.stop", stop, "")
		var state string
		if err := s.db.QueryRow("SELECT state FROM executions WHERE id=?", id).Scan(&state); err != nil || state != "exited" {
			t.Fatal(state, err)
		}
	}
}
