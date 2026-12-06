package domain

import (
	"context"
	"database/sql"
	"encoding/json"
)

func initializeLocalUsage(tx *sql.Tx) error {
	var hasScope bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_xinfo('events') WHERE name='usage_scope')`).Scan(&hasScope); err != nil {
		return err
	}
	// Project journals are immutable. The generated column backfills the tag
	// for legacy usage without changing event bodies, sequences or receipts.
	if !hasScope {
		if _, err := tx.Exec(`ALTER TABLE events ADD COLUMN usage_scope TEXT AS (
			CASE WHEN json_type(body,'$.data.request_usage')='object' THEN
				CASE WHEN nullif(json_extract(body,'$.data.request_usage.employee_id'),'') IS NULL
					THEN 'non_crew' ELSE 'crew' END END) VIRTUAL`); err != nil {
			return err
		}
	}
	_, err := tx.Exec(`
		CREATE TABLE IF NOT EXISTS local_request_usage (
			provider TEXT NOT NULL CHECK(provider IN ('claude','codex','antigravity')),
			native_id TEXT NOT NULL,
			receipt_id TEXT NOT NULL,
			claude_request_id TEXT NOT NULL,
			source TEXT NOT NULL,
			sampled_at TEXT,
			source_offset TEXT NOT NULL,
			model TEXT,
			total_tokens INTEGER,
			token_breakdown TEXT NOT NULL CHECK(json_type(token_breakdown)='object'),
			usage_scope TEXT NOT NULL DEFAULT 'non_crew' CHECK(usage_scope='non_crew'),
			PRIMARY KEY(provider,native_id,receipt_id)
		);
		CREATE INDEX IF NOT EXISTS local_request_usage_instant
			ON local_request_usage(` + localUsageInstant + `) WHERE sampled_at IS NOT NULL;
		CREATE INDEX IF NOT EXISTS local_request_usage_undated
			ON local_request_usage(provider,native_id) WHERE sampled_at IS NULL;
		CREATE INDEX IF NOT EXISTS request_usage_native_id
			ON events(` + usageHistoryNativeID + `) WHERE ` + usageHistoryRequestPredicate)
	return err
}

var localUsageInstant = instantKeySQL("sampled_at")

func recordLocalRequestUsage(ctx context.Context, tx *sql.Tx, provider string, u NativeRequestUsage, claudeRequestID string) (bool, error) {
	breakdown, err := json.Marshal(usageBreakdown(u, provider))
	if err != nil {
		return false, err
	}
	offset := u.SourceOffset
	if u.OccurredAt != nil && offset == "" {
		offset = u.OccurredAt.Format("Z07:00")
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO local_request_usage
		(provider,native_id,receipt_id,claude_request_id,source,sampled_at,source_offset,model,total_tokens,token_breakdown)
		VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(provider,native_id,receipt_id) DO NOTHING`,
		provider, u.NativeSessionID, u.ReceiptID, claudeRequestID, u.Source, wireTime(u.OccurredAt), offset, usageModel(u), u.TotalTokens, string(breakdown))
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	if err != nil || n != 0 || claudeRequestID == "" {
		return n != 0, err
	}
	return false, rememberLocalClaudeAlias(ctx, tx, u, claudeRequestID)
}

func rememberLocalClaudeAlias(ctx context.Context, tx *sql.Tx, u NativeRequestUsage, requestID string) error {
	if requestID == "" {
		return nil
	}
	// A later frame may supply the request alias for an existing message.
	// Keep the original counts and timestamp.
	_, err := tx.ExecContext(ctx, `UPDATE local_request_usage SET claude_request_id=?
		WHERE provider='claude' AND native_id=? AND receipt_id=? AND claude_request_id=''`,
		requestID, u.NativeSessionID, u.ReceiptID)
	return err
}

func hasLocalRequestUsage(ctx context.Context, tx *sql.Tx, provider string, u NativeRequestUsage) (bool, error) {
	var seen bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM local_request_usage
		WHERE provider=? AND native_id=? AND receipt_id=?)`, provider, u.NativeSessionID, u.ReceiptID).Scan(&seen)
	return seen, err
}
