//go:build linux || darwin

package projectrun

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/delivery"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/internal/projectdata"
)

const dailyGitCLI = `#!/bin/sh
if [ "$1" = --version ]; then echo fixture-1;exit; fi
if [ "$1" = app-server ];then exit 1;fi
while [ "$1" != -o ]; do shift; done
out=$2
run=$(basename "$(dirname "$out")")
cat > "$(dirname "$out")/input"
if [ -n "$CREW_GIT_EXIT_TEST_DIR" ] && grep -Fq 'Assigned step: merge.' "$(dirname "$out")/input"; then
  while [ ! -f "$CREW_GIT_EXIT_TEST_DIR/parent-exited" ]; do sleep 0.05; done
fi
printf '{"type":"thread.started","thread_id":"native-%s"}\n' "$run"
if [ "$run" = run-work ]; then
  printf 'Welcome to our local cafe.' > welcome.txt
  git add -- welcome.txt && git -c user.name=Cafe -c user.email=cafe@local.invalid commit -qm 'Write cafe welcome' || exit 1
  printf 'Committed welcome.txt' > "$out"
elif grep -Fq 'only JSON with candidate' "$(dirname "$out")/input"; then
  sha=$(git rev-parse HEAD)
  [ "$(git show "$sha:welcome.txt")" = "Welcome to our local cafe." ] || exit 1
  printf '{"outcome":"passed","candidate":"%s","summary":"Read welcome.txt at this commit and verified the complete requested welcome."}' "$sha" > "$out"
else
  printf 'Inspected local task' > "$out"
fi
printf '%s\n' '{"type":"turn.completed"}'
`

func TestDailyGitDelivery(t *testing.T) {
	for _, mode := range []string{"daily_git_review", "daily_git_self"} {
		t.Run(mode, func(t *testing.T) { t.Parallel(); testProjectRun(t, true, mode, false) })
	}
}
func verifyDailyGit(t *testing.T, ctx context.Context, s *domain.Store, machine, repo, mode string) {
	t.Helper()
	p := "project-daily"
	root := deliveryRoot(machine, p)
	dir := rootFor(machine, p)
	deadline := time.Now().Add(28 * time.Second)
	if os.Getenv("CREW_VERIFY_LIVE_GIT") == "1" {
		deadline = time.Now().Add(9 * time.Minute)
		t.Log("local Git project", repo)
	}
	var cur acceptanceTask
	var candidate domain.ArtifactBinding
	for {
		var v struct{ Tasks []acceptanceTask }
		if err := projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": p}, &v); err != nil {
			t.Fatal(err)
		}
		cur = v.Tasks[0]
		var accept string
		reviewed := false
		for _, step := range cur.Steps {
			if step.Kind == "acceptance" && step.Execution != nil {
				accept = *step.Execution
			}
			if step.Kind == "review" && step.State == "succeeded" {
				reviewed = true
			}
		}
		snap, _ := execution.Observe(dir, accept, nil)
		if reviewed && snap.State == "delivered" {
			var err error
			candidate, err = s.Artifact(ctx, p, "run-work", "candidate")
			if err != nil {
				t.Fatal(err)
			}
			body, err := ReadArtifact(ctx, s, p, "run-work", "candidate")
			if err != nil || !bytes.Equal(bytes.TrimSpace(body), []byte("Welcome to our local cafe.")) {
				t.Fatal(string(body), err)
			}
			d := AcceptanceDecision{DecisionID: "sign-git-work", ProjectID: p, ExecutionID: accept, ObjectiveID: cur.Objective.ID, ObjectiveRevision: cur.Objective.Revision, StepID: "step-acceptance", StepRevision: 1, CandidateExecutionID: "run-work", ArtifactID: "candidate", Locator: candidate.Locator, Version: candidate.Version, Outcome: "passed", UserRef: "local-product-check", Evidence: "Read the entire candidate and confirmed the exact cafe welcome.", CheckedAt: time.Now().UTC()}
			if err = RecordAcceptance(ctx, s, machine, d); err != nil {
				t.Fatal(err)
			}
			break
		}
		if time.Now().After(deadline) {
			st, _ := delivery.Inspect(root, "run-work")
			t.Fatalf("review and acceptance not ready: %+v, gates %+v", cur, st)
		}
		time.Sleep(60 * time.Millisecond)
	}
	if os.Getenv("CREW_GIT_EXIT_TEST_DIR") != "" {
		return
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	for {
		st, _ := delivery.Inspect(root, "run-work")
		if st.Phase == "completed" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("desktop closed: %#v", st)
		}
		time.Sleep(90 * time.Millisecond)
	}
	s, err := domain.Open(machine)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var v struct {
		Tasks []struct {
			State string
			Steps []acceptanceStep
		}
		Executions []struct{ ID, State string }
	}
	if err = projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": p}, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Executions) != 5 || v.Tasks[0].State != "completed" {
		t.Fatal(v)
	}
	for _, st := range v.Tasks[0].Steps {
		want := "employee-dev"
		if st.Kind == "acceptance" || st.Kind == "verify_target" || st.Kind == "review" && mode == "daily_git_review" {
			want = "employee-coordinator"
		}
		if st.Actor == nil || *st.Actor != want {
			t.Fatal("unexpected Git signer", st)
		}
		if st.State != "succeeded" || st.Execution == nil {
			t.Fatal(st)
		}
		snap, err := execution.Observe(dir, *st.Execution, nil)
		if err != nil || snap.State != "delivered" || snap.Session == "" {
			t.Fatal("missing native session", st.Kind, err)
		}
		if st.Kind == "merge" {
			body, err := ReadArtifact(ctx, s, p, *st.Execution, "target")
			if err != nil || string(bytes.TrimSpace(body)) != "Welcome to our local cafe." {
				t.Fatal("target artifact", err)
			}
		}
	}
	got, err := gitLocal(ctx, repo, "show", "delivery:welcome.txt")
	if err != nil || got != "Welcome to our local cafe." {
		t.Fatal(got, err)
	}
	target, _ := gitLocal(ctx, repo, "rev-parse", "delivery")
	if target != candidate.Version {
		t.Fatal("different target version")
	}
	if _, err = os.Stat(filepath.Join(repo, "welcome.txt")); !os.IsNotExist(err) {
		t.Fatal("primary checkout changed")
	}
	t.Logf("mode=%s target=delivery commit=%s signed work, acceptance, review, merge and verify_target", mode, target)
}

// The subprocess owns the desktop-side store and launches the delivery host.
// The observer releases the merge fixture only after the desktop process exits.
func TestGitDeliveryAfterParentExit(t *testing.T) {
	dir := t.TempDir()
	cmd := exec.Command(os.Args[0], "-test.run=^TestDailyGitDelivery$/^daily_git_self$")
	cmd.Env = append(os.Environ(), "CREW_GIT_EXIT_TEST_DIR="+dir, "CREW_VERIFY_LIVE_GIT=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatal(string(out), err)
	}
	machine := filepath.Join(dir, "machine")
	root := deliveryRoot(machine, "project-daily")
	before, err := delivery.Inspect(root, "run-work")
	if err != nil || before.Merged != "" || !before.Receipts["review"].Passed {
		t.Fatal("missing pre-exit signed candidate", before.Phase, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "parent-exited"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	for until := time.Now().Add(15 * time.Second); ; time.Sleep(60 * time.Millisecond) {
		st, err := delivery.Inspect(root, "run-work")
		if err != nil {
			t.Fatal(err)
		}
		if st.Phase == "completed" {
			target, err := gitLocal(context.Background(), st.Plan.Workspace, "rev-parse", "refs/heads/"+st.Plan.Target)
			if err != nil || target != before.Candidate || target != st.Merged {
				t.Fatal(target, st.Merged, err)
			}
			break
		}
		if time.Now().After(until) {
			t.Fatal(st.Phase)
		}
	}
	s, err := domain.Open(machine)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	v, err := projectdata.View(context.Background(), s, "project-daily")
	if err != nil || len(v.Executions) != 5 {
		t.Fatal(v.Executions, err)
	}
	for _, r := range v.Executions {
		snap, err := execution.Observe(rootFor(machine, "project-daily"), r.ID, nil)
		if err != nil || snap.State != "delivered" {
			t.Fatal(r, err)
		}
		n := 0
		for _, e := range snap.Events {
			if e.Source == "host" && e.Type == "upstream_started" {
				n++
			}
		}
		if n != 1 {
			t.Fatal(r, n)
		}
	}
}
