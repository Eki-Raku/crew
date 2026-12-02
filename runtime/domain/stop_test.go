package domain

import (
	"context"
	"errors"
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
			if claim, err := s.ClaimExecution(ctx, proj, id, "host"); !errors.Is(err, ErrStoppedBeforeLaunch) || claim.Fresh {
				t.Fatal("stopped reservation was claimable")
			}
			var n int
			if err := s.db.QueryRow("SELECT count(*) FROM events WHERE json_extract(body,'$.data.state')='stop_requested' AND json_extract(body,'$.data.execution_id')=?", id).Scan(&n); err != nil || n != 1 {
				t.Fatal(n, err)
			}
			if err := s.RecordExecutionState(ctx, fact(t, "stopped", "host", object{"execution_id": id, "state": "stopped", "detail": "Confirmed before launch.", "evidence": []evidence{}})); err != nil {
				t.Fatal(err)
			}
			if _, err := s.ClaimExecution(ctx, proj, id, "host"); !errors.Is(err, ErrStoppedBeforeLaunch) {
				t.Fatalf("already settled before claim: %v", err)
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

func TestStartingStopAcceptsLateNativeIdentityAndExactExit(t *testing.T) {
	for _, outcome := range []string{"stopped", "exited", "failed"} {
		t.Run(outcome, func(t *testing.T) {
			ctx := context.Background()
			dir := t.TempDir()
			host := openStore(t, dir, fixtureVerifier)
			ui := openStore(t, dir, nil)
			initializeTeam(t, host)
			g := makeGoal("goal", "fixed", "deliver")
			putGoal(t, host, "goal", g, 0, "")
			job := makeTask("task", g, dir)
			req(t, host, "plan", "task.plan", object{"project_id": proj, "task": job}, "")
			req(t, host, "reserve", "execution.dispatch", dispatchRequest(job, 0, "original"), "")
			_, err := host.ClaimExecution(ctx, proj, "original", "runner")
			if err != nil {
				t.Fatal(err)
			}
			binding := SessionBinding{ProjectID: proj, EmployeeID: worker, ExecutionID: "original", SessionID: "session", RunnerID: "runner", Harness: "codex", ProviderScope: "fixture-profile", NativeID: "native", UpstreamRef: "pid:567"}
			launched := make(chan struct{})
			stopped := make(chan struct{})
			done := make(chan error, 1)
			go func() {
				if err := host.WithExecutionAdmission(ctx, proj, "original", "runner", func() error { close(launched); return nil }); err != nil {
					done <- err
					return
				}
				<-stopped
				done <- host.BindSession(ctx, binding)
			}()
			<-launched
			req(t, ui, "stop", "execution.stop", object{"project_id": proj, "execution_id": "original"}, "")
			bad := binding
			bad.ProviderScope = "other"
			assertCode(t, ui.BindSession(ctx, bad), "revision_conflict")
			event := fact(t, "settled", "runner", object{"execution_id": "original", "state": outcome, "detail": "Observed process exit.", "evidence": []evidence{}})
			// Also cover an exit reaching the aggregator before native identity.
			if outcome == "failed" {
				if err = ui.RecordExecutionState(ctx, event); err != nil {
					t.Fatal(err)
				}
			}
			close(stopped)
			if err = <-done; err != nil {
				t.Fatal(err)
			}
			if err = ui.BindSession(ctx, binding); err != nil {
				t.Fatal(err)
			}
			var state string
			if err = ui.db.QueryRow("SELECT state FROM executions WHERE id='original'").Scan(&state); err != nil {
				t.Fatal(err)
			}
			if outcome == "failed" && state != "failed" || outcome != "failed" && state != "stop_requested" {
				t.Fatal(state)
			}
			assertCode(t, ui.WithAutomaticInput(ctx, proj, "original", "session", 1, func() error { t.Fatal("sent after stop"); return nil }), "ineligible")
			if outcome != "failed" {
				event.SourceKind = "native"
				event.SourceRef = binding.NativeID
			}
			if err = ui.RecordExecutionState(ctx, event); err != nil {
				t.Fatal(err)
			}
			if err = ui.RecordExecutionState(ctx, event); err != nil {
				t.Fatal(err)
			}
			other := fact(t, "other-terminal", "runner", object{"execution_id": "original", "state": "failed", "detail": "Late terminal write.", "evidence": []evidence{}})
			assertCode(t, ui.RecordExecutionState(ctx, other), "revision_conflict")
			ui.Close()
			ui = openStore(t, dir, nil)
			view := view(t, ui)
			run := view["executions"].([]any)[0].(object)
			if run["state"] != outcome || run["session_id"] != "session" || run["upstream_ref"] != "pid:567" {
				t.Fatal(run)
			}
			var n int
			if err = ui.db.QueryRow("SELECT count(*) FROM events WHERE json_extract(body,'$.event')='execution.started' OR json_extract(body,'$.data.state') IN ('stopped','exited','failed')").Scan(&n); err != nil || n != 2 {
				t.Fatal(n, err)
			}
		})
	}
}

func TestStopBeforeLaunchCannotFabricateNativeIdentity(t *testing.T) {
	ctx := context.Background()
	s := openStore(t, t.TempDir(), fixtureVerifier)
	initializeTeam(t, s)
	g := makeGoal("g", "fixed", "finish")
	putGoal(t, s, "g", g, 0, "")
	job := makeTask("job", g, t.TempDir())
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": job}, "")
	req(t, s, "reserve", "execution.dispatch", dispatchRequest(job, 0, "run"), "")
	if _, err := s.ClaimExecution(ctx, proj, "run", "host"); err != nil {
		t.Fatal(err)
	}
	req(t, s, "stop", "execution.stop", object{"project_id": proj, "execution_id": "run"}, "")
	if _, err := s.ClaimExecution(ctx, proj, "run", "host"); !errors.Is(err, ErrStoppedBeforeLaunch) {
		t.Fatalf("stop before consuming claim: %v", err)
	}
	never := func() error { t.Fatal("started after stop"); return nil }
	if err := s.WithExecutionAdmission(ctx, proj, "run", "host", never); !errors.Is(err, ErrStoppedBeforeLaunch) {
		t.Fatal(err)
	}
	assertCode(t, s.WithExecutionAdmission(ctx, proj, "run", "other-host", never), "reconcile_required")
	b := SessionBinding{ProjectID: proj, EmployeeID: worker, ExecutionID: "run", SessionID: "s", RunnerID: "host", Harness: "codex", ProviderScope: "fixture-profile", NativeID: "native", UpstreamRef: "pid:1"}
	assertCode(t, s.BindSession(ctx, b), "revision_conflict")
}

func TestLaunchGateDistinguishesUserStopFromUnknownLaunch(t *testing.T) {
	for _, when := range []string{"between-transactions", "after-callback", "runner-request"} {
		t.Run(when, func(t *testing.T) {
			ctx := context.Background()
			dir := t.TempDir()
			host := openStore(t, dir, fixtureVerifier)
			ui := openStore(t, dir, nil)
			defer host.Close()
			defer ui.Close()
			initializeTeam(t, host)
			g := makeGoal("g", "fixed", "finish")
			putGoal(t, host, "goal", g, 0, "")
			job := makeTask("job", g, dir)
			req(t, host, "plan", "task.plan", object{"project_id": proj, "task": job}, "")
			req(t, host, "reserve", "execution.dispatch", dispatchRequest(job, 0, "run"), "")
			if _, err := host.ClaimExecution(ctx, proj, "run", "host"); err != nil {
				t.Fatal(err)
			}
			var starts int
			start := func() error { starts++; return nil }
			if when == "after-callback" {
				if err := host.WithExecutionAdmission(ctx, proj, "run", "host", start); err != nil {
					t.Fatal(err)
				}
			} else if err := host.consumeLaunchAttempt(ctx, proj, "run", "host"); err != nil {
				t.Fatal(err)
			}
			if when == "runner-request" {
				if err := ui.RecordExecutionState(ctx, fact(t, "runner-stop", "host", object{"execution_id": "run", "state": "stop_requested", "detail": "Runner requested stop.", "evidence": []evidence{}})); err != nil {
					t.Fatal(err)
				}
			} else {
				req(t, ui, "stop", "execution.stop", object{"project_id": proj, "execution_id": "run"}, "")
			}
			if when != "after-callback" {
				err := host.startAfterClaim(ctx, proj, "run", "host", start)
				if err == nil || errors.Is(err, ErrStoppedBeforeLaunch) != (when == "between-transactions") {
					t.Fatalf("original launch gate: %v", err)
				}
			}
			claim, err := ui.ClaimExecution(ctx, proj, "run", "host")
			if err != nil || claim.Fresh {
				t.Fatalf("replayed consumed launch: %+v %v", claim, err)
			}
			err = ui.WithExecutionAdmission(ctx, proj, "run", "host", start)
			if err == nil || errors.Is(err, ErrStoppedBeforeLaunch) || (starts == 1) != (when == "after-callback") || starts > 1 {
				t.Fatalf("replayed admission: starts=%d err=%v", starts, err)
			}
		})
	}
}
