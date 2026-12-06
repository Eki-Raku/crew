package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

const (
	claudeResultSource = "claude-result"
	claudeLogSource    = "claude-project-log"
)

// ClaudeTurnUsage is a result's per-model breakdown of the whole print turn.
// Keys are hashes derived from the assistant message and optional request IDs.
type ClaudeTurnUsage struct {
	StartedAt   time.Time          `json:"started_at"`
	CompletedAt time.Time          `json:"completed_at"`
	Keys        []string           `json:"keys,omitempty"`
	Models      []ClaudeModelUsage `json:"models"`
}

type ClaudeModelUsage struct {
	Model      string `json:"model,omitempty"`
	Input      *int64 `json:"input_tokens,omitempty"`
	CacheRead  *int64 `json:"cache_read_input_tokens,omitempty"`
	CacheWrite *int64 `json:"cache_creation_input_tokens,omitempty"`
	Output     *int64 `json:"output_tokens,omitempty"`
}

func (u ClaudeModelUsage) HasUsage() bool {
	for _, n := range []*int64{u.Input, u.CacheRead, u.CacheWrite, u.Output} {
		if n != nil && (*n < 0 || *n > maxSafeInteger) {
			return false
		}
	}
	return u.Input != nil || u.CacheRead != nil || u.CacheWrite != nil || u.Output != nil
}

// ClaudeUsageKeys uses the existing project-log event key for a message, so
// records imported before result metering still participate in deduplication.
// The request alias also works when a frame omits the message or request ID.
func ClaudeUsageKeys(channel, native, message, request string) []string {
	var keys []string
	if message != "" {
		keys = append(keys, eventKey("request-usage", channel, native, message))
	}
	if request != "" {
		keys = append(keys, eventKey("claude-request", channel, native, request))
	}
	return keys
}

// RecordClaudeTurnUsage applies first-committed-source precedence to the whole
// turn in one transaction, including every model bucket in a result receipt.
func (s *Store) RecordClaudeTurnUsage(ctx context.Context, target ExecutionDisplayTarget, turn ClaudeTurnUsage) error {
	if target.Route.AppID != "claude" || len(turn.Models) == 0 ||
		turn.StartedAt.IsZero() || turn.CompletedAt.Before(turn.StartedAt) || turn.CompletedAt.After(time.Now()) {
		return invalid("Claude usage requires a completed, timestamped native turn.")
	}
	models := make(map[string]bool, len(turn.Models))
	for _, model := range turn.Models {
		if !model.HasUsage() || models[model.Model] {
			return invalid("Invalid Claude result usage breakdown.")
		}
		models[model.Model] = true
	}
	keys, err := json.Marshal(append([]string{}, turn.Keys...))
	if err != nil {
		return err
	}
	from := instantKey(turn.StartedAt.UTC().Format(time.RFC3339Nano))
	to := instantKey(turn.CompletedAt.UTC().Format(time.RFC3339Nano))
	return s.transaction(ctx, func(tx *sql.Tx) error {
		if _, err := executionDisplayBinding(ctx, tx, target); err != nil {
			return err
		}
		// Use native keys even for undated logs, and the host span when a
		// result has no corresponding assistant IDs. With neither key nor
		// log time, conservatively keep the first source for that session.
		var scanned bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(
			SELECT 1 FROM events WHERE project_id=?1 AND json_extract(body,'$.event')='resource.observed'
			AND json_extract(body,'$.data.channel_id')=?2
			AND json_extract(body,'$.data.request_usage.native_session_id')=?3
			AND json_extract(body,'$.data.meter.source')='claude-project-log'
			AND (event_id IN (SELECT value FROM json_each(?4))
				OR `+resourceHistoryInstant+` BETWEEN ?5 AND ?6
				OR (json_array_length(?4)=0 AND json_type(body,'$.data.sampled_at')='null'))
			UNION ALL
			SELECT 1 FROM claude_usage_receipts c, json_each(c.native_keys) k
			WHERE c.project_id=?1 AND c.channel_id=?2 AND c.native_id=?3 AND c.started_at IS NULL
			AND k.value IN (SELECT value FROM json_each(?4)))`,
			target.ProjectID, target.ChannelID, target.NativeSessionID, string(keys), from, to).Scan(&scanned)
		if err != nil || scanned {
			return err
		}
		scanned, err = localClaudeCoversTurn(ctx, tx, target, turn.Keys, from, to)
		if err != nil || scanned {
			return err
		}
		var firstEvent string
		for _, m := range turn.Models {
			id := eventKey("claude-result", target.ExecutionID, from, m.Model)
			u := NativeRequestUsage{
				ProjectID: target.ProjectID, ChannelID: target.ChannelID, NativeSessionID: target.NativeSessionID,
				ReceiptID: id, Source: claudeResultSource, OccurredAt: &turn.CompletedAt, SourceOffset: "-00:00",
				Model: m.Model, InputTokens: m.Input, CacheRead: m.CacheRead, CacheWrite: m.CacheWrite, Output: m.Output,
				executionID: target.ExecutionID,
			}
			added, err := recordRequestUsage(ctx, tx, u, false)
			if err != nil {
				return err
			}
			if added && firstEvent == "" {
				firstEvent = eventKey("request-usage", u.ChannelID, u.NativeSessionID, id)
			}
		}
		if firstEvent == "" {
			return nil
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO claude_usage_receipts
			(project_id,event_id,channel_id,native_id,native_keys,started_at,completed_at) VALUES(?,?,?,?,?,?,?)`,
			target.ProjectID, firstEvent, target.ChannelID, target.NativeSessionID, string(keys), from, to)
		return err
	})
}

// A native session may have been scanned before its Crew binding was recorded.
func localClaudeCoversTurn(ctx context.Context, tx *sql.Tx, target ExecutionDisplayTarget, keys []string, from, to string) (bool, error) {
	rows, err := tx.QueryContext(ctx, `SELECT receipt_id,claude_request_id,sampled_at FROM local_request_usage
		WHERE provider='claude' AND native_id=?`, target.NativeSessionID)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	nativeKeys := make(map[string]bool, len(keys))
	for _, key := range keys {
		nativeKeys[key] = true
	}
	for rows.Next() {
		var message, request string
		var sampledAt *string
		if err := rows.Scan(&message, &request, &sampledAt); err != nil {
			return false, err
		}
		if sampledAt != nil {
			at := instantKey(*sampledAt)
			if at >= from && at <= to {
				return true, nil
			}
		} else if len(keys) == 0 {
			return true, nil
		}
		for _, key := range ClaudeUsageKeys(target.ChannelID, target.NativeSessionID, message, request) {
			if nativeKeys[key] {
				return true, nil
			}
		}
	}
	return false, rows.Err()
}

func claudeRunCoversLog(ctx context.Context, tx *sql.Tx, u NativeRequestUsage, keys []string) (bool, error) {
	raw, err := json.Marshal(keys)
	if err != nil {
		return false, err
	}
	var at any
	if u.OccurredAt != nil {
		at = instantKey(u.OccurredAt.UTC().Format(time.RFC3339Nano))
	}
	var covered bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM claude_usage_receipts c
		WHERE c.project_id=?1 AND c.channel_id=?2 AND c.native_id=?3 AND c.started_at IS NOT NULL
		AND (?4 BETWEEN started_at AND completed_at
			OR (?4 IS NULL AND json_array_length(c.native_keys)=0)
			OR EXISTS(SELECT 1 FROM json_each(c.native_keys) WHERE value IN (SELECT value FROM json_each(?5)))))`,
		u.ProjectID, u.ChannelID, u.NativeSessionID, at, string(raw)).Scan(&covered)
	return covered, err
}

func recordClaudeLogKeys(ctx context.Context, tx *sql.Tx, u NativeRequestUsage, keys []string) error {
	if len(keys) < 2 {
		return nil // The existing event ID already covers the message key.
	}
	raw, err := json.Marshal(keys)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO claude_usage_receipts(project_id,event_id,channel_id,native_id,native_keys)
		VALUES(?,?,?,?,?) ON CONFLICT(project_id,event_id) DO NOTHING`,
		u.ProjectID, keys[0], u.ChannelID, u.NativeSessionID, string(raw))
	return err
}
