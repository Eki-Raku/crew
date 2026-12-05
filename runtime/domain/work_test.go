package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const proj = "project-daily"
const worker = "employee-coordinator"

func utc() string { return time.Now().UTC().Format(time.RFC3339Nano) }
func asJSON(t *testing.T, value any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
func req(t *testing.T, s *Store, id, op string, v any, code string) message {
	return call(t, s, payload(t, id, op, v), code)
}
func makeGoal(id, mode, original string) objective {
	return objective{id, 1, mode, original, []string{"Preserve all targets."}, []string{"Verify result."}, source{"user", "message:goal"}, utc()}
}
func putGoal(t *testing.T, s *Store, key string, g objective, expected int, code string) {
	req(t, s, key, "goal.record", object{"project_id": proj, "objective": g, "expected_revision": expected}, code)
}
func makeTask(id string, g objective, root string) task {
	return task{ID: id, Project: proj, Objective: versionRef{g.ID, g.Revision}, Employee: worker, State: "queued", Workspace: workspace{ID: "ws-" + id, Root: root}, Instructions: "Implement the current stage.", Acceptance: g.Acceptance, Inputs: []artifact{}, Steps: []step{
		{ID: "work", Revision: 1, Kind: "work", State: "pending", Depends: []string{}, Evidence: []evidence{}},
		{ID: "check", Revision: 1, Kind: "acceptance", State: "pending", Depends: []string{"work"}, Evidence: []evidence{}},
	}}
}
func dispatchRequest(t task, i int, id string) dispatchArgs {
	return dispatchArgs{t.Project, id, t.ID, versionRef{t.Steps[i].ID, t.Steps[i].Revision}, t.Employee, 1, t.Objective, nil}
}
func makeProof(id string, a artifact, result string) evidence {
	return evidence{id, source{"artifact", "receipt:" + id}, a, result, "Verified artifact version.", utc()}
}
func fact(t *testing.T, id, run string, data any) Fact {
	return Fact{ProjectID: proj, EventID: id, SourceKind: "runner", SourceRef: run, Data: asJSON(t, data)}
}
func exitTestRun(t *testing.T, s *Store, task task, run string) string {
	t.Helper()
	ctx := context.Background()
	intent, err := s.ExecutionIntent(ctx, proj, run)
	if err != nil || intent.WorkspaceRoot != task.Workspace.Root || intent.EmployeeID != worker {
		t.Fatal(intent, err)
	}
	host := "host-" + run
	claim, err := s.ClaimExecution(ctx, proj, run, host)
	if err != nil || !claim.Fresh {
		t.Fatal(claim, err)
	}
	if err = s.WithExecutionAdmission(ctx, proj, run, host, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if twice, err := s.ClaimExecution(ctx, proj, run, "retry-host"); err != nil || twice.Fresh || twice.RunnerID != host {
		t.Fatal(twice, err)
	}
	b := SessionBinding{ProjectID: proj, ExecutionID: run, EmployeeID: worker, SessionID: "session-" + run, RunnerID: host, Harness: intent.Harness, ProviderScope: "fixture-profile", NativeID: "test-" + run, UpstreamRef: "job-" + run}
	if err = s.BindSession(ctx, b); err != nil {
		t.Fatal(err)
	}
	if err = s.WithExecutionAdmission(ctx, proj, run, host, func() error { t.Fatal("duplicate launch"); return nil }); err == nil {
		t.Fatal("expected uncertain launch rejection")
	}
	if err = s.RecordExecutionState(ctx, fact(t, "exit-"+run, host, object{"execution_id": run, "state": "exited", "detail": "Test process exited", "evidence": []evidence{}})); err != nil {
		t.Fatal(err)
	}
	return host
}
func commitStage(t *testing.T, s *Store, task task, i int, run string, candidate artifact) step {
	t.Helper()
	ctx := context.Background()
	host := exitTestRun(t, s, task, run)
	var err error
	delivered := task.Steps[i]
	delivered.Actor = ptr(worker)
	delivered.Execution = &run
	delivered.State = "succeeded"
	delivered.Evidence = []evidence{makeProof("proof-"+run, candidate, "passed")}
	if delivered.Kind == "work" {
		if err = s.RegisterArtifact(ctx, ArtifactBinding{proj, run, "result", candidate.Locator, candidate.Version}); err != nil {
			t.Fatal(err)
		}
		delivered.Output = &candidate
	} else {
		delivered.Input = &candidate
	}
	ev := fact(t, "step-"+run, host, object{"task_id": task.ID, "objective": task.Objective, "step": delivered})
	if err = s.RecordStep(ctx, ev); err != nil {
		t.Fatal(err)
	}
	if err = s.RecordStep(ctx, ev); err != nil {
		t.Fatal(err)
	}
	return delivered
}
func ptr[T any](v T) *T { return &v }
func view(t *testing.T, s *Store) object {
	return req(t, s, "view", "project.read", object{"project_id": proj}, "").Data
}
func artifactFile(t *testing.T, dir, contents string) artifact {
	t.Helper()
	p := filepath.Join(dir, "report.txt")
	if err := os.WriteFile(p, []byte(contents), 0600); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return artifact{p, fmt.Sprintf("sha256:%x", sha256.Sum256(b))}
}
func TestFixedGoalSignoffAndRebuild(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	ctx := context.Background()
	root := view(t, s)["project"].(object)["roots"].([]any)[0].(string)
	g := makeGoal("g", "fixed", "Keep macOS, Linux and Windows acceptance.")
	putGoal(t, s, "goal", g, 0, "")
	job := makeTask("task", g, root)
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": job}, "")
	d := Decision{"release", 1, "Do not drop Windows or Linux.", "user:decision"}
	if err := s.RecordDecision(ctx, proj, d); err != nil {
		t.Fatal(err)
	}
	d.Text = "macOS only"
	assertCode(t, s.RecordDecision(ctx, proj, d), "revision_conflict")
	req(t, s, "dispatch", "execution.dispatch", dispatchRequest(job, 0, "work-run"), "")
	req(t, s, "dispatch", "execution.dispatch", dispatchRequest(job, 0, "work-run"), "")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, dir, nil)
	a := artifactFile(t, root, "verified on fixture")
	commitStage(t, s, job, 0, "work-run", a)
	sign := signoff{proj, job.Objective, source{"user", "message:accept"}, []acceptedItem{{g.Acceptance[0], job.ID, versionRef{"check", 1}, "check-run", a, "proof-check-run"}}}
	req(t, s, "too-early", "goal.accept", sign, "revision_conflict")
	req(t, s, "check", "execution.dispatch", dispatchRequest(job, 1, "check-run"), "")
	commitStage(t, s, job, 1, "check-run", a)
	wrong := sign
	wrong.Items = append([]acceptedItem(nil), sign.Items...)
	wrong.Items[0].Artifact.Version = "v-unchecked"
	req(t, s, "bad-artifact", "goal.accept", wrong, "revision_conflict")
	req(t, s, "accept", "goal.accept", sign, "")
	g.Revision = 2
	g.Constraints = append(g.Constraints, "Preserve a fourth target.")
	putGoal(t, s, "revise", g, 1, "")
	req(t, s, "old-sign", "goal.accept", sign, "revision_conflict")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, dir, nil)
	v := view(t, s)
	if len(v["objectives"].([]any)) != 2 || len(v["goal_acceptances"].([]any)) != 1 || v["tasks"].([]any)[0].(object)["state"] == "completed" {
		t.Fatal(v)
	}
	b, err := s.WorkContext(ctx, proj, job.ID)
	if err != nil || !bytes.Contains(b, []byte(g.Original)) || !bytes.Contains(b, []byte("Do not drop Windows")) {
		t.Fatal(err, string(b))
	}
	if _, err = s.Artifact(ctx, "other-project", "work-run", "result"); err == nil {
		t.Fatal("cross-project artifact leak")
	}
	if _, err = s.Artifact(ctx, proj, "check-run", "result"); err == nil {
		t.Fatal("cross-execution artifact leak")
	}
}
func TestMissionWaitNewFactPauseStop(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	root := view(t, s)["project"].(object)["roots"].([]any)[0].(string)
	g := makeGoal("mission", "loop", "持续发现并改善我的Tango for Two游戏的使用问题，从用户角度出发优化反直觉的功能和排版")
	putGoal(t, s, "goal", g, 0, "")
	v := versionRef{g.ID, 1}
	first := makeProof("finding", artifactFile(t, root, "synthetic observation A"), "observed")
	c := cycle{"cycle-1", 1, v, versionRef{"stage", 1}, "Collect a versioned observation", "running", []evidence{first}, []evidence{}, nil}
	l := loop{v, "running", []cycle{c}, 1}
	save := func(key string, want string) {
		req(t, s, key, "loop.record", object{"project_id": proj, "expected_revision": l.Revision - 1, "loop": l}, want)
	}
	save("begin", "")
	job := makeTask("child", g, root)
	job.Cycle = &c.ID
	job.Stage = &c.Stage
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": job}, "")
	for i, run := range []string{"child-work", "child-check"} {
		req(t, s, run, "execution.dispatch", dispatchRequest(job, i, run), "")
		commitStage(t, s, job, i, run, first.Artifact)
	}
	l.Cycles[0].Revision++
	l.Cycles[0].State = "completed"
	l.Cycles[0].Feedback = []evidence{makeProof("feedback", first.Artifact, "observed")}
	l.Cycles[0].Next = ptr("A genuinely new observation")
	l.State = "waiting"
	l.Revision++
	save("wait", "")
	req(t, s, "cannot-sign-mission", "goal.accept", signoff{proj, v, source{"user", "message:stop"}, []acceptedItem{}}, "invalid_request")
	s.Close()
	s = openStore(t, dir, nil)
	if got := view(t, s)["loops"].([]any)[0].(object)["state"]; got != "waiting" {
		t.Fatal(got)
	}
	next := c
	next.ID = "cycle-2"
	l.Cycles = append(l.Cycles, next)
	l.State = "running"
	l.Revision++
	save("repeat", "revision_conflict")
	fresh := makeProof("new-information", artifactFile(t, root, "synthetic observation B"), "observed")
	l.Cycles[1].Observations = []evidence{fresh}
	save("wake", "")
	// Starting a third cycle in the same change that closes the second must
	// not turn repeated observations into a new trigger.
	l.Cycles[1].Revision++
	l.Cycles[1].State = "completed"
	l.Cycles[1].Feedback = []evidence{fresh}
	next.ID = "cycle-3"
	next.Stage = versionRef{"improve", 1}
	next.StageGoal = "Recheck a newly reported player path"
	next.Observations = []evidence{fresh}
	l.Cycles = append(l.Cycles, next)
	l.Revision++
	save("rotate-without-fact", "revision_conflict")
	next.Observations = []evidence{makeProof("third-observation", artifactFile(t, root, "synthetic observation C"), "observed")}
	l.Cycles[2] = next
	save("continue-after-feedback", "")
	l.State = "paused"
	l.Revision++
	save("pause", "")
	newJob := makeTask("later", g, root)
	newJob.Cycle = &next.ID
	newJob.Stage = &next.Stage
	req(t, s, "paused-plan", "task.plan", object{"project_id": proj, "task": newJob}, "ineligible")
	l.State = "stopped"
	l.Revision++
	save("stop", "")
	l.State = "running"
	l.Revision++
	save("resurrect", "revision_conflict")
	if b, err := s.WorkContext(context.Background(), proj, job.ID); err != nil || !strings.Contains(string(b), g.Original) {
		t.Fatal(err)
	}
}
func TestEmployeeConcurrentReservations(t *testing.T) {
	dir := t.TempDir()
	s1 := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s1)
	s2 := openStore(t, dir, nil)
	g := makeGoal("g", "fixed", "Deliver.")
	putGoal(t, s1, "g", g, 0, "")
	root := view(t, s1)["project"].(object)["roots"].([]any)[0].(string)
	var wg sync.WaitGroup
	results := make(chan string, 2)
	for i, s := range []*Store{s1, s2} {
		j := makeTask(fmt.Sprint("t", i), g, root)
		req(t, s, "plan"+j.ID, "task.plan", object{"project_id": proj, "task": j}, "")
		raw := payload(t, j.ID, "execution.dispatch", dispatchRequest(j, 0, "run-"+j.ID))
		wg.Add(1)
		go func() {
			defer wg.Done()
			b, err := s.Call(context.Background(), raw)
			if err != nil {
				results <- err.Error()
				return
			}
			var m message
			json.Unmarshal(b, &m)
			if m.OK {
				results <- "ok"
			} else {
				results <- m.Error.Code
			}
		}()
	}
	wg.Wait()
	close(results)
	counts := map[string]int{}
	for k := range results {
		counts[k]++
	}
	if counts["ok"] != 1 || counts["employee_busy"] != 1 {
		t.Fatal(counts)
	}
}

func TestLiveGoalAndEmployeeConfigurationReceipts(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	ctx := context.Background()
	g := makeGoal("g", "fixed", "Original goal")
	putGoal(t, s, "g", g, 0, "")
	root := view(t, s)["project"].(object)["roots"].([]any)[0].(string)
	j := makeTask("j", g, root)
	req(t, s, "p", "task.plan", object{"project_id": proj, "task": j}, "")
	req(t, s, "d", "execution.dispatch", dispatchRequest(j, 0, "r"), "")
	s.ClaimExecution(ctx, proj, "r", "host")
	if err := s.WithExecutionAdmission(ctx, proj, "r", "host", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := s.BindSession(ctx, SessionBinding{ProjectID: proj, ExecutionID: "r", EmployeeID: worker, SessionID: "session", RunnerID: "host", Harness: "codex", ProviderScope: "fixture-profile", NativeID: "n", UpstreamRef: "job"}); err != nil {
		t.Fatal(err)
	}
	g.Revision = 2
	g.Constraints = append(g.Constraints, "User clarified target")
	putGoal(t, s, "g2", g, 1, "")
	c := config{2, "fixture-model-alt", "codex", "channel-local", "New duties", ""}
	req(t, s, "configure", "employee.configure", object{"employee_id": worker, "expected_revision": 1, "config": c}, "")
	req(t, s, "take", "session.takeover", object{"project_id": proj, "session_id": "session", "expected_epoch": 1}, "")
	if err := s.DeliverPendingUpdates(ctx, proj, "r", "session", 2, func(u PendingUpdate) error { t.Fatal("sent while human owned"); return nil }); err == nil {
		t.Fatal("expected owner fence")
	}
	// Rebuild two effective checks with the native handback result from this execution.
	req(t, s, "return", "session.handback", object{"project_id": proj, "session_id": "session", "expected_epoch": 2}, "")
	receipt := recoveryData(t, proj, "return", "r")
	var rec recovery
	json.Unmarshal(receipt.Data, &rec)
	rec.Session = "session"
	receipt.SourceRef = "host"
	receipt.Data = asJSON(t, rec)
	if err := s.RecordHandback(ctx, receipt); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s = openStore(t, dir, nil)
	var sent []PendingUpdate
	if err := s.DeliverPendingUpdatesForTurn(ctx, proj, "r", "session", 4, "turn-2", func(u PendingUpdate) error { sent = append(sent, u); return nil }); err != nil {
		t.Fatal(err)
	}
	if len(sent) != 2 {
		t.Fatal(sent)
	}
	if err := s.DeliverPendingUpdates(ctx, proj, "r", "session", 4, func(u PendingUpdate) error { t.Fatal("duplicate native update"); return nil }); err != nil {
		t.Fatal(err)
	}
	for _, u := range sent {
		proof := []evidence{makeProof("ack-"+u.Kind, artifact{"native:n", "turn-2"}, "observed")}
		var receipt Fact
		if u.Kind == "goal.sync" {
			if !bytes.Contains(u.Data, []byte("User clarified")) {
				t.Fatal(string(u.Data))
			}
			receipt = fact(t, "ack-"+u.Kind, "host", goalUpdate{"r", versionRef{"g", 2}, "effective", proof})
		} else {
			if u.Field != "duty_prompt" || u.Value != "New duties" {
				t.Fatal(u)
			}
			receipt = nativeDutyFact(t, u, "item-2", "ack-"+u.Kind)
		}
		if err := s.RecordUpdateReceipt(ctx, u.Kind, receipt); err != nil {
			t.Fatal(err)
		}
	}
	d, err := s.ExecutionIntent(ctx, proj, "r")
	if err != nil || d.Model != "fixture-model" || d.ConfigRevision != 1 || d.DutyPrompt == "New duties" {
		t.Fatal(d, err)
	}
	v := view(t, s)
	var next, effective int
	for _, raw := range v["execution_updates"].([]any) {
		u := raw.(object)["data"].(object)
		if u["status"] == "next_execution" {
			next++
		}
		if u["status"] == "effective" {
			effective++
		}
	}
	if next != 1 || effective != 2 {
		t.Fatal(v["execution_updates"])
	}
}

func TestOnlyBoundRunCanRecordStateOrSuccessfulStep(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	ctx := context.Background()
	initializeTeam(t, s)
	g := makeGoal("g", "fixed", "Verify the signed work.")
	putGoal(t, s, "goal", g, 0, "")
	task := makeTask("t", g, dir)
	req(t, s, "plan", "task.plan", object{"project_id": proj, "task": task}, "")
	req(t, s, "dispatch", "execution.dispatch", dispatchRequest(task, 0, "r"), "")
	claim, err := s.ClaimExecution(ctx, proj, "r", "host")
	if err != nil || !claim.Fresh {
		t.Fatal(claim, err)
	}
	state := func(id, kind, who, status string) error {
		f := fact(t, id, who, object{"execution_id": "r", "state": status, "detail": "test observation", "evidence": []evidence{}})
		f.SourceKind = kind
		return s.RecordExecutionState(ctx, f)
	}
	assertCode(t, state("no-launch", "runner", "host", "exited"), "revision_conflict")
	if err = s.WithExecutionAdmission(ctx, proj, "r", "host", func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	b := SessionBinding{ProjectID: proj, ExecutionID: "r", EmployeeID: worker, SessionID: "crew-session", RunnerID: "host", Harness: "codex", ProviderScope: "fixture-profile", NativeID: "provider-session", UpstreamRef: "job"}
	if err = s.BindSession(ctx, b); err != nil {
		t.Fatal(err)
	}
	assertCode(t, state("other-runner", "runner", "someone-else", "stopped"), "revision_conflict")
	assertCode(t, state("other-native", "native", "different-session", "exited"), "revision_conflict")
	if err = state("actual-native", "native", "provider-session", "waiting_input"); err != nil {
		t.Fatal(err)
	}
	product := artifactFile(t, dir, "signed")
	if err = s.RegisterArtifact(ctx, ArtifactBinding{proj, "r", "result", product.Locator, product.Version}); err != nil {
		t.Fatal(err)
	}
	step := task.Steps[0]
	step.Actor, step.Execution, step.Output = ptr(worker), ptr("r"), &product
	step.State = "succeeded"
	step.Evidence = []evidence{makeProof("candidate", product, "observed")}
	stepFact := fact(t, "step", "someone-else", object{"task_id": task.ID, "objective": task.Objective, "step": step})
	assertCode(t, s.RecordStep(ctx, stepFact), "revision_conflict")
	if err = state("failed", "runner", "host", "failed"); err != nil {
		t.Fatal(err)
	}
	stepFact.SourceRef = "host"
	assertCode(t, s.RecordStep(ctx, stepFact), "revision_conflict")
	if got := view(t, s)["tasks"].([]any)[0].(object)["state"]; got != "blocked" {
		t.Fatal(got)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, dir, nil)
	if err = state("failed", "runner", "host", "failed"); err != nil {
		t.Fatal("replay after reopen", err)
	}
}
