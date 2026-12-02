package projectrun

import (
	"context"
	"crew.local/runtime/internal/projectdata"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

// AcceptanceDecision is captured when a user explicitly signs a displayed candidate.
// Preserve DecisionID and CheckedAt when retrying the same desktop command.
type AcceptanceDecision struct {
	DecisionID           string    `json:"decision_id"`
	ProjectID            string    `json:"project_id"`
	ExecutionID          string    `json:"execution_id"`
	ObjectiveID          string    `json:"objective_id"`
	ObjectiveRevision    int       `json:"objective_revision"`
	StepID               string    `json:"step_id"`
	StepRevision         int       `json:"step_revision"`
	CandidateExecutionID string    `json:"candidate_execution_id"`
	ArtifactID           string    `json:"artifact_id"`
	Locator              string    `json:"locator"`
	Version              string    `json:"version"`
	Outcome              string    `json:"outcome"` // passed or failed
	UserRef              string    `json:"user_ref"`
	Evidence             string    `json:"evidence"`
	CheckedAt            time.Time `json:"checked_at"`
}
type acceptedArtifact struct {
	Locator string `json:"locator"`
	Version string `json:"version"`
}
type acceptedVersion struct {
	ID       string `json:"id"`
	Revision int    `json:"revision"`
}
type acceptanceStep struct {
	ID        string            `json:"id"`
	Revision  int               `json:"revision"`
	Kind      string            `json:"kind"`
	State     string            `json:"state"`
	Depends   []string          `json:"depends_on"`
	Actor     *string           `json:"actor_id"`
	Execution *string           `json:"execution_id"`
	Input     *acceptedArtifact `json:"input"`
	Output    *acceptedArtifact `json:"output"`
	Evidence  json.RawMessage   `json:"evidence"`
	Target    *acceptedArtifact `json:"target_before"`
}
type acceptanceTask struct {
	ID        string
	Objective acceptedVersion
	Steps     []acceptanceStep
}

func currentAcceptance(ctx context.Context, s *domain.Store, d AcceptanceDecision, taskID string) (acceptanceStep, error) {
	var v struct {
		Tasks      []acceptanceTask
		Objectives []acceptedVersion
	}
	if err := projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": d.ProjectID}, &v); err != nil {
		return acceptanceStep{}, err
	}
	wanted := acceptedVersion{d.ObjectiveID, d.ObjectiveRevision}
	var current int
	for _, o := range v.Objectives {
		if o.ID == wanted.ID && o.Revision > current {
			current = o.Revision
		}
	}
	if current == wanted.Revision {
		for _, t := range v.Tasks {
			if t.ID != taskID || t.Objective != wanted {
				continue
			}
			for _, st := range t.Steps {
				if st.ID == d.StepID && st.Revision == d.StepRevision && st.Kind == "acceptance" && st.Execution != nil && *st.Execution == d.ExecutionID {
					return st, nil
				}
			}
		}
	}
	return acceptanceStep{}, errors.New("acceptance step or objective changed")
}

// RecordAcceptance records a human decision on a registered dependency output.
// Ordinary native replies only produce a deliverable and cannot invoke this method.
func RecordAcceptance(ctx context.Context, s *domain.Store, machineDir string, d AcceptanceDecision) error {
	if d.DecisionID == "" || strings.TrimSpace(d.UserRef) == "" || strings.TrimSpace(d.Evidence) == "" || d.CheckedAt.IsZero() || d.ObjectiveRevision < 1 || d.StepRevision < 1 || (d.Outcome != "passed" && d.Outcome != "failed") {
		return errors.New("explicit user decision, evidence, time and revisions required")
	}
	in, err := s.ExecutionIntent(ctx, d.ProjectID, d.ExecutionID)
	if err != nil {
		return err
	}
	if in.StepKind != "acceptance" || in.StepID != d.StepID || in.ExecutionID != d.ExecutionID || in.ProjectID != d.ProjectID {
		return errors.New("acceptance execution mismatch")
	}
	run, err := execution.Observe(rootFor(machineDir, d.ProjectID), d.ExecutionID, nil)
	if err != nil {
		return err
	}
	if run.Request.Managed == nil || !run.Request.Managed.Intent || run.Request.Managed.Project != d.ProjectID || run.Request.Managed.Employee != in.EmployeeID || run.Request.Run != in.ExecutionID || run.State != "delivered" || run.Session == "" {
		return errors.New("acceptance execution has no confirmed native result")
	}
	var planned acceptanceTask
	if err = json.Unmarshal(in.Task, &planned); err != nil {
		return err
	}
	var st acceptanceStep
	for _, step := range planned.Steps {
		if step.ID == d.StepID && step.Kind == "acceptance" && step.Revision == d.StepRevision {
			st = step
			break
		}
	}
	if st.ID == "" {
		return errors.New("acceptance revision differs from its execution")
	}
	st.Actor = &in.EmployeeID
	st.Execution = &in.ExecutionID
	event := "user-accept-" + key(d.DecisionID)
	live, liveErr := currentAcceptance(ctx, s, d, in.TaskID)
	prior, seen, err := s.StepReceipt(ctx, d.ProjectID, event)
	if err != nil {
		return err
	}
	if !seen {
		if liveErr != nil {
			return liveErr
		}
		if live.Actor == nil || *live.Actor != in.EmployeeID {
			return errors.New("acceptance assignee changed")
		}
	}
	a, err := s.Artifact(ctx, d.ProjectID, d.CandidateExecutionID, d.ArtifactID)
	if err != nil {
		return err
	}
	product := acceptedArtifact{d.Locator, d.Version}
	if a.Locator != d.Locator || a.Version != d.Version {
		return errors.New("candidate version differs from displayed artifact")
	}
	if _, err = ReadArtifact(ctx, s, d.ProjectID, d.CandidateExecutionID, d.ArtifactID); err != nil {
		return err
	}
	matched := false
	for _, dep := range planned.Steps {
		if dep.State != "succeeded" || dep.Execution == nil || *dep.Execution != d.CandidateExecutionID || dep.Output == nil || *dep.Output != product {
			continue
		}
		for _, id := range st.Depends {
			if dep.ID == id {
				matched = true
			}
		}
	}
	if !matched {
		return errors.New("candidate is not the signed dependency output of this acceptance")
	}
	evidence := map[string]any{"id": event, "source": map[string]string{"kind": "user", "ref": d.UserRef}, "artifact": product, "outcome": d.Outcome, "summary": d.Evidence, "checked_at": d.CheckedAt.UTC()}
	st.State = "failed"
	if d.Outcome == "passed" {
		st.State = "succeeded"
	}
	st.Input = &product
	st.Output = nil
	st.Evidence, err = json.Marshal([]any{evidence})
	if err != nil {
		return err
	}
	payload := map[string]any{"task_id": in.TaskID, "objective": acceptedVersion{d.ObjectiveID, d.ObjectiveRevision}, "step": st, "candidate_execution_id": d.CandidateExecutionID}
	if seen {
		var source struct {
			Candidate string `json:"candidate_execution_id"`
		}
		if err = json.Unmarshal(prior.Data, &source); err != nil {
			return err
		}
		// Preserve the exact committed fact when retrying an existing decision.
		// Its producing run was checked against the original dispatch dependencies above.
		if source.Candidate == "" {
			delete(payload, "candidate_execution_id")
		}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	if err = s.RecordStep(ctx, domain.Fact{ProjectID: d.ProjectID, EventID: event, SourceKind: "runner", SourceRef: run.Request.RunnerID, OccurredAt: &d.CheckedAt, Data: raw}); err != nil {
		return err
	}
	_, ok, err := s.StepReceipt(ctx, d.ProjectID, event)
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("decision receipt unavailable")
	}
	if seen {
		return nil
	}
	if d.Outcome == "failed" {
		var v struct {
			Tasks []struct {
				ID      string
				History []struct {
					Decision string `json:"decision_event_id"`
				} `json:"rework_history"`
			}
		}
		if err = projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": d.ProjectID}, &v); err != nil {
			return err
		}
		for _, t := range v.Tasks {
			if t.ID == in.TaskID {
				for _, round := range t.History {
					if round.Decision == event {
						return nil
					}
				}
			}
		}
		return errors.New("rejection did not reopen the reviewed candidate")
	}
	after, err := currentAcceptance(ctx, s, d, in.TaskID)
	if err != nil {
		return err
	}
	if after.State != st.State {
		return errors.New("decision no longer applies to the current acceptance step")
	}
	return nil
}
