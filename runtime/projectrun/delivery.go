package projectrun

import (
	"context"
	"crew.local/runtime/delivery"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/internal/projectdata"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

func deliveryRoot(machine, project string) string {
	return filepath.Join(machine, "crew-v1", "project-deliveries", key(project))
}

// PrepareDelivery persists the explicit reviewer/acceptance assignment before dispatch.
// The execution ID names the immutable delivery plan in the machine directory.
func PrepareDelivery(machine, worker string, p delivery.Plan) error {
	if p.ID != p.Run || !filepath.IsAbs(worker) {
		return errors.New("bind the plan ID to the work execution ID")
	}
	root := deliveryRoot(machine, p.Project)
	if err := execution.AttachControl(root, machine); err != nil {
		return err
	}
	if err := delivery.Schedule(root, p); err != nil {
		return err
	}
	return execution.StartDetached(exec.Command(worker, "delivery-host", root, p.ID))
}

type recordedStep struct {
	Task      string `json:"task_id"`
	Objective struct {
		ID       string
		Revision int
	} `json:"objective"`
	Step struct {
		Kind, State   string
		Actor         string `json:"actor_id"`
		Run           string `json:"execution_id"`
		Input, Output *struct{ Locator, Version string }
		Evidence      []struct{ Outcome string }
	}
}

// ReceiveDomainStep imports the exact durable domain event. The runner never
// manufactures an acceptance or review result from a native reply.
func ReceiveDomainStep(ctx context.Context, store *domain.Store, machine, project, work, event string) error {
	root := deliveryRoot(machine, project)
	state, err := delivery.Inspect(root, work)
	if err != nil {
		return err
	}
	var cursor uint64
	for {
		page, err := readStepPage(ctx, store, project, cursor)
		if err != nil {
			return err
		}
		for _, e := range page.Events {
			if e.ID == event {
				return importStep(root, work, state, e)
			}
		}
		if !page.More || page.Next <= cursor {
			return errors.New("signed domain event not found")
		}
		cursor = page.Next
	}
}

type stepEvent struct {
	ID    string          `json:"event_id"`
	Seq   uint64          `json:"seq"`
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}
type stepPage struct {
	Events []stepEvent `json:"events"`
	Next   uint64      `json:"next_seq"`
	More   bool        `json:"has_more"`
}

func readStepPage(ctx context.Context, s *domain.Store, project string, cursor uint64) (stepPage, error) {
	var p stepPage
	err := projectdata.Read(ctx, s, "events.read", map[string]any{"project_id": project, "after_seq": cursor, "limit": 100}, &p)
	return p, err
}
func importStep(root, work string, state delivery.State, e stepEvent) error {
	var fact recordedStep
	if e.Event != "step.recorded" || json.Unmarshal(e.Data, &fact) != nil || fact.Task != state.Plan.Task || fact.Step.Run == "" || state.Plan.Objective != fmt.Sprintf("%s@%d", fact.Objective.ID, fact.Objective.Revision) {
		return errors.New("domain sign-off does not match the plan")
	}
	v := fact.Step
	product := v.Input
	if v.Kind == "work" {
		product = v.Output
		if v.Run != work {
			return errors.New("wrong work execution")
		}
	}
	if product == nil || v.State != "succeeded" && v.State != "failed" {
		return errors.New("step lacks a signed outcome")
	}
	if v.Kind != "work" && v.State == "succeeded" {
		passed := false
		for _, proof := range v.Evidence {
			passed = passed || proof.Outcome == "passed"
		}
		if !passed {
			return errors.New("missing passed check")
		}
	}
	body, err := json.Marshal(e)
	if err != nil {
		return err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(body))
	path := filepath.Join(root, work, "domain-"+digest+".json")
	if err := os.WriteFile(path, body, 0600); err != nil {
		return err
	}
	return delivery.Receive(root, delivery.Receipt{Request: "event-" + key(e.ID), Seq: e.Seq, Plan: work, Revision: state.Plan.Revision, Candidate: product.Version, Gate: v.Kind, Actor: v.Actor, Passed: v.State == "succeeded", Evidence: path, SHA256: digest})
}

// RunDelivery follows already-recorded domain signatures while the desktop is closed.
func RunDelivery(ctx context.Context, root, work string) error {
	b, err := os.ReadFile(filepath.Join(root, ".machine"))
	if errors.Is(err, os.ErrNotExist) {
		return delivery.Run(ctx, root, work)
	}
	if err != nil {
		return err
	}
	s, err := domain.Open(string(b))
	if err != nil {
		return err
	}
	defer s.Close()
	var cursor uint64
	for {
		state, err := delivery.Advance(root, work)
		if err != nil {
			return err
		}
		switch state.Phase {
		case "waiting_work", "waiting_signoffs", "waiting_verify_target", "waiting_eligibility", "waiting_merge":
		default:
			return nil
		}
		page, err := readStepPage(ctx, s, state.Plan.Project, cursor)
		if err != nil {
			return err
		}
		for _, e := range page.Events {
			var f recordedStep
			if e.Event == "step.recorded" && json.Unmarshal(e.Data, &f) == nil && f.Task == state.Plan.Task && fmt.Sprintf("%s@%d", f.Objective.ID, f.Objective.Revision) == state.Plan.Objective {
				switch f.Step.Kind {
				case "work", "review", "acceptance", "verify_target":
					if f.Step.Kind == "work" && f.Step.Run != work {
						break
					}
					if _, ok := state.Receipts[f.Step.Kind]; !ok {
						if err = importStep(root, work, state, e); err != nil {
							return err
						}
						state, err = delivery.Advance(root, work)
						if err != nil {
							return err
						}
					}
				}
			}
		}
		cursor = page.Next
		if page.More {
			continue
		}
		if state.Plan.Daily {
			if err := driveGitSteps(ctx, s, string(b), state); err != nil {
				return err
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
}
func gitWork(ctx context.Context, s *domain.Store, machine string, in domain.DispatchIntent, runner string, step map[string]any, objective json.RawMessage, at string) error {
	root := deliveryRoot(machine, in.ProjectID)
	event := "candidate-" + key(in.ExecutionID+"/"+in.StepID)
	if _, seen, err := s.StepReceipt(ctx, in.ProjectID, event); err != nil {
		return err
	} else if seen {
		return ReceiveDomainStep(ctx, s, machine, in.ProjectID, in.ExecutionID, event)
	}
	if err := s.WithProjectGitPolicy(ctx, in.ProjectID, func(allow bool, files map[string]string) error {
		return delivery.CommitProduct(root, in.ExecutionID, allow, files)
	}); err != nil {
		if !errors.Is(err, delivery.ErrMaterialPolicy) {
			return err
		}
		step["state"] = "failed"
		step["actor_id"] = in.EmployeeID
		step["execution_id"] = in.ExecutionID
		step["evidence"] = []any{map[string]any{"id": "blocked-" + key(in.ExecutionID), "source": map[string]string{"kind": "runner", "ref": runner}, "artifact": map[string]string{"locator": "crew:git-policy", "version": in.ExecutionID}, "outcome": "failed", "summary": err.Error(), "checked_at": at}}
		data, e := json.Marshal(map[string]any{"task_id": in.TaskID, "objective": objective, "step": step})
		if e != nil {
			return e
		}
		return s.RecordStep(ctx, domain.Fact{ProjectID: in.ProjectID, EventID: "policy-" + key(in.ExecutionID), SourceKind: "runner", SourceRef: runner, Data: data})
	}
	p, c, err := delivery.Candidate(root, in.ExecutionID)
	if err != nil {
		return err
	}
	if p.Project != in.ProjectID || p.Task != in.TaskID || p.Run != in.ExecutionID || p.Developer != in.EmployeeID || p.Workspace != in.WorkspaceRoot {
		return errors.New("Git plan differs from execution")
	}
	artifact := map[string]string{"locator": "git:" + p.Branch + ":" + p.Artifact, "version": c}
	if err := s.RegisterArtifact(ctx, domain.ArtifactBinding{ProjectID: in.ProjectID, ExecutionID: in.ExecutionID, ArtifactID: "candidate", Locator: artifact["locator"], Version: c}); err != nil {
		return err
	}
	step["state"] = "succeeded"
	step["actor_id"] = in.EmployeeID
	step["execution_id"] = in.ExecutionID
	step["output"] = artifact
	step["evidence"] = []any{map[string]any{"id": "committed-" + key(in.ExecutionID), "source": map[string]string{"kind": "artifact", "ref": artifact["locator"]}, "artifact": artifact, "outcome": "observed", "summary": "Verified clean bound worktree, candidate commit and tracked artifact.", "checked_at": at}}
	data, err := json.Marshal(map[string]any{"task_id": in.TaskID, "objective": objective, "step": step})
	if err != nil {
		return err
	}
	if err := s.RecordStep(ctx, domain.Fact{ProjectID: in.ProjectID, EventID: event, SourceKind: "runner", SourceRef: runner, Data: data}); err != nil {
		return err
	}
	return ReceiveDomainStep(ctx, s, machine, in.ProjectID, in.ExecutionID, event)
}

// A replacement may write only in the previously authorized linked worktree.
// The new plan carries the original target and signer policy, with fresh receipts.
func continueGitPlan(ctx context.Context, s *domain.Store, machine, worker string, in domain.DispatchIntent) error {
	if in.StepKind != "work" || len(in.Handoff) == 0 || string(in.Handoff) == "null" {
		return nil
	}
	var task struct{ Workspace struct{ Branch *string } }
	if err := json.Unmarshal(in.Task, &task); err != nil {
		return err
	}
	if task.Workspace.Branch == nil {
		return nil
	}
	var packet struct {
		From      string `json:"from_execution_id"`
		Workspace string `json:"workspace_id"`
	}
	if err := json.Unmarshal(in.Handoff, &packet); err != nil {
		return err
	}
	if packet.From == in.ExecutionID || packet.Workspace != in.WorkspaceID {
		return errors.New("worktree handoff mismatch")
	}
	root := deliveryRoot(machine, in.ProjectID)
	if _, err := delivery.Worktree(root, in.ExecutionID); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	source, err := execution.Observe(rootFor(machine, in.ProjectID), packet.From, nil)
	if err != nil || source.State != "waiting_quota" {
		return errors.New("new Git execution needs its own approved worktree plan")
	}
	receipt, err := quotaExitTicket(source)
	if err != nil {
		return err
	}
	successor, err := s.ReserveQuotaContinuation(ctx, receipt)
	if err != nil {
		return err
	}
	if successor != in.ExecutionID {
		return errors.New("Git execution is not the reserved quota successor")
	}
	old, err := delivery.Worktree(root, packet.From)
	if err != nil {
		return err
	}
	if old.Project != in.ProjectID || old.Task != in.TaskID || old.Workspace != in.WorkspaceRoot || old.Branch != *task.Workspace.Branch {
		return errors.New("original Git plan does not bind this workspace")
	}
	old.ID = in.ExecutionID
	old.Run = in.ExecutionID
	old.Developer = in.EmployeeID
	old.DeveloperChannel = in.ChannelID
	return PrepareDelivery(machine, worker, old)
}
