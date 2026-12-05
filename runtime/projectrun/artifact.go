package projectrun

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/internal/projectdata"
)

func ReadArtifact(ctx context.Context, s *domain.Store, project, run, id string) ([]byte, error) {
	return projectdata.ReadArtifact(ctx, s, project, run, id)
}
func Sync(ctx context.Context, store *domain.Store, root, run string) error {
	return syncRun(ctx, store, root, run, false, false)
}

func syncRun(ctx context.Context, store *domain.Store, root, run string, history, liveHost bool) error {
	s, err := execution.Observe(root, run, nil)
	if err != nil {
		return err
	}
	runErr := syncObservedRun(ctx, store, root, run, s, history, liveHost)
	if history {
		return runErr
	}
	return errors.Join(runErr, syncDisplayBatches(ctx, store, root, run, s), syncRunUsage(ctx, store, root, run, s))
}

func syncRunUsage(ctx context.Context, store *domain.Store, root, run string, s execution.Snapshot) error {
	if s.Request.Managed == nil || !s.Request.Managed.Intent {
		return nil
	}
	matches := func(native string) bool { return native != "" && native == s.Session && s.Request.Run == run }
	switch s.Request.Harness {
	case "codex":
		return execution.VisitCodexUsage(root, run, func(native string, turn domain.CodexTurnUsage) error {
			if !matches(native) {
				return errors.New("usage receipt does not match the host's native session")
			}
			return store.RecordCodexTurnUsage(ctx, s.Request.DisplayTarget(native), turn)
		})
	case "claude":
		return execution.VisitClaudeUsage(root, run, func(native string, turn domain.ClaudeTurnUsage) error {
			if !matches(native) {
				return errors.New("usage receipt does not match the host's native session")
			}
			return store.RecordClaudeTurnUsage(ctx, s.Request.DisplayTarget(native), turn)
		})
	}
	return nil
}

func syncDisplayBatches(ctx context.Context, store *domain.Store, root, run string, s execution.Snapshot) error {
	if s.Request.Managed == nil || !s.Request.Managed.Intent {
		return nil
	}
	return execution.VisitDisplayBatches(root, run, func(native string, batch domain.DisplaySampleBatch) error {
		if native == "" || native != s.Session || s.Request.Run != run {
			return errors.New("display receipt does not match the host's native session")
		}
		return store.RecordExecutionDisplay(ctx, s.Request.DisplayTarget(native), batch)
	})
}

func syncObservedRun(ctx context.Context, store *domain.Store, root, run string, s execution.Snapshot, history, liveHost bool) (result error) {
	m := s.Request.Managed
	if m == nil || !m.Intent {
		return nil
	}
	// History catches up task facts already in the local journal. Other
	// reconciliation can inspect live quota, consume ownership or complete steps.
	if history && (!s.Request.LocalSubscription || s.State == "waiting_quota") {
		return nil
	}
	if s.Session != "" && !history {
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
	detail := s.State + " " + s.FailureCode
	switch s.State {
	case "delivered":
		in, err := store.ExecutionIntent(ctx, m.Project, run)
		if err != nil {
			return err
		}
		var a domain.ArtifactBinding
		var problem string
		if s.Request.ClaimBeforeWork && in.MVPAssignment != nil {
			claimed, err := store.MVPExecutionClaimed(ctx, m.Project, run)
			if err != nil {
				return err
			}
			if !claimed {
				state, detail = "failed", "failed employee_claim_unconfirmed"
				break
			}
			a, problem, err = projectdata.ArchiveMVPText(ctx, store, m.Project, run, s.Artifact)
			if problem == "native_product_unreadable" {
				problem = "employee_deliverable_missing"
			}
			if err != nil {
				return err
			}
		} else if in.MVPAssignment != nil {
			a, problem, err = projectdata.ArchiveAssignment(ctx, store, m.Project, run, s.Session, s.Artifact, last.Time)
		} else if s.Request.LocalSubscription {
			a, problem, err = projectdata.ArchiveMVPText(ctx, store, m.Project, run, s.Artifact)
		} else {
			a, err = projectdata.Archive(ctx, store, m.Project, run, s.Artifact)
		}
		if err != nil {
			return err
		}
		if problem != "" {
			state, detail = "failed", "failed "+problem
			break
		}
		if s.Request.LocalSubscription {
			repeated, err := store.MVPRepeatedRejectedProduct(ctx, in, a.Version)
			if err != nil {
				return err
			}
			if repeated {
				state, detail = "failed", "failed rework_version_unchanged"
				break
			}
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
	data, err := json.Marshal(map[string]any{"execution_id": run, "state": state, "detail": detail, "evidence": evidence})
	if err != nil {
		return err
	}
	fact := domain.Fact{ProjectID: m.Project, EventID: "host-" + key(run+"/"+state), SourceKind: "runner", SourceRef: s.Request.RunnerID, Data: data}
	switch {
	case state == "failed" && s.State == "delivered":
		if liveHost {
			confirmed := time.Now().UTC()
			fact.OccurredAt, fact.TimeBasis = &confirmed, "host_confirmed"
		}
		err = store.RecordDeliveryFailure(ctx, fact)
	case state == "failed":
		failure := s.FailureEvent
		if failure != nil && !failure.Time.IsZero() {
			fact.OccurredAt, fact.TimeBasis, fact.SourceOffset = &failure.Time, failure.TimeBasis, failure.SourceOffset
		}
		if fact.OccurredAt != nil && fact.TimeBasis == "" {
			// The legacy journal clock was assigned by the host at emission.
			fact.TimeBasis = "host_confirmed"
			err = store.RecordLegacyJournalFailure(ctx, fact)
		} else {
			err = store.RecordExecutionState(ctx, fact)
		}
	default:
		if !last.Time.IsZero() {
			fact.OccurredAt = &last.Time
		}
		err = store.RecordExecutionState(ctx, fact)
	}
	if err != nil {
		return err
	}
	if state == "exited" && !history {
		machine, err := os.ReadFile(filepath.Join(root, ".machine"))
		if err != nil {
			return err
		}
		if err := completeTextWork(ctx, store, string(machine), m.Project, run, s.Request.RunnerID, product, last.Time); err != nil {
			return err
		}
		if s.Request.LocalSubscription {
			isTurn, err := store.IsMVPManagerTurn(ctx, m.Project, run)
			if err != nil {
				return err
			}
			if isTurn {
				text, err := ReadArtifact(ctx, store, m.Project, run, product.ArtifactID)
				if err != nil {
					return err
				}
				return store.RecordMVPManagerResult(ctx, m.Project, run, product.Version, string(text))
			}
		}
	}
	return nil
}
