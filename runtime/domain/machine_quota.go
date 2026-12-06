package domain

import (
	"context"
	"database/sql"
	"encoding/json"
)

const MVPMachineQuotaOp = "quota.machine.read"

var machineQuotaIndexSQL = `CREATE INDEX IF NOT EXISTS machine_quota_channel_time
	ON machine_quota_samples(channel_id,` + resourceHistoryInstant + `,seq)`

func IsMachineQuotaChannel(channel string) bool {
	return channel == "codex" || channel == "claude" || channel == "antigravity"
}

func NewMachineQuotaTarget(channel, program string) QuotaTarget {
	return QuotaTarget{Enabled: true, DefaultProfile: true, ManualDisplayTarget: ManualDisplayTarget{
		ChannelID: channel, Scope: CollectorScope,
		Route: DisplaySampleRoute{AppID: channel, ExecutablePath: program, ProviderScope: "os-profile:" + channel + "-default"},
	}}
}

type MachineQuotaTool struct {
	ChannelID string                   `json:"channel_id"`
	Detected  bool                     `json:"detected"`
	Detection string                   `json:"detection"`
	Settings  ChannelCollectorSettings `json:"settings"`
	Readings  []QuotaReading           `json:"readings"`
	State     []QuotaSourceState       `json:"channel_sample_state"`
}

type MachineQuotaStatus struct {
	Tools []MachineQuotaTool `json:"tools"`
}

func (s *Store) MachineCollectorSettings(ctx context.Context, channel string) (ChannelCollectorSettings, error) {
	return machineCollectorSettings(ctx, s.db, channel)
}

func machineCollectorSettings(ctx context.Context, db queryer, channel string) (ChannelCollectorSettings, error) {
	a := ChannelCollectorSettings{WebReadEnabled: true}
	if !IsMachineQuotaChannel(channel) {
		return a, reject("not_found", "Unknown machine quota channel.")
	}
	err := db.QueryRowContext(ctx, `SELECT web_read_enabled,disabled_reason FROM machine_collector_settings WHERE channel_id=?`, channel).
		Scan(&a.WebReadEnabled, &a.DisabledReason)
	if err == sql.ErrNoRows {
		err = nil
	}
	return a, err
}

func (s *Store) SetMachineCollectorSettings(ctx context.Context, channel string, a ChannelCollectorSettings) error {
	if !IsMachineQuotaChannel(channel) {
		return reject("not_found", "Unknown machine quota channel.")
	}
	if !validCollectorSettings(a) {
		return invalid("Invalid reason for disabling web collection.")
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO machine_collector_settings VALUES(?,?,?)
		ON CONFLICT(channel_id) DO UPDATE SET web_read_enabled=excluded.web_read_enabled,disabled_reason=excluded.disabled_reason`,
		channel, a.WebReadEnabled, a.DisabledReason)
	return err
}

func (s *Store) recordMachineQuota(ctx context.Context, target ManualDisplayTarget, batch DisplaySampleBatch) error {
	// The persisted scope follows the OS profile across CLI reinstallations.
	canonical := NewMachineQuotaTarget(target.ChannelID, "")
	if !IsMachineQuotaChannel(target.ChannelID) || target.Route.AppID != canonical.Route.AppID ||
		target.Route.ProviderScope != canonical.Route.ProviderScope || target.Scope != CollectorScope ||
		target.Route.BindingRevision != 0 || target.Route.Fingerprint != "" {
		return invalid("Invalid machine quota scope.")
	}
	switch batch.Source {
	case "web", "app-server", "agy-usage", "claude-usage":
	default:
		return invalid("Invalid machine quota source.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		if batch.Source != "app-server" && len(batch.Readings) != 0 {
			settings, err := machineCollectorSettings(ctx, tx, target.ChannelID)
			if err != nil {
				return err
			}
			if !settings.WebReadEnabled {
				return conflict("Active quota reads are disabled for this tool.")
			}
		}
		if batch.Source == "web" && batch.ErrorCode == "tos_blocked" {
			if _, err := tx.ExecContext(ctx, `INSERT INTO machine_collector_settings VALUES(?,0,'tos_blocked')
				ON CONFLICT(channel_id) DO UPDATE SET web_read_enabled=0,disabled_reason='tos_blocked'
				WHERE web_read_enabled=1`, target.ChannelID); err != nil {
				return err
			}
		}
		key := displayStateKey("", target.ChannelID, target.Scope, canonical.Route, batch.Source, batch.AccountRef)
		return writeDisplayBatch(ctx, tx, key, batch, "", "", "", source{"aggregator", CollectorScope})
	})
}

func writeMachineQuotaFact(ctx context.Context, tx *sql.Tx, f Fact) (bool, error) {
	var reading resourceSample
	if err := json.Unmarshal(f.Data, &reading); err != nil {
		return false, err
	}
	if reading.Unit != "fraction" || reading.Value == nil {
		return false, invalid("Machine quota samples require a remaining fraction.")
	}
	body, err := json.Marshal(object{"event": "resource.observed", "data": f.Data})
	if err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO machine_quota_samples(event_id,channel_id,body) VALUES(?,?,?)
		ON CONFLICT(event_id) DO NOTHING`, f.EventID, reading.Channel, string(body))
	if err != nil {
		return false, err
	}
	if n, err := res.RowsAffected(); err != nil || n != 0 {
		return n != 0, err
	}
	var prior string
	if err := tx.QueryRowContext(ctx, `SELECT body FROM machine_quota_samples WHERE event_id=?`, f.EventID).Scan(&prior); err != nil {
		return false, err
	}
	if prior != string(body) {
		return false, conflict("Machine quota receipt changed on replay.")
	}
	return false, nil
}
