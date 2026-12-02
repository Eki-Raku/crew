// Package projectrun connects durable crew.v1 execution intents to detached hosts.
package projectrun

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"crew.local/runtime/control"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

type envelope struct {
	Version, Kind, Op string
	Data              json.RawMessage
	OK                bool
}
type ids struct {
	Project string `json:"project_id"`
	Run     string `json:"execution_id"`
}

func key(id string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(id))) }
func rootFor(machine, project string) string {
	return filepath.Join(machine, "crew-v1", "project-runs", key(project))
}
func read(ctx context.Context, s *domain.Store, op string, data any, out any) error {
	req, _ := json.Marshal(map[string]any{"version": "crew.v1", "kind": "request", "request_id": "read-" + op, "op": op, "data": data})
	raw, err := s.Call(ctx, req)
	if err != nil {
		return err
	}
	var env envelope
	if err = json.Unmarshal(raw, &env); err != nil {
		return err
	}
	if !env.OK {
		return errors.New("domain view unavailable")
	}
	return json.Unmarshal(env.Data, out)
}

type projectView struct {
	Project struct {
		ID       string
		Material string `json:"material_root"`
	}
	Executions []struct{ ID, State string }
}

func view(ctx context.Context, store *domain.Store, project string) (projectView, error) {
	var v projectView
	err := read(ctx, store, "project.read", map[string]string{"project_id": project}, &v)
	if err == nil && v.Project.ID != project {
		err = errors.New("project identity mismatch")
	}
	return v, err
}

func Dispatch(ctx context.Context, store *domain.Store, machineDir, workerPath string, request json.RawMessage) (json.RawMessage, error) {
	var e envelope
	var id ids
	if json.Unmarshal(request, &e) != nil || e.Op != "execution.dispatch" || json.Unmarshal(e.Data, &id) != nil {
		return nil, errors.New("execution.dispatch required")
	}
	response, err := store.Call(ctx, request)
	if err != nil {
		return response, err
	}
	if err = json.Unmarshal(response, &e); err != nil || !e.OK {
		return response, err
	}
	return response, stage(ctx, store, machineDir, workerPath, id.Project, id.Run)
}
func stage(ctx context.Context, store *domain.Store, machine, worker, project, run string) error {
	if !filepath.IsAbs(machine) || !filepath.IsAbs(worker) || !control.ValidID(run) {
		return errors.New("invalid machine, worker or execution ID")
	}
	in, err := store.ExecutionIntent(ctx, project, run)
	if err != nil {
		return err
	}
	if in.ProjectID != project || in.ExecutionID != run {
		return errors.New("execution intent mismatch")
	}
	root := rootFor(machine, project)
	if err = execution.AttachControl(root, machine); err != nil {
		return err
	}
	// A persisted request is authoritative. No new native launch is inferred from
	// a worker being absent, a timeout or a stale PID.
	if s, err := execution.Observe(root, run, nil); err == nil {
		if s.Request.Managed == nil || s.Request.Managed.Project != project {
			return errors.New("local intent conflict")
		}
		if len(s.Events) > 0 {
			return Sync(ctx, store, root, run)
		}
		return execution.StartDetached(exec.Command(worker, "host", root, run))
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	r := execution.Request{Run: run, Task: in.TaskID, Prompt: in.Instructions, Workspace: in.WorkspaceRoot, Harness: in.Harness, ChannelID: in.ChannelID, Model: in.Model, DutyPrompt: in.DutyPrompt, RunnerID: "local-project-runner", ProviderScope: in.CredentialRef,
		Managed: &execution.ManagedRun{Project: project, Employee: in.EmployeeID, Session: "session-" + key(project+"/"+run), Intent: true}}
	if r.ProviderScope == "" {
		r.ProviderScope = "native-default"
	}
	bound, err := execution.ApplyBinding(r, in.Binding)
	if err != nil {
		return err
	}
	return execution.Start(root, worker, bound)
}

// Recover reopens project intents and reconciles existing output. The same
// execution ID and independent-host reservation arbitrate concurrent recoveries.
func Recover(ctx context.Context, store *domain.Store, machine, worker, project string) error {
	v, err := view(ctx, store, project)
	if err != nil {
		return err
	}
	var issues []error
	for _, r := range v.Executions {
		switch r.State {
		case "exited", "failed", "stopped":
			root := rootFor(machine, project)
			if _, err := os.Stat(filepath.Join(root, r.ID, "request.json")); err == nil {
				if err = Sync(ctx, store, root, r.ID); err != nil {
					issues = append(issues, err)
				}
			}
			continue
		case "stop_requested":
			root := rootFor(machine, project)
			if err := execution.Stop(root, execution.StopRequest{Command: "domain-stop-" + key(r.ID), Run: r.ID}); err != nil {
				issues = append(issues, err)
			}
		}
		if err := stage(ctx, store, machine, worker, project, r.ID); err != nil {
			issues = append(issues, fmt.Errorf("%s: %w", r.ID, err))
		}
	}
	return errors.Join(issues...)
}

// Finish is called by the detached host, independently of the desktop process.
func Finish(ctx context.Context, root, run string) error {
	s, err := execution.Observe(root, run, nil)
	if err != nil {
		return err
	}
	if s.Request.Managed == nil || !s.Request.Managed.Intent {
		return nil
	}
	b, err := os.ReadFile(filepath.Join(root, ".machine"))
	if err != nil {
		return err
	}
	store, err := domain.Open(string(b))
	if err != nil {
		return err
	}
	defer store.Close()
	return Sync(ctx, store, root, run)
}
