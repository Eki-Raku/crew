package domain

import (
	"context"
	"database/sql"
)

const defaultCollectionInterval = 15

type ChannelCollectorSettings struct {
	WebReadEnabled bool    `json:"web_read_enabled"`
	DisabledReason *string `json:"disabled_reason"`
}

func (s *Store) ChannelCollectorSettings(ctx context.Context, channelID string) (ChannelCollectorSettings, error) {
	return channelCollectorSettings(ctx, s.db, channelID)
}

func channelCollectorSettings(ctx context.Context, q queryer, channelID string) (ChannelCollectorSettings, error) {
	var a ChannelCollectorSettings
	err := q.QueryRowContext(ctx, `SELECT coalesce(web_read_enabled,1),disabled_reason FROM channels c
		LEFT JOIN channel_collector_settings cs ON cs.channel_id=c.id WHERE c.id=?`, channelID).
		Scan(&a.WebReadEnabled, &a.DisabledReason)
	return a, noRows(err, "channel")
}

func (s *Store) SetChannelCollectorSettings(ctx context.Context, channelID string, a ChannelCollectorSettings) error {
	return setChannelCollectorSettings(ctx, s.db, channelID, a)
}

// SetProjectQuotaSettings keeps project preferences local. Explicitly enabling
// the default profile can also clear its shared provider block.
func (s *Store) SetProjectQuotaSettings(ctx context.Context, channelID string, a ChannelCollectorSettings) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		if err := setChannelCollectorSettings(ctx, tx, channelID, a); err != nil || !a.WebReadEnabled {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE machine_collector_settings
			SET web_read_enabled=1,disabled_reason=NULL WHERE disabled_reason='tos_blocked' AND channel_id=(
				SELECT app_id FROM channels WHERE id=? AND kind='subscription'
					AND credential_ref='os-profile:'||app_id||'-default'
			)`, channelID)
		return err
	})
}

type collectorSettingsWriter interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func setChannelCollectorSettings(ctx context.Context, db collectorSettingsWriter, channelID string, a ChannelCollectorSettings) error {
	if !validCollectorSettings(a) {
		return invalid("Invalid reason for disabling web collection.")
	}
	res, err := db.ExecContext(ctx, `INSERT INTO channel_collector_settings(channel_id,web_read_enabled,disabled_reason)
		SELECT id,?,? FROM channels WHERE id=?
		ON CONFLICT(channel_id) DO UPDATE SET web_read_enabled=excluded.web_read_enabled,disabled_reason=excluded.disabled_reason`,
		a.WebReadEnabled, a.DisabledReason, channelID)
	if err != nil {
		return err
	}
	if count, err := res.RowsAffected(); err != nil || count == 0 {
		if err != nil {
			return err
		}
		return reject("not_found", "Unknown channel.")
	}
	return nil
}

func validCollectorSettings(a ChannelCollectorSettings) bool {
	return a.DisabledReason == nil || !a.WebReadEnabled && (*a.DisabledReason == "tos_blocked" || *a.DisabledReason == "user")
}

func (s *Store) CollectionIntervalMinutes(ctx context.Context) (int, error) {
	var minutes int
	err := s.db.QueryRowContext(ctx, `SELECT coalesce(
		(SELECT interval_minutes FROM quota_collector_settings WHERE singleton=1),?)`, defaultCollectionInterval).Scan(&minutes)
	return minutes, err
}

func (s *Store) SetCollectionIntervalMinutes(ctx context.Context, minutes int) error {
	if minutes < 5 || minutes > 1440 {
		return invalid("Collection interval must be between 5 and 1440 minutes.")
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO quota_collector_settings VALUES(1,?)
		ON CONFLICT(singleton) DO UPDATE SET interval_minutes=excluded.interval_minutes`, minutes)
	return err
}
