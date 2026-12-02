package projectrun

import (
	"context"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/internal/projectdata"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

func ReadArtifact(ctx context.Context, s *domain.Store, project, run, id string) ([]byte, error) {
	return projectdata.ReadArtifact(ctx, s, project, run, id)
}
func Sync(ctx context.Context, store *domain.Store, root, run string) (result error) {
	s, err := execution.Observe(root, run, nil)
	if err != nil {
		return err
	}
	m := s.Request.Managed
	if m == nil || !m.Intent {
		return nil
	}
	if s.Session != "" {
		defer func() {
			result = errors.Join(result, consumeSessionHandback(ctx, store, root, m.Project, m.Session, run, ""))
		}()
	}
	var product domain.ArtifactBinding
	state := ""
	evidence := []map[string]any{}
	if len(s.Events) == 0 {
		return nil
	}
	last := s.Events[len(s.Events)-1]
	switch s.State {
	case "delivered":
		a, err := projectdata.Archive(ctx, store, m.Project, run, s.Artifact)
		if err != nil {
			return err
		}
		product = a
		evidence = append(evidence, map[string]any{"id": "output-" + key(run), "source": map[string]string{"kind": "artifact", "ref": a.Locator}, "artifact": map[string]string{"locator": a.Locator, "version": a.Version}, "outcome": "observed", "summary": "Native final output recorded.", "checked_at": last.Time})
		state = "exited"
	case "waiting_quota":
		if last.Type != "waiting_quota" || last.ID != "source_exit_observed" || s.Session == "" {
			return nil
		}
		v, e := projectdata.View(ctx, store, m.Project)
		if e != nil {
			return e
		}
		for _, src := range v.Executions {
			if src.ID == run {
				switch src.State {
				case "stop_requested":
					return settleQuotaStop(ctx, store, s)
				case "exited", "stopped", "failed":
					return nil
				}
			}
		}
		var writeErr error
		if s.Request.ProviderRef != "" {
			obs, e := execution.ObserveQuota(ctx, s)
			if e != nil {
				return e
			}
			if obs.Status == "exhausted" {
				writeErr = quotaMeasurement(ctx, store, s, obs)
			}
		} else {
			writeErr = quotaFact(ctx, store, s, "exhausted", last.Time)
		}
		if err := writeErr; err != nil {
			return err
		}
		state = "waiting_quota"
	case "failed":
		state = "failed"
		if s.FailureCode == "launch_outcome_uncertain" || s.FailureCode == "claim_not_fresh" {
			state = "unknown"
		}
	case "stopped", "stopped_before_launch":
		state = "stopped"
	default:
		return nil
	}
	data, err := json.Marshal(map[string]any{"execution_id": run, "state": state, "detail": s.State + " " + s.FailureCode, "evidence": evidence})
	if err != nil {
		return err
	}
	err = store.RecordExecutionState(ctx, domain.Fact{ProjectID: m.Project, EventID: "host-" + key(run+"/"+state), SourceKind: "runner", SourceRef: s.Request.RunnerID, OccurredAt: &last.Time, Data: data})
	if err != nil {
		return err
	}
	if state == "exited" {
		machine, err := os.ReadFile(filepath.Join(root, ".machine"))
		if err != nil {
			return err
		}
		return completeTextWork(ctx, store, string(machine), m.Project, run, s.Request.RunnerID, product, last.Time)
	}
	return nil
}
