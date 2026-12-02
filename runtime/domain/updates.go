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
	old, err := fetchJSON[config](ctx, tx, "SELECT config FROM employees WHERE id=?", a.ID)
	if err != nil {
		return "", noRows(err, "employee")
	}
	if err = checkRevision(old.Revision, a.Expected, c.Revision); err != nil {
		return "", err
	}
	if c.ChannelID != old.ChannelID || c.Model != old.Model || c.Harness != old.Harness {
		var app string
		var models []byte
		var enabled bool
		err = tx.QueryRowContext(ctx, "SELECT app_id,models,enabled FROM channels WHERE id=?", c.ChannelID).Scan(&app, &models, &enabled)
		if err != nil {
			return "", noRows(err, "channel")
		}
		var catalog []string
		if err = json.Unmarshal(models, &catalog); err != nil {
			return "", err
		}
		if !enabled || c.Harness != app || !slices.Contains(catalog, c.Model) {
			return "", reject("ineligible", "New model and application must be verified for the selected channel.")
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
	var run, p string
	err = tx.QueryRowContext(ctx, "SELECT id,project_id FROM executions WHERE employee_id=? AND state NOT IN ('exited','failed','stopped')", a.ID).Scan(&run, &p)
	if errors.Is(err, sql.ErrNoRows) {
		return a.ID, nil
	}
	if err != nil {
		return "", err
	}
	for _, f := range []struct{ key, old, new, status string }{{"duty_prompt", old.Duty, c.Duty, "pending"}, {"model", old.Model, c.Model, "next_execution"}, {"harness", old.Harness, c.Harness, "next_execution"}, {"channel_id", old.ChannelID, c.ChannelID, "next_execution"}} {
		if f.old == f.new {
			continue
		}
		u := update{run, c.Revision, f.key, f.new, f.status, []evidence{}}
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
	if rev != u.Revision || status != "pending" || terminal(state) {
		return conflict("Update was superseded or is already being handled.")
	}
	return nil
}

// DeliverPendingUpdates is called by the independent native host on configuration
// notification or polling. send receives a stable delivery ID. It must not reenter Store.
func (s *Store) DeliverPendingUpdates(ctx context.Context, p, run, session string, epoch int64, send func(PendingUpdate) error) error {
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
	switch kind {
	case "config.sync":
		var a update
		if err := decode(f.Data, &a); err != nil {
			return err
		}
		run, field, status, rev, refs, value = a.Execution, a.Field, a.Status, a.Revision, a.Evidence, a.Value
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
	return s.recordWorkFact(ctx, kind, f, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, f.ProjectID, run)
		if err != nil {
			return err
		}
		if e.Runner == nil || f.SourceKind == "runner" && f.SourceRef != *e.Runner || f.SourceKind == "native" && (e.Session == nil || f.SourceRef != *e.Session) {
			return conflict("Unrelated update receipt source.")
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
