package domain

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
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
	Enabled        bool
	Settings       ChannelCollectorSettings
	DefaultProfile bool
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
		t.DefaultProfile = true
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

// LastQuotaKeychainDenial covers the tool's machine state and older project receipts.
func (s *Store) LastQuotaKeychainDenial(ctx context.Context, app string) (time.Time, error) {
	var stamp string
	err := s.db.QueryRowContext(ctx, `SELECT keychain_denied_at FROM (
		SELECT st.keychain_denied_at FROM channel_sample_state st JOIN channels c ON c.id=st.channel_id
		WHERE c.app_id=?1 AND c.credential_ref='os-profile:'||c.app_id||'-default'
		UNION ALL SELECT keychain_denied_at FROM machine_channel_sample_state WHERE channel_id=?1
	) WHERE keychain_denied_at IS NOT NULL ORDER BY `+instantKeySQL("keychain_denied_at")+` DESC LIMIT 1`, app).Scan(&stamp)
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

// CachedClaudeQuotaDisplayBatch keeps the native cache timestamp for replay and
// history while recording when the collector actually attempted the read.
func CachedClaudeQuotaDisplayBatch(channel, account string, attempt, sample time.Time, windows []q.Window) DisplaySampleBatch {
	b := QuotaDisplayBatch(channel, "claude-usage", account, "", sample, windows)
	b.sampledAt, b.AttemptedAt = b.AttemptedAt, attempt.UTC().Format(time.RFC3339Nano)
	return b
}

func codexRolloutBindings(ctx context.Context, tx *sql.Tx, project, channel, native string) ([]ChannelBinding, error) {
	rows, err := tx.QueryContext(ctx, `SELECT e.id,e.intent FROM executions e JOIN events b
		ON b.project_id=e.project_id AND b.event_id='bind:'||e.id
		WHERE e.project_id=? AND e.launch_attempted=1
		AND json_extract(e.intent,'$.ChannelID')=? AND json_extract(e.intent,'$.Harness')='codex'
		AND json_extract(b.body,'$.event')='execution.started'
		AND json_extract(b.body,'$.data.session.native_id')=?`, project, channel, native)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var routes []ChannelBinding
	for rows.Next() {
		var run string
		var raw []byte
		var in DispatchIntent
		if err := rows.Scan(&run, &raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &in); err != nil {
			return nil, err
		}
		if in.ProjectID == project && in.ExecutionID == run && in.Binding.ChannelID == channel &&
			in.Binding.AppID == "codex" && codexMeteringBinding(in.Binding) {
			routes = append(routes, in.Binding)
		}
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil || len(routes) != 0 {
		return routes, err
	}
	// A registered unmanaged session can also supply quota when its owner
	// still names the verified channel route.
	var kind, ref, scope string
	var local bool
	err = tx.QueryRowContext(ctx, `SELECT c.kind,c.credential_ref,o.provider_scope,
		EXISTS(SELECT 1 FROM mvp_projects p WHERE p.project_id=o.project_id AND c.id=p.project_id||':codex')
		FROM session_owners o JOIN employees w ON w.id=o.employee_id JOIN channels c ON c.id=w.channel_id
		WHERE o.project_id=? AND c.id=? AND o.harness='codex' AND o.native_id=?`, project, channel, native).
		Scan(&kind, &ref, &scope, &local)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if local && kind == "subscription" && ref == "os-profile:codex-default" && scope == ref {
		return []ChannelBinding{{ChannelID: channel, AppID: "codex", Kind: kind,
			CredentialRef: ref, ProviderScope: scope, LocalSubscription: true}}, nil
	}
	b, err := latestBinding(ctx, tx, channel)
	if err != nil {
		var unavailable *failure
		if errors.As(err, &unavailable) {
			return nil, nil
		}
		return nil, err
	}
	if b.AppID == "codex" && b.ProviderScope == scope && codexMeteringBinding(b) {
		return []ChannelBinding{b}, nil
	}
	return nil, nil
}

func codexMeteringBinding(b ChannelBinding) bool {
	return b.Kind == "subscription" || (b.Kind == "api" || b.Kind == "relay") &&
		strings.HasPrefix(b.CredentialRef, "codex-provider:")
}

func codexRolloutProviderMatches(routes []ChannelBinding, providerRef string) bool {
	for _, route := range routes {
		provider, custom := strings.CutPrefix(route.CredentialRef, "codex-provider:")
		if custom && providerRef != fmt.Sprintf("%x", sha256.Sum256([]byte(provider))) {
			return false
		}
	}
	return true
}

func recordRolloutQuota(ctx context.Context, tx *sql.Tx, project, channel, native string, routes []ChannelBinding, readings map[[3]string]q.TimedWindow) error {
	// A resumed native session may span multiple bindings. Attribute its quota
	// windows only when all frozen routes agree.
	if len(routes) == 0 {
		return nil
	}
	b := routes[0]
	for _, route := range routes[1:] {
		if route.DisplayRoute() != b.DisplayRoute() {
			return nil
		}
	}
	type observation struct {
		account string
		time.Time
	}
	batches := map[observation][]q.Window{}
	for _, sample := range readings {
		key := observation{sample.AccountRef, sample.At.UTC()}
		batches[key] = append(batches[key], sample.Window)
	}
	stamps := make([]observation, 0, len(batches))
	for stamp := range batches {
		stamps = append(stamps, stamp)
	}
	sort.Slice(stamps, func(i, j int) bool {
		if stamps[i].Equal(stamps[j].Time) {
			return stamps[i].account < stamps[j].account
		}
		return stamps[i].Before(stamps[j].Time)
	})
	for _, stamp := range stamps {
		windows := batches[stamp]
		sort.Slice(windows, func(i, j int) bool {
			if windows[i].ID == windows[j].ID {
				return windows[i].Group < windows[j].Group
			}
			return windows[i].ID < windows[j].ID
		})
		key := displayStateKey(project, channel, CollectorScope, b.DisplayRoute(), "rollout", stamp.account)
		batch := QuotaDisplayBatch(channel, "rollout", stamp.account, "", stamp.Time, windows)
		batch.ID = fmt.Sprintf("%x", sha256.Sum256([]byte(native+"\x00"+batch.ID)))
		if err := writeDisplayBatch(ctx, tx, key, batch, "", "", b.QuotaGroupID, source{"aggregator", CollectorScope}); err != nil {
			return err
		}
	}
	return nil
}
