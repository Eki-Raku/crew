package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

const quotaDisplayPredicate = `json_extract(body,'$.event')='resource.observed'
	AND json_extract(body,'$.data.measure')='quota' AND json_extract(body,'$.data.unit')='fraction'
	AND json_extract(body,'$.data.scope')='remaining' AND json_type(body,'$.data.meter.window.id')='text'
	AND json_type(body,'$.data.value') IN ('real','integer')`

const quotaChannel = `json_extract(body,'$.data.channel_id')`
const quotaRevision = `coalesce(json_extract(body,'$.data.meter.binding_revision'),0)`
const quotaAccount = `coalesce(json_extract(body,'$.data.meter.account_ref'),'')`
const quotaWindow = `json_extract(body,'$.data.meter.window.id')`
const quotaGroup = `coalesce(json_extract(body,'$.data.meter.window.group'),'')`
const quotaModel = `coalesce(json_extract(body,'$.data.meter.model'),'')`
const quotaSeries = quotaChannel + "," + quotaRevision + "," + quotaAccount + "," + quotaWindow + "," + quotaGroup + "," + quotaModel

var quotaProjectionSQL = `CREATE INDEX IF NOT EXISTS quota_display_channel_time
	ON events(project_id,` + quotaChannel + `,` + resourceHistoryInstant + `,seq) WHERE ` + quotaDisplayPredicate + `;
	CREATE TABLE IF NOT EXISTS quota_display_retention (
		singleton INTEGER PRIMARY KEY CHECK(singleton=1), cutoff TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS quota_display_hourly (
		project_id TEXT NOT NULL, event_id TEXT NOT NULL,
		PRIMARY KEY(project_id,event_id),
		FOREIGN KEY(project_id,event_id) REFERENCES events(project_id,event_id)
	);`

func passiveWindowIsNewer(ctx context.Context, tx *sql.Tx, f Fact) (bool, error) {
	var newer bool
	// Rollout snapshots are compared within their own account. Keep the
	// existing fallback for unidentified Claude stream measurements.
	err := tx.QueryRowContext(ctx, `SELECT NOT EXISTS(SELECT 1 FROM events WHERE project_id=?1 AND `+quotaDisplayPredicate+
		` AND `+quotaChannel+`=json_extract(?2,'$.channel_id')
		AND `+quotaRevision+`=coalesce(json_extract(?2,'$.meter.binding_revision'),0)
		AND (`+quotaAccount+`=coalesce(json_extract(?2,'$.meter.account_ref'),'')
			OR (json_extract(?2,'$.meter.source')='stream-json' AND json_extract(?2,'$.meter.account_ref') IS NULL))
		AND `+quotaWindow+`=json_extract(?2,'$.meter.window.id')
		AND `+quotaGroup+`=coalesce(json_extract(?2,'$.meter.window.group'),'')
		AND `+quotaModel+`=coalesce(json_extract(?2,'$.meter.model'),'')
		AND `+resourceHistoryInstant+`>=`+instantKeySQL("json_extract(?2,'$.sampled_at')")+`)`, f.ProjectID, string(f.Data)).Scan(&newer)
	return newer, err
}

// CompactQuotaDisplay rebuilds the hourly projection atomically. The journal
// remains the source of replay, state references and late historical input.
func (s *Store) CompactQuotaDisplay(ctx context.Context, now time.Time) error {
	cutoff := now.UTC().AddDate(0, 0, -90).Truncate(time.Hour).Format(time.RFC3339Nano)
	return s.transaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO quota_display_retention VALUES(1,?)
			ON CONFLICT(singleton) DO UPDATE SET cutoff=max(cutoff,excluded.cutoff)`, cutoff); err != nil {
			return err
		}
		if err := compactQuotaScope(ctx, tx, "events", "quota_display_hourly", "project_id,"); err != nil {
			return err
		}
		return compactQuotaScope(ctx, tx, "machine_quota_samples", "machine_quota_hourly", "")
	})
}

func compactQuotaScope(ctx context.Context, tx *sql.Tx, samples, hourly, project string) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM `+hourly); err != nil {
		return err
	}
	series := project + quotaSeries + ",substr(json_extract(body,'$.data.sampled_at'),1,13)"
	ids := project + "event_id"
	_, err := tx.ExecContext(ctx, `INSERT INTO `+hourly+`(`+ids+`)
		SELECT `+ids+` FROM (
			SELECT `+ids+`,
			row_number() OVER(PARTITION BY `+series+` ORDER BY json_extract(body,'$.data.value'),`+resourceHistoryInstant+` DESC,seq DESC) AS minimum,
			row_number() OVER(PARTITION BY `+series+` ORDER BY `+resourceHistoryInstant+` DESC,seq DESC) AS latest
			FROM `+samples+` WHERE `+quotaDisplayPredicate+` AND `+resourceHistoryInstant+` <
			(SELECT `+instantKeySQL("cutoff")+` FROM quota_display_retention WHERE singleton=1)
		) WHERE minimum=1 OR latest=1`)
	return err
}

type QuotaReading struct {
	ChannelID   string  `json:"channel_id"`
	Source      string  `json:"source"`
	AccountRef  string  `json:"account_ref,omitempty"`
	Window      string  `json:"window"`
	Label       string  `json:"label"`
	Group       string  `json:"group,omitempty"`
	Model       string  `json:"model,omitempty"`
	Remaining   float64 `json:"remaining_fraction"`
	SampledAt   string  `json:"sampled_at"`
	ResetTime   *string `json:"reset_time"`
	BreakBefore bool    `json:"break_before,omitempty"`
}

func quotaReadings(rows *sql.Rows) ([]QuotaReading, error) {
	defer rows.Close()
	out := []QuotaReading{}
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var event struct{ Data resourceSample }
		if err := json.Unmarshal(raw, &event); err != nil {
			return nil, err
		}
		d := event.Data
		var m resourceMeter
		if err := json.Unmarshal(d.Meter, &m); err != nil {
			return nil, err
		}
		var w meterWindow
		if err := json.Unmarshal(m.Window, &w); err != nil {
			return nil, err
		}
		r := QuotaReading{ChannelID: d.Channel, Source: m.Source, AccountRef: m.AccountRef, Window: w.ID, Label: w.Label, Group: w.Group, Model: m.Model, SampledAt: d.At}
		if err := json.Unmarshal(*d.Value, &r.Remaining); err != nil {
			return nil, err
		}
		if w.ResetTime != "" {
			r.ResetTime = &w.ResetTime
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// QuotaDisplayHistory reads the retention projection. A curve starts a new
// segment when its account, reset or used fraction changes as specified.
func (s *Store) QuotaDisplayHistory(ctx context.Context, project, channel string, from, to time.Time) ([]QuotaReading, error) {
	return quotaDisplayHistory(ctx, s.db, project, channel, from.UTC().Format(time.RFC3339Nano), to.UTC().Format(time.RFC3339Nano))
}

func quotaDisplayHistory(ctx context.Context, db quotaQueryer, project, channel, from, to string) ([]QuotaReading, error) {
	table, filter := "events", "project_id=?1 AND "+quotaChannel+"=?2"
	hourly := "quota_display_hourly h WHERE h.project_id=e.project_id AND h.event_id=e.event_id"
	if project == "" {
		table, filter = "machine_quota_samples", "?1='' AND channel_id=?2"
		hourly = "machine_quota_hourly h WHERE h.event_id=e.event_id"
	}
	rows, err := db.QueryContext(ctx, `SELECT body FROM `+table+` e WHERE `+filter+` AND `+quotaDisplayPredicate+
		` AND `+resourceHistoryInstant+`>=?3 AND `+resourceHistoryInstant+`<?4
		AND (`+resourceHistoryInstant+`>=coalesce((SELECT `+instantKeySQL("cutoff")+` FROM quota_display_retention WHERE singleton=1),'')
			OR EXISTS(SELECT 1 FROM `+hourly+`))
		ORDER BY `+resourceHistoryInstant+`,seq`, project, channel, instantKey(from), instantKey(to))
	if err != nil {
		return nil, err
	}
	readings, err := quotaReadings(rows)
	last := map[[3]string]QuotaReading{}
	for i, r := range readings {
		key := [3]string{r.Window, r.Group, r.Model}
		if prior, ok := last[key]; ok {
			readings[i].BreakBefore = prior.AccountRef != r.AccountRef || r.Remaining > prior.Remaining ||
				!sameReset(prior.ResetTime, r.ResetTime)
		}
		last[key] = r
	}
	return readings, err
}

func sameReset(a, b *string) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

type QuotaSourceState struct {
	Source string `json:"source"`
	ChannelSampleState
}

type QuotaStatus struct {
	ChannelID string                   `json:"channel_id"`
	Settings  ChannelCollectorSettings `json:"settings"`
	Readings  []QuotaReading           `json:"readings"`
	State     []QuotaSourceState       `json:"channel_sample_state"`
}

func (s *Store) ReadQuotaStatus(ctx context.Context, t QuotaTarget) (QuotaStatus, error) {
	out := QuotaStatus{ChannelID: t.ChannelID, State: []QuotaSourceState{}}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	table, sampleFilter := "events", "project_id=?1 AND "+quotaChannel+"=?2"
	stateFilter := "channel_sample_state WHERE project_id=?1 AND channel_id=?2"
	if t.ProjectID == "" {
		out.Settings, err = machineCollectorSettings(ctx, tx, t.ChannelID)
		table, sampleFilter = "machine_quota_samples", "?1='' AND channel_id=?2"
		stateFilter = "machine_channel_sample_state WHERE ?1='' AND channel_id=?2"
		t.Route = NewMachineQuotaTarget(t.ChannelID, "").Route
	} else {
		out.Settings, err = channelCollectorSettings(ctx, tx, t.ChannelID)
		if err == nil && t.DefaultProfile && out.Settings.WebReadEnabled {
			out.Settings, err = machineCollectorSettings(ctx, tx, t.Route.AppID)
		}
	}
	if err != nil {
		return out, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT body FROM (
		SELECT body,seq,row_number() OVER(PARTITION BY `+quotaWindow+","+quotaGroup+","+quotaModel+
		` ORDER BY `+resourceHistoryInstant+` DESC,seq DESC) AS latest
		FROM `+table+` WHERE `+sampleFilter+` AND `+quotaDisplayPredicate+` AND `+quotaRevision+`=?3
		AND (`+quotaAccount+`='' OR `+quotaAccount+`=(SELECT `+quotaAccount+`
			FROM `+table+` WHERE `+sampleFilter+` AND `+quotaDisplayPredicate+
		` AND `+quotaRevision+`=?3 AND `+quotaAccount+`<>'' ORDER BY `+resourceHistoryInstant+` DESC,seq DESC LIMIT 1))
	) WHERE latest=1 ORDER BY `+quotaGroup+","+quotaWindow+","+quotaModel, t.ProjectID, t.ChannelID, t.Route.BindingRevision)
	if err != nil {
		return out, err
	}
	out.Readings, err = quotaReadings(rows)
	if err != nil {
		return out, err
	}
	if t.Route.AppID == "antigravity" {
		active := out.Readings[:0]
		for _, reading := range out.Readings {
			if reading.Source == "agy-usage" && q.IsAntigravityWindow(reading.Window) {
				active = append(active, reading)
			}
		}
		out.Readings = active
	}
	key := displayStateKey(t.ProjectID, t.ChannelID, t.Scope, t.Route, "", "")
	stateRows, err := tx.QueryContext(ctx, `SELECT source,latest_attempt_at,last_success_at,last_error_code,last_error_at,last_success_event_id,
		binding_revision,binding_identity,account_ref FROM `+stateFilter+`
		AND binding_identity=?3 ORDER BY source,`+instantKeySQL("latest_attempt_at")+` DESC,observation_scope_key`,
		t.ProjectID, t.ChannelID, key.bindingIdentity)
	if err != nil {
		return out, err
	}
	defer stateRows.Close()
	seen := map[string]bool{}
	for stateRows.Next() {
		var st QuotaSourceState
		if err := stateRows.Scan(&st.Source, &st.LatestAttemptAt, &st.LastSuccessAt, &st.LastErrorCode, &st.LastErrorAt, &st.LastSuccessEventID,
			&st.BindingRevision, &st.BindingIdentity, &st.AccountRef); err != nil {
			return out, err
		}
		// The newest attempt is the channel's current status for this source.
		if !seen[st.Source] && (t.Route.AppID != "antigravity" || st.Source == "agy-usage") {
			out.State = append(out.State, st)
			seen[st.Source] = true
		}
	}
	return out, stateRows.Err()
}
