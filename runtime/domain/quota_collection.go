package domain

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

const CollectorScope = "local-quota-collector"

type quotaQueryer interface {
	queryer
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

type QuotaTarget struct {
	ManualDisplayTarget
	Enabled  bool
	Settings ChannelCollectorSettings
}

func (s *Store) QuotaTargets(ctx context.Context, resolve MVPExecutable) ([]QuotaTarget, error) {
	return quotaTargets(ctx, s.db, resolve, "", "")
}

func quotaTargets(ctx context.Context, db quotaQueryer, resolve MVPExecutable, project, channel string) ([]QuotaTarget, error) {
	rows, err := db.QueryContext(ctx, `WITH placements AS (
		SELECT m.project_id,c.id FROM mvp_projects m JOIN channels c ON c.id=m.project_id||':'||c.app_id
		UNION SELECT p.project_id,e.channel_id FROM employees e JOIN positions p ON p.id=e.position_id
		WHERE p.project_id IS NOT NULL
	)
	SELECT x.project_id,c.id,c.app_id,c.credential_ref,c.enabled, m.project_id IS NOT NULL,
		coalesce(cs.web_read_enabled,1),cs.disabled_reason
	FROM placements x JOIN channels c ON c.id=x.id
	LEFT JOIN mvp_projects m ON m.project_id=x.project_id AND c.id=m.project_id||':'||c.app_id
	LEFT JOIN channel_collector_settings cs ON cs.channel_id=c.id
	WHERE c.kind='subscription' AND c.app_id IN ('codex','claude','antigravity')
		AND c.credential_ref='os-profile:'||c.app_id||'-default'
		AND (?1='' OR x.project_id=?1) AND (?2='' OR c.id=?2) ORDER BY c.id,x.project_id`, project, channel)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []QuotaTarget
	for rows.Next() {
		var t QuotaTarget
		var app, ref string
		var local bool
		if err := rows.Scan(&t.ProjectID, &t.ChannelID, &app, &ref, &t.Enabled, &local, &t.Settings.WebReadEnabled, &t.Settings.DisabledReason); err != nil {
			return nil, err
		}
		t.Scope = CollectorScope
		if local {
			t.Route = DisplaySampleRoute{AppID: app, ProviderScope: ref}
			if b, err := mvpLocalBinding(config{Harness: app, ChannelID: t.ChannelID}, resolve); err == nil {
				t.Route = b.DisplayRoute()
			}
		} else {
			b, err := checkedBinding(ctx, db, t.ChannelID)
			if err != nil {
				var problem *failure
				if errors.As(err, &problem) {
					continue
				}
				return nil, err
			}
			if b.AppID != app || b.CredentialRef != ref || b.ProviderScope == "" {
				continue
			}
			t.Route = b.DisplayRoute()
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// QuotaProgramBusy keeps active fallback probes behind the native execution.
func (s *Store) QuotaProgramBusy(ctx context.Context, program string) (bool, error) {
	var busy bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM executions
		WHERE json_extract(intent,'$.Binding.ExecutablePath')=?
		AND state IN ('reserved','starting','running','stop_requested'))`, program).Scan(&busy)
	return busy, err
}

// LastQuotaKeychainDenial survives collector restarts. Claude subscription
// channels use the same local Keychain item regardless of their project.
func (s *Store) LastQuotaKeychainDenial(ctx context.Context) (time.Time, error) {
	var stamp string
	err := s.db.QueryRowContext(ctx, `SELECT keychain_denied_at FROM channel_sample_state
		WHERE keychain_denied_at IS NOT NULL ORDER BY `+instantKeySQL("keychain_denied_at")+` DESC LIMIT 1`).Scan(&stamp)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, nil
	}
	if err != nil {
		return time.Time{}, err
	}
	return time.Parse(time.RFC3339Nano, stamp)
}

// QuotaDisplayBatch converts only typed, display-only data to the existing
// manual/native receipt format. The stable ID supports replay of native frames.
func QuotaDisplayBatch(channel, src, account, code string, at time.Time, windows []q.Window) DisplaySampleBatch {
	stamp := at.UTC().Format(time.RFC3339Nano)
	b := DisplaySampleBatch{ID: stamp, Source: src, AccountRef: account, AttemptedAt: stamp, ErrorCode: code}
	for _, w := range windows {
		window := meterWindow{ID: w.ID, Label: w.Label, Group: w.Group}
		if w.Reset != nil {
			window.ResetTime = w.Reset.UTC().Format(time.RFC3339Nano)
		}
		windowJSON, _ := json.Marshal(window)
		meter, _ := json.Marshal(resourceMeter{Source: src, Window: windowJSON})
		raw, _ := json.Marshal(w.Remaining)
		value := json.RawMessage(raw)
		status := "available"
		if w.Remaining == 0 {
			status = "exhausted"
		}
		reading, _ := json.Marshal(resourceSample{Channel: channel, Measure: "quota", Value: &value, Unit: "fraction",
			Scope: "remaining", At: stamp, Status: status, Meter: meter})
		b.Readings = append(b.Readings, reading)
	}
	return b
}

func recordRolloutQuota(ctx context.Context, tx *sql.Tx, project, channel, native string, readings map[string]q.TimedWindow) error {
	rows, err := tx.QueryContext(ctx, `SELECT e.id,e.intent FROM executions e JOIN events b
		ON b.project_id=e.project_id AND b.event_id='bind:'||e.id
		WHERE e.project_id=? AND e.launch_attempted=1
		AND json_extract(e.intent,'$.ChannelID')=? AND json_extract(e.intent,'$.Harness')='codex'
		AND json_extract(b.body,'$.event')='execution.started'
		AND json_extract(b.body,'$.data.session.native_id')=?`, project, channel, native)
	if err != nil {
		return err
	}
	defer rows.Close()
	var routes []DispatchIntent
	for rows.Next() {
		var run string
		var raw []byte
		var in DispatchIntent
		if err := rows.Scan(&run, &raw); err != nil {
			return err
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			return err
		}
		if in.ProjectID == project && in.ExecutionID == run && in.Binding.ChannelID == channel &&
			in.Binding.Kind == "subscription" && in.Binding.AppID == "codex" {
			routes = append(routes, in)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	// A resumed native session may span multiple bindings. We can only
	// attribute rollout windows when all those bindings agree.
	if len(routes) == 0 {
		return nil
	}
	b := routes[0].Binding
	for _, in := range routes[1:] {
		if in.Binding.DisplayRoute() != b.DisplayRoute() {
			return nil
		}
	}
	batches := map[time.Time][]q.Window{}
	for _, sample := range readings {
		batches[sample.At] = append(batches[sample.At], sample.Window)
	}
	key := displayStateKey(project, channel, CollectorScope, b.DisplayRoute(), "rollout", "")
	var times []time.Time
	for at := range batches {
		times = append(times, at)
	}
	sort.Slice(times, func(i, j int) bool { return times[i].Before(times[j]) })
	for _, at := range times {
		windows := batches[at]
		sort.Slice(windows, func(i, j int) bool { return windows[i].ID < windows[j].ID })
		batch := QuotaDisplayBatch(channel, "rollout", "", "", at, windows)
		batch.ID = fmt.Sprintf("%x", sha256.Sum256([]byte(native+"\x00"+batch.ID)))
		if err := writeDisplayBatch(ctx, tx, key, batch, "", "", b.QuotaGroupID, source{"aggregator", CollectorScope}); err != nil {
			return err
		}
	}
	return nil
}
