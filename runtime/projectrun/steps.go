package projectrun

import (
	"context"
	"crew.local/runtime/domain"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// completeTextWork records only the non-Git work product. External acceptance,
// review and merge conditions still require their own candidate-bound evidence.
func completeTextWork(ctx context.Context, s *domain.Store, machine, project, run, runner string, a domain.ArtifactBinding, at time.Time) error {
	in, err := s.ExecutionIntent(ctx, project, run)
	if err != nil {
		return err
	}
	if in.StepKind != "work" {
		return completeGitStep(ctx, s, machine, in, run, runner, a, at)
	}
	var task struct {
		ID        string
		Objective json.RawMessage
		Workspace struct{ Branch *string }
		Steps     []map[string]any
	}
	if err = json.Unmarshal(in.Task, &task); err != nil {
		return err
	}

	for _, step := range task.Steps {
		if step["id"] != in.StepID {
			continue
		}
		if task.ID != in.TaskID || step["kind"] != "work" {
			return errors.New("step binding mismatch")
		}
		if task.Workspace.Branch != nil {
			return gitWork(ctx, s, machine, in, runner, step, task.Objective, at.UTC().Format(time.RFC3339Nano))
		}
		artifact := map[string]string{"locator": a.Locator, "version": a.Version}
		step["state"] = "succeeded"
		step["actor_id"] = in.EmployeeID
		step["execution_id"] = run
		step["output"] = artifact
		step["evidence"] = []any{map[string]any{"id": "verified-output-" + key(run), "source": map[string]string{"kind": "artifact", "ref": a.Locator}, "artifact": artifact, "outcome": "observed", "summary": "Read back the bounded native response and verified its SHA-256.", "checked_at": at}}
		data, err := json.Marshal(map[string]any{"task_id": task.ID, "objective": task.Objective, "step": step})
		if err != nil {
			return err
		}
		return s.RecordStep(ctx, domain.Fact{ProjectID: project, EventID: "product-" + key(run+"/"+in.StepID), SourceKind: "runner", SourceRef: runner, OccurredAt: &at, Data: data})
	}
	return fmt.Errorf("missing planned work step %s", in.StepID)
}
