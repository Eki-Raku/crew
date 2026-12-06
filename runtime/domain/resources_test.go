package domain

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

type quotaTeam struct {
	store *Store
	dir   string
	goal  objective
}

func newQuotaTeam(t *testing.T) quotaTeam {
	t.Helper()
	dir := t.TempDir()
	probe := nativeFixture(t, "subscriptions")
	verify := func(_ context.Context, q ChannelProbeRequest) (ChannelProbeResult, error) {
		b := probe
		b.QuotaGroupID = "shared"
		if q.ChannelID == "alternate" {
			b.QuotaGroupID = "independent"
		}
		b.BillingSource = "verified meter"
		return b, nil
	}
	s := openStore(t, dir, verify)
	initializeTeam(t, s)
	for _, ch := range []channelArgs{{ID: "sibling", App: "codex", Kind: "relay", Ref: "profile:sibling", Enabled: true}, {ID: "alternate", App: "codex", Kind: "api", Ref: "profile:alternate", Enabled: true}} {
		req(t, s, "add-"+ch.ID, "channel.connect", ch, "")
		req(t, s, "hire-"+ch.ID, "employee.hire", employeeArgs{proj, ch.ID, "pos-coordinator", ch.ID, config{1, "fixture-model", "codex", ch.ID, "verify results", ""}, source{"user", "hire-" + ch.ID}, executionGroup}, "")
	}
	g := makeGoal("target", "fixed", "Original target with platform constraints")
	putGoal(t, s, "goal", g, 0, "")
	return quotaTeam{s, dir, g}
}

func (team quotaTeam) start(t *testing.T, id, employee string) (task, QuotaExitReceipt) {
	t.Helper()
	ctx := context.Background()
	s := team.store
	job := makeTask("task-"+id, team.goal, team.dir)
	job.Employee = employee
	req(t, s, "plan-"+id, "task.plan", object{"project_id": proj, "task": job}, "")
	req(t, s, "dispatch-"+id, "execution.dispatch", dispatchRequest(job, 0, id), "")
	d, err := s.ExecutionIntent(ctx, proj, id)
	if err != nil {
		t.Fatal(err)
	}
	host := "host-" + id
	if _, err = s.ClaimExecution(ctx, proj, id, host); err != nil {
		t.Fatal(err)
	}
	if err = s.WithExecutionAdmission(ctx, proj, id, host, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	b := SessionBinding{ProjectID: proj, ExecutionID: id, EmployeeID: employee, SessionID: "session-" + id, RunnerID: host, Harness: d.Harness, ProviderScope: d.Binding.ProviderScope, NativeID: "native-" + id, UpstreamRef: "pid-" + id}
	if err = s.BindSession(ctx, b); err != nil {
		t.Fatal(err)
	}
	return job, QuotaExitReceipt{proj, id, b.SessionID, b.NativeID, host, "source_exit_observed", time.Now().UTC()}
}

func quotaFact(t *testing.T, s *Store, run, channel, status, measure string, estimated bool) Fact {
	t.Helper()
	stamp := utc()
	f := fact(t, run+"-"+stamp, "host-"+run, resourceSample{Channel: channel, Measure: measure, Unit: "permission", Scope: "remaining", At: stamp, Status: status, Estimated: estimated})
	if err := s.RecordResource(context.Background(), run, f); err != nil {
		t.Fatal(err)
	}
	return f
}
func quotaState(t *testing.T, s *Store, run, state string) error {
	t.Helper()
	return s.RecordExecutionState(context.Background(), fact(t, run+"-"+state+"-"+utc(), "host-"+run, object{"execution_id": run, "state": state, "detail": "Observed " + state, "evidence": []evidence{}}))
}
func quotaPolicy(t *testing.T, s *Store, from, to string) {
	t.Helper()
	req(t, s, "policy-"+utc(), "settings.update", object{"settings": settings{to, false}, "expected_settings": settings{from, false}}, "")
}

func TestQuotaWaitRecoveryIsAtomicAndSurvivesReopen(t *testing.T) {
	ctx := context.Background()
	team := newQuotaTeam(t)
	s := team.store
	job, exit := team.start(t, "old", worker)
	f := quotaFact(t, s, "old", "channel-local", "exhausted", "tokens", false)
	if err := s.RecordResource(ctx, "old", f); err != nil {
		t.Fatal(err)
	}
	assertCode(t, s.RecordResource(ctx, "another-run", f), "idempotency_conflict")
	f.EventID = "foreign-observer"
	f.SourceRef = "foreign"
	assertCode(t, s.RecordResource(ctx, "old", f), "revision_conflict")
	quotaFact(t, s, "old", "channel-local", "exhausted", "quota", true)
	assertCode(t, quotaState(t, s, "old", "waiting_quota"), "revision_conflict")
	quotaFact(t, s, "old", "channel-local", "exhausted", "quota", false)
	if err := quotaState(t, s, "old", "waiting_quota"); err != nil {
		t.Fatal(err)
	}
	if got := channelSnapshot(t, s); got["quota_status"] != "exhausted" || got["quota_group_id"] != "shared" || got["billing_source"] != "verified meter" {
		t.Fatal(got)
	}
	quotaFact(t, s, "old", "channel-local", "unknown", "quota", false)
	assertCode(t, s.WithDispatchAdmission(ctx, proj, "sibling", "sibling", func() error { t.Fatal("launched from exhausted shared pool"); return nil }), "ineligible")
	bad := exit
	bad.NativeID = "not-original"
	if _, err := s.ReserveQuotaContinuation(ctx, bad); err == nil {
		t.Fatal("wrong native exit was accepted")
	}
	bad = exit
	bad.ReceiptID = "unconfirmed_exit"
	if _, err := s.ReserveQuotaContinuation(ctx, bad); err == nil {
		t.Fatal("uncertain process exit accepted")
	}
	if next, err := s.ReserveQuotaContinuation(ctx, exit); err != nil || next != "" {
		t.Fatal(next, err)
	}
	s.Close()
	s = openStore(t, team.dir, nil)
	team.goal.Revision++
	team.goal.Constraints = append(team.goal.Constraints, "New user constraint while waiting.")
	putGoal(t, s, "revised-while-offline", team.goal, 1, "")
	quotaFact(t, s, "old", "channel-local", "available", "quota", false)
	assertCode(t, quotaState(t, s, "old", "running"), "revision_conflict")
	offline := openStore(t, team.dir, nil)
	var wg sync.WaitGroup
	out := make(chan string, 2)
	for _, client := range []*Store{s, offline} {
		wg.Add(1)
		go func(db *Store) {
			defer wg.Done()
			id, err := db.ReserveQuotaContinuation(ctx, exit)
			if err != nil {
				t.Error(err)
			}
			out <- id
		}(client)
	}
	wg.Wait()
	close(out)
	var next string
	for id := range out {
		if id == "" || next != "" && next != id {
			t.Fatal("successor replay", next, id)
		}
		next = id
	}
	v := view(t, s)
	if len(v["executions"].([]any)) != 2 || len(v["handoffs"].([]any)) != 1 {
		t.Fatal(v)
	}
	in, err := s.ExecutionIntent(ctx, proj, next)
	if err != nil || in.EmployeeID != worker || in.TaskID != job.ID || in.WorkspaceID != job.Workspace.ID || !strings.Contains(in.Instructions, team.goal.Original) || !strings.Contains(in.Instructions, team.goal.Constraints[1]) || !strings.Contains(in.Instructions, exit.SessionID) {
		t.Fatal(in, err)
	}
	bad = exit
	bad.ObservedAt = bad.ObservedAt.Add(time.Nanosecond)
	_, err = s.ReserveQuotaContinuation(ctx, bad)
	assertCode(t, err, "idempotency_conflict")
	c, err := s.ClaimExecution(ctx, proj, next, "next-host")
	if err != nil || !c.Fresh {
		t.Fatal(c, err)
	}
	if err = s.WithExecutionAdmission(ctx, proj, next, "next-host", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err = s.WithExecutionAdmission(ctx, proj, next, "next-host", func() error { t.Fatal("launched twice"); return nil }); err == nil {
		t.Fatal("duplicate start accepted")
	}
}

func TestQuotaReplacementPolicyAndOwnership(t *testing.T) {
	ctx := context.Background()
	team := newQuotaTeam(t)
	s := team.store
	_, alt := team.start(t, "meter", "alternate")
	quotaFact(t, s, alt.ExecutionID, "alternate", "available", "quota", false)
	job, old := team.start(t, "work", worker)
	quotaFact(t, s, "work", "channel-local", "exhausted", "quota", false)
	quotaPolicy(t, s, "wait", "find_employee")
	if err := quotaState(t, s, "work", "waiting_quota"); err != nil {
		t.Fatal(err)
	}
	prepare := func(candidates []string, want string) {
		t.Helper()
		to, err := s.PrepareQuotaHandoff(ctx, proj, "work", candidates)
		if err != nil || to != want {
			t.Fatal(to, err)
		}
	}
	prepare(nil, "") // alternate is busy, sibling belongs to the exhausted pool.
	if err := quotaState(t, s, "meter", "exited"); err != nil {
		t.Fatal(err)
	}
	req(t, s, "disable-alt", "channel.enable", object{"channel_id": "alternate", "enabled": false}, "")
	prepare(nil, "")
	req(t, s, "enable-alt", "channel.enable", object{"channel_id": "alternate", "enabled": true}, "")
	req(t, s, "archive", "employee.archive", object{"employee_id": "alternate", "archived": true}, "")
	prepare(nil, "")
	req(t, s, "restore", "employee.archive", object{"employee_id": "alternate", "archived": false}, "")
	prepare([]string{"sibling", "absent"}, "")
	quotaFact(t, s, "meter", "alternate", "unknown", "quota", false)
	prepare(nil, "")
	quotaFact(t, s, "meter", "alternate", "available", "quota", false)
	prepare(nil, "alternate")
	prepare(nil, "alternate")
	quotaPolicy(t, s, "find_employee", "wait")
	if next, err := s.ReserveQuotaContinuation(ctx, old); err != nil || next != "" {
		t.Fatal("stale automatic selection", next, err)
	}
	quotaPolicy(t, s, "wait", "find_employee")
	next, err := s.ReserveQuotaContinuation(ctx, old)
	if err != nil || next == "" {
		t.Fatal(next, err)
	}
	d, err := s.ExecutionIntent(ctx, proj, next)
	if err != nil || d.EmployeeID != "alternate" || d.TaskID != job.ID || d.WorkspaceID != job.Workspace.ID || !d.AutomaticQuotaHandoff {
		t.Fatal(d, err)
	}
	quotaPolicy(t, s, "find_employee", "wait")
	_, err = s.ClaimExecution(ctx, proj, next, "host-next")
	assertCode(t, err, "ineligible")
	quotaPolicy(t, s, "wait", "find_employee")
	req(t, s, "take", "session.takeover", object{"project_id": proj, "session_id": old.SessionID, "expected_epoch": 1}, "")
	_, err = s.ClaimExecution(ctx, proj, next, "host-next")
	assertCode(t, err, "human_owned")
}

func TestQuotaWakeRespectsExplicitStopAndHumanControl(t *testing.T) {
	for _, action := range []string{"execution.stop", "session.takeover"} {
		t.Run(action, func(t *testing.T) {
			team := newQuotaTeam(t)
			s := team.store
			_, exit := team.start(t, "waiting", worker)
			quotaFact(t, s, "waiting", "channel-local", "exhausted", "quota", false)
			if err := quotaState(t, s, "waiting", "waiting_quota"); err != nil {
				t.Fatal(err)
			}
			data := object{"project_id": proj, "execution_id": "waiting"}
			if action == "session.takeover" {
				data = object{"project_id": proj, "session_id": exit.SessionID, "expected_epoch": 1}
			}
			req(t, s, "user-command", action, data, "")
			quotaFact(t, s, "waiting", "channel-local", "available", "quota", false)
			if next, err := s.ReserveQuotaContinuation(context.Background(), exit); err != nil || next != "" {
				t.Fatal(next, err)
			}
			if count := len(view(t, s)["executions"].([]any)); count != 1 {
				t.Fatal(count)
			}
		})
	}
}

func TestConfigHandoffCarriesOriginalGoalAndArtifact(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	g := makeGoal("both-platforms", "fixed", "Preserve both macOS and Windows")
	putGoal(t, s, "goal", g, 0, "")
	job := makeTask("task", g, dir)
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": job}, "")
	req(t, s, "work", "execution.dispatch", dispatchRequest(job, 0, "original"), "")
	a := artifactFile(t, dir, "original version")
	committed := commitStage(t, s, job, 0, "original", a)
	req(t, s, "new-config", "employee.configure", object{"employee_id": worker, "expected_revision": 1, "config": config{2, "fixture-model-alt", "codex", "channel-local", "check both systems", ""}}, "")
	args := dispatchRequest(job, 1, "new-run")
	args.ConfigRevision = 2
	req(t, s, "next", "execution.dispatch", args, "")
	s.Close()
	s = openStore(t, dir, nil)
	first, err := s.ExecutionIntent(ctx, proj, "original")
	if err != nil {
		t.Fatal(err)
	}
	next, err := s.ExecutionIntent(ctx, proj, "new-run")
	if err != nil {
		t.Fatal(err)
	}
	var h handoff
	if err = json.Unmarshal(next.Handoff, &h); err != nil {
		t.Fatal(err)
	}
	if first.Model != "fixture-model" || next.Model != "fixture-model-alt" || next.EmployeeID != worker || next.WorkspaceID != first.WorkspaceID || h.From != "original" || h.To != worker || h.OldSession == nil || *h.OldSession != "session-original" || !slices.Contains(h.Artifacts, a) || !slices.Contains(h.Evidence, committed.Evidence[0]) || !slices.Contains(h.Remaining, "check") || !strings.Contains(next.Instructions, g.Constraints[0]) {
		t.Fatal(first, next, h)
	}
	var other handoff = h
	other.Workspace = "foreign"
	req(t, s, "wrong", "execution.handoff", object{"project_id": proj, "handoff": other}, "revision_conflict")
	req(t, s, "manual", "execution.handoff", object{"project_id": proj, "handoff": h}, "")
	req(t, s, "manual", "execution.handoff", object{"project_id": proj, "handoff": h}, "")
}

func TestQuotaReservationFailureRollsBackOriginal(t *testing.T) {
	ctx := context.Background()
	team := newQuotaTeam(t)
	s := team.store
	_, old := team.start(t, "interrupted", worker)
	quotaFact(t, s, old.ExecutionID, "channel-local", "exhausted", "quota", false)
	if err := quotaState(t, s, old.ExecutionID, "waiting_quota"); err != nil {
		t.Fatal(err)
	}
	quotaFact(t, s, old.ExecutionID, "channel-local", "available", "quota", false)
	if _, err := s.db.Exec("CREATE TRIGGER interrupt_reserve BEFORE INSERT ON executions BEGIN SELECT RAISE(ABORT,'simulated interrupted commit'); END"); err != nil {
		t.Fatal(err)
	}
	if next, err := s.ReserveQuotaContinuation(ctx, old); err == nil || next != "" {
		t.Fatal(next, err)
	}
	s.Close()
	s = openStore(t, team.dir, nil)
	v := view(t, s)
	if len(v["executions"].([]any)) != 1 || v["executions"].([]any)[0].(object)["state"] != "waiting_quota" || len(v["handoffs"].([]any)) != 0 {
		t.Fatal(v)
	}
	if _, err := s.db.Exec("DROP TRIGGER interrupt_reserve"); err != nil {
		t.Fatal(err)
	}
	if next, err := s.ReserveQuotaContinuation(ctx, old); err != nil || next == "" {
		t.Fatal(next, err)
	}
}

func TestAutomaticQuotaPacketCannotRestartAnExplicitlyStoppedExecution(t *testing.T) {
	team := newQuotaTeam(t)
	s := team.store
	_, alt := team.start(t, "meter", "alternate")
	quotaFact(t, s, alt.ExecutionID, "alternate", "available", "quota", false)
	if err := quotaState(t, s, "meter", "exited"); err != nil {
		t.Fatal(err)
	}
	job, old := team.start(t, "orig", worker)
	quotaPolicy(t, s, "wait", "find_employee")
	quotaFact(t, s, "orig", "channel-local", "exhausted", "quota", false)
	if err := quotaState(t, s, "orig", "waiting_quota"); err != nil {
		t.Fatal(err)
	}
	req(t, s, "user-stop", "execution.stop", object{"project_id": proj, "execution_id": "orig"}, "")
	if err := quotaState(t, s, "orig", "stopped"); err != nil {
		t.Fatal(err)
	}
	next, err := s.ReserveQuotaContinuation(context.Background(), old)
	if err != nil || next != "" {
		t.Fatal(next, err)
	}
	args := dispatchRequest(job, 0, "other")
	args.Employee = "alternate"
	args.Previous = ptr("orig")
	req(t, s, "try-auto-packet", "execution.dispatch", args, "reconcile_required")
}

func TestQuotaWaitPolicyRecoversOriginalAfterReplacementWasReserved(t *testing.T) {
	for _, prior := range []string{"reserved", "claimed", "failed-before-launch", "already-launched", "user-stopped"} {
		t.Run(prior, func(t *testing.T) {
			ctx := context.Background()
			team := newQuotaTeam(t)
			s := team.store
			_, meter := team.start(t, "meter", "alternate")
			quotaFact(t, s, meter.ExecutionID, "alternate", "available", "quota", false)
			if err := quotaState(t, s, "meter", "exited"); err != nil {
				t.Fatal(err)
			}
			job, old := team.start(t, "original", worker)
			quotaPolicy(t, s, "wait", "find_employee")
			quotaFact(t, s, old.ExecutionID, "channel-local", "exhausted", "quota", false)
			if err := quotaState(t, s, old.ExecutionID, "waiting_quota"); err != nil {
				t.Fatal(err)
			}
			alternate, err := s.ReserveQuotaContinuation(ctx, old)
			if err != nil || alternate == "" {
				t.Fatal(alternate, err)
			}
			if prior == "claimed" || prior == "already-launched" {
				if _, err = s.ClaimExecution(ctx, proj, alternate, "alternate-host"); err != nil {
					t.Fatal(err)
				}
			}
			if prior == "already-launched" {
				if err = s.WithExecutionAdmission(ctx, proj, alternate, "alternate-host", func() error { return nil }); err != nil {
					t.Fatal(err)
				}
			}
			if prior == "failed-before-launch" {
				if err = quotaState(t, s, alternate, "failed"); err != nil {
					t.Fatal(err)
				}
			}
			if prior == "user-stopped" {
				req(t, s, "stop-alternate", "execution.stop", object{"project_id": proj, "execution_id": alternate}, "")
			}
			quotaPolicy(t, s, "find_employee", "wait")
			s.Close()
			s = openStore(t, team.dir, nil)
			id, err := s.ReserveQuotaContinuation(ctx, old)
			if err != nil {
				t.Fatal(err)
			}
			if prior != "already-launched" && prior != "user-stopped" && id != "" {
				t.Fatal("original still exhausted", id)
			}
			quotaFact(t, s, old.ExecutionID, "channel-local", "available", "quota", false)
			if prior == "already-launched" || prior == "user-stopped" {
				id, err = s.ReserveQuotaContinuation(ctx, old)
				if err != nil || id != "" && id != alternate || len(view(t, s)["executions"].([]any)) != 3 {
					t.Fatal(id, err)
				}
				return
			}
			if prior == "claimed" {
				if _, err = s.db.Exec("CREATE TRIGGER interrupt_replacement BEFORE INSERT ON executions BEGIN SELECT RAISE(ABORT,'interrupted replacement'); END"); err != nil {
					t.Fatal(err)
				}
				if next, err := s.ReserveQuotaContinuation(ctx, old); err == nil || next != "" {
					t.Fatal(next, err)
				}
				var preserved string
				if err = s.db.QueryRow("SELECT state FROM executions WHERE id=?", alternate).Scan(&preserved); err != nil || preserved != "reserved" {
					t.Fatal(preserved, err)
				}
				if _, err = s.db.Exec("DROP TRIGGER interrupt_replacement"); err != nil {
					t.Fatal(err)
				}
			}
			other := openStore(t, team.dir, nil)
			results := make(chan string, 2)
			var wg sync.WaitGroup
			for _, client := range []*Store{s, other} {
				wg.Add(1)
				go func(db *Store) {
					defer wg.Done()
					id, err := db.ReserveQuotaContinuation(ctx, old)
					if err != nil {
						t.Error(err)
					}
					results <- id
				}(client)
			}
			wg.Wait()
			close(results)
			actual := ""
			for id := range results {
				if id == "" || id == alternate || actual != "" && id != actual {
					t.Fatal(id, actual)
				}
				actual = id
			}
			preserved, err := s.ExecutionIntent(ctx, proj, alternate)
			if err != nil || preserved.EmployeeID != "alternate" {
				t.Fatal(preserved, err)
			}
			original, err := s.ExecutionIntent(ctx, proj, actual)
			if err != nil || original.EmployeeID != worker || original.WorkspaceID != job.Workspace.ID || original.TaskID != job.ID {
				t.Fatal(original, err)
			}
			var packet handoff
			if err = json.Unmarshal(original.Handoff, &packet); err != nil || packet.From != old.ExecutionID || packet.OldSession == nil || *packet.OldSession != old.SessionID {
				t.Fatal(packet, err)
			}
			var previous string
			if err = s.db.QueryRow("SELECT json_extract(body,'$.previous_execution_id') FROM executions WHERE id=?", actual).Scan(&previous); err != nil || previous != alternate {
				t.Fatal(previous, err)
			}
			var dropped string
			if err = s.db.QueryRow("SELECT state FROM executions WHERE id=?", alternate).Scan(&dropped); err != nil || !terminal(dropped) {
				t.Fatal(dropped, err)
			}
			if err = s.WithExecutionAdmission(ctx, proj, alternate, "alternate-host", func() error { t.Fatal("started superseded alternate"); return nil }); err == nil {
				t.Fatal("superseded admission accepted")
			}
			if _, err = s.ClaimExecution(ctx, proj, actual, "original-host"); err != nil {
				t.Fatal(err)
			}
			launches := 0
			if err = s.WithExecutionAdmission(ctx, proj, actual, "original-host", func() error { launches++; return nil }); err != nil {
				t.Fatal(err)
			}
			if err = s.WithExecutionAdmission(ctx, proj, actual, "original-host", func() error { launches++; return nil }); err == nil || launches != 1 {
				t.Fatal(launches, err)
			}
			again, err := other.ReserveQuotaContinuation(ctx, old)
			if err != nil || again != actual || len(view(t, s)["executions"].([]any)) != 4 {
				t.Fatal(again, err)
			}
		})
	}
}
