package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type MVPClaimIdentity struct {
	Case          string `json:"case_id"`
	Task          string `json:"task_id"`
	Employee      string `json:"employee_id"`
	PlanVersion   int    `json:"plan_version"`
	ContextDigest string `json:"context_digest"`
}

type MVPClaimEvidence struct {
	Kind         string    `json:"kind"`
	Session      string    `json:"session_id"`
	Ref          string    `json:"artifact_id"`
	Version      string    `json:"version"`
	At           time.Time `json:"at"`
	SourceOffset string    `json:"source_offset,omitempty"`
}

type MVPClaim struct {
	MVPClaimIdentity
	State    string            `json:"state"`
	Evidence *MVPClaimEvidence `json:"evidence,omitempty"`
	EventSeq int64             `json:"event_seq,omitempty"`
}

type MVPAssignmentOutput struct {
	Claim       MVPClaimIdentity `json:"claim"`
	Deliverable string           `json:"deliverable,omitempty"`
}

func (s *Store) MVPExecutionClaimed(ctx context.Context, project, run string) (bool, error) {
	var claimed bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM mvp_claims c JOIN executions e ON e.id=c.execution_id
		WHERE e.project_id=? AND c.execution_id=?)`, project, run).Scan(&claimed)
	return claimed, err
}

func unwrapMVPJSON(text string) string {
	text = strings.TrimSpace(text)
	if strings.HasPrefix(text, "```json") && strings.HasSuffix(text, "```") {
		return strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(text, "```json"), "```"))
	}
	return text
}

func ParseMVPAssignmentOutput(text string) (MVPAssignmentOutput, error) {
	var out MVPAssignmentOutput
	err := json.Unmarshal([]byte(unwrapMVPJSON(text)), &out)
	return out, err
}

func mvpClaimIdentity(ctx context.Context, tx *sql.Tx, project, task, employee string) (*MVPClaimIdentity, error) {
	id := &MVPClaimIdentity{Task: task, Employee: employee}
	err := tx.QueryRowContext(ctx, `SELECT case_id,plan_version,context_digest FROM mvp_case_assignments
		WHERE project_id=? AND task_id=?`, project, task).Scan(&id.Case, &id.PlanVersion, &id.ContextDigest)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return id, err
}

// RecordMVPClaim requires the worker's response to repeat the immutable assignment
// identity. The session binding proves which selected employee produced it.
func (s *Store) RecordMVPClaim(ctx context.Context, project, run, text string, proof MVPClaimEvidence) (bool, error) {
	response, parseErr := ParseMVPAssignmentOutput(text)
	if parseErr != nil {
		return false, nil
	}
	var confirmed bool
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, project, run)
		if err != nil {
			return err
		}
		expect, err := mvpClaimIdentity(ctx, tx, project, e.Task, e.Employee)
		if err != nil || expect == nil || response.Claim != *expect {
			return err
		}
		if e.Session == nil || !e.LocalSubscription || (e.State != "running" && !terminal(e.State)) {
			return conflict("Employee acknowledgement has no native execution.")
		}
		var native, artifactVersion string
		if err := tx.QueryRowContext(ctx, "SELECT native_id FROM session_owners WHERE execution_id=? AND employee_id=? AND project_id=?",
			run, e.Employee, project).Scan(&native); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT version FROM artifacts WHERE project_id=? AND execution_id=? AND artifact_id=?",
			project, run, proof.Ref).Scan(&artifactVersion); err != nil {
			return err
		}
		if proof.Kind != "structured_ack" || proof.Ref != "native-reply" || native != proof.Session ||
			artifactVersion != proof.Version || hash([]byte(text)) != proof.Version || proof.At.IsZero() {
			return conflict("Employee acknowledgement differs from the archived native response.")
		}
		if proof.SourceOffset == "" {
			if offset := proof.At.Format("-07:00"); offset != "+00:00" && validSourceOffset(offset) {
				proof.SourceOffset = offset
			}
		} else if proof.SourceOffset == "-00:00" {
			proof.SourceOffset = ""
		} else if !validSourceOffset(proof.SourceOffset) {
			return invalid("Invalid acknowledgement source offset.")
		}
		proof.At = proof.At.UTC()
		if !validInstant(proof.At.Format(time.RFC3339Nano)) {
			return invalid("Invalid acknowledgement time.")
		}
		claim := MVPClaim{MVPClaimIdentity: *expect, State: "claimed", Evidence: &proof}
		body, _ := json.Marshal(claim)
		stored, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO mvp_claims VALUES(?,?)", run, string(body))
		if err != nil {
			return err
		}
		confirmed = true
		if count, err := stored.RowsAffected(); err != nil || count == 0 {
			return err
		}
		return appendLocal(ctx, tx, project, eventKey("mvp-claim", run), "case.employee_claimed", "native", native,
			object{"execution_id": run, "claim": claim})
	})
	return confirmed, err
}
