package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
)

type PendingUpdate struct {
	DeliveryID, ProjectID, ExecutionID, Kind, Field, Value string
	Revision                                               int
	Data                                                   json.RawMessage
	NativeDelivery                                         NativeDutyDelivery
}

// NativeDutyDelivery identifies an addressed message. The sender supplies the
// actual active turn, then the receiver supplies the observed native item ID.
type NativeDutyDelivery struct {
	SessionID       string `json:"session_id"`
	NativeSessionID string `json:"native_session_id"`
	TurnID          string `json:"turn_id"`
	DeliveryID      string `json:"delivery_id"`
	ValueSHA256     string `json:"value_sha256"`
	ItemID          string `json:"item_id,omitempty"`
}

func updateID(exec, kind, field string, rev int) string {
	b, _ := json.Marshal([]any{exec, kind, field, rev})
	return hash(b)
}
func putUpdate(ctx context.Context, tx *sql.Tx, p, run, kind, field string, revision int, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	var state struct{ Status string }
	if err = json.Unmarshal(raw, &state); err != nil {
		return err
	}
	key := eventKey(updateID(run, kind, field, revision), state.Status)
	if err = appendLocal(ctx, tx, p, key, kind, "coordinator", run, v); err != nil {
		return err
	}
	return indexUpdate(ctx, tx, p, run, kind, field, revision, key, raw)
}
func indexUpdate(ctx context.Context, tx *sql.Tx, p, run, kind, field string, revision int, key string, raw json.RawMessage) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO run_updates(execution_id,kind,field,revision,body,seq)
 SELECT ?,?,?,?,?,seq FROM events WHERE project_id=? AND event_id=? ON CONFLICT(execution_id,kind,field,revision)
 DO UPDATE SET body=excluded.body,seq=excluded.seq`, run, kind, field, revision, string(raw), p, key)
	return err
}
func (s *Store) configure(ctx context.Context, tx *sql.Tx, r request) (string, error) {
	var a struct {
		ID       string `json:"employee_id"`
		Expected int    `json:"expected_revision"`
		Config   config `json:"config"`
	}
	if err := decode(r.Data, &a); err != nil {
		return "", err
	}
	c := a.Config
	old, err := fetchJSON[config](ctx, tx, `SELECT e.config FROM employees e JOIN positions p ON p.id=e.position_id
		WHERE e.id=? AND p.level<>'global'`, a.ID)
	if err != nil {
		return "", noRows(err, "employee")
	}
	if err = checkRevision(old.Revision, a.Expected, c.Revision); err != nil {
		return "", err
	}
	if c.ChannelID != old.ChannelID || c.Model != old.Model || c.Harness != old.Harness {
		var enabled bool
		err = tx.QueryRowContext(ctx, "SELECT enabled FROM channels WHERE id=?", c.ChannelID).Scan(&enabled)
		if err != nil {
			return "", noRows(err, "channel")
		}
		if !enabled {
			return "", reject("ineligible", "Channel is disabled.")
		}
		if _, err = bindingForModel(ctx, tx, c); err != nil {
			return "", err
		}
	}
	prev, _ := json.Marshal(old)
	next, _ := json.Marshal(c)
	if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO config_history VALUES(?,?,?)", a.ID, old.Revision, string(prev)); err != nil {
		return "", err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO config_history VALUES(?,?,?)", a.ID, c.Revision, string(next)); err != nil {
		return "", err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE employees SET config=?,channel_id=? WHERE id=?", string(next), c.ChannelID, a.ID); err != nil {
		return "", err
	}
	var run, p, positionPrompt string
	var mode DutyPromptMode
	err = tx.QueryRowContext(ctx, `SELECT e.id,e.project_id,e.duty_prompt_mode,
		CASE WHEN e.duty_prompt_mode='at_launch' THEN pos.prompt ELSE coalesce(json_extract(e.intent,'$.PositionPrompt'),'') END
		FROM executions e JOIN employees emp ON e.employee_id=emp.id JOIN positions pos ON pos.id=emp.position_id
		WHERE e.employee_id=? AND e.state NOT IN ('exited','failed','stopped')`, a.ID).Scan(&run, &p, &mode, &positionPrompt)
	if errors.Is(err, sql.ErrNoRows) {
		return a.ID, nil
	}
	if err != nil {
		return "", err
	}
	dutyStatus := "pending"
	if mode == DutyPromptAtLaunch {
		dutyStatus = "next_execution"
	}
	for _, f := range []struct{ key, old, new, status string }{
		{"duty_prompt", EffectiveDuty(positionPrompt, old.Duty), EffectiveDuty(positionPrompt, c.Duty), dutyStatus},
		{"model", old.Model, c.Model, "next_execution"},
		{"harness", old.Harness, c.Harness, "next_execution"},
		{"channel_id", old.ChannelID, c.ChannelID, "next_execution"},
	} {
		if f.old == f.new {
			continue
		}
		u := update{Execution: run, Revision: c.Revision, Field: f.key, Value: f.new, Status: f.status, Evidence: []evidence{}}
		if err = putUpdate(ctx, tx, p, run, "config.sync", f.key, c.Revision, u); err != nil {
			return "", err
		}
	}
	return a.ID, nil
}
func (s *Store) PendingUpdates(ctx context.Context, p, run string) ([]PendingUpdate, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT u.kind,u.field,u.revision,u.body FROM run_updates u JOIN executions e ON e.id=u.execution_id
 WHERE e.project_id=? AND e.id=? AND e.state NOT IN ('exited','failed','stopped') AND json_extract(u.body,'$.status')='pending'
 AND NOT EXISTS(SELECT 1 FROM run_updates newer WHERE newer.execution_id=e.id AND newer.kind=u.kind AND newer.field=u.field AND newer.revision>u.revision)
 AND NOT EXISTS(SELECT 1 FROM update_attempts a WHERE a.execution_id=e.id AND a.kind=u.kind AND a.field=u.field AND a.revision=u.revision) ORDER BY u.seq`, p, run)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PendingUpdate{}
	for rows.Next() {
		u := PendingUpdate{ProjectID: p, ExecutionID: run}
		var b []byte
		if err = rows.Scan(&u.Kind, &u.Field, &u.Revision, &b); err != nil {
			return nil, err
		}
		u.Data = b
		u.DeliveryID = updateID(run, u.Kind, u.Field, u.Revision)
		if u.Kind == "config.sync" {
			var item update
			if err = json.Unmarshal(b, &item); err != nil {
				return nil, err
			}
			u.Value = item.Value
		}
		if u.Kind == "goal.sync" {
			var item goalUpdate
			if err = json.Unmarshal(b, &item); err != nil {
				return nil, err
			}
			u.Value = item.Objective.ID
		}
		out = append(out, u)
	}
	return out, rows.Err()
}
func checkDelivery(ctx context.Context, tx *sql.Tx, u PendingUpdate, session string, epoch int64) error {
	o, err := ownerAt(ctx, tx, u.ProjectID, session)
	if err != nil {
		return err
	}
	if o.ExecutionID != u.ExecutionID || o.Epoch != epoch {
		return conflict("Update targeted a stale execution or owner epoch.")
	}
	if o.Owner != "automation" {
		return reject("human_owned", "Update remains pending until handback.")
	}
	var rev int
	var status, state string
	err = tx.QueryRowContext(ctx, `SELECT u.revision,json_extract(u.body,'$.status'),e.state FROM run_updates u JOIN executions e ON e.id=u.execution_id WHERE e.id=? AND u.kind=? AND u.field=? ORDER BY revision DESC LIMIT 1`, u.ExecutionID, u.Kind, u.Field).Scan(&rev, &status, &state)
	if err != nil {
		return err
	}
	if rev != u.Revision || status != "pending" || state == "stop_requested" || terminal(state) {
		return conflict("Update was superseded or is already being handled.")
	}
	return nil
}

// DeliverPendingUpdates is called by the independent native host on configuration
// notification or polling. send receives a stable delivery ID. It must not reenter Store.
func (s *Store) DeliverPendingUpdates(ctx context.Context, p, run, session string, epoch int64, send func(PendingUpdate) error) error {
	return s.deliverPendingUpdates(ctx, p, run, session, epoch, "", send)
}

// DeliverPendingUpdatesForTurn addresses a writable native turn. The adapter
// must guard that turn at send time and use DeliveryID as its client message ID.
func (s *Store) DeliverPendingUpdatesForTurn(ctx context.Context, p, run, session string, epoch int64, turnID string, send func(PendingUpdate) error) error {
	if turnID == "" {
		return invalid("Missing native turn ID.")
	}
	return s.deliverPendingUpdates(ctx, p, run, session, epoch, turnID, send)
}

func (s *Store) deliverPendingUpdates(ctx context.Context, p, run, session string, epoch int64, turnID string, send func(PendingUpdate) error) error {
	if send == nil {
		return invalid("Missing native update sender.")
	}
	items, err := s.PendingUpdates(ctx, p, run)
	if err != nil {
		return err
	}
	for _, u := range items {
		claimed := false
		err = s.transaction(ctx, func(tx *sql.Tx) error {
			if err := checkDelivery(ctx, tx, u, session, epoch); err != nil {
				return err
			}
			res, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO update_attempts VALUES(?,?,?,?)", run, u.Kind, u.Field, u.Revision)
			if err == nil {
				n, e := res.RowsAffected()
				claimed = n == 1
				err = e
			}
			return err
		})
		if err != nil {
			return err
		}
		if !claimed {
			continue
		}
		var deliveryErr error
		err = s.transaction(ctx, func(tx *sql.Tx) error {
			if check := checkDelivery(ctx, tx, u, session, epoch); check != nil {
				deliveryErr = check
				_, err := tx.ExecContext(ctx, "DELETE FROM update_attempts WHERE execution_id=? AND kind=? AND field=? AND revision=?", run, u.Kind, u.Field, u.Revision)
				return err
			}
			var data object
			if err := json.Unmarshal(u.Data, &data); err != nil {
				return err
			}
			if u.Kind == "goal.sync" {
				g, err := loadGoal(ctx, tx, p, versionRef{u.Value, u.Revision})
				if err != nil {
					return err
				}
				u.Data, err = json.Marshal(g)
				if err != nil {
					return err
				}
			}
			if u.Kind == "config.sync" && u.Field == "duty_prompt" && turnID != "" {
				var native string
				if err := tx.QueryRowContext(ctx, "SELECT native_id FROM session_owners WHERE project_id=? AND execution_id=? AND session_id=?", p, run, session).Scan(&native); err != nil {
					return err
				}
				u.NativeDelivery = NativeDutyDelivery{SessionID: session, NativeSessionID: native, TurnID: turnID, DeliveryID: u.DeliveryID, ValueSHA256: hash([]byte(u.Value))}
				data["native_delivery"] = u.NativeDelivery
			}
			deliveryErr = send(u)
			status := "submitted"
			if u.Kind == "goal.sync" {
				status = "notified"
			}
			if deliveryErr != nil {
				status = "failed"
			}
			data["status"] = status
			return putUpdate(ctx, tx, p, run, u.Kind, u.Field, u.Revision, data)
		})
		if err != nil {
			return err
		}
		if deliveryErr != nil {
			return deliveryErr
		}
	}
	return nil
}
func (s *Store) RecordUpdateReceipt(ctx context.Context, kind string, f Fact) error {
	var run, field, status, value string
	var rev int
	var refs []evidence
	var duty update
	switch kind {
	case "config.sync":
		if err := decode(f.Data, &duty); err != nil {
			return err
		}
		run, field, status, rev, refs, value = duty.Execution, duty.Field, duty.Status, duty.Revision, duty.Evidence, duty.Value
		if field != "duty_prompt" {
			return invalid("Runtime-bound fields apply on the next execution.")
		}
	case "goal.sync":
		var a goalUpdate
		if err := decode(f.Data, &a); err != nil {
			return err
		}
		run, field, status, rev, refs, value = a.Execution, "objective", a.Status, a.Objective.Revision, a.Evidence, a.Objective.ID
	default:
		return invalid("Unknown update receipt kind.")
	}
	if status != "effective" && status != "failed" {
		return invalid("Expected a native application acknowledgment.")
	}
	return s.recordWorkFact(ctx, kind, f, nil, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, f.ProjectID, run)
		if err != nil {
			return err
		}
		if err = verifyRunSource(ctx, tx, e, f); err != nil {
			return err
		}
		var b []byte
		err = tx.QueryRowContext(ctx, "SELECT body FROM run_updates WHERE execution_id=? AND kind=? AND field=? AND revision=?", run, kind, field, rev).Scan(&b)
		if err != nil {
			return noRows(err, "pending update")
		}
		var old struct {
			Status    string
			Value     string
			Objective versionRef
		}
		if err = json.Unmarshal(b, &old); err != nil {
			return err
		}
		if old.Status == "effective" || (kind == "config.sync" && old.Value != value) || (kind == "goal.sync" && old.Objective.ID != value) {
			return conflict("Update no longer matches its original content.")
		}
		var sent int
		if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM update_attempts WHERE execution_id=? AND kind=? AND field=? AND revision=?", run, kind, field, rev).Scan(&sent); err != nil {
			return err
		}
		if sent != 1 {
			return conflict("No matching native delivery attempt.")
		}
		if status == "effective" && !slices.ContainsFunc(refs, func(v evidence) bool { return v.Outcome == "passed" || v.Outcome == "observed" }) {
			return invalid("Effective status needs native evidence.")
		}
		if kind == "config.sync" && status == "effective" {
			if err := verifyNativeDutyReceipt(ctx, tx, f, duty); err != nil {
				return err
			}
		}
		if err = registerEvidence(ctx, tx, f.ProjectID, refs); err != nil {
			return err
		}
		if status == "effective" && kind == "goal.sync" {
			if _, err = tx.ExecContext(ctx, "UPDATE executions SET effective_revision=max(effective_revision,?) WHERE id=?", rev, run); err != nil {
				return err
			}
		}
		return indexUpdate(ctx, tx, f.ProjectID, run, kind, field, rev, f.EventID, f.Data)
	})
}

func verifyNativeDutyReceipt(ctx context.Context, tx *sql.Tx, f Fact, d update) error {
	ack := d.NativeDelivery
	if ack == nil || ack.ItemID == "" || f.SourceKind != "native" || f.SourceRef != ack.NativeSessionID {
		return invalid("Expected a message item from the addressed native session.")
	}
	id := updateID(d.Execution, "config.sync", d.Field, d.Revision)
	var target sql.NullString
	err := tx.QueryRowContext(ctx, `SELECT json_extract(body,'$.data.native_delivery') FROM events
		WHERE project_id=? AND event_id=? AND json_extract(body,'$.event')='config.sync'
		AND json_extract(body,'$.source.kind')='coordinator' AND json_extract(body,'$.source.ref')=?
		AND json_extract(body,'$.data.status')='submitted'`, f.ProjectID, eventKey(id, "submitted"), d.Execution).Scan(&target)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !target.Valid {
		return conflict("No confirmed submission to an identified native turn.")
	}
	if err != nil {
		return err
	}
	var sent NativeDutyDelivery
	if err := json.Unmarshal([]byte(target.String), &sent); err != nil {
		return err
	}
	sent.ItemID = ack.ItemID
	if sent != *ack || sent.DeliveryID != id || sent.ValueSHA256 != hash([]byte(d.Value)) {
		return conflict("Native message does not match the addressed submission.")
	}
	if !slices.ContainsFunc(d.Evidence, func(v evidence) bool {
		return v.Source.Kind == "native" && v.Source.Ref == ack.NativeSessionID &&
			v.Artifact.Locator == ack.ItemID && v.Artifact.Version == ack.TurnID &&
			(v.Outcome == "observed" || v.Outcome == "passed")
	}) {
		return invalid("Missing evidence for the native message item in the addressed turn.")
	}
	var used bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM events WHERE project_id=? AND event_id<>?
		AND json_extract(body,'$.event')='config.sync' AND json_extract(body,'$.data.status')='effective'
		AND json_extract(body,'$.data.native_delivery.session_id')=? AND json_extract(body,'$.data.native_delivery.turn_id')=?
		AND json_extract(body,'$.data.native_delivery.item_id')=?)`, f.ProjectID, f.EventID, ack.SessionID, ack.TurnID, ack.ItemID).Scan(&used)
	if err == nil && used {
		return conflict("Native message item already confirmed another update.")
	}
	return err
}
