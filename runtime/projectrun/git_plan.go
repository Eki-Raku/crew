package projectrun

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"crew.local/runtime/control"
	"crew.local/runtime/delivery"
	"crew.local/runtime/domain"
	"crew.local/runtime/internal/projectdata"
)

type GitBranch struct {
	Name       string `json:"name"`
	Commit     string `json:"commit"`
	CheckedOut bool   `json:"checked_out"`
	Selectable bool   `json:"selectable"`
}
type GitProjectInfo struct {
	RepoRoot string      `json:"repo_root"`
	Branches []GitBranch `json:"branches"`
}
type GitTaskOptions struct {
	RepoRoot     string `json:"repo_root"`
	TargetBranch string `json:"target_branch"`
	ArtifactPath string `json:"artifact_path"`
	ReviewerID   string `json:"reviewer_id"`
	AcceptorID   string `json:"acceptor_id"`
}
type taskGitPolicy struct {
	ProjectRevision int     `json:"project_revision"`
	ReviewerID      *string `json:"reviewer_id"`
	AcceptorID      string  `json:"acceptor_id"`
	ArtifactPath    string  `json:"artifact_path"`
	RepositoryRoot  string  `json:"repository_root,omitempty"`
}
type gitAssignment struct {
	Checkout string `json:"target_checkout,omitempty"`
	Options  GitTaskOptions
	Before   string
	Request  json.RawMessage
}

func gitLocal(ctx context.Context, root string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", root}, args...)...)
	cmd.Env = []string{}
	for _, v := range os.Environ() {
		if !strings.HasPrefix(v, "GIT_") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	b, err := cmd.Output()
	return strings.TrimSpace(string(b)), err
}
func GitProject(ctx context.Context, s *domain.Store, projectID, repoRoot string) (GitProjectInfo, error) {
	var out GitProjectInfo
	var v struct {
		Project struct {
			ID    string
			Roots []string
		}
	}
	if err := projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": projectID}, &v); err != nil {
		return out, err
	}
	if v.Project.ID != projectID || !slices.Contains(v.Project.Roots, repoRoot) {
		return out, errors.New("choose a registered project root")
	}
	top, err := gitLocal(ctx, repoRoot, "rev-parse", "--show-toplevel")
	actual, e := filepath.EvalSymlinks(repoRoot)
	if err != nil || e != nil || top != actual {
		return out, errors.New("project root is not a local Git working tree")
	}
	refs, err := gitLocal(ctx, repoRoot, "for-each-ref", "--format=%(refname:strip=2)%00%(objectname)%00%(worktreepath)", "refs/heads")
	if err != nil {
		return out, err
	}
	out.RepoRoot = repoRoot
	for _, line := range strings.Split(refs, "\n") {
		f := strings.SplitN(line, "\x00", 3)
		if len(f) == 3 {
			out.Branches = append(out.Branches, GitBranch{Name: f[0], Commit: f[1], CheckedOut: f[2] != "", Selectable: f[2] == "" || filepath.Clean(f[2]) == actual})
		}
	}
	return out, nil
}
func gitTaskDir(machine, p, t string) string {
	return filepath.Join(machine, "crew-v1", "git-tasks", key(p), key(t))
}

// PlanGitTask persists the normal five-step task and its local delivery assignment.
// The development worktree is allocated when its work execution is dispatched.
func PlanGitTask(ctx context.Context, s *domain.Store, machine string, request json.RawMessage, o GitTaskOptions) (json.RawMessage, error) {
	var env map[string]json.RawMessage
	var data struct {
		Project string                     `json:"project_id"`
		Task    map[string]json.RawMessage `json:"task"`
	}
	if !filepath.IsAbs(machine) || json.Unmarshal(request, &env) != nil || string(env["op"]) != `"task.plan"` || json.Unmarshal(env["data"], &data) != nil {
		return nil, errors.New("task.plan required")
	}
	var task, dev string
	var steps []acceptanceStep
	if json.Unmarshal(data.Task["id"], &task) != nil || !control.ValidID(task) || !control.ValidID(data.Project) || json.Unmarshal(data.Task["employee_id"], &dev) != nil || json.Unmarshal(data.Task["steps"], &steps) != nil {
		return nil, errors.New("invalid Git task")
	}
	if !filepath.IsLocal(o.ArtifactPath) || strings.HasPrefix(o.ArtifactPath, "-") || o.AcceptorID == "" {
		return nil, errors.New("select a product path and acceptance employee")
	}
	var frozen taskGitPolicy
	if err := json.Unmarshal(data.Task["git_delivery"], &frozen); err != nil {
		return nil, errors.New("pin task.git_delivery to the project delivery settings")
	}
	reviewer := ""
	if frozen.ReviewerID != nil {
		reviewer = *frozen.ReviewerID
	}
	if reviewer != o.ReviewerID || frozen.AcceptorID != o.AcceptorID || frozen.ArtifactPath != o.ArtifactPath || frozen.RepositoryRoot != "" && frozen.RepositoryRoot != o.RepoRoot {
		return nil, errors.New("local Git options differ from the frozen task assignment")
	}
	frozen.RepositoryRoot = o.RepoRoot
	data.Task["git_delivery"], _ = json.Marshal(frozen)
	found := map[string]string{}
	for _, st := range steps {
		found[st.Kind] = st.ID
	}
	if len(steps) != 5 || len(found) != 5 {
		return nil, errors.New("plan work, review, acceptance, merge and verify_target")
	}
	for _, kind := range []string{"work", "review", "acceptance", "merge", "verify_target"} {
		if found[kind] == "" {
			return nil, fmt.Errorf("missing %s step", kind)
		}
	}
	dir := gitTaskDir(machine, data.Project, task)
	var ws map[string]any
	if json.Unmarshal(data.Task["workspace"], &ws) != nil || ws == nil {
		return nil, errors.New("missing task workspace")
	}
	if target, ok := ws["target_branch"].(string); ok && target != "" && target != o.TargetBranch {
		return nil, errors.New("target differs from the task workspace")
	}
	ws["root"] = filepath.Join(dir, "worktree")
	ws["branch"] = "crew/task-" + key(task)[:20]
	ws["target_branch"] = o.TargetBranch
	data.Task["workspace"], _ = json.Marshal(ws)
	env["data"], _ = json.Marshal(data)
	canonical, err := json.Marshal(env)
	if err != nil {
		return nil, err
	}
	var response json.RawMessage
	err = control.WithLock(dir, func() error {
		path := filepath.Join(dir, "assignment.json")
		var a gitAssignment
		created := false
		if err := control.Read(path, &a); err == nil {
			if a.Options != o || string(a.Request) != string(canonical) {
				return errors.New("Git assignment differs from saved task")
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		} else {
			info, err := GitProject(ctx, s, data.Project, o.RepoRoot)
			if err != nil {
				return err
			}
			for _, b := range info.Branches {
				if b.Name == o.TargetBranch && b.Selectable {
					a.Before = b.Commit
					if b.CheckedOut {
						a.Checkout = o.RepoRoot
					}
				}
			}
			if a.Before == "" {
				return errors.New("select an existing target branch available for local delivery")
			}
			for _, employee := range []string{dev, o.ReviewerID, o.AcceptorID} {
				if employee != "" {
					if _, err := gitEmployee(ctx, s, data.Project, employee); err != nil {
						return err
					}
				}
			}
			a.Options = o
			a.Request = canonical
			created = true
			if err := control.Save(path, a); err != nil {
				return err
			}
		}
		var e error
		response, e = s.Call(ctx, canonical)
		var result envelope
		if created && e == nil && json.Unmarshal(response, &result) == nil && !result.OK {
			return os.Remove(path)
		}
		return e
	})
	return response, err
}

type gitConfig struct {
	Channel  string `json:"channel_id"`
	Revision int
}

func gitEmployee(ctx context.Context, s *domain.Store, project, id string) (gitConfig, error) {
	var v struct {
		Employees []struct {
			ID       string
			Project  string `json:"project_id"`
			Archived bool
			Config   gitConfig
		}
	}
	if err := projectdata.Read(ctx, s, "workspace.read", map[string]any{}, &v); err != nil {
		return gitConfig{}, err
	}
	for _, e := range v.Employees {
		if e.ID == id && e.Project == project && !e.Archived {
			return e.Config, nil
		}
	}
	return gitConfig{}, errors.New("employee is unavailable in this project")
}
func preparePlannedGit(ctx context.Context, s *domain.Store, machine, worker string, in domain.DispatchIntent) error {
	if in.StepKind != "work" {
		return nil
	}
	dir := gitTaskDir(machine, in.ProjectID, in.TaskID)
	var a gitAssignment
	if err := control.Read(filepath.Join(dir, "assignment.json"), &a); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	var t struct {
		Workspace struct {
			Branch string
			Target string `json:"target_branch"`
		}
		Delivery   *taskGitPolicy `json:"git_delivery"`
		Objective  acceptedVersion
		Acceptance []string
	}
	if err := json.Unmarshal(in.Task, &t); err != nil {
		return err
	}
	o := a.Options
	if t.Delivery == nil || t.Delivery.AcceptorID != o.AcceptorID || t.Delivery.ArtifactPath != o.ArtifactPath || t.Delivery.RepositoryRoot != o.RepoRoot || t.Workspace.Target != o.TargetBranch {
		return errors.New("dispatch differs from frozen Git assignment")
	}
	reviewer := ""
	if t.Delivery.ReviewerID != nil {
		reviewer = *t.Delivery.ReviewerID
	}
	if reviewer != o.ReviewerID {
		return errors.New("reviewer differs from frozen Git assignment")
	}
	p := delivery.Plan{Daily: true, TargetCheckout: a.Checkout, Project: in.ProjectID, Task: in.TaskID, Run: in.ExecutionID, ID: in.ExecutionID, Revision: 1, Objective: fmt.Sprintf("%s@%d", t.Objective.ID, t.Objective.Revision), Criteria: strings.Join(t.Acceptance, "\n"), Developer: in.EmployeeID, DeveloperChannel: in.ChannelID, Reviewer: o.ReviewerID, Acceptor: o.AcceptorID, Workspace: in.WorkspaceRoot, Branch: t.Workspace.Branch, Target: o.TargetBranch, Before: a.Before, Artifact: o.ArtifactPath}
	if p.Reviewer != "" {
		cfg, err := gitEmployee(ctx, s, p.Project, p.Reviewer)
		if err != nil {
			return err
		}
		p.ReviewerChannel = cfg.Channel
	}
	actual, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return err
	}
	if p.Workspace != filepath.Join(actual, "worktree") {
		return errors.New("planned worktree differs from dispatch")
	}
	return control.WithLock(dir, func() error {
		if _, err := os.Lstat(p.Workspace); errors.Is(err, os.ErrNotExist) {
			if _, err := gitLocal(ctx, o.RepoRoot, "worktree", "add", "-b", p.Branch, p.Workspace, a.Before); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		return PrepareDelivery(machine, worker, p)
	})
}
