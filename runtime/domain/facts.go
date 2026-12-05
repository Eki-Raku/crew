package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
)

type gap struct {
	From     string  `json:"from"`
	To       *string `json:"to"`
	Coverage string  `json:"coverage"`
	Reason   string  `json:"reason"`
}
type observation struct {
	ExecutionID string  `json:"execution_id"`
	Connection  string  `json:"connection"`
	LastSync    *string `json:"last_sync_at"`
	Gaps        []gap   `json:"gaps"`
}

var utcInstant = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$`)

func validInstant(stamp string) bool {
	if !utcInstant.MatchString(stamp) {
		return false
	}
	_, err := time.Parse(time.RFC3339Nano, stamp)
	return err == nil
}

// Compare the full fractional precision allowed by crew.v1, including sub-nanoseconds.
func instantKey(stamp string) string {
	seconds, frac, _ := strings.Cut(strings.TrimSuffix(stamp, "Z"), ".")
	return seconds + "." + strings.TrimRight(frac, "0")
}
func validFact(f Fact, allowed ...string) error {
	if f.ProjectID == "" || f.EventID == "" || f.SourceRef == "" || !slices.Contains(allowed, f.SourceKind) || !json.Valid(f.Data) {
		return invalid("Missing or untrusted source for project fact.")
	}
	return validFactTime(f)
}

func validSourceOffset(offset string) bool {
	return offset != "-00:00" && mvpSourceOffset.MatchString(offset)
}

func validFactTime(f Fact) error {
	if (f.OccurredAt == nil || f.OccurredAt.IsZero()) && (f.SourceOffset != "" || f.TimeBasis != "") {
		return invalid("Source offset and time basis require an occurrence time.")
	}
	if f.SourceOffset != "" && !validSourceOffset(f.SourceOffset) ||
		f.TimeBasis != "" && f.TimeBasis != "source" && f.TimeBasis != "host_confirmed" {
		return invalid("Invalid event source offset or time basis.")
	}
	if f.OccurredAt != nil && !validInstant(f.OccurredAt.UTC().Format(time.RFC3339Nano)) {
		return invalid("Invalid event time.")
	}
	return nil
}

// RecordObservation accepts crew.v1 Observation. Empty clock intervals and open
// intervals are valid. Invalid intervals never advance the project watermark.
func (s *Store) RecordObservation(ctx context.Context, f Fact) error {
	if err := validFact(f, "aggregator", "runner", "native"); err != nil {
		return err
	}
	var o observation
	if err := decode(f.Data, &o); err != nil {
		return err
	}
	if !slices.Contains([]string{"connected", "disconnected", "reconciling", "unknown"}, o.Connection) || o.LastSync != nil && !validInstant(*o.LastSync) {
		return invalid("Invalid observation state or time.")
	}
	for _, g := range o.Gaps {
		if !validInstant(g.From) || !slices.Contains([]string{"unknown", "partial"}, g.Coverage) ||
			g.To != nil && (!validInstant(*g.To) || instantKey(*g.To) < instantKey(g.From)) {
			return invalid("Invalid observation gap or reversed time range.")
		}
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		seen, err := knownFact(ctx, tx, "observation.changed", f)
		if err != nil || seen {
			return err
		}
		var bound string
		err = tx.QueryRowContext(ctx, "SELECT project_id FROM session_owners WHERE execution_id=?", o.ExecutionID).Scan(&bound)
		if err == nil && bound != f.ProjectID {
			return reject("revision_conflict", "Observation belongs to another execution project.")
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err := appendFact(ctx, tx, "observation.changed", f); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO observations VALUES(?,?,?) ON CONFLICT(project_id,execution_id)
            DO UPDATE SET body=excluded.body`, f.ProjectID, o.ExecutionID, string(f.Data))
		return err
	})
}

type evidence struct {
	ID        string   `json:"id"`
	Source    source   `json:"source"`
	Artifact  artifact `json:"artifact"`
	Outcome   string   `json:"outcome"`
	Summary   string   `json:"summary"`
	CheckedAt string   `json:"checked_at"`
}
type recovery struct {
	Execution string     `json:"execution_id"`
	Session   string     `json:"session_id"`
	Epoch     int64      `json:"owner_epoch"`
	Request   string     `json:"request_id"`
	Messages  string     `json:"messages"`
	Workspace string     `json:"workspace"`
	Artifacts string     `json:"artifacts"`
	Task      string     `json:"task"`
	Decision  string     `json:"decision"`
	Evidence  []evidence `json:"evidence"`
	Summary   string     `json:"summary"`
}

// RecordHandback accepts a trusted crew.v1 Recovery for an explicit handback.
// Receipt, current binding, ownership transition and journal advance commit together.
func (s *Store) RecordHandback(ctx context.Context, f Fact) error {
	if err := validFact(f, "runner", "native"); err != nil {
		return err
	}
	var r recovery
	if err := decode(f.Data, &r); err != nil {
		return err
	}
	if r.Epoch < 1 || !slices.Contains([]string{"verified", "unknown"}, r.Task) ||
		!slices.Contains([]string{"continue_original", "already_done", "handoff_required", "unresolved"}, r.Decision) {
		return invalid("Invalid handback decision.")
	}
	resolved := r.Decision == "continue_original" || r.Decision == "already_done"
	if resolved && (len(r.Evidence) == 0 || r.Task != "verified") {
		return invalid("Handback needs verified task evidence.")
	}
	for _, v := range []string{r.Messages, r.Workspace, r.Artifacts} {
		if !slices.Contains([]string{"verified", "unknown", "not_applicable"}, v) || resolved && v == "unknown" {
			return invalid("Incomplete handback verification.")
		}
	}
	for _, e := range r.Evidence {
		if !validInstant(e.CheckedAt) || !slices.Contains([]string{"user", "coordinator", "runner", "native", "artifact", "aggregator"}, e.Source.Kind) ||
			!slices.Contains([]string{"observed", "passed", "failed", "not_run", "unknown"}, e.Outcome) {
			return invalid("Invalid handback evidence.")
		}
	}
	var denied error
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		seen, err := knownFact(ctx, tx, "execution.reconciled", f)
		if err != nil {
			if resolved {
				downgraded := r
				downgraded.Decision = "unresolved"
				downgraded.Summary = "Handback remains unresolved: " + r.Summary
				prior := f
				prior.Data, _ = json.Marshal(downgraded)
				if same, _ := knownFact(ctx, tx, "execution.reconciled", prior); same {
					return reject("reconcile_required", "Handback evidence was not successful.")
				}
			}
			return err
		}
		if seen {
			return nil
		}
		o, err := ownerAt(ctx, tx, f.ProjectID, r.Session)
		if err != nil {
			return err
		}
		var count int
		err = tx.QueryRowContext(ctx, `SELECT count(*) FROM owner_commands WHERE request_id=? AND project_id=? AND execution_id=?
            AND session_id=? AND received_epoch=? AND operation='session.handback'`, r.Request, f.ProjectID, r.Execution, r.Session, r.Epoch-1).Scan(&count)
		if err != nil {
			return err
		}
		if count != 1 || o.Owner != "reconciling" || o.Epoch != r.Epoch || o.ExecutionID != r.Execution || o.PendingRequestID != r.Request {
			return reject("revision_conflict", "Recovery does not match this execution, session, epoch and handback receipt.")
		}
		var runner, native, upstream, requested string
		err = tx.QueryRowContext(ctx, `SELECT s.runner_id,s.native_id,s.upstream_ref,json_extract(k.response,'$.data.recorded_at')
            FROM session_owners s JOIN receipts k ON k.request_id=s.pending_command WHERE s.session_id=?`, r.Session).Scan(&runner, &native, &upstream, &requested)
		if err != nil {
			return err
		}
		if f.SourceKind == "runner" && f.SourceRef != runner || f.SourceKind == "native" && f.SourceRef != native && f.SourceRef != upstream {
			return reject("revision_conflict", "Receipt did not come from the bound runner or native session.")
		}
		if resolved {
			now := time.Now().UTC().Format(time.RFC3339Nano)
			proven := r.Messages == "verified" && r.Workspace == "verified" && r.Artifacts == "verified" && r.Task == "verified"
			for _, e := range r.Evidence {
				proven = proven && (e.Outcome == "passed" || e.Outcome == "observed") &&
					(e.Source.Kind == "artifact" || e.Source.Kind == "native" || e.Source.Kind == "runner") &&
					instantKey(e.CheckedAt) >= instantKey(requested) && instantKey(e.CheckedAt) <= instantKey(now)
			}
			if !proven {
				// Preserve the actual checks as an unresolved receipt. Never journal a
				// successful recovery or advance the owner on adverse/stale evidence.
				r.Decision = "unresolved"
				r.Summary = "Handback remains unresolved: " + r.Summary
				observed := f
				observed.Data, err = json.Marshal(r)
				if err != nil {
					return err
				}
				seen, err := knownFact(ctx, tx, "execution.reconciled", observed)
				if err != nil {
					return err
				}
				denied = reject("reconcile_required", "Handback requires successful current checks for all four scopes.")
				if seen {
					return nil
				}
				return appendFact(ctx, tx, "execution.reconciled", observed)
			}
		}
		if err := appendFact(ctx, tx, "execution.reconciled", f); err != nil || !resolved {
			return err
		}
		_, err = tx.ExecContext(ctx, "UPDATE session_owners SET owner='automation',epoch=epoch+1,pending_command=NULL WHERE session_id=?", r.Session)
		if err != nil {
			return err
		}
		return appendOwner(ctx, tx, o, "automation", r.Request, "runner")
	})
	if err != nil {
		return err
	}
	return denied
}
