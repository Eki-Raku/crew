package main

import (
	"encoding/json"

	"crew.local/runtime/projectrun"
)

func (d *Desktop) ProjectGitBranches(project, root string) ([]projectrun.GitBranch, error) {
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return nil, err
	}
	info, err := projectrun.GitProject(d.ctx, store, project, root)
	return info.Branches, err
}

func (d *Desktop) PlanProjectGit(request string) (string, error) {
	var req struct {
		Data struct {
			Task struct {
				Workspace struct {
					Root   string
					Target string `json:"target_branch"`
				}
				Delivery projectrun.GitTaskOptions `json:"git_delivery"`
			}
		}
	}
	if err := json.Unmarshal([]byte(request), &req); err != nil {
		return "", err
	}
	task := req.Data.Task
	opts := task.Delivery
	opts.RepoRoot = task.Workspace.Root
	opts.TargetBranch = task.Workspace.Target
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return "", err
	}
	response, err := projectrun.PlanGitTask(d.ctx, store, d.org.root, json.RawMessage(request), opts)
	return string(response), err
}
