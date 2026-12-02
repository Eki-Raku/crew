//go:build linux || darwin

package projectrun

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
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
	for _, mode := range []string{"daily_git_review", "daily_git_self", "daily_git_main", "daily_git_main_dirty", "daily_git_main_moved", "daily_git_main_conflicted"} {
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
	var pending, gitState string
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
			if mode == "daily_git_main_dirty" || mode == "daily_git_main_moved" || mode == "daily_git_main_conflicted" {
				pending, gitState = prepareTargetChange(t, ctx, repo, mode)
			}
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
		if pending != "" && st.Phase == pending {
			if after := targetState(t, ctx, repo); after != gitState {
				t.Fatalf("target changed while blocked: %q / %q", gitState, after)
			}
			store, err := domain.Open(machine)
			if err != nil {
				t.Fatal(err)
			}
			var view struct {
				Tasks []struct {
					State string
					Steps []acceptanceStep
				}
			}
			err = projectdata.Read(ctx, store, "project.read", map[string]string{"project_id": p}, &view)
			store.Close()
			if err != nil {
				t.Fatal(err)
			}
			if len(view.Tasks) == 1 && view.Tasks[0].State == "blocked" {
				for _, step := range view.Tasks[0].Steps {
					if step.Kind == "merge" && step.State == "failed" && bytes.Contains(step.Evidence, []byte(pending)) {
						return
					}
				}
			}
		}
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
	targetBranch := "delivery"
	if mode == "daily_git_main" {
		targetBranch = "main"
	}
	got, err := gitLocal(ctx, repo, "show", targetBranch+":welcome.txt")
	if err != nil || got != "Welcome to our local cafe." {
		t.Fatal(got, err)
	}
	target, _ := gitLocal(ctx, repo, "rev-parse", targetBranch)
	if target != candidate.Version {
		t.Fatal("different target version")
	}
	if mode == "daily_git_main" {
		body, e := os.ReadFile(filepath.Join(repo, "welcome.txt"))
		status, err := gitLocal(ctx, repo, "status", "--porcelain")
		if e != nil || string(bytes.TrimSpace(body)) != got || err != nil || status != "" {
			t.Fatal("primary checkout not clean", status, e, err)
		}
	} else if _, err = os.Stat(filepath.Join(repo, "welcome.txt")); !os.IsNotExist(err) {
		t.Fatal("primary checkout changed")
	}
	t.Logf("mode=%s target=%s commit=%s signed work, acceptance, review, merge and verify_target", mode, targetBranch, target)
}

// The subprocess owns the desktop-side store and launches the delivery host.
// The observer releases the merge fixture only after the desktop process exits.
func TestGitDeliveryAfterParentExit(t *testing.T) {
	for _, mode := range []string{"daily_git_self", "daily_git_main"} {
		t.Run(mode, func(t *testing.T) { t.Parallel(); verifyGitAfterParentExit(t, mode) })
	}
}
func verifyGitAfterParentExit(t *testing.T, mode string) {
	t.Helper()
	dir := t.TempDir()
	cmd := exec.Command(os.Args[0], "-test.run=^TestDailyGitDelivery$/^"+mode+"$")
	cmd.Env = append(os.Environ(), "CREW_GIT_EXIT_TEST_DIR="+dir, "CREW_VERIFY_LIVE_GIT=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatal(string(out), err)
	}
	machine := filepath.Join(dir, "machine")
	root := deliveryRoot(machine, "project-daily")
	before, err := delivery.Inspect(root, "run-work")
	// The child checked the domain review and recorded acceptance before exit.
	// The detached host imports those sign-offs into the delivery ledger asynchronously.
	if err != nil || before.Merged != "" || before.Candidate == "" {
		t.Fatal("missing unmerged candidate at exit", before.Phase, err)
	}
	ref := "refs/heads/" + before.Plan.Target
	reflog := func() string {
		t.Helper()
		log, err := gitLocal(context.Background(), before.Plan.Workspace, "reflog", "show", "--format=%H", ref)
		if err != nil {
			t.Fatal(err)
		}
		return log
	}
	prior := reflog()
	if strings.Split(prior, "\n")[0] != before.Plan.Before {
		t.Fatal("target advanced before parent exit", prior)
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
			if !st.Receipts["review"].Passed || !st.Receipts["acceptance"].Passed {
				t.Fatal("completed without both sign-offs", st.Receipts)
			}
			if got := reflog(); got != before.Candidate+"\n"+prior {
				t.Fatal("expected exactly one target update after parent exit", got)
			}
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

func targetState(t *testing.T, ctx context.Context, repo string) string {
	t.Helper()
	var all []string
	for _, args := range [][]string{{"rev-parse", "HEAD"}, {"ls-files", "--stage"}, {"status", "--porcelain"}, {"diff"}, {"diff", "--cached"}} {
		body, err := gitLocal(ctx, repo, args...)
		if err != nil {
			t.Fatal(err)
		}
		all = append(all, body)
	}
	b, _ := os.ReadFile(filepath.Join(repo, "notes.txt"))
	return strings.Join(all, "\n") + string(b)
}
func prepareTargetChange(t *testing.T, ctx context.Context, repo, mode string) (string, string) {
	t.Helper()
	git := func(args ...string) {
		if _, err := gitLocal(ctx, repo, append([]string{"-c", "user.name=Tester", "-c", "user.email=tester@localhost"}, args...)...); err != nil {
			t.Fatal(args, err)
		}
	}
	write := func(body string) {
		if err := os.WriteFile(filepath.Join(repo, "notes.txt"), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	phase := "target_dirty"
	if mode == "daily_git_main_conflicted" {
		git("checkout", "-qb", "other")
		write("other text")
		git("add", "notes.txt")
		git("commit", "-qm", "Other edit")
		git("checkout", "-q", "main")
	}
	write("original staged text")
	git("add", "notes.txt")
	switch mode {
	case "daily_git_main_dirty":
		write("unstaged text")
	case "daily_git_main_moved":
		git("commit", "-qm", "Independent target edit")
		phase = "target_changed"
	case "daily_git_main_conflicted":
		git("commit", "-qm", "Independent target edit")
		if _, err := gitLocal(ctx, repo, "-c", "user.name=Tester", "-c", "user.email=tester@localhost", "merge", "other"); err == nil {
			t.Fatal("expected a real Git conflict")
		}
		entries, _ := gitLocal(ctx, repo, "ls-files", "-u")
		if entries == "" {
			t.Fatal("missing conflict entries")
		}
		phase = "target_conflicted"
	}
	return phase, targetState(t, ctx, repo)
}
