// Package projectrun connects durable crew.v1 execution intents to detached hosts.
package projectrun

import (
	"context"
	"crew.local/runtime/internal/projectdata"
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
		if s.State == "waiting_quota" {
			if err = os.WriteFile(filepath.Join(root, run, "quota-refresh"), nil, 0600); err != nil {
				return err
			}
			return execution.StartDetached(exec.Command(worker, "host", root, run))
		}
		if len(s.Events) > 0 {
			return Sync(ctx, store, root, run)
		}
		return execution.StartDetached(exec.Command(worker, "host", root, run))
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	r := execution.Request{Run: run, Task: in.TaskID, Prompt: in.Instructions, Workspace: in.WorkspaceRoot, Harness: in.Harness, ChannelID: in.ChannelID, Model: in.Model, Effort: in.Effort, DutyPrompt: in.DutyPrompt, RunnerID: "local-project-runner", ProviderScope: in.CredentialRef,
		Managed: &execution.ManagedRun{Project: project, Employee: in.EmployeeID, Session: "session-" + key(project+"/"+run), Intent: true}}
	r.ClaimBeforeWork = in.MVPAssignment != nil
	if r.ProviderScope == "" {
		r.ProviderScope = "native-default"
	}
	if err = preparePlannedGit(ctx, store, machine, worker, in); err != nil {
		return err
	}
	if err = continueGitPlan(ctx, store, machine, worker, in); err != nil {
		return err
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
	v, err := projectdata.View(ctx, store, project)
	if err != nil {
		return err
	}
	var issues []error
	for _, r := range v.Executions {
		switch r.State {
		case "exited", "failed", "stopped":
			root := rootFor(machine, project)
			observed, err := execution.Observe(root, r.ID, nil)
			if err != nil {
				if !errors.Is(err, os.ErrNotExist) {
					issues = append(issues, fmt.Errorf("%s: %w", r.ID, err))
				}
				continue
			}
			if r.State == "exited" && observed.State == "waiting_quota" {
				err = stage(ctx, store, machine, worker, project, r.ID)
			} else {
				err = Sync(ctx, store, root, r.ID)
			}
			if err != nil {
				issues = append(issues, fmt.Errorf("%s: %w", r.ID, err))
			}
			continue
		case "stop_requested":
			if err := forwardStop(ctx, store, machine, project, r.ID); err != nil {
				issues = append(issues, fmt.Errorf("%s: %w", r.ID, err))
			}
			continue
		}
		if err := stage(ctx, store, machine, worker, project, r.ID); err != nil {
			issues = append(issues, fmt.Errorf("%s: %w", r.ID, err))
		}
	}
	return errors.Join(issues...)
}

// Finish is called by the detached host, independently of the desktop process.
func Finish(ctx context.Context, root, run string) (result error) {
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
	// Display import is independent of terminal receipts and quota admission.
	meteringErr := errors.Join(syncDisplayBatches(ctx, store, root, run, s), syncRunUsage(ctx, store, root, run, s))
	defer func() { result = errors.Join(result, meteringErr) }()
	if err = syncObservedRun(ctx, store, root, run, s, false, true); err != nil {
		return err
	}
	if s.State == "waiting_quota" {
		worker, err := os.Executable()
		if err != nil {
			return err
		}
		return monitorQuota(ctx, store, string(b), worker, root, s)
	}
	if s.Request.LocalSubscription {
		return nil
	}
	if s.State == "delivered" && (s.Request.Harness == "codex" || s.Request.Harness == "antigravity") || s.State == "failed" && s.Request.ProviderRef != "" {
		observation, err := execution.ObserveQuota(ctx, s)
		if err == nil && (observation.Status == "available" || observation.Status == "exhausted" || observation.Model != "" && !observation.SampledAt.IsZero()) {
			return quotaMeasurement(ctx, store, s, observation)
		}
	}
	return nil
}
