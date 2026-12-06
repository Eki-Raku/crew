package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

func records(ctx context.Context, tx *sql.Tx, query string, read func(*sql.Rows) (object, error), args ...any) ([]object, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []object{}
	for rows.Next() {
		item, err := read(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

type scanner interface{ Scan(...any) error }

const projectFields = "id,kind,name,work_mode,roots,material_root," + deliveryProjection

func projectRecord(row scanner) (object, error) {
	var id, kind, name, mode, material string
	var roots, delivery []byte
	err := row.Scan(&id, &kind, &name, &mode, &roots, &material, &delivery)
	project := object{"id": id, "kind": kind, "name": name, "work_mode": mode, "roots": json.RawMessage(roots), "material_root": material}
	if delivery != nil {
		project["git_delivery"] = json.RawMessage(delivery)
	}
	return project, err
}

func inventory(ctx context.Context, tx *sql.Tx) (object, error) {
	var prefs settings
	if err := tx.QueryRowContext(ctx, "SELECT quota_policy,allow_upload FROM settings WHERE singleton=1").Scan(&prefs.Quota, &prefs.Upload); err != nil {
		return nil, err
	}
	projects, err := records(ctx, tx, "SELECT "+projectFields+" FROM projects ORDER BY rowid", func(row *sql.Rows) (object, error) { return projectRecord(row) })
	if err != nil {
		return nil, err
	}
	positions, err := records(ctx, tx, "SELECT id,project_id,parent_id,level,name,prompt,CASE WHEN level<>'controller' THEN grp END FROM positions WHERE level<>'global' ORDER BY rowid", func(row *sql.Rows) (object, error) {
		var id, level, name, prompt string
		var project, parent, group *string
		err := row.Scan(&id, &project, &parent, &level, &name, &prompt, &group)
		position := object{"id": id, "project_id": project, "parent_id": parent, "level": level, "name": name, "prompt": prompt}
		if group != nil {
			position["group"] = *group
		}
		return position, err
	})
	if err != nil {
		return nil, err
	}
	employees, err := records(ctx, tx, `SELECT e.id,e.name,p.project_id,p.id,p.grp,e.config,e.hiring_source,e.archived
        FROM employees e JOIN positions p ON e.position_id=p.id WHERE p.level<>'global' ORDER BY e.rowid`, func(row *sql.Rows) (object, error) {
		var id, name, pos, group string
		var project *string
		var cfg, source []byte
		var archived bool
		err := row.Scan(&id, &name, &project, &pos, &group, &cfg, &source, &archived)
		return object{"id": id, "name": name, "project_id": project, "position_id": pos, "group": group, "config": json.RawMessage(cfg), "hiring_source": json.RawMessage(source), "archived": archived,
			"held_tasks": 0, "queued_tasks": 0, "active_execution_id": nil, "work_summary": nil, "last_confirmed_at": nil}, err
	})
	if err != nil {
		return nil, err
	}
	channels, err := records(ctx, tx, "SELECT id,app_id,kind,enabled FROM channels ORDER BY rowid", func(row *sql.Rows) (object, error) {
		var id, app, kind string
		var enabled bool
		err := row.Scan(&id, &app, &kind, &enabled)
		return object{"id": id, "app_id": app, "kind": kind, "enabled": enabled, "billing_source": nil, "quota_group_id": nil}, err
	})
	if err != nil {
		return nil, err
	}
	for _, ch := range channels {
		b, err := checkedBinding(ctx, tx, ch["id"].(string))
		ch["binding_revision"] = b.Revision
		if bindingUnavailable(err) {
			ch["connection"], ch["binding_status"], ch["models"], ch["auth_method"] = "unknown", "needs_verification", nil, nil
		} else if err != nil {
			return nil, err
		} else {
			ch["connection"], ch["binding_status"], ch["models"], ch["auth_method"] = "verified", "verified", b.Models, b.AuthMethod
			group, quota, err := quotaAt(ctx, tx, b, "")
			if err != nil {
				return nil, err
			}
			if group != "" {
				ch["quota_group_id"] = group
			}
			if quota != "unknown" {
				ch["quota_status"] = quota
			}
			if b.BillingSource != "" {
				ch["billing_source"] = b.BillingSource
			}
		}
	}
	for _, employee := range employees {
		id := employee["id"]
		var held, queued int
		if err = tx.QueryRowContext(ctx, `SELECT count(*),coalesce(sum(CASE WHEN json_extract(body,'$.state')='queued' THEN 1 ELSE 0 END),0)
          FROM tasks WHERE employee_id=? AND json_extract(body,'$.state') NOT IN ('completed','stopped')`, id).Scan(&held, &queued); err != nil {
			return nil, err
		}
		employee["held_tasks"] = held
		employee["queued_tasks"] = queued
		var run, summary string
		var last, detail *string
		err = tx.QueryRowContext(ctx, `SELECT e.id,json_extract(t.body,'$.instructions'),(SELECT json_extract(v.body,'$.data.detail') FROM events v WHERE v.project_id=e.project_id
            AND json_extract(v.body,'$.event')='execution.state' AND json_extract(v.body,'$.data.execution_id')=e.id ORDER BY seq DESC LIMIT 1),json_extract(e.body,'$.last_confirmed_at')
          FROM executions e JOIN tasks t ON t.project_id=e.project_id AND t.id=e.task_id
          WHERE e.employee_id=? AND e.state NOT IN ('exited','failed','stopped')`, id).Scan(&run, &summary, &detail, &last)
		if err == nil {
			employee["active_execution_id"] = run
			if detail != nil && *detail != "" && *detail != summary {
				summary += "\n" + *detail
			}
			employee["work_summary"] = summary
			employee["last_confirmed_at"] = last
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	return object{"projects": projects, "positions": positions, "employees": employees, "channels": channels, "settings": prefs}, nil
}

func (s *Store) read(ctx context.Context, tx *sql.Tx, r request) (object, error) {
	if r.Op == "workspace.read" {
		if err := decode(r.Data, &struct{}{}); err != nil {
			return nil, err
		}
		return inventory(ctx, tx)
	}
	var id string
	var after int64
	var limit int
	if r.Op == "project.read" {
		var a struct {
			ID string `json:"project_id"`
		}
		if err := decode(r.Data, &a); err != nil {
			return nil, err
		}
		id = a.ID
	} else {
		var a struct {
			ID    string `json:"project_id"`
			After int64  `json:"after_seq"`
			Limit int    `json:"limit"`
		}
		if err := decode(r.Data, &a); err != nil {
			return nil, err
		}
		if a.After < 0 || a.After > 9007199254740991 || a.Limit < 1 || a.Limit > 500 {
			return nil, invalid("Invalid event cursor or page size.")
		}
		id, after, limit = a.ID, a.After, a.Limit
	}
	project, err := projectRecord(tx.QueryRowContext(ctx, "SELECT "+projectFields+" FROM projects WHERE id=?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, reject("not_found", "Unknown project.")
	}
	if err != nil {
		return nil, err
	}
	var high int64
	if err := tx.QueryRowContext(ctx, "SELECT coalesce(max(seq),0) FROM events WHERE project_id=?", id).Scan(&high); err != nil {
		return nil, err
	}
	if r.Op == "project.read" {
		view := object{"project": project, "through_seq": high}
		handoffs, err := rawRows(ctx, tx, "SELECT json_extract(body,'$.data') FROM events WHERE project_id=? AND json_extract(body,'$.event')='handoff.recorded' ORDER BY seq", id)
		if err != nil {
			return nil, err
		}
		view["handoffs"] = handoffs
		artifacts, err := rawRows(ctx, tx, "SELECT json_object('project_id',project_id,'execution_id',execution_id,'artifact_id',artifact_id,'locator',locator,'version',version) FROM artifacts WHERE project_id=? ORDER BY execution_id,artifact_id", id)
		if err != nil {
			return nil, err
		}
		if len(artifacts) > 0 {
			view["artifacts"] = artifacts
		}
		for _, spec := range []struct {
			field, kind string
			current     bool
		}{{"objectives", "objective", false}, {"loops", "loop", true}, {"goal_acceptances", "signoff", false}} {
			items, err := materialList(ctx, tx, id, spec.kind, spec.current)
			if err != nil {
				return nil, err
			}
			if spec.field != "goal_acceptances" || len(items) > 0 {
				view[spec.field] = items
			}
		}
		for _, q := range []struct{ field, query string }{{"tasks", "SELECT body FROM tasks WHERE project_id=? ORDER BY rowid"}, {"executions", "SELECT body FROM executions WHERE project_id=? ORDER BY rowid"}, {"execution_updates", `SELECT json_object('seq',seq,'event',kind,'data',json(u.body)) FROM run_updates u JOIN executions e ON e.id=u.execution_id WHERE e.project_id=? ORDER BY seq`}} {
			items, err := rawRows(ctx, tx, q.query, id)
			if err != nil {
				return nil, err
			}
			view[q.field] = items
		}
		sessions, err := records(ctx, tx, "SELECT session_id,runner_id,harness,provider_scope,native_id,owner,epoch FROM session_owners WHERE project_id=? ORDER BY rowid", func(row *sql.Rows) (object, error) {
			var sid, runner, harness, provider, native, owner string
			var epoch int64
			err := row.Scan(&sid, &runner, &harness, &provider, &native, &owner, &epoch)
			return object{"id": sid, "runner_id": runner, "harness": harness, "provider_scope": provider, "native_id": native, "owner": owner, "owner_epoch": epoch}, err
		}, id)
		if err != nil {
			return nil, err
		}
		view["sessions"] = sessions
		obs, err := records(ctx, tx, "SELECT body FROM observations WHERE project_id=? ORDER BY execution_id", func(row *sql.Rows) (object, error) {
			var raw []byte
			if err := row.Scan(&raw); err != nil {
				return nil, err
			}
			var value object
			err := json.Unmarshal(raw, &value)
			return value, err
		}, id)
		if err != nil {
			return nil, err
		}
		view["observations"] = obs
		return view, nil
	}
	if after > high {
		return nil, reject("cursor_invalid", "Cursor is ahead of the project watermark.")
	}
	rows, err := tx.QueryContext(ctx, "SELECT seq,body FROM events WHERE project_id=? AND seq>? ORDER BY seq LIMIT ?", id, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	page := []json.RawMessage{}
	next := after
	for rows.Next() {
		var seq int64
		var body []byte
		if err := rows.Scan(&seq, &body); err != nil {
			return nil, err
		}
		if seq != next+1 {
			return nil, reject("cursor_invalid", "Project event history contains a gap.")
		}
		next = seq
		page = append(page, body)
	}
	return object{"project_id": id, "events": page, "next_seq": next, "has_more": next < high}, rows.Err()
}
