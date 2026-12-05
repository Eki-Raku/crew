package domain

import (
	"context"
	"database/sql"
	"errors"

	"crew.local/runtime/usagescan"
)

const usageScanBindings = `SELECT provider,native,min(project),min(channel) FROM (` + usageSessionBindings + `)`

// UsageScanSessions selects only native IDs with one Crew attribution.
type usageScanQueries interface {
	queryer
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

type usageScanReader struct{ q usageScanQueries }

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
func (s *Store) ApplyUsageScan(ctx context.Context, change usagescan.Change) (int, error) {
	var written int
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		var err error
		written, err = applyUsageScan(ctx, tx, change)
		return err
	})
	if err != nil {
		return 0, err
	}
	return written, nil
}

func applyUsageScan(ctx context.Context, tx *sql.Tx, change usagescan.Change) (int, error) {
	if change.Next.Tombstone {
		return 0, retireUsageFile(ctx, tx, change.Prior)
	}
	var provider, native string
	var target usagescan.Target
	err := tx.QueryRowContext(ctx, usageScanBindings+` WHERE provider=? AND native=? GROUP BY provider,native HAVING count(*)=1`,
		change.Session.Provider, change.Session.NativeID).Scan(&provider, &native, &target.ProjectID, &target.ChannelID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && target != change.Target {
		return 0, usagescan.ErrOutdated
	}
	if err != nil {
		return 0, err
	}
	if change.Retire.Revision > 0 {
		if err := retireUsageFile(ctx, tx, change.Retire); err != nil {
			return 0, err
		}
	}
	if err := saveUsageCheckpoint(ctx, tx, change.Prior, change.Next); err != nil {
		return 0, err
	}
	var routes []ChannelBinding
	if provider == usagescan.Codex {
		routes, err = codexRolloutBindings(ctx, tx, target.ProjectID, target.ChannelID, native)
		if err != nil {
			return 0, err
		}
		if !codexRolloutProviderMatches(routes, change.CodexProviderRef) {
			return 0, change.Verify()
		}
	}
	written := 0
	add := func(r usagescan.Record) error {
		usage := NativeRequestUsage{
			ProjectID: target.ProjectID, ChannelID: target.ChannelID, NativeSessionID: native,
			ReceiptID: r.ReceiptID, Source: r.Source, Model: r.Model, OccurredAt: r.OccurredAt, SourceOffset: r.SourceOffset,
			InputTokens: r.Input, CacheRead: r.CacheRead, CacheWrite: r.CacheWrite, Output: r.Output,
			TotalTokens: r.Total, OutputIncludesReasoning: r.OutputIncludesReasoning,
		}
		var keys []string
		var covered bool
		var err error
		switch r.Source {
		case claudeLogSource:
			keys = ClaudeUsageKeys(usage.ChannelID, native, r.ReceiptID, r.ClaudeRequestID)
			covered, err = claudeRunCoversLog(ctx, tx, usage, keys)
		case "codex-rollout":
			covered, err = codexTurnCovered(ctx, tx, usage)
		}
		if err != nil || covered {
			return err
		}
		added, err := recordRequestUsage(ctx, tx, usage, true)
		if err != nil {
			return err
		}
		if added {
			written++
		}
		return recordClaudeLogKeys(ctx, tx, usage, keys)
	}
	for _, r := range change.Records {
		if err := add(r); err != nil {
			return 0, err
		}
	}
	if change.Replay != nil {
		if err := change.Replay(add); err != nil {
			return 0, err
		}
	}
	if len(change.Quota) != 0 {
		if err := recordRolloutQuota(ctx, tx, target.ProjectID, target.ChannelID, native, routes, change.Quota); err != nil {
			return 0, err
		}
	}
	if err := change.Verify(); err != nil {
		return 0, err
	}
	return written, nil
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
