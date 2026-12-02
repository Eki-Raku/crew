package projectrun

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"crew.local/runtime/delivery"
	"crew.local/runtime/domain"
	"crew.local/runtime/internal/projectdata"
)

func driveGitSteps(ctx context.Context, s *domain.Store, machine string, state delivery.State) error {
	p := state.Plan
	var v struct{ Tasks []acceptanceTask }
	if err := projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": p.Project}, &v); err != nil {
		return err
	}
	worker, err := os.Executable()
	if err != nil {
		return err
	}
	for _, t := range v.Tasks {
		if t.ID != p.Task || fmt.Sprintf("%s@%d", t.Objective.ID, t.Objective.Revision) != p.Objective {
			continue
		}
		for _, st := range t.Steps {
			if st.Kind == "work" || st.State == "succeeded" || st.State == "failed" || st.State == "uncertain" {
				continue
			}
			if st.Execution != nil {
				// Completion is produced by the process which owns this execution.
				continue
			}
			order, ok := state.Orders[st.Kind]
			if !ok {
				continue
			}
			ready := true
			for _, id := range st.Depends {
				for _, dep := range t.Steps {
					if dep.ID == id && dep.State != "succeeded" {
						ready = false
					}
				}
			}
			if !ready {
				continue
			}
			cfg, err := gitEmployee(ctx, s, p.Project, order.Actor)
			if err != nil {
				return err
			}
			run := "git-" + key(p.Run+"/"+st.ID+fmt.Sprint(st.Revision))
			req, _ := json.Marshal(map[string]any{"version": "crew.v1", "kind": "request", "request_id": run, "op": "execution.dispatch", "data": map[string]any{"project_id": p.Project, "execution_id": run, "task_id": t.ID, "employee_id": order.Actor, "previous_execution_id": nil, "config_revision": cfg.Revision, "step": acceptedVersion{st.ID, st.Revision}, "objective": t.Objective}})
			out, err := Dispatch(ctx, s, machine, worker, req)
			if err != nil {
				return err
			}
			var resp struct {
				OK    bool
				Error struct{ Code, Detail string }
			}
			if err = json.Unmarshal(out, &resp); err != nil {
				return err
			}
			if !resp.OK && resp.Error.Code != "employee_busy" {
				return errors.New(resp.Error.Detail)
			}
			return nil
		}
	}
	return nil
}

// completeGitStep handles an actual employee run with a confirmed native response.
func completeGitStep(ctx context.Context, s *domain.Store, machine string, in domain.DispatchIntent, run, runner string, reply domain.ArtifactBinding, at time.Time) error {
	var t acceptanceTask
	if err := json.Unmarshal(in.Task, &t); err != nil {
		return err
	}
	var st acceptanceStep
	var work string
	for _, step := range t.Steps {
		if step.Kind == "work" && step.Execution != nil {
			work = *step.Execution
		}
		if step.ID == in.StepID {
			st = step
		}
	}
	if work == "" || st.Kind == "acceptance" {
		return nil
	}
	root := deliveryRoot(machine, in.ProjectID)
	g, err := delivery.Inspect(root, work)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !g.Plan.Daily {
		return nil
	}
	event := "git-result-" + key(run)
	if _, seen, err := s.StepReceipt(ctx, in.ProjectID, event); err != nil || seen {
		return err
	}
	p := g.Plan
	if g.Plan.Task != t.ID || g.Candidate == "" {
		return errors.New("Git step has no bound candidate")
	}
	st.Actor = &in.EmployeeID
	st.Execution = &run
	st.State = "succeeded"
	src := acceptedArtifact{"git:" + p.Branch + ":" + p.Artifact, g.Candidate}
	target := acceptedArtifact{"git:" + p.Target + ":" + p.Artifact, g.Candidate}
	st.Input = &src
	proof := src
	summary := ""
	outcome := "passed"
	switch st.Kind {
	case "review":
		actor := p.Reviewer
		if actor == "" {
			actor = p.Developer
		}
		if in.EmployeeID != actor {
			return errors.New("unexpected reviewer")
		}
		body, err := ReadArtifact(ctx, s, in.ProjectID, run, reply.ArtifactID)
		if err != nil {
			return err
		}
		var result struct{ Candidate, Outcome, Summary string }
		if json.Unmarshal(body, &result) != nil || result.Candidate != src.Version || (result.Outcome != "passed" && result.Outcome != "failed") || strings.TrimSpace(result.Summary) == "" {
			result.Outcome = "failed"
			result.Summary = "Review did not return an explicit finding for the registered candidate commit."
		}
		outcome = result.Outcome
		summary = result.Summary
		if outcome == "failed" {
			st.State = "failed"
		}
	case "merge", "verify_target":
		if st.Kind == "merge" && in.EmployeeID != p.Developer || st.Kind == "verify_target" && in.EmployeeID != p.Acceptor {
			return errors.New("Git target operation differs from its assigned employee")
		}
		if st.Kind == "merge" {
			g, err = delivery.Merge(root, work)
			if err != nil {
				return err
			}
			if g.Merged != src.Version {
				st.State = "failed"
				outcome = "failed"
				summary = "Local Git merge requires attention: " + g.Phase
				break
			}
			st.Target = &acceptedArtifact{"git:" + p.Target, p.Before}
			st.Output = &target
			if err := s.RegisterArtifact(ctx, domain.ArtifactBinding{ProjectID: in.ProjectID, ExecutionID: run, ArtifactID: "target", Locator: target.Locator, Version: target.Version}); err != nil {
				return err
			}
			summary = "Merged the signed candidate into the agreed local target."
		} else {
			st.Input = &target
			summary = "Read the target commit and matched the committed product blob to the signed candidate."
		}
		head, err := gitLocal(ctx, p.Workspace, "rev-parse", "--verify", "refs/heads/"+p.Target)
		if err != nil || head != target.Version {
			return errors.New("target commit differs from signed candidate")
		}
		blob, err := gitLocal(ctx, p.Workspace, "rev-parse", "--verify", "refs/heads/"+p.Target+":"+p.Artifact)
		candidate, ce := gitLocal(ctx, p.Workspace, "rev-parse", "--verify", src.Version+":"+p.Artifact)
		if err != nil || ce != nil || blob != candidate {
			return errors.New("target product differs from candidate")
		}
		proof = target
	default:
		return nil
	}
	st.Evidence, _ = json.Marshal([]any{map[string]any{"id": "proof-" + key(run), "source": map[string]string{"kind": "runner", "ref": runner}, "artifact": proof, "outcome": outcome, "summary": summary, "checked_at": at.UTC()}})
	data, _ := json.Marshal(map[string]any{"task_id": t.ID, "objective": t.Objective, "step": st})
	return s.RecordStep(ctx, domain.Fact{ProjectID: in.ProjectID, EventID: event, SourceKind: "runner", SourceRef: runner, OccurredAt: &at, Data: data})
}
