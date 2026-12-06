package domain

import (
	"context"
	"database/sql"
	"errors"

	"crew.local/runtime/usagescan"
)

const usageScanBindings = `SELECT provider,native,min(project),min(channel) FROM (` + usageSessionBindings + `)`

type usageScanQueries interface {
	queryer
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

type usageScanReader struct{ q usageScanQueries }

// UsageScanSessions returns the optional Crew attribution for native IDs.
func (s *Store) UsageScanSessions(ctx context.Context) (map[usagescan.Session]usagescan.Target, error) {
	return (usageScanReader{s.db}).UsageScanSessions(ctx)
}

func (r usageScanReader) UsageScanSessions(ctx context.Context) (map[usagescan.Session]usagescan.Target, error) {
	rows, err := r.q.QueryContext(ctx, usageScanBindings+` WHERE provider IN ('claude','codex','antigravity')
		AND native<>'' GROUP BY provider,native HAVING count(*)=1`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sessions := make(map[usagescan.Session]usagescan.Target)
	for rows.Next() {
		var session usagescan.Session
		var target usagescan.Target
		if err := rows.Scan(&session.Provider, &session.NativeID, &target.ProjectID, &target.ChannelID); err != nil {
			return nil, err
		}
		sessions[session] = target
	}
	return sessions, rows.Err()
}

func (s *Store) UsageScanCheckpoints(ctx context.Context) ([]usagescan.Checkpoint, error) {
	return (usageScanReader{s.db}).UsageScanCheckpoints(ctx)
}

func (r usageScanReader) UsageScanCheckpoints(ctx context.Context) ([]usagescan.Checkpoint, error) {
	rows, err := r.q.QueryContext(ctx, `SELECT provider,file_identity,root_key,path_key,size,mtime_ns,byte_offset,
		head_digest,offset_digest,parser_state,revision,tombstone FROM usage_scan_checkpoints`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var checkpoints []usagescan.Checkpoint
	for rows.Next() {
		var cp usagescan.Checkpoint
		if err := rows.Scan(&cp.Provider, &cp.Identity, &cp.Root, &cp.Path, &cp.Size, &cp.Mtime, &cp.Offset,
			&cp.Head, &cp.BeforeOffset, &cp.ParserState, &cp.Revision, &cp.Tombstone); err != nil {
			return nil, err
		}
		checkpoints = append(checkpoints, cp)
	}
	return checkpoints, rows.Err()
}

// ApplyUsageScan commits the file's facts and cursor together. The revision
// check also protects concurrent scans using separate Store instances.
func (s *Store) ApplyUsageScan(ctx context.Context, change usagescan.Change) (usagescan.Imports, error) {
	var written usagescan.Imports
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		var err error
		written, err = applyUsageScan(ctx, tx, change)
		return err
	})
	if err != nil {
		return usagescan.Imports{}, err
	}
	return written, nil
}

func applyUsageScan(ctx context.Context, tx *sql.Tx, change usagescan.Change) (usagescan.Imports, error) {
	var written usagescan.Imports
	if change.Next.Tombstone {
		return written, retireUsageFile(ctx, tx, change.Prior)
	}
	provider, native := change.Session.Provider, change.Session.NativeID
	var target usagescan.Target
	err := tx.QueryRowContext(ctx, `SELECT min(project),min(channel) FROM (`+usageSessionBindings+`)
		WHERE provider=? AND native=? HAVING count(*)=1`, provider, native).Scan(&target.ProjectID, &target.ChannelID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return written, err
	}
	if target != change.Target {
		return written, usagescan.ErrOutdated
	}
	if change.Retire.Revision > 0 {
		if err := retireUsageFile(ctx, tx, change.Retire); err != nil {
			return written, err
		}
	}
	if err := saveUsageCheckpoint(ctx, tx, change.Prior, change.Next); err != nil {
		return written, err
	}
	var routes []ChannelBinding
	attributed := target.ProjectID != ""
	if attributed && provider == usagescan.Codex {
		routes, err = codexRolloutBindings(ctx, tx, target.ProjectID, target.ChannelID, native)
		if err != nil {
			return written, err
		}
		attributed = codexRolloutProviderMatches(routes, change.CodexProviderRef)
	}
	if change.Replay != nil {
		written, err = applyScannedRequests(ctx, tx, change, target, attributed)
		if err != nil {
			return written, err
		}
	}
	if attributed && len(change.Quota) != 0 {
		if err := recordRolloutQuota(ctx, tx, target.ProjectID, target.ChannelID, native, routes, change.Quota); err != nil {
			return written, err
		}
	}
	return written, change.Verify()
}

func applyScannedRequests(ctx context.Context, tx *sql.Tx, change usagescan.Change, target usagescan.Target, attributed bool) (usagescan.Imports, error) {
	var written usagescan.Imports
	provider, native := change.Session.Provider, change.Session.NativeID
	var execution string
	var priorTargets []usagescan.Target
	if attributed {
		// An unmanaged or reused native session may have no unique execution.
		err := tx.QueryRowContext(ctx, `SELECT CASE WHEN count(*)=1 THEN min(e.id) ELSE '' END
			FROM executions e JOIN events b ON b.project_id=e.project_id AND b.event_id='bind:'||e.id
			WHERE e.project_id=? AND e.launch_attempted=1 AND json_extract(e.body,'$.initial_config.channel_id')=?
			AND json_extract(b.body,'$.event')='execution.started' AND json_extract(b.body,'$.data.session.native_id')=?`,
			target.ProjectID, target.ChannelID, native).Scan(&execution)
		if err != nil {
			return written, err
		}
	} else {
		// A now-ambiguous binding can still have receipts or log facts from
		// an earlier scan. Preserve their precedence without reassigning them.
		var err error
		priorTargets, err = crewUsageTargets(ctx, tx, provider, native)
		if err != nil {
			return written, err
		}
	}
	err := change.Replay(func(r usagescan.Record) error {
		usage := NativeRequestUsage{
			ProjectID: target.ProjectID, ChannelID: target.ChannelID, NativeSessionID: native, executionID: execution,
			ReceiptID: r.ReceiptID, Source: r.Source, Model: r.Model, OccurredAt: r.OccurredAt, SourceOffset: r.SourceOffset,
			InputTokens: r.Input, CacheRead: r.CacheRead, CacheWrite: r.CacheWrite, Output: r.Output,
			TotalTokens: r.Total, OutputIncludesReasoning: r.OutputIncludesReasoning,
		}
		if !attributed {
			for _, prior := range priorTargets {
				usage.ProjectID, usage.ChannelID = prior.ProjectID, prior.ChannelID
				seen, err := hasCrewRequestUsage(ctx, tx, usage, r.ClaudeRequestID)
				if err != nil || seen {
					return err
				}
			}
			added, err := recordLocalRequestUsage(ctx, tx, provider, usage, r.ClaudeRequestID)
			if added {
				written.NonCrew++
			}
			return err
		}
		seen, err := hasLocalRequestUsage(ctx, tx, provider, usage)
		if err != nil {
			return err
		}
		if seen {
			return rememberLocalClaudeAlias(ctx, tx, usage, r.ClaudeRequestID)
		}
		keys, covered, err := crewRunCoversLog(ctx, tx, usage, r.ClaudeRequestID)
		if err != nil || covered {
			return err
		}
		added, err := recordRequestUsage(ctx, tx, usage, true)
		if err != nil {
			return err
		}
		if added {
			written.Crew++
		}
		return recordClaudeLogKeys(ctx, tx, usage, keys)
	})
	return written, err
}

func crewRunCoversLog(ctx context.Context, tx *sql.Tx, usage NativeRequestUsage, claudeRequestID string) ([]string, bool, error) {
	switch usage.Source {
	case claudeLogSource:
		keys := ClaudeUsageKeys(usage.ChannelID, usage.NativeSessionID, usage.ReceiptID, claudeRequestID)
		covered, err := claudeRunCoversLog(ctx, tx, usage, keys)
		return keys, covered, err
	case "codex-rollout":
		covered, err := codexTurnCovered(ctx, tx, usage)
		return nil, covered, err
	default:
		return nil, false, nil
	}
}

func crewUsageTargets(ctx context.Context, tx *sql.Tx, provider, native string) ([]usagescan.Target, error) {
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT e.project_id,c.id FROM events e`+usageHistoryChannelJoin+
		` WHERE `+usageHistoryRequestPredicate+` AND `+usageHistoryNativeID+`=? AND c.app_id=?`, native, provider)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var targets []usagescan.Target
	for rows.Next() {
		var target usagescan.Target
		if err := rows.Scan(&target.ProjectID, &target.ChannelID); err != nil {
			return nil, err
		}
		targets = append(targets, target)
	}
	return targets, rows.Err()
}

func hasCrewRequestUsage(ctx context.Context, tx *sql.Tx, u NativeRequestUsage, claudeRequestID string) (bool, error) {
	var seen bool
	id := eventKey("request-usage", u.ChannelID, u.NativeSessionID, u.ReceiptID)
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM events
		WHERE project_id=? AND event_id=? AND `+usageHistoryRequestPredicate+`)`, u.ProjectID, id).Scan(&seen)
	if err != nil || seen {
		return seen, err
	}
	_, covered, err := crewRunCoversLog(ctx, tx, u, claudeRequestID)
	return covered, err
}

func retireUsageFile(ctx context.Context, tx *sql.Tx, prior usagescan.Checkpoint) error {
	return advanceUsageRevision(tx.ExecContext(ctx, `UPDATE usage_scan_checkpoints SET tombstone=1,revision=revision+1
		WHERE provider=? AND file_identity=? AND revision=? AND tombstone=0`, prior.Provider, prior.Identity, prior.Revision))
}

func saveUsageCheckpoint(ctx context.Context, tx *sql.Tx, prior, next usagescan.Checkpoint) error {
	if prior.Revision == 0 {
		return advanceUsageRevision(tx.ExecContext(ctx, `INSERT INTO usage_scan_checkpoints
			(provider,file_identity,root_key,path_key,size,mtime_ns,byte_offset,head_digest,offset_digest,parser_state,revision,tombstone)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,0) ON CONFLICT DO NOTHING`, next.Provider, next.Identity, next.Root, next.Path,
			next.Size, next.Mtime, next.Offset, next.Head, next.BeforeOffset, next.ParserState, next.Revision))
	}
	return advanceUsageRevision(tx.ExecContext(ctx, `UPDATE usage_scan_checkpoints SET root_key=?,path_key=?,size=?,mtime_ns=?,byte_offset=?,
		head_digest=?,offset_digest=?,parser_state=?,revision=? WHERE provider=? AND file_identity=? AND revision=? AND tombstone=0`,
		next.Root, next.Path, next.Size, next.Mtime, next.Offset, next.Head, next.BeforeOffset, next.ParserState, next.Revision,
		prior.Provider, prior.Identity, prior.Revision))
}

func advanceUsageRevision(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		return usagescan.ErrOutdated
	}
	return err
}
