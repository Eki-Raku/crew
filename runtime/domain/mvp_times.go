package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
)

type mvpDeliveryTime struct {
	OccurredAt string `json:"occurred_at,omitempty"`
	RecordedAt string `json:"recorded_at,omitempty"`
	EventSeq   int64  `json:"event_seq"`
}

type mvpTimeTarget struct {
	task string
	run  *MVPExecution
}

func addMVPTimeTarget(targets map[string]mvpTimeTarget, task string, run *MVPExecution) {
	if run.Artifact != nil || run.Review != nil || (run.Claim != nil && run.Claim.Evidence != nil) {
		targets[run.ID] = mvpTimeTarget{task, run}
	}
}

type mvpTimingEvent struct {
	Kind         string `json:"event"`
	Source       source `json:"source"`
	OccurredAt   string `json:"occurred_at"`
	RecordedAt   string `json:"recorded_at"`
	SourceOffset string `json:"source_offset"`
	TimeBasis    string `json:"time_basis"`
	Data         struct {
		Run      string     `json:"execution_id"`
		Task     string     `json:"task_id"`
		Outcome  string     `json:"outcome"`
		State    string     `json:"state"`
		Detail   string     `json:"detail"`
		Evidence []evidence `json:"evidence"`
		Step     step       `json:"step"`
		Claim    *MVPClaim  `json:"claim"`
	} `json:"data"`
}

// Read relevant journal entries in one batch. The existing (project_id, seq)
// index provides their durable order even if event clocks tie or are absent.
func mvpAttachExecutionTimes(ctx context.Context, tx *sql.Tx, project string, targets map[string]mvpTimeTarget) error {
	if len(targets) == 0 {
		return nil
	}
	ids := make([]string, 0, len(targets))
	for id := range targets {
		ids = append(ids, id)
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `SELECT seq, body FROM events
		WHERE project_id=? AND (
			json_extract(body,'$.event') IN ('task.reviewed','case.employee_claimed') OR
			(json_extract(body,'$.event')='execution.state' AND json_extract(body,'$.data.state')='exited'))
		AND coalesce(json_extract(body,'$.data.execution_id'),json_extract(body,'$.data.step.execution_id'))
			IN (SELECT value FROM json_each(?)) ORDER BY seq`, project, string(list))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var seq int64
		var raw []byte
		if err = rows.Scan(&seq, &raw); err != nil {
			return err
		}
		var evt mvpTimingEvent
		if err = json.Unmarshal(raw, &evt); err != nil {
			continue
		}
		run := evt.Data.Run
		if evt.Kind == "task.reviewed" && evt.Data.Step.Execution != nil {
			run = *evt.Data.Step.Execution
		}
		if target, ok := targets[run]; ok {
			target.attach(seq, evt)
		}
	}
	return rows.Err()
}

func (t mvpTimeTarget) attach(seq int64, evt mvpTimingEvent) {
	x := t.run
	data := evt.Data
	switch evt.Kind {
	case "execution.state":
		if x.Delivery != nil || x.Artifact == nil || evt.Source != (source{"runner", "local-project-runner"}) || strings.TrimSpace(data.Detail) != "delivered" {
			return
		}
		for _, proof := range data.Evidence {
			if proof.Source == (source{"artifact", x.Artifact.locator}) && proof.Outcome == "observed" &&
				proof.Artifact == (artifact{x.Artifact.locator, x.Artifact.Version}) {
				x.Delivery = &mvpDeliveryTime{mvpRecordedInstant(evt.OccurredAt), mvpRecordedInstant(evt.RecordedAt), seq}
				break
			}
		}
	case "task.reviewed":
		if x.Review == nil || x.Review.EventSeq != 0 || x.Artifact == nil || evt.Source != (source{"user", "desktop"}) ||
			data.Task != t.task || data.Step.Execution == nil || *data.Step.Execution != x.ID || (data.Run != "" && data.Run != x.ID) ||
			data.Outcome != x.Review.Outcome || data.Step.Kind != "acceptance" ||
			data.Step.Input == nil || *data.Step.Input != (artifact{x.Artifact.locator, x.Artifact.Version}) {
			return
		}
		x.Review.RecordedAt, x.Review.EventSeq = mvpRecordedInstant(evt.RecordedAt), seq
	case "case.employee_claimed":
		claim, receipt := x.Claim, data.Claim
		if claim == nil || receipt == nil || claim.EventSeq != 0 || claim.State != "claimed" || receipt.State != "claimed" ||
			claim.Task != t.task || claim.Employee != x.Employee || claim.MVPClaimIdentity != receipt.MVPClaimIdentity ||
			claim.Evidence == nil || receipt.Evidence == nil {
			return
		}
		a, b := claim.Evidence, receipt.Evidence
		if evt.Source == (source{"native", x.Session}) && a.Session == x.Session && b.Session == x.Session &&
			a.Kind == "structured_ack" && a.Kind == b.Kind && a.Ref == b.Ref && a.Version == b.Version && a.At.Equal(b.At) && a.SourceOffset == b.SourceOffset {
			claim.EventSeq = seq
		}
	}
}

func mvpRecordedInstant(stamp string) string {
	if validInstant(stamp) {
		return stamp
	}
	return ""
}
