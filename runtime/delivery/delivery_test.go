package delivery

import (
	"crew.local/runtime/control"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func setup(t *testing.T) (string, Plan, string) {
	t.Helper()
	root := t.TempDir()
	ws := filepath.Join(root, "workspace")
	if err := os.Mkdir(ws, 0700); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) string {
		t.Helper()
		s, e := git(ws, "", args...)
		if e != nil {
			t.Fatal(args, e)
		}
		return s
	}
	run("init", "-q", "-b", "main")
	run("config", "user.name", "Fixture")
	run("config", "user.email", "fixture@example.invalid")
	run("commit", "-qm", "base", "--allow-empty")
	before := run("rev-parse", "HEAD")
	run("switch", "-qc", "feature")
	if err := os.WriteFile(filepath.Join(ws, "file"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	run("add", "file")
	run("commit", "-qm", "feature")
	candidate := run("rev-parse", "HEAD")
	p := Plan{ID: "plan", Task: "task", Run: "run", Project: "project", Revision: 1, Objective: "goal-v1", Criteria: "verify file", Developer: "dev", Acceptor: "checker", Workspace: ws, Branch: "feature", Target: "main", Before: before, Artifact: "file"}
	store := filepath.Join(root, "private")
	if err := Schedule(store, p); err != nil {
		t.Fatal(err)
	}
	return store, p, candidate
}
func sign(t *testing.T, root string, p Plan, candidate, gate, actor string, seq uint64, pass bool) Receipt {
	t.Helper()
	data := []byte("fixture evidence " + gate)
	source := filepath.Join(t.TempDir(), "receipt")
	if err := os.WriteFile(source, data, 0600); err != nil {
		t.Fatal(err)
	}
	r := Receipt{Request: gate, Seq: seq, Plan: p.ID, Revision: p.Revision, Candidate: candidate, Gate: gate, Actor: actor, Passed: pass, Evidence: source, SHA256: fmt.Sprintf("%x", sha256.Sum256(data))}
	if err := Receive(root, r); err != nil {
		t.Fatal(err)
	}
	return r
}
func TestFailedOrStaleInputsNeverMerge(t *testing.T) {
	for _, phase := range []string{"acceptance_failed", "candidate_changed", "target_changed", "non_fast_forward"} {
		t.Run(phase, func(t *testing.T) {
			root, p, c := setup(t)
			if phase == "non_fast_forward" {
				base, err := git(p.Workspace, "", "commit-tree", c+"^{tree}", "-m", "unrelated")
				if err != nil {
					t.Fatal(err)
				}
				if _, err = git(p.Workspace, "", "update-ref", "refs/heads/main", base); err != nil {
					t.Fatal(err)
				}
				p.Before = base
				p.ID = "unrelated"
				if err := Schedule(root, p); err != nil {
					t.Fatal(err)
				}
			}
			sign(t, root, p, c, "work", "dev", 1, true)
			sign(t, root, p, c, "review", "dev", 3, true)
			sign(t, root, p, c, "acceptance", "checker", 5, phase != "acceptance_failed")
			if phase == "candidate_changed" {
				if _, err := git(p.Workspace, "", "commit", "--allow-empty", "-qm", "another"); err != nil {
					t.Fatal(err)
				}
			}
			if phase == "target_changed" {
				if _, err := git(p.Workspace, "", "update-ref", "refs/heads/main", c); err != nil {
					t.Fatal(err)
				}
			}
			s, err := Advance(root, p.ID)
			if err != nil || s.Phase != phase || s.Merged != "" {
				t.Fatal(s, err)
			}
			refs, err := git(p.Workspace, "", "for-each-ref", "refs/crew/deliveries")
			if err != nil || refs != "" {
				t.Fatal(refs, err)
			}
		})
	}
}
func TestGitCommitBeforeRunnerReceipt(t *testing.T) {
	root, p, c := setup(t)
	sign(t, root, p, c, "work", "dev", 1, true)
	sign(t, root, p, c, "acceptance", "checker", 2, true)
	r := sign(t, root, p, c, "review", "dev", 3, true)
	if err := Receive(root, r); err != nil {
		t.Fatal(err)
	}
	r.Passed = false
	if err := Receive(root, r); err == nil {
		t.Fatal("reused request altered")
	}
	before, _ := Inspect(root, p.ID)
	if _, err := Advance(root, p.ID); err != nil {
		t.Fatal(err)
	}
	// Simulate the process dying after Git commits its ref transaction but before saving state.
	if err := control.Save(filepath.Join(root, p.ID, "state.json"), before); err != nil {
		t.Fatal(err)
	}
	after, err := Advance(root, p.ID)
	if err != nil || after.Phase != "waiting_verify_target" || after.Merged != c {
		t.Fatal(after, err)
	}
	sign(t, root, p, c, "verify_target", "checker", 4, true)
	after, err = Advance(root, p.ID)
	if err != nil || after.Phase != "completed" {
		t.Fatal(after, err)
	}
}
