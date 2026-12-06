package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

type mvpProject struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Directory string `json:"directory"`
	Archived  bool   `json:"archived,omitempty"`
}

type mvpArtifact struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	locator string
}

type MVPExecution struct {
	ID       string           `json:"id"`
	Employee string           `json:"employee_id"`
	Channel  string           `json:"channel_id"`
	State    string           `json:"state"`
	Session  string           `json:"session_id,omitempty"`
	Artifact *mvpArtifact     `json:"artifact,omitempty"`
	Error    string           `json:"error,omitempty"`
	Model    string           `json:"model,omitempty"`
	Effort   string           `json:"effort,omitempty"`
	Claim    *MVPClaim        `json:"claim,omitempty"`
	Review   *mvpReview       `json:"review,omitempty"`
	Delivery *mvpDeliveryTime `json:"delivery,omitempty"`
}

type mvpReview struct {
	Outcome    string `json:"outcome"`
	Note       string `json:"note"`
	Run        string `json:"execution_id"`
	RecordedAt string `json:"recorded_at,omitempty"`
	EventSeq   int64  `json:"event_seq,omitempty"`
}

type mvpTask struct {
	ID          string         `json:"id"`
	Title       string         `json:"title"`
	Objective   string         `json:"objective"`
	Acceptance  []string       `json:"acceptance"`
	State       string         `json:"state"`
	Executions  []MVPExecution `json:"executions"`
	Review      *mvpReview     `json:"review,omitempty"`
	CaseID      string         `json:"case_id,omitempty"`
	CaseTitle   string         `json:"case_title,omitempty"`
	CaseVersion int            `json:"case_version,omitempty"`
}

func mvpWorkspace(ctx context.Context, tx *sql.Tx, includeArchived bool) (object, error) {
	rows, err := records(ctx, tx, `SELECT p.id,p.name,m.directory,a.project_id IS NOT NULL FROM mvp_projects m
		JOIN projects p ON p.id=m.project_id LEFT JOIN mvp_archived_projects a ON a.project_id=p.id
		WHERE (? OR a.project_id IS NULL) ORDER BY m.rowid`, func(row *sql.Rows) (object, error) {
		var p mvpProject
		err := row.Scan(&p.ID, &p.Name, &p.Directory, &p.Archived)
		view := object{"id": p.ID, "name": p.Name, "directory": p.Directory}
		if p.Archived {
			view["archived"] = true
		}
		return view, err
	}, includeArchived)
	return object{"projects": rows}, err
}

func mvpProjectByID(ctx context.Context, tx *sql.Tx, id string) (mvpProject, error) {
	var p mvpProject
	err := tx.QueryRowContext(ctx, `SELECT p.id,p.name,m.directory,a.project_id IS NOT NULL FROM mvp_projects m
		JOIN projects p ON p.id=m.project_id LEFT JOIN mvp_archived_projects a ON a.project_id=p.id
		WHERE p.id=?`, id).Scan(&p.ID, &p.Name, &p.Directory, &p.Archived)
	return p, noRows(err, "project")
}

func mvpTaskByID(ctx context.Context, tx *sql.Tx, project, id string) (mvpTask, error) {
	return scanMVPTask(tx.QueryRowContext(ctx,
		"SELECT id,title,objective,acceptance FROM mvp_tasks WHERE project_id=? AND id=?", project, id))
}

func scanMVPTask(row scanner, extra ...any) (mvpTask, error) {
	t := mvpTask{State: "queued", Executions: []MVPExecution{}}
	var rules []byte
	if err := row.Scan(append([]any{&t.ID, &t.Title, &t.Objective, &rules}, extra...)...); err != nil {
		return t, noRows(err, "task")
	}
	err := json.Unmarshal(rules, &t.Acceptance)
	return t, err
}

func mvpChannelName(provider string) string {
	switch provider {
	case "codex":
		return "Codex 订阅"
	case "antigravity":
		return "Antigravity 订阅"
	default:
		return provider
	}
}

func mvpReadProject(ctx context.Context, tx *sql.Tx, id string, includeArchived bool) (object, error) {
	p, err := mvpProjectByID(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	channels, err := records(ctx, tx, "SELECT app_id,enabled FROM channels WHERE id IN (?,?) ORDER BY rowid", func(row *sql.Rows) (object, error) {
		var provider string
		var enabled bool
		err := row.Scan(&provider, &enabled)
		return object{"id": provider, "provider": provider, "name": mvpChannelName(provider), "enabled": enabled,
			"quota": object{"status": "unknown"}}, err
	}, mvpChannel(id, "codex"), mvpChannel(id, "antigravity"))
	if err != nil {
		return nil, err
	}
	positions, err := records(ctx, tx, `SELECT p.id,p.name,p.prompt,p.default_group,a.position_id IS NOT NULL FROM positions p
		LEFT JOIN mvp_archived_positions a ON a.position_id=p.id
		WHERE p.project_id=? AND (? OR a.position_id IS NULL) ORDER BY p.rowid`, func(row *sql.Rows) (object, error) {
		var id, name, prompt, group string
		var archived bool
		err := row.Scan(&id, &name, &prompt, &group, &archived)
		view := object{"id": id, "name": name, "prompt": prompt, "default_group": group}
		if archived {
			view["archived"] = true
		}
		return view, err
	}, id, includeArchived)
	if err != nil {
		return nil, err
	}
	employees, err := records(ctx, tx, `SELECT e.id,e.position_id,e.grp,e.name,e.config,e.archived FROM employees e
		JOIN positions p ON p.id=e.position_id WHERE p.project_id=? ORDER BY e.rowid`, func(row *sql.Rows) (object, error) {
		var id, position, group, name string
		var raw []byte
		var archived bool
		if err := row.Scan(&id, &position, &group, &name, &raw, &archived); err != nil {
			return nil, err
		}
		var c config
		err := json.Unmarshal(raw, &c)
		return object{"id": id, "position_id": position, "group": group, "name": name, "channel_id": c.Harness,
			"model": c.Model, "effort": c.Effort, "instructions": c.Duty, "enabled": !archived}, err
	}, id)
	if err != nil {
		return nil, err
	}
	tasks, err := mvpReadTasks(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	targets := make(map[string]mvpTimeTarget)
	for _, task := range tasks {
		for i := range task.Executions {
			addMVPTimeTarget(targets, task.ID, &task.Executions[i])
		}
	}
	if err = mvpAttachExecutionTimes(ctx, tx, id, targets); err != nil {
		return nil, err
	}
	cases, err := mvpListCases(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	return object{"project": p, "channels": channels, "positions": positions, "employees": employees, "tasks": tasks, "cases": cases}, nil
}

const mvpPublicTask = `NOT EXISTS(SELECT 1 FROM mvp_case_turns turn WHERE turn.project_id=t.project_id AND turn.task_id=t.id)`

func mvpReadTasks(ctx context.Context, tx *sql.Tx, project string) ([]mvpTask, error) {
	rows, err := tx.QueryContext(ctx, `SELECT t.id,t.title,
		coalesce((SELECT json_extract(a.value,'$.objective') FROM json_each(c.plan,'$.assignments') a
		WHERE json_extract(a.value,'$.task_id')=t.id),t.objective),t.acceptance,
		coalesce(c.id,''),coalesce(c.title,''),coalesce(ca.plan_version,0)
		FROM mvp_tasks t
		LEFT JOIN mvp_case_assignments ca ON ca.project_id=t.project_id AND ca.task_id=t.id
		LEFT JOIN mvp_cases c ON c.project_id=ca.project_id AND c.id=ca.case_id
		WHERE t.project_id=? AND `+mvpPublicTask+`
		ORDER BY t.rowid`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tasks := []mvpTask{}
	for rows.Next() {
		var caseID, caseTitle string
		var version int
		t, err := scanMVPTask(rows, &caseID, &caseTitle, &version)
		if err != nil {
			return nil, err
		}
		t.CaseID, t.CaseTitle, t.CaseVersion = caseID, caseTitle, version
		tasks = append(tasks, t)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if err = rows.Close(); err != nil {
		return nil, err
	}
	for i := range tasks {
		if err = mvpIncludeExecution(ctx, tx, project, &tasks[i]); err != nil {
			return nil, err
		}
	}
	return tasks, nil
}

func mvpIncludeExecution(ctx context.Context, tx *sql.Tx, project string, t *mvpTask) error {
	rows, err := tx.QueryContext(ctx, `SELECT e.body,coalesce(s.native_id,''),a.artifact_id,a.version,a.locator,r.outcome,r.note,
		coalesce(json_extract(e.intent,'$.MVPAssignment'),'null'),c.body,
		CASE WHEN e.state IN ('failed','unknown','stopped') THEN coalesce((SELECT json_extract(ev.body,'$.data.detail') FROM events ev
		 WHERE ev.project_id=e.project_id AND json_extract(ev.body,'$.data.execution_id')=e.id
		 AND json_extract(ev.body,'$.event')='execution.state' ORDER BY ev.seq DESC LIMIT 1),'') ELSE '' END
		FROM executions e LEFT JOIN session_owners s ON s.execution_id=e.id
		LEFT JOIN artifacts a ON a.execution_id=e.id AND a.artifact_id='reply'
		LEFT JOIN mvp_reviews r ON r.execution_id=e.id
		LEFT JOIN mvp_claims c ON c.execution_id=e.id
		WHERE e.project_id=? AND e.task_id=? ORDER BY e.rowid`, project, t.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var x MVPExecution
		var product, version, locator, outcome, note sql.NullString
		var raw []byte
		var identity, claim []byte
		var detail string
		if err := rows.Scan(&raw, &x.Session, &product, &version, &locator, &outcome, &note, &identity, &claim, &detail); err != nil {
			return err
		}
		var e execution
		if err = json.Unmarshal(raw, &e); err != nil {
			return err
		}
		x.ID, x.Employee, x.Channel = e.ID, e.Employee, e.Config.Harness
		x.Model, x.Effort = e.Config.Model, e.Config.Effort
		x.State = e.State
		switch {
		case claim != nil:
			if err = json.Unmarshal(claim, &x.Claim); err != nil {
				return err
			}
		case string(identity) != "null":
			x.Claim = &MVPClaim{State: "pending"}
			if err = json.Unmarshal(identity, &x.Claim.MVPClaimIdentity); err != nil {
				return err
			}
			if e.State == "failed" || e.State == "stopped" {
				x.Claim.State = "failed"
			}
		}
		switch {
		case e.State == "reserved" || (e.State == "running" && x.Session == ""):
			x.State = "starting"
		case e.State == "exited" && product.Valid && x.Session != "":
			x.State = "delivered"
			x.Artifact = &mvpArtifact{ID: product.String, Version: version.String, locator: locator.String}
		case e.State == "failed" || e.State == "unknown" || e.State == "stopped":
			x.Error = mvpExecutionError(detail)
		}
		t.State = x.State
		if outcome.Valid {
			x.Review = &mvpReview{Outcome: outcome.String, Note: note.String, Run: x.ID}
			t.Review = x.Review
			t.State = outcome.String
		}
		t.Executions = append(t.Executions, x)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if t.State == "delivered" {
		persisted, err := taskByID(ctx, tx, project, t.ID)
		if err != nil {
			return err
		}
		t.State = "running"
		if work := findStep(&persisted, "work"); work != nil && work.State == "succeeded" {
			t.State = "awaiting_review"
		}
	}
	return nil
}

func mvpExecutionError(detail string) string {
	_, code, _ := strings.Cut(detail, " ")
	switch strings.TrimSpace(code) {
	case "quota_denial":
		return "订阅额度暂不可用，可换员工或渠道接续。"
	case "authentication_failed", "native_login_unverified":
		return "订阅登录未获验证，请检查本机应用。"
	case "launch_outcome_uncertain", "claim_not_fresh":
		return "启动结果暂未确认，请等待原执行对账。"
	case "executable_unavailable":
		return "启动时已找不到可执行的本机 CLI。"
	case "upstream_launch_failed":
		return "本机 CLI 启动失败，请检查工作目录和程序。"
	case "employee_claim_unconfirmed":
		return "员工原生输出未确认本人领取了此派单版本。"
	case "employee_deliverable_missing":
		return "员工已确认领取，原生回复未包含工作产物。"
	case "rework_version_unchanged":
		return "返工结果与已退回版本相同，可以继续派发修订。"
	case "native_product_unreadable":
		return "原生执行没有返回可读的文本产物。"
	case "native_actions_denied":
		return "原生执行报告部分操作被拒绝，交付未确认。"
	case "model_effort_conflict":
		return "Antigravity 模型附带的强度与所选强度冲突。请使用模型默认强度，或选择匹配的强度。"
	}
	if code == "" {
		return "独立执行没有返回有效的完成回执。"
	}
	return "独立执行未完成（" + strings.TrimSpace(code) + "）。"
}

func mvpPinnedEmployee(ctx context.Context, tx *sql.Tx, e execution) error {
	var archived, enabled bool
	err := tx.QueryRowContext(ctx, `SELECT e.archived,c.enabled FROM employees e
	JOIN positions p ON p.id=e.position_id JOIN channels c ON c.id=?
	WHERE p.project_id=? AND e.id=?`, e.Config.ChannelID, e.Project, e.Employee).Scan(&archived, &enabled)
	switch {
	case errors.Is(err, sql.ErrNoRows) || archived:
		return reject("employee_unavailable", "所选员工不可用。")
	case err != nil:
		return err
	case !enabled:
		return reject("channel_disabled", "所选员工的订阅渠道已停用。")
	}
	return nil
}
