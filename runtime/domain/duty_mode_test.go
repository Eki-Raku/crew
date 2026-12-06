package domain

import (
	"context"
	"fmt"
	"testing"
)

func TestDutyUpdateUsesOriginalLaunchMode(t *testing.T) {
	for _, tc := range []struct {
		mode   DutyPromptMode
		status string
	}{{DutyPromptAtLaunch, "next_execution"}, {DutyPromptLive, "pending"}, {DutyPromptUnknown, "pending"}} {
		t.Run(string(tc.mode), func(t *testing.T) {
			ctx := context.Background()
			dir := t.TempDir()
			host := openStore(t, dir, fixtureVerifier)
			initializeTeam(t, host)
			if _, err := host.db.Exec("UPDATE positions SET prompt='Original position prompt' WHERE id=(SELECT position_id FROM employees WHERE id=?)", worker); err != nil {
				t.Fatal(err)
			}
			g := makeGoal("goal", "fixed", "deliver")
			putGoal(t, host, "goal", g, 0, "")
			task := makeTask("task", g, dir)
			req(t, host, "plan", "task.plan", object{"project_id": proj, "task": task}, "")
			req(t, host, "reserve", "execution.dispatch", dispatchRequest(task, 0, "run"), "")
			if _, err := host.db.Exec("UPDATE positions SET prompt='New position prompt' WHERE id=(SELECT position_id FROM employees WHERE id=?)", worker); err != nil {
				t.Fatal(err)
			}
			_, err := host.ClaimExecutionWithDutyMode(ctx, proj, "run", "host", "invalid")
			assertCode(t, err, "invalid_request")
			claim, err := host.ClaimExecutionWithDutyMode(ctx, proj, "run", "host", tc.mode)
			if err != nil || !claim.Fresh {
				t.Fatal(claim, err)
			}
			if err := host.WithExecutionAdmission(ctx, proj, "run", "host", func() error { return nil }); err != nil {
				t.Fatal(err)
			}
			if err := host.BindSession(ctx, SessionBinding{ProjectID: proj, ExecutionID: "run", EmployeeID: worker, SessionID: "s", RunnerID: "host", Harness: "codex", ProviderScope: "fixture-profile", NativeID: "n", UpstreamRef: "pid:1"}); err != nil {
				t.Fatal(err)
			}
			ui := openStore(t, dir, nil)
			otherMode := DutyPromptAtLaunch
			if tc.mode == DutyPromptAtLaunch {
				otherMode = DutyPromptLive
			}
			for _, runner := range []string{"host", "other"} {
				replay, err := ui.ClaimExecutionWithDutyMode(ctx, proj, "run", runner, otherMode)
				if err != nil || replay.Fresh || replay.RunnerID != "host" {
					t.Fatal(replay, err)
				}
			}
			saveDutyEdit(t, ui, 2)
			if err := ui.Close(); err != nil {
				t.Fatal(err)
			}
			ui = openStore(t, dir, nil)
			rows := view(t, ui)["execution_updates"].([]any)
			want := update{"run", 2, "duty_prompt", "Original position prompt\n\nduties-2", tc.status, []evidence{}, nil}
			if tc.mode == DutyPromptAtLaunch {
				want.Value = "New position prompt\n\nduties-2"
			}
			if len(rows) != 1 {
				t.Fatal(rows)
			}
			checkDutyRow(t, rows[0], want)
			proof := want
			proof.Status = "effective"
			proof.Evidence = []evidence{makeProof("ack", artifact{"native:n", "turn-2"}, "observed")}
			assertCode(t, ui.RecordUpdateReceipt(ctx, "config.sync", fact(t, "ack", "host", proof)), "revision_conflict")
			pending, err := host.PendingUpdates(ctx, proj, "run")
			if err != nil {
				t.Fatal(err)
			}
			if tc.mode == DutyPromptAtLaunch {
				if len(pending) != 0 {
					t.Fatal(pending)
				}
				if err := host.DeliverPendingUpdates(ctx, proj, "run", "s", 1, func(PendingUpdate) error { t.Fatal("sent to a one-shot CLI"); return nil }); err != nil {
					t.Fatal(err)
				}
				if err := host.RecordExecutionState(ctx, fact(t, "exit", "host", object{"execution_id": "run", "state": "exited", "detail": "Original execution exited.", "evidence": []evidence{}})); err != nil {
					t.Fatal(err)
				}
				nextTask := makeTask("next-task", g, dir)
				req(t, ui, "next-plan", "task.plan", object{"project_id": proj, "task": nextTask}, "")
				args := dispatchRequest(nextTask, 0, "next-run")
				args.ConfigRevision = 2
				req(t, ui, "next-dispatch", "execution.dispatch", args, "")
				next, err := host.ExecutionIntent(ctx, proj, "next-run")
				if err != nil || next.ConfigRevision != 2 || next.DutyPrompt != want.Value {
					t.Fatal(next, err)
				}
			} else {
				if len(pending) != 1 || pending[0].Revision != 2 || pending[0].Value != want.Value {
					t.Fatal(pending)
				}
				req(t, ui, "take", "session.takeover", object{"project_id": proj, "session_id": "s", "expected_epoch": 1}, "")
				err := host.DeliverPendingUpdates(ctx, proj, "run", "s", 2, func(PendingUpdate) error { t.Fatal("sent during takeover"); return nil })
				assertCode(t, err, "human_owned")
				if remaining, err := host.PendingUpdates(ctx, proj, "run"); err != nil || len(remaining) != 1 {
					t.Fatal(remaining, err)
				}
			}
			initial, err := host.ExecutionIntent(ctx, proj, "run")
			if err != nil || initial.ConfigRevision != 1 || initial.DutyPrompt != "Original position prompt\n\nVerify the documented task." {
				t.Fatal(initial, err)
			}
		})
	}
}

func saveDutyEdit(t *testing.T, s *Store, rev int) {
	t.Helper()
	c := config{rev, "fixture-model", "codex", "channel-local", fmt.Sprintf("duties-%d", rev), ""}
	req(t, s, fmt.Sprintf("edit-%d", rev), "employee.configure", object{"employee_id": worker, "expected_revision": rev - 1, "config": c}, "")
}

func checkDutyRow(t *testing.T, row any, want update) {
	t.Helper()
	var got update
	if err := decode(asJSON(t, row.(object)["data"]), &got); err != nil || !sameJSON(got, want) {
		t.Fatalf("unexpected duty update: %+v, %v; want %+v", got, err, want)
	}
}

func TestDutyModeUpgradePreservesPendingHistory(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	g := makeGoal("goal", "fixed", "deliver")
	putGoal(t, s, "goal", g, 0, "")
	task := makeTask("task", g, dir)
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": task}, "")
	req(t, s, "reserve", "execution.dispatch", dispatchRequest(task, 0, "run"), "")
	if _, err := s.ClaimExecution(ctx, proj, "run", "host"); err != nil {
		t.Fatal(err)
	}
	if err := s.WithExecutionAdmission(ctx, proj, "run", "host", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	saveDutyEdit(t, s, 2)
	before := view(t, s)
	if _, err := s.db.Exec("ALTER TABLE executions DROP COLUMN duty_prompt_mode; PRAGMA user_version=5"); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, dir, nil)
	after := view(t, s)
	if !sameJSON(before["execution_updates"], after["execution_updates"]) || before["through_seq"] != after["through_seq"] {
		t.Fatal("migration changed the existing receipt or event sequence")
	}
	saveDutyEdit(t, s, 3)
	rows := view(t, s)["execution_updates"].([]any)
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	for i, row := range rows {
		want := update{"run", i + 2, "duty_prompt", fmt.Sprintf("duties-%d", i+2), "pending", []evidence{}, nil}
		checkDutyRow(t, row, want)
	}
}
