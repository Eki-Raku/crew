package execution

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type QuotaObservation struct {
	Status, Model         string
	SampledAt, ValidUntil time.Time
}

type providerWindow struct {
	Used    *float64 `json:"used_percent"`
	Minutes int64    `json:"window_minutes"`
	Reset   int64    `json:"resets_at"`
}
type providerMeter struct {
	LimitID            string `json:"limit_id"`
	Primary, Secondary *providerWindow
	Credits            *struct {
		Has       *bool `json:"has_credits"`
		Unlimited bool
	}
	Denial     string          `json:"rate_limit_reached_type"`
	Individual json.RawMessage `json:"individual_limit"`
	Spend      json.RawMessage `json:"spend_control_reached"`
}

func unknownProviderObservation(model string, at time.Time) QuotaObservation {
	return QuotaObservation{Status: "unknown", Model: model, SampledAt: at, ValidUntil: at.Add(5 * time.Minute)}
}

func (m providerMeter) observation(model string, at time.Time) QuotaObservation {
	q := unknownProviderObservation(model, at)
	// Only the active route meter or a bucket explicitly identifying this model applies.
	if m.LimitID != "" && m.LimitID != "codex" && m.LimitID != model {
		return q
	}
	switch m.Denial {
	case "rate_limit_reached", "workspace_owner_credits_depleted", "workspace_member_credits_depleted", "workspace_owner_usage_limit_reached", "workspace_member_usage_limit_reached":
		q.Status = "exhausted"
	}
	completeWindows := true
	for _, w := range []*providerWindow{m.Primary, m.Secondary} {
		if w == nil || w.Used == nil || *w.Used < 0 || *w.Used > 100 || w.Minutes <= 0 || !time.Unix(w.Reset, 0).After(at) {
			completeWindows = false
			continue
		}
		if until := time.Unix(w.Reset, 0).UTC(); until.Before(q.ValidUntil) {
			q.ValidUntil = until
		}
		if *w.Used == 100 {
			q.Status = "exhausted"
		}
	}
	if q.Status == "exhausted" || m.Denial != "" || !completeWindows {
		return q
	}
	// Credit availability and headroom in both active windows are necessary.
	if m.Credits == nil || m.Credits.Has == nil || (!*m.Credits.Has && !m.Credits.Unlimited) {
		return q
	}
	for _, extra := range []json.RawMessage{m.Individual, m.Spend} {
		if len(extra) > 0 && string(extra) != "null" {
			return q
		}
	}
	q.Status = "available"
	return q
}

// ObserveQuota reads only the named provider's bound native rollout. Re-reading
// the receipt never refreshes its timestamp. Subscription and Agy continue to
// use their independent current-account probes.
func ObserveQuota(ctx context.Context, s Snapshot) (QuotaObservation, error) {
	r := s.Request
	if r.ProviderRef == "" {
		status, err := QuotaStatus(ctx, r)
		return QuotaObservation{Status: status, SampledAt: time.Now().UTC()}, err
	}
	unknown := QuotaObservation{Status: "unknown", Model: r.Model}
	if r.Harness != "codex" || r.Model == "" || !strings.HasPrefix(r.ProviderRef, providerPrefix) || !validID.MatchString(s.Session) || r.ResumeSession != "" || len(s.Events) == 0 {
		return unknown, nil
	}
	if err := verifyInstallation(ctx, &r); err != nil {
		return unknown, err
	}
	home := os.Getenv("CODEX_HOME")
	if home == "" {
		h, err := os.UserHomeDir()
		if err != nil {
			return unknown, err
		}
		home = filepath.Join(h, ".codex")
	}
	paths, _ := filepath.Glob(filepath.Join(home, "sessions", "*", "*", "*", "rollout-*-"+s.Session+".jsonl"))
	if len(paths) != 1 {
		return unknown, nil
	}
	file, err := os.Open(paths[0])
	if err != nil {
		return unknown, err
	}
	defer file.Close()
	sc := bufio.NewScanner(file)
	sc.Buffer(make([]byte, 8192), 8<<20)
	bound, matched, complete := false, false, false
	turn := ""
	var started time.Time
	sample := unknown
	for sc.Scan() {
		var entry struct {
			Type      string
			Timestamp time.Time
			Payload   struct {
				Type, ID, Cwd, Model string
				Provider             string         `json:"model_provider"`
				Turn                 string         `json:"turn_id"`
				Rate                 *providerMeter `json:"rate_limits"`
			}
		}
		if json.Unmarshal(sc.Bytes(), &entry) != nil {
			return unknown, nil
		}
		p := entry.Payload
		switch entry.Type {
		case "session_meta":
			if bound || p.ID != s.Session || p.Provider != strings.TrimPrefix(r.ProviderRef, providerPrefix) || !sameWorkspace(p.Cwd, r.Workspace) {
				return unknown, nil
			}
			bound = true
		case "turn_context":
			matched = turn != "" && p.Turn == turn && p.Model == r.Model
		case "event_msg":
			switch p.Type {
			case "task_started":
				if turn != "" || !bound || p.Turn == "" || entry.Timestamp.Before(s.Events[0].Time.Truncate(time.Millisecond)) || entry.Timestamp.After(time.Now()) {
					return unknown, nil
				}
				turn = p.Turn
				started = entry.Timestamp
			case "token_count":
				if matched && !complete && !entry.Timestamp.Before(started) && !entry.Timestamp.After(time.Now()) {
					sample = unknownProviderObservation(r.Model, entry.Timestamp)
					if p.Rate != nil {
						sample = p.Rate.observation(r.Model, entry.Timestamp)
					}
				}
			case "task_complete":
				complete = matched && p.Turn == turn && !entry.Timestamp.Before(started) && !entry.Timestamp.Before(sample.SampledAt) && !entry.Timestamp.After(time.Now())
				if complete && sample.SampledAt.IsZero() {
					sample = unknownProviderObservation(r.Model, entry.Timestamp)
				}
			}
		}
	}
	if sc.Err() != nil {
		return unknown, sc.Err()
	}
	if !sample.ValidUntil.After(time.Now()) {
		sample.Status = "unknown"
	}
	if sample.Status == "available" && (!complete || s.State != "delivered") {
		sample.Status = "unknown"
	}
	return sample, nil
}
