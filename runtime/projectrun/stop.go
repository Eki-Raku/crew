package projectrun

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"crew.local/runtime/control"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/internal/projectdata"
)

// Stop accepts a crew.v1 execution.stop envelope. The response acknowledges
// the command. The stopped state comes only from the target host or a reserved
// execution that the domain proved had never crossed its launch boundary.
func Stop(ctx context.Context, s *domain.Store, machine string, request json.RawMessage) (json.RawMessage, error) {
	var env envelope
	var id ids
	if json.Unmarshal(request, &env) != nil || env.Op != "execution.stop" || json.Unmarshal(env.Data, &id) != nil || !filepath.IsAbs(machine) || !control.ValidID(id.Run) {
		return nil, errors.New("execution.stop and an absolute machine directory required")
	}
	out, err := s.Call(ctx, request)
	if err != nil {
		return out, err
	}
	if err = json.Unmarshal(out, &env); err != nil || !env.OK {
		return out, err
	}
	return out, forwardStop(ctx, s, machine, id.Project, id.Run)
}
func forwardStop(ctx context.Context, s *domain.Store, machine, project, run string) error {
	// requestStop has already serialized this command with quota recovery.
	// Only its original, still pending execution may receive a host stop.
	v, err := projectdata.View(ctx, s, project)
	if err != nil {
		return err
	}
	pending := false
	for _, e := range v.Executions {
		if e.ID == run {
			pending = e.State == "stop_requested"
			break
		}
	}
	if !pending {
		return nil
	}
	in, err := s.ExecutionIntent(ctx, project, run)
	if err != nil {
		return err
	}
	root := rootFor(machine, project)
	snap, err := execution.Observe(root, run, nil)
	if errors.Is(err, os.ErrNotExist) {
		v, err := projectdata.View(ctx, s, project)
		if err != nil {
			return err
		}
		for _, e := range v.Executions {
			if e.ID == run && e.State == "stop_requested" && e.Runner == nil {
				data, _ := json.Marshal(map[string]any{"execution_id": run, "state": "stopped", "detail": "No worker had claimed the reservation.", "evidence": []any{}})
				return s.RecordExecutionState(ctx, domain.Fact{ProjectID: project, EventID: "unclaimed-stop-" + key(run), SourceKind: "runner", SourceRef: "unclaimed-reservation", Data: data})
			}
		}
		return nil
	}
	if err != nil {
		return err
	}
	actual, err := filepath.EvalSymlinks(machine)
	if err != nil {
		return err
	}
	pointer, err := os.ReadFile(filepath.Join(root, ".machine"))
	if err != nil {
		return err
	}
	r := snap.Request
	if string(pointer) != actual || r.Run != in.ExecutionID || r.Managed == nil || !r.Managed.Intent || r.Managed.Project != in.ProjectID || r.Managed.Employee != in.EmployeeID || r.Task != in.TaskID || r.Workspace != in.WorkspaceRoot {
		return errors.New("stop target differs from its registered dispatch")
	}
	switch snap.State {
	case "waiting_quota":
		return settleQuotaStop(ctx, s, snap)
	case "delivered", "stopped", "stopped_before_launch", "failed":
		return Sync(ctx, s, root, run)
	}
	return execution.Stop(root, execution.ProjectStopRequest(run))
}
