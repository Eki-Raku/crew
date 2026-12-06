package domain

import (
	"context"
	"database/sql"
	"time"
)

// CodexTurnUsage is the typed payload of a completed exec JSON turn. The
// native exec stream does not consistently report a turn ID. The host brackets
// the turn with local timestamps so the scanner can correlate native readings.
type CodexTurnUsage struct {
	ReceiptID       string    `json:"receipt_id"`
	StartedAt       time.Time `json:"started_at"`
	CompletedAt     time.Time `json:"completed_at"`
	InputTokens     *int64    `json:"input_tokens,omitempty"`
	CachedInput     *int64    `json:"cached_input_tokens,omitempty"`
	OutputTokens    *int64    `json:"output_tokens,omitempty"`
	ReasoningTokens *int64    `json:"reasoning_output_tokens,omitempty"`
	TotalTokens     *int64    `json:"total_tokens,omitempty"`
}

func (u CodexTurnUsage) HasUsage() bool {
	for _, n := range []*int64{u.InputTokens, u.CachedInput, u.OutputTokens, u.ReasoningTokens, u.TotalTokens} {
		if n != nil && (*n < 0 || *n > maxSafeInteger) {
			return false
		}
	}
	return (u.InputTokens != nil || u.CachedInput != nil || u.OutputTokens != nil || u.TotalTokens != nil) &&
		(u.InputTokens == nil || u.CachedInput == nil || *u.CachedInput <= *u.InputTokens) &&
		(u.OutputTokens == nil || u.ReasoningTokens == nil || *u.ReasoningTokens <= *u.OutputTokens)
}

// RecordCodexTurnUsage uses the usual request journal and deduplication key.
// The first source committed for the turn wins. A rollout that wins keeps
// its individual request deltas. A stream receipt that wins covers that span.
func (s *Store) RecordCodexTurnUsage(ctx context.Context, target ExecutionDisplayTarget, turn CodexTurnUsage) error {
	if target.Route.AppID != "codex" || !turn.HasUsage() || turn.ReceiptID == "" ||
		turn.StartedAt.IsZero() || turn.CompletedAt.Before(turn.StartedAt) || turn.CompletedAt.After(time.Now()) {
		return invalid("Codex usage requires a completed, timestamped native turn.")
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		var bound bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM executions e JOIN events b
			ON b.project_id=e.project_id AND b.event_id='bind:'||e.id
			WHERE e.project_id=? AND e.id=? AND e.launch_attempted=1
			AND e.claimed_by=? AND json_extract(e.intent,'$.ChannelID')=?
			AND json_extract(e.intent,'$.Harness')='codex'
			AND json_extract(b.body,'$.event')='execution.started'
			AND json_extract(b.body,'$.data.session.native_id')=?)`, target.ProjectID, target.ExecutionID,
			target.RunnerID, target.ChannelID, target.NativeSessionID).Scan(&bound)
		if err != nil {
			return err
		}
		if !bound {
			return &UsageSessionUnattributedError{}
		}

		from, to := turn.StartedAt.UTC().Format(time.RFC3339Nano), turn.CompletedAt.UTC().Format(time.RFC3339Nano)
		var scanned bool
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM events
			WHERE project_id=?1 AND `+resourceHistoryPredicate+`
			AND json_extract(body,'$.data.channel_id')=?2
			AND json_extract(body,'$.data.request_usage.native_session_id')=?3
			AND json_extract(body,'$.data.meter.source')='codex-rollout'
			AND `+resourceHistoryInstant+` BETWEEN ?4 AND ?5
			UNION ALL SELECT 1 FROM local_request_usage WHERE provider='codex' AND native_id=?3
			AND sampled_at IS NOT NULL AND `+localUsageInstant+` BETWEEN ?4 AND ?5)`, target.ProjectID, target.ChannelID,
			target.NativeSessionID, instantKey(from), instantKey(to)).Scan(&scanned)
		if err != nil || scanned {
			return err
		}

		var reasoning *bool
		if turn.ReasoningTokens != nil && turn.OutputTokens != nil {
			included := true
			reasoning = &included
		}
		id := eventKey("codex-exec-turn", target.ExecutionID, turn.ReceiptID)
		usage := NativeRequestUsage{
			ProjectID: target.ProjectID, ChannelID: target.ChannelID, NativeSessionID: target.NativeSessionID,
			ReceiptID: id, Source: "codex-stream-json", OccurredAt: &turn.CompletedAt, SourceOffset: "-00:00",
			InputTokens: turn.InputTokens, CacheRead: turn.CachedInput, Output: turn.OutputTokens,
			TotalTokens: turn.TotalTokens, OutputIncludesReasoning: reasoning,
		}
		added, err := recordRequestUsage(ctx, tx, usage, false)
		if err != nil || !added {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO codex_run_usage_spans(project_id,event_id,channel_id,native_id,started_at,completed_at)
			VALUES(?,?,?,?,?,?)`, usage.ProjectID, eventKey("request-usage", usage.ChannelID, usage.NativeSessionID, id),
			usage.ChannelID, usage.NativeSessionID, instantKey(from), instantKey(to))
		return err
	})
}

func codexTurnCovered(ctx context.Context, tx *sql.Tx, usage NativeRequestUsage) (bool, error) {
	if usage.Source != "codex-rollout" || usage.OccurredAt == nil {
		return false, nil
	}
	var covered bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM codex_run_usage_spans
		WHERE project_id=? AND channel_id=? AND native_id=? AND ? BETWEEN started_at AND completed_at)`,
		usage.ProjectID, usage.ChannelID, usage.NativeSessionID,
		instantKey(usage.OccurredAt.UTC().Format(time.RFC3339Nano))).Scan(&covered)
	return covered, err
}
