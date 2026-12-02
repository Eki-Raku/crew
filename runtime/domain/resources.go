package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"
)

type resourceSample struct {
	Execution string   `json:"execution_id,omitempty"`
	Channel   string   `json:"channel_id"`
	Group     *string  `json:"quota_group_id"`
	Measure   string   `json:"measure"`
	Value     *float64 `json:"value"`
	Unit      string   `json:"unit"`
	Scope     string   `json:"scope"`
	Estimated bool     `json:"estimated"`
	At        string   `json:"sampled_at"`
	Status    string   `json:"status"`
}

// RecordResource records a native measurement on its originating execution's
// exact channel revision. Usage and estimates never certify remaining capacity.
func (s *Store) RecordResource(ctx context.Context, executionID string, f Fact) error {
	var a resourceSample
	if err := decode(f.Data, &a); err != nil {
		return err
	}
	if !validInstant(a.At) || instantKey(a.At) > instantKey(time.Now().UTC().Format(time.RFC3339Nano)) || !slices.Contains([]string{"quota", "tokens", "credits", "cost"}, a.Measure) || !slices.Contains([]string{"delta", "cumulative", "remaining"}, a.Scope) || !slices.Contains([]string{"unknown", "exhausted", "available"}, a.Status) || a.Value != nil && *a.Value < 0 {
		return invalid("Invalid resource measurement, time or scope.")
	}
	if a.Execution != "" && a.Execution != executionID {
		return conflict("Resource observation identifies another execution.")
	}
	a.Execution = executionID
	var err error
	f.Data, err = json.Marshal(a)
	if err != nil {
		return err
	}
	return s.recordWorkFact(ctx, "resource.observed", f, nil, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, f.ProjectID, executionID)
		if err != nil {
			return err
		}
		if err = verifyRunSource(ctx, tx, e, f); err != nil {
			return err
		}
		var attempted bool
		if err = tx.QueryRowContext(ctx, "SELECT launch_attempted FROM executions WHERE id=?", e.ID).Scan(&attempted); err != nil {
			return err
		}
		if !attempted {
			return conflict("Quota source has not entered the launch boundary.")
		}
		if e.Config.ChannelID != a.Channel || e.ChannelRevision == 0 {
			return conflict("Resource observation belongs to another channel binding.")
		}
		if a.Measure != "quota" || a.Scope != "remaining" || a.Estimated {
			return nil
		}
		in, err := fetchJSON[DispatchIntent](ctx, tx, "SELECT intent FROM executions WHERE id=?", e.ID)
		if err != nil {
			return err
		}
		group, _, err := quotaAt(ctx, tx, in.Binding)
		if err != nil {
			return err
		}
		if a.Group != nil {
			if group != "" && group != *a.Group {
				return conflict("Quota group differs from the verified binding.")
			}
			group = *a.Group
		}
		if a.Value != nil && (a.Status == "available" && *a.Value == 0 || a.Status == "exhausted" && *a.Value > 0) {
			return invalid("Remaining amount contradicts quota status.")
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO quota_samples VALUES(?,?,?,?,?,?,?)", f.ProjectID, f.EventID, a.Channel, e.ChannelRevision, group, instantKey(a.At), a.Status)
		return err
	})
}

// The latest confirmed group fact applies to all channels bound to that pool.
// After an exhaustion, an unknown sample does not establish recovery.
func quotaAt(ctx context.Context, q queryer, b ChannelBinding) (group, status string, err error) {
	group = b.QuotaGroupID
	if group == "" {
		err = q.QueryRowContext(ctx, "SELECT pool FROM quota_samples WHERE channel_id=? AND revision=? AND pool<>'' ORDER BY sampled DESC,rowid DESC LIMIT 1", b.ChannelID, b.Revision).Scan(&group)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", "", err
		}
	}
	rows := ` FROM quota_samples WHERE ((channel_id=? AND revision=?) OR (pool<>'' AND pool=?)) `
	// If simultaneous sources disagree, exhaustion wins until a later observation.
	err = q.QueryRowContext(ctx, "SELECT status"+rows+"AND status<>'unknown' ORDER BY sampled DESC,(status='exhausted') DESC,rowid DESC LIMIT 1", b.ChannelID, b.Revision, group).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return group, "unknown", nil
	}
	if err != nil {
		return "", "", err
	}
	if status == "available" {
		err = q.QueryRowContext(ctx, "SELECT status"+rows+"ORDER BY sampled DESC,(status='unknown') DESC,rowid DESC LIMIT 1", b.ChannelID, b.Revision, group).Scan(&status)
	}
	return group, status, err
}

// PrepareQuotaHandoff picks an idle, verified replacement only under the saved
// find_employee policy. A nil suitability list uses colleagues in the same
// position. A coordinator may supply explicitly matched project employee IDs.
// An empty result preserves the original wait. No launch or stop occurs here.
func (s *Store) PrepareQuotaHandoff(ctx context.Context, projectID, executionID string, suitable []string) (string, error) {
	var to string
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, projectID, executionID)
		if err != nil {
			return err
		}
		if e.State != "waiting_quota" {
			return conflict("Original execution is not waiting for quota.")
		}
		to, err = chooseQuotaHandoff(ctx, tx, e, suitable)
		return err
	})
	return to, err
}

func chooseQuotaHandoff(ctx context.Context, tx *sql.Tx, e execution, suitable []string) (string, error) {
	var policy string
	if err := tx.QueryRowContext(ctx, "SELECT quota_policy FROM settings WHERE singleton=1").Scan(&policy); err != nil || policy != "find_employee" {
		return "", err
	}
	in, err := fetchJSON[DispatchIntent](ctx, tx, "SELECT intent FROM executions WHERE id=?", e.ID)
	if err != nil {
		return "", err
	}
	_, status, err := quotaAt(ctx, tx, in.Binding)
	if err != nil || status != "exhausted" {
		return "", err
	}
	t, err := taskByID(ctx, tx, e.Project, e.Task)
	if err != nil {
		return "", err
	}
	rows, err := tx.QueryContext(ctx, `SELECT emp.id,emp.position_id=src.position_id OR EXISTS (
        SELECT 1 FROM events ev WHERE ev.project_id=p.project_id AND json_extract(ev.body,'$.event')='handoff.recorded'
        AND json_extract(ev.body,'$.data.from_execution_id')=? AND json_extract(ev.body,'$.data.to_employee_id')=emp.id
        AND json_extract(ev.body,'$.data.objective.id')=? AND json_extract(ev.body,'$.data.objective.revision')=?
    ) FROM employees emp JOIN positions p ON p.id=emp.position_id
	JOIN employees src ON src.id=? JOIN channels ch ON ch.id=emp.channel_id
	WHERE p.project_id=? AND emp.id<>src.id AND emp.archived=0 AND ch.enabled=1
	AND NOT EXISTS(SELECT 1 FROM executions r WHERE r.employee_id=emp.id AND r.state NOT IN ('exited','failed','stopped')) ORDER BY emp.id`, e.ID, t.Objective.ID, t.Objective.Revision, e.Employee, e.Project)
	if err != nil {
		return "", err
	}
	var ids []string
	for rows.Next() {
		var id string
		var same bool
		if err = rows.Scan(&id, &same); err != nil {
			rows.Close()
			return "", err
		}
		if suitable == nil && same || slices.Contains(suitable, id) {
			ids = append(ids, id)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return "", err
	}
	st := findStep(&t, e.Step.ID)
	if st == nil {
		return "", conflict("Original step is missing from the task.")
	}
	for _, id := range ids {
		if err := checkGitSigner(t, *st, id); err != nil {
			continue
		}
		if err = checkDevelopmentRole(ctx, tx, t, id, st.Kind); err != nil {
			var f *failure
			if errors.As(err, &f) && f.Code == "ineligible" {
				continue
			}
			return "", err
		}
		_, binding, err := eligibility(ctx, tx, e.Project, id)
		if err != nil {
			var f *failure
			if errors.As(err, &f) {
				continue
			}
			return "", err
		}
		_, state, err := quotaAt(ctx, tx, binding)
		if err != nil {
			return "", err
		}
		if state != "available" {
			continue
		}
		_, key, err := savedHandoff(ctx, tx, t, e.ID, id)
		if err != nil {
			return "", err
		}
		if key != "" {
			return id, nil
		}
		h, err := makeHandoff(ctx, tx, t, e, id)
		if err != nil {
			return "", err
		}
		return id, persistHandoff(ctx, tx, t.Project, quotaHandoffKey(t, e.ID, id), h)
	}
	return "", nil
}

func quotaHandoffKey(t task, from, to string) string {
	return eventKey("quota-handoff", from, to, t.Objective.ID, fmt.Sprint(t.Objective.Revision))
}

// Recheck a policy-selected replacement immediately before the new launch.
func allowQuotaHandoff(ctx context.Context, tx *sql.Tx, from string, to ChannelBinding) error {
	var policy string
	if err := tx.QueryRowContext(ctx, "SELECT quota_policy FROM settings WHERE singleton=1").Scan(&policy); err != nil {
		return err
	}
	previous, err := fetchJSON[DispatchIntent](ctx, tx, "SELECT intent FROM executions WHERE id=?", from)
	if err != nil {
		return err
	}
	_, prior, err := quotaAt(ctx, tx, previous.Binding)
	if err != nil {
		return err
	}
	_, next, err := quotaAt(ctx, tx, to)
	if err != nil {
		return err
	}
	if policy != "find_employee" || prior != "exhausted" || next != "available" {
		return reject("ineligible", "Automatic quota replacement requires the current policy, confirmed exhaustion and confirmed alternate capacity.")
	}
	return nil
}
