package delivery

import (
	"crew.local/runtime/control"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func setup(t *testing.T, tracked ...string) (string, Plan, string) {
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
	for _, name := range tracked {
		path := filepath.Join(ws, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("already in base"), 0600); err != nil {
			t.Fatal(err)
		}
		run("add", "--", name)
	}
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

func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "pinned-git" {
		if err := PinnedGit(os.Args[2:]); err != nil {
			os.Exit(1)
		}
		return
	}
	os.Exit(m.Run())
}

func TestDeliveryRevalidatesRealRepositoryAndSignatures(t *testing.T) {
	for _, attack := range []string{"changed_repository", "damaged_evidence", "late_checkout"} {
		t.Run(attack, func(t *testing.T) {
			root, p, c := setup(t)
			sign(t, root, p, c, "work", "dev", 1, true)
			r := sign(t, root, p, c, "review", "dev", 2, true)
			sign(t, root, p, c, "acceptance", "checker", 3, true)
			expected := ""
			other := filepath.Join(root, "other")
			switch attack {
			case "changed_repository":
				if err := os.Rename(p.Workspace, p.Workspace+"-original"); err != nil {
					t.Fatal(err)
				}
				if _, err := git(root, "", "clone", "--no-local", p.Workspace+"-original", p.Workspace); err != nil {
					t.Fatal(err)
				}
				if _, err := git(p.Workspace, "", "branch", "main", p.Before); err != nil {
					t.Fatal(err)
				}
				expected = "repository_identity_changed"
			case "damaged_evidence":
				if err := os.WriteFile(filepath.Join(root, p.ID, "evidence-"+r.SHA256), []byte("changed"), 0600); err != nil {
					t.Fatal(err)
				}
				expected = "evidence_unverified"
			case "late_checkout":
				if _, err := git(p.Workspace, "", "worktree", "add", "--detach", other, p.Before); err != nil {
					t.Fatal(err)
				}
				hooks := filepath.Join(root, "hooks")
				if err := os.Mkdir(hooks, 0700); err != nil {
					t.Fatal(err)
				}
				if _, err := git(p.Workspace, "", "config", "core.hooksPath", hooks); err != nil {
					t.Fatal(err)
				}
				t.Setenv("FIXTURE_OTHER_TREE", other)
				t.Setenv("FIXTURE_RESULT", filepath.Join(root, "checkout-result"))
				hook := "#!/bin/sh\n[ \"$1\" = prepared ] || exit 0\ngrep -q ' refs/crew/deliveries/' || exit 0\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR\nif git -C \"$FIXTURE_OTHER_TREE\" switch main 2>/dev/null; then echo occupied > \"$FIXTURE_RESULT\"; exit 1; fi\necho guarded > \"$FIXTURE_RESULT\"\n"
				if err := os.WriteFile(filepath.Join(hooks, "reference-transaction"), []byte(hook), 0700); err != nil {
					t.Fatal(err)
				}
				expected = "waiting_verify_target"
			}
			s, err := Advance(root, p.ID)
			if err != nil || s.Phase != expected {
				t.Fatal(s.Phase, expected, err)
			}
			ref, err := git(p.Workspace, "", "rev-parse", "main")
			if err != nil {
				t.Fatal(err)
			}
			if attack == "late_checkout" {
				note, err := os.ReadFile(filepath.Join(root, "checkout-result"))
				if err != nil || string(note) != "guarded\n" || ref != c {
					t.Fatal(string(note), ref, err)
				}
				head, err := git(other, "", "rev-parse", "HEAD")
				if err != nil || head != p.Before {
					t.Fatal(head, err)
				}
			} else if ref != p.Before {
				t.Fatal("unexpected ref update", ref)
			}
		})
	}
}

func TestHistoricalMaterialDoesNotBlockBusinessDelivery(t *testing.T) {
	root, p, c := setup(t, ".crew/crew-v1/shared/goal")
	sign(t, root, p, c, "work", "dev", 1, true)
	sign(t, root, p, c, "review", "dev", 2, true)
	sign(t, root, p, c, "acceptance", "checker", 3, true)
	state, err := Advance(root, p.ID)
	if err != nil || state.Phase != "waiting_verify_target" {
		t.Fatal(state.Phase, err)
	}
	head, err := git(p.Workspace, "", "rev-parse", "refs/heads/"+p.Target)
	if err != nil || head != c {
		t.Fatal(head, err)
	}
}

func TestMaterialsUseRegisteredBytesAtEachBoundary(t *testing.T) {
	_, p, _ := setup(t)
	doc := []byte("approved document\n")
	sum := fmt.Sprintf("%x", sha256.Sum256(doc))
	name := ".crew/crew-v1/shared/" + sum + ".json"
	files := map[string]string{name: sum}
	commit := func(name string, b []byte) string {
		t.Helper()
		path := filepath.Join(p.Workspace, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, b, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := git(p.Workspace, "", "add", "--", name); err != nil {
			t.Fatal(err)
		}
		if _, err := git(p.Workspace, "", "commit", "-qm", "edit"); err != nil {
			t.Fatal(err)
		}
		head, err := git(p.Workspace, "", "rev-parse", "HEAD")
		if err != nil {
			t.Fatal(err)
		}
		return head
	}
	check := func(c string, allow bool, ok bool) {
		t.Helper()
		err := allowedMaterials(p, c, allow, files)
		if (err == nil) != ok || (!ok && !errors.Is(err, ErrMaterialPolicy)) {
			t.Fatalf("allow=%v: %v", allow, err)
		}
	}
	c := commit(name, doc)
	check(c, true, true)
	check(c, false, false)
	p.Before = c
	check(commit("product", []byte("business")), false, true)
	check(commit(name, []byte("different bytes")), true, false)
	check(commit(name, doc), true, false)
	p.Before = commit("product", []byte("new baseline"))
	check(commit(".crew/crew-v1/shared/unregistered", doc), true, false)
	p.Before, _ = git(p.Workspace, "", "rev-parse", "HEAD")
	check(commit(".crew/crew-v1/local/record", doc), true, false)
}

func TestAutomaticCandidateChecksLatestProjectMaterials(t *testing.T) {
	for _, tc := range []struct {
		label            string
		open, registered bool
		content          string
		pass             bool
	}{
		{"registered", true, true, "registered document", true},
		{"closed", false, true, "registered document", false},
		{"unregistered", true, false, "registered document", false},
		{"changed", true, true, "edited document", false},
	} {
		t.Run(tc.label, func(t *testing.T) {
			root, base, _ := setup(t)
			doc := []byte("registered document")
			sum := fmt.Sprintf("%x", sha256.Sum256(doc))
			p := base
			p.ID = "candidate"
			p.Run = p.ID
			p.Daily = true
			p.Artifact = ".crew/crew-v1/shared/" + sum + ".json"
			p.Branch = "candidate"
			p.Workspace = filepath.Join(t.TempDir(), "linked")
			if _, err := git(base.Workspace, "", "worktree", "add", "-b", p.Branch, p.Workspace, p.Before); err != nil {
				t.Fatal(err)
			}
			if err := Schedule(root, p); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(p.Workspace, p.Artifact)
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(tc.content), 0600); err != nil {
				t.Fatal(err)
			}
			files := map[string]string{}
			if tc.registered && tc.open {
				files[p.Artifact] = sum
			}
			err := CommitProduct(root, p.ID, tc.open, files)
			if tc.pass {
				if err != nil {
					t.Fatal(err)
				}
				_, c, err := Candidate(root, p.ID)
				if err != nil {
					t.Fatal(err)
				}
				if err := allowedMaterials(p, c, false, nil); !errors.Is(err, ErrMaterialPolicy) {
					t.Fatal("closed after candidate", err)
				}
			} else {
				if !errors.Is(err, ErrMaterialPolicy) {
					t.Fatal(err)
				}
				head, err := git(p.Workspace, "", "rev-parse", "HEAD")
				if err != nil || head != p.Before {
					t.Fatal(head, err)
				}
				staged, err := git(p.Workspace, "", "diff", "--cached", "--name-only")
				if err != nil || staged != "" {
					t.Fatal(staged, err)
				}
			}
		})
	}
}
