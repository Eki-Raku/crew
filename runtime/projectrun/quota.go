package projectrun

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"crew.local/runtime/control"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/internal/projectdata"
)

func quotaFact(ctx context.Context, s *domain.Store, snap execution.Snapshot, status string, at time.Time) error {
	return quotaMeasurement(ctx, s, snap, execution.QuotaObservation{Status: status, SampledAt: at})
}
func quotaMeasurement(ctx context.Context, s *domain.Store, snap execution.Snapshot, observed execution.QuotaObservation) error {
	at, status := observed.SampledAt, observed.Status
	r := snap.Request
	var group *string
	if observed.Model == "" && r.QuotaGroupID != "" {
		group = &r.QuotaGroupID
	}
	fields := map[string]any{"channel_id": r.ChannelID, "quota_group_id": group, "measure": "quota", "value": nil, "unit": "permission", "scope": "remaining", "estimated": false, "sampled_at": at.UTC(), "status": status}
	if observed.Model != "" {
		fields["model"] = observed.Model
		fields["valid_until"] = observed.ValidUntil.UTC()
	}
	data, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	return s.RecordResource(ctx, r.Run, domain.Fact{ProjectID: r.Managed.Project, EventID: "quota-" + key(r.Run+"/"+at.UTC().Format(time.RFC3339Nano)+"/"+status), SourceKind: "runner", SourceRef: r.RunnerID, OccurredAt: &at, Data: data})
}

// A single detached observer survives desktop closure. Restarting an observer
// never starts the exhausted native run again.
func monitorQuota(ctx context.Context, s *domain.Store, machine, worker, root string, snap execution.Snapshot) error {
	r := snap.Request
	return control.WithTryLock(filepath.Join(root, r.Run, "quota-monitor"), func() error {
		for {
			done, err := quotaTick(ctx, s, machine, worker, root, snap)
			if err != nil {
				return err
			}
			if done {
				return nil
			}
			until := time.Now().Add(time.Minute)
			for time.Now().Before(until) {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(time.Second):
				}
				err := os.Remove(filepath.Join(root, r.Run, "quota-refresh"))
				if err == nil {
					break
				}
				if !errors.Is(err, os.ErrNotExist) {
					return err
				}
				if _, err = os.Stat(filepath.Join(root, r.Run, "request.json")); err != nil {
					return err
				}
			}
		}
	})
}

func settleQuotaStop(ctx context.Context, s *domain.Store, snap execution.Snapshot) error {
	r := snap.Request
	events := snap.Events
	if snap.State != "waiting_quota" || snap.Session == "" || len(events) == 0 || events[len(events)-1].ID != "source_exit_observed" {
		return errors.New("native process exit unconfirmed")
	}
	data, _ := json.Marshal(map[string]any{"execution_id": r.Run, "state": "stopped", "detail": "Stop acknowledged after the native quota-denied process exited.", "evidence": []any{}})
	return s.RecordExecutionState(ctx, domain.Fact{ProjectID: r.Managed.Project, EventID: "quota-stop-" + key(r.Run), SourceKind: "runner", SourceRef: r.RunnerID, Data: data})
}

func quotaTick(ctx context.Context, s *domain.Store, machine, worker, root string, snap execution.Snapshot) (bool, error) {
	r := snap.Request
	v, err := projectdata.View(ctx, s, r.Managed.Project)
	if err != nil {
		return false, err
	}
	var state string
	for _, e := range v.Executions {
		if e.ID == r.Run {
			state = e.State
			break
		}
	}
	if state == "stop_requested" {
		return true, settleQuotaStop(ctx, s, snap)
	}
	if state != "waiting_quota" && state != "exited" {
		return true, nil
	}
	live, err := execution.Observe(root, r.Run, nil)
	if err != nil {
		return false, err
	}
	if live.State != "waiting_quota" || live.Session != snap.Session || len(live.Events) == 0 || live.Events[len(live.Events)-1].ID != "source_exit_observed" {
		return false, errors.New("quota source exit unconfirmed")
	}
	observed, probeErr := execution.ObserveQuota(ctx, snap)
	status := observed.Status
	if probeErr != nil {
		status = "unknown"
	}
	// Other executions can update the same pool while this observer is asleep.
	// Compare against the shared projection before writing a new measurement.
	var ws struct {
		Channels []struct {
			ID       string
			Revision int    `json:"binding_revision"`
			Status   string `json:"quota_status"`
		}
	}
	if err = projectdata.Read(ctx, s, "workspace.read", map[string]any{}, &ws); err != nil {
		return false, err
	}
	for _, ch := range ws.Channels {
		if ch.ID == r.ChannelID && ch.Revision == r.ChannelRevision {
			current := ch.Status
			if current == "" {
				current = "unknown"
			}
			if observed.Model != "" && status == "unknown" {
				break
			}
			if status != current && !(status == "unknown" && current == "exhausted") {
				if err = quotaMeasurement(ctx, s, snap, observed); err != nil {
					return false, err
				}
			}
			break
		}
	}
	return resumeQuota(ctx, s, machine, worker, snap)
}

func quotaExitTicket(snap execution.Snapshot) (domain.QuotaExitReceipt, error) {
	r := snap.Request
	if r.Managed == nil || snap.Session == "" || snap.State != "waiting_quota" || len(snap.Events) == 0 {
		return domain.QuotaExitReceipt{}, errors.New("missing quota exit receipt")
	}
	last := snap.Events[len(snap.Events)-1]
	if last.Source != "host" || last.Type != "waiting_quota" || last.ID != "source_exit_observed" {
		return domain.QuotaExitReceipt{}, errors.New("native exit not confirmed")
	}
	return domain.QuotaExitReceipt{ProjectID: r.Managed.Project, ExecutionID: r.Run, SessionID: r.Managed.Session, NativeID: snap.Session, RunnerID: r.RunnerID, ReceiptID: last.ID, ObservedAt: last.Time}, nil
}
func resumeQuota(ctx context.Context, s *domain.Store, machine, worker string, snap execution.Snapshot) (bool, error) {
	receipt, err := quotaExitTicket(snap)
	if err != nil {
		return false, err
	}
	next, err := s.ReserveQuotaContinuation(ctx, receipt)
	if err != nil || next == "" {
		return false, err
	}
	root := rootFor(machine, receipt.ProjectID)
	if child, err := execution.Observe(root, next, nil); err == nil && quotaSuccessorStarted(child) {
		return true, nil
	}
	if err := stage(ctx, s, machine, worker, receipt.ProjectID, next); err != nil {
		return false, err
	}
	child, err := execution.Observe(root, next, nil)
	return quotaSuccessorStarted(child), err
}

// A durable manifest reserves a host. Only the host can attest that its
// native process actually started.
func quotaSuccessorStarted(child execution.Snapshot) bool {
	for _, event := range child.Events {
		if event.Source == "host" && event.Type == "upstream_started" && event.PID > 0 {
			return true
		}
	}
	return false
}
