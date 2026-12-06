package domain

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
)

func gitTask(id string, g objective, p, root string, d projectDelivery) task {
	job := makeTask(id, g, root)
	job.Project = p
	job.Employee = "dev"
	job.Workspace.Branch = ptr("work/" + id)
	job.Workspace.Target = ptr(d.Target)
	job.GitDelivery = &taskDelivery{Revision: d.Revision, Reviewer: d.Reviewer, Acceptor: "pm", Artifact: "docs/report.txt"}
	job.Steps = append(job.Steps,
		step{ID: "review", Revision: 1, Kind: "review", State: "pending", Depends: []string{"work"}, Evidence: []evidence{}},
		step{ID: "merge", Revision: 1, Kind: "merge", State: "pending", Depends: []string{"check", "review"}, Evidence: []evidence{}},
		step{ID: "verify", Revision: 1, Kind: "verify_target", State: "pending", Depends: []string{"merge"}, Evidence: []evidence{}},
	)
	return job
}

func gitTeam(t *testing.T) (*Store, string, string, objective) {
	t.Helper()
	dir := t.TempDir()
	// Only this temporary fixture repository is initialized.
	repo := filepath.Join(dir, "source")
	if err := os.Mkdir(repo, 0700); err != nil {
		t.Fatal(err)
	}
	git(t, repo, "init", "-q", "-b", "main")
	s := openStore(t, filepath.Join(dir, "machine"), fixtureVerifier)
	initializeTeam(t, s)
	const project = "git-project"
	create := projectInput(project, "project", []string{repo})
	create["positions"] = []positionArgs{{"lead", project, "pos-system", "coordinator", "PM", "", nil}, {"build", project, "lead", "executor", "Implementation", "", nil}}
	req(t, s, "project", "project.create", create, "")
	for _, pair := range [][2]string{{"pm", "lead"}, {"dev", "build"}, {"reviewer", "build"}} {
		req(t, s, "hire-"+pair[0], "employee.hire", employeeArgs{project, pair[0], pair[1], pair[0], config{1, "fixture-model", "codex", "channel-local", "Document the result.", ""}, source{"user", "hire-" + pair[0]}, executionGroup}, "")
	}
	g := makeGoal("goal", "fixed", "Deliver verified documentation.")
	req(t, s, "goal", "goal.record", object{"project_id": project, "expected_revision": 0, "objective": g}, "")
	return s, dir, project, g
}

func configureGit(t *testing.T, s *Store, p, key string, d projectDelivery, code string) message {
	t.Helper()
	return req(t, s, key, "project.delivery.configure", object{"project_id": p, "expected_revision": d.Revision - 1, "delivery": d}, code)
}

func gitStage(t *testing.T, s *Store, job task, idx int, employee string, candidate artifact) {
	t.Helper()
	ctx := context.Background()
	st := job.Steps[idx]
	run := job.ID + "-" + st.ID
	args := dispatchRequest(job, idx, run)
	args.Employee = employee
	req(t, s, "run-"+run, "execution.dispatch", args, "")
	host := "test-" + run
	if _, err := s.ClaimExecution(ctx, job.Project, run, host); err != nil {
		t.Fatal(err)
	}
	if err := s.WithExecutionAdmission(ctx, job.Project, run, host, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	ended := fact(t, "exit-"+run, host, object{"execution_id": run, "state": "exited", "detail": "Fixture process exited.", "evidence": []evidence{}})
	ended.ProjectID = job.Project
	if err := s.RecordExecutionState(ctx, ended); err != nil {
		t.Fatal(err)
	}
	st.State = "succeeded"
	st.Actor = &employee
	st.Execution = &run
	st.Evidence = []evidence{makeProof("proof-"+run, candidate, "passed")}
	switch st.Kind {
	case "work", "merge":
		output := candidate
		if st.Kind == "merge" {
			st.Input = &candidate
			st.TargetBefore = &artifact{"git:main", "old-target"}
			output.Locator = "git:" + *job.Workspace.Target + ":" + job.GitDelivery.Artifact
			output.Version = "merged-version"
			st.Evidence = append(st.Evidence, makeProof("merged-"+run, output, "passed"))
		}
		st.Output = &output
		if err := s.RegisterArtifact(ctx, ArtifactBinding{job.Project, run, "candidate", output.Locator, output.Version}); err != nil {
			t.Fatal(err)
		}
	default:
		st.Input = &candidate
	}
	result := fact(t, "receipt-"+run, host, object{"task_id": job.ID, "objective": job.Objective, "step": st})
	result.ProjectID = job.Project
	if err := s.RecordStep(ctx, result); err != nil {
		t.Fatal(err)
	}
}

func TestPublicGitDeliveryUsesPinnedSelfOrNamedReviewer(t *testing.T) {
	s, dir, p, g := gitTeam(t)
	defaults := projectDelivery{1, "main", ptr("reviewer"), []string{"Review the committed documentation."}}
	first := configureGit(t, s, p, "defaults", defaults, "")
	if again := configureGit(t, s, p, "defaults", defaults, ""); !sameJSON(first, again) {
		t.Fatal("changed configure receipt")
	}
	dedicated := gitTask("dedicated", g, p, filepath.Join(dir, "dedicated"), defaults)
	add := func(key string, job task, code string) {
		t.Helper()
		req(t, s, key, "task.plan", object{"project_id": p, "task": job}, code)
	}
	add("plan-dedicated", dedicated, "")
	defaults.Revision = 2
	defaults.Reviewer = nil
	configureGit(t, s, p, "self", defaults, "")
	stale := dedicated
	stale.ID = "stale"
	add("late-origin", stale, "revision_conflict")
	defaults.Reviewer = ptr(worker)
	defaults.Revision++
	configureGit(t, s, p, "foreign", defaults, "ineligible")
	defaults.Reviewer = nil
	defaults.Revision--
	self := gitTask("self", g, p, filepath.Join(dir, "self"), defaults)
	self.GitDelivery.Acceptor = worker
	add("foreign-acceptor", self, "ineligible")
	self.GitDelivery.Acceptor = "pm"
	add("plan-self", self, "")
	s.Close()
	s = openStore(t, filepath.Join(dir, "machine"), nil)
	get := func() object { return req(t, s, "read-project", "project.read", object{"project_id": p}, "").Data }
	snap := get()
	project := snap["project"].(object)
	if project["git_delivery"].(object)["revision"] != float64(2) || project["git_delivery"].(object)["reviewer_id"] != nil {
		t.Fatal(project)
	}
	projects := req(t, s, "workspace", "workspace.read", object{}, "").Data["projects"].([]any)
	if !slices.ContainsFunc(projects, func(v any) bool { return sameJSON(v, project) }) {
		t.Fatal(projects)
	}
	for _, job := range []task{dedicated, self} {
		reviewer := "dev"
		wrong := "reviewer"
		if job.ID == "dedicated" {
			reviewer, wrong = wrong, reviewer
		}
		candidate := artifact{"git:" + *job.Workspace.Branch + ":docs/report.txt", "commit-" + job.ID}
		gitStage(t, s, job, 0, "dev", candidate)
		wrongReview := dispatchRequest(job, 2, "wrong-"+job.ID)
		wrongReview.Employee = wrong
		req(t, s, wrongReview.Run, "execution.dispatch", wrongReview, "ineligible")
		wrongAcceptor := dispatchRequest(job, 1, "wrong-accept-"+job.ID)
		req(t, s, wrongAcceptor.Run, "execution.dispatch", wrongAcceptor, "ineligible")
		gitStage(t, s, job, 1, "pm", candidate)
		gitStage(t, s, job, 2, reviewer, candidate)
		gitStage(t, s, job, 3, "dev", candidate)
		gitStage(t, s, job, 4, "pm", artifact{"git:" + *job.Workspace.Target + ":" + job.GitDelivery.Artifact, "merged-version"})
		var rows []task
		if err := json.Unmarshal(asJSON(t, get()["tasks"]), &rows); err != nil {
			t.Fatal(err)
		}
		for _, got := range rows {
			if got.ID == job.ID {
				review := findStep(&got, "review")
				if got.State != "completed" || got.GitDelivery.Revision != job.GitDelivery.Revision || !sameJSON(got.GitDelivery.Reviewer, job.GitDelivery.Reviewer) || got.GitDelivery.Repository != project["roots"].([]any)[0] || !slices.Contains(got.Acceptance, defaults.Acceptance[0]) || review.Actor == nil || *review.Actor != reviewer || review.Input == nil || *review.Input != candidate {
					t.Fatal(got)
				}
			}
		}
	}
	signed := signoff{p, self.Objective, source{"user", "explicit-git-signoff"}, []acceptedItem{{g.Acceptance[0], self.ID, versionRef{"check", 1}, self.ID + "-check", artifact{"git:work/self:docs/report.txt", "commit-self"}, "proof-self-check"}}}
	bad := signed
	bad.Items = append([]acceptedItem{}, signed.Items...)
	bad.Items[0].Artifact.Version = "unreviewed-commit"
	req(t, s, "wrong-version", "goal.accept", bad, "revision_conflict")
	req(t, s, "user-accepts", "goal.accept", signed, "")
	if len(get()["goal_acceptances"].([]any)) != 1 {
		t.Fatal("missing versioned goal signature")
	}

}

func TestIndependentGitChangesCannotShareAWorktreeOrBranch(t *testing.T) {
	s, dir, p, g := gitTeam(t)
	d := projectDelivery{1, "main", nil, []string{}}
	configureGit(t, s, p, "defaults", d, "")
	job := gitTask("one", g, p, filepath.Join(dir, "future", "one"), d)
	add := func(key string, job task, code string) {
		t.Helper()
		req(t, s, key, "task.plan", object{"project_id": p, "task": job}, code)
	}
	missing := job
	missing.ID = "missing-review"
	missing.Steps = job.Steps[:2]
	add("incomplete-git-plan", missing, "invalid_request")
	add("one", job, "")
	readonly := job
	readonly.ID = "read-only-check"
	candidate := artifact{"git:" + *job.Workspace.Branch + ":docs/report.txt", "known-candidate"}
	readonly.Inputs = []artifact{candidate}
	readonly.Steps = []step{{ID: "inspect", Revision: 1, Kind: "review", State: "pending", Depends: []string{}, Evidence: []evidence{}}}
	add("same-change-read-only", readonly, "")

	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(dir, alias); err != nil {
		t.Fatal(err)
	}
	other := gitTask("two", g, p, filepath.Join(alias, "future", "one"), d)
	add("duplicate-directory", other, "revision_conflict")
	other.Workspace.Root = filepath.Join(dir, "future", "two")
	other.Workspace.Branch = job.Workspace.Branch
	add("duplicate-branch", other, "revision_conflict")
	other.Workspace.Branch = ptr("work/two")
	other.Workspace.ID = job.Workspace.ID
	add("duplicate-workspace", other, "revision_conflict")
	other.Workspace.ID = "ws-two"
	other.GitDelivery.Artifact = "../outside"
	add("escaping-output", other, "invalid_request")
	other.GitDelivery.Artifact = "second.txt"
	other.Workspace.Root = filepath.Join(dir, "source")
	add("primary-worktree", other, "revision_conflict")
	other.Workspace.Root = filepath.Join(dir, "future", "two")
	second := openStore(t, filepath.Join(dir, "machine"), nil)
	var wg sync.WaitGroup
	codes := make(chan string, 2)
	for i, client := range []*Store{s, second} {
		copy := other
		if i == 1 {
			copy.ID = "competing"
			copy.Workspace.ID = "ws-competing"
			copy.Workspace.Branch = ptr("work/competing")
		}
		input := payload(t, copy.ID, "task.plan", object{"project_id": p, "task": copy})
		wg.Add(1)
		go func(client *Store) {
			defer wg.Done()
			raw, err := client.Call(context.Background(), input)
			if err != nil {
				t.Error(err)
				return
			}
			var m message
			if err = json.Unmarshal(raw, &m); err != nil {
				t.Error(err)
				return
			}
			if m.OK {
				codes <- "ok"
			} else {
				codes <- m.Error.Code
			}
		}(client)
	}
	wg.Wait()
	close(codes)
	counts := map[string]int{}
	for code := range codes {
		counts[code]++
	}
	if counts["ok"] != 1 || counts["revision_conflict"] != 1 {
		t.Fatal(counts)
	}
}
