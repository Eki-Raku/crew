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

type mvpBinding struct {
	Kind     string `json:"kind"`
	Team     string `json:"team_id,omitempty"`
	Employee string `json:"employee_id,omitempty"`
	Case     string `json:"case_id,omitempty"`
}

func mvpEmployeeBinding(employee string) mvpBinding {
	return mvpBinding{Kind: "employee", Employee: employee}
}

type mvpTask struct {
	Binding     mvpBinding     `json:"binding"`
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

func mvpWorkspace(ctx context.Context, tx *sql.Tx, includeArchived bool, lookPath func(string) (string, error)) (object, error) {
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
	if err != nil {
		return nil, err
	}
	view, err := mvpOrganization(ctx, tx, includeArchived)
	if err != nil {
		return nil, err
	}
	view["projects"] = rows
	view["channel_catalog"] = mvpChannelCatalog(view["channels"].([]object), lookPath)
	return view, nil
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
		"SELECT id,title,objective,acceptance,coalesce(bound_employee_id,'') FROM mvp_tasks WHERE project_id=? AND id=?", project, id))
}

func scanMVPTask(row scanner, extra ...any) (mvpTask, error) {
	t := mvpTask{State: "queued", Executions: []MVPExecution{}}
	var rules []byte
	var employee string
	if err := row.Scan(append([]any{&t.ID, &t.Title, &t.Objective, &rules, &employee}, extra...)...); err != nil {
		return t, noRows(err, "task")
	}
	t.Binding = mvpEmployeeBinding(employee)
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

func mvpChannelCatalog(channels []object, lookPath func(string) (string, error)) []object {
	enabled := make(map[string]any, len(channels))
	for _, channel := range channels {
		if channel["id"] == channel["provider"] {
			enabled[channel["id"].(string)] = channel["enabled"]
		}
	}
	providers := [...]struct{ app, cli string }{{"codex", "codex"}, {"antigravity", "agy"}}
	catalog := make([]object, 0, len(providers))
	for _, provider := range providers {
		state, connected := enabled[provider.app]
		_, err := lookPath(provider.cli)
		catalog = append(catalog, object{"app_id": provider.app, "name": mvpChannelName(provider.app),
			"connected": connected, "enabled": state, "cli_found": err == nil})
	}
	return catalog
}

func mvpProjectChannels(ctx context.Context, tx *sql.Tx, project string) ([]object, error) {
	// Keep the project quota channels readable before onboarding connects an
	// employee channel. A connected channel with the same ID takes precedence.
	return records(ctx, tx, `WITH connected AS (
		SELECT c.id,c.app_id,c.enabled FROM channels c WHERE `+mvpGlobalChannel+`
	)
	SELECT id,app_id,enabled FROM connected
	UNION ALL
	SELECT c.app_id,c.app_id,c.enabled FROM channels c
	WHERE c.id IN (?,?) AND NOT EXISTS(SELECT 1 FROM connected g WHERE g.id=c.app_id)
	ORDER BY 1`, mvpChannelView, mvpChannel(project, "codex"), mvpChannel(project, "antigravity"))
}

func mvpReadProject(ctx context.Context, tx *sql.Tx, id string) (object, error) {
	p, err := mvpProjectByID(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	channels, err := mvpProjectChannels(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	employees, err := mvpOrgEmployees(ctx, tx, ` AND e.id IN (
		SELECT manager_id FROM mvp_cases WHERE project_id=?1 UNION
		SELECT value FROM mvp_cases AS c,json_each(c.roster) WHERE c.project_id=?1 UNION
		SELECT bound_employee_id FROM mvp_tasks WHERE project_id=?1 UNION
		SELECT x.employee_id FROM executions x JOIN mvp_tasks t ON t.project_id=x.project_id AND t.id=x.task_id
			WHERE x.project_id=?1 AND t.bound_employee_id IS NOT NULL UNION
		SELECT employee_id FROM team_members WHERE team_id IN (SELECT team_id FROM mvp_cases WHERE project_id=?1)
	)`, id)
	if err != nil {
		return nil, err
	}
	teams, err := mvpOrgTeams(ctx, tx, `WHERE t.id IN (SELECT team_id FROM mvp_cases WHERE project_id=?)`, id)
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
	return object{"project": p, "channels": channels, "teams": teams, "employees": employees, "tasks": tasks, "cases": cases}, nil
}

const mvpPublicTask = `NOT EXISTS(SELECT 1 FROM mvp_case_turns turn WHERE turn.project_id=t.project_id AND turn.task_id=t.id)`

func mvpReadTasks(ctx context.Context, tx *sql.Tx, project string) ([]mvpTask, error) {
	rows, err := tx.QueryContext(ctx, `SELECT t.id,t.title,
		coalesce((SELECT json_extract(a.value,'$.objective') FROM json_each(c.plan,'$.assignments') a
		WHERE json_extract(a.value,'$.task_id')=t.id),t.objective),t.acceptance,coalesce(active.employee_id,t.bound_employee_id,''),
		coalesce(c.id,''),coalesce(c.title,''),coalesce(ca.plan_version,0),coalesce(c.team_id,'')
		FROM mvp_tasks t
		LEFT JOIN tasks active ON active.project_id=t.project_id AND active.id=t.id
		LEFT JOIN mvp_case_assignments ca ON ca.project_id=t.project_id AND ca.task_id=t.id
		LEFT JOIN mvp_cases c ON c.project_id=ca.project_id AND c.id=ca.case_id
		WHERE t.project_id=? AND t.bound_employee_id IS NOT NULL AND `+mvpPublicTask+`
		ORDER BY t.rowid`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tasks := []mvpTask{}
	for rows.Next() {
		var caseID, caseTitle, team string
		var version int
		t, err := scanMVPTask(rows, &caseID, &caseTitle, &version, &team)
		if err != nil {
			return nil, err
		}
		t.CaseID, t.CaseTitle, t.CaseVersion = caseID, caseTitle, version
		if team != "" {
			t.Binding = mvpBinding{Kind: "team", Team: team, Case: caseID}
		}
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
		x.ID, x.Employee, x.Channel = e.ID, e.Employee, e.EmployeeChannel
		if x.Channel == "" {
			x.Channel = e.Config.Harness
		}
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
	channel := e.EmployeeChannel
	if channel == "" {
		channel = e.Config.ChannelID
	}
	err := tx.QueryRowContext(ctx, `SELECT e.archived,c.enabled FROM employees e
	JOIN positions p ON p.id=e.position_id JOIN channels c ON c.id=?
	WHERE p.level='global' AND NOT p.archived AND e.id=?`, channel, e.Employee).Scan(&archived, &enabled)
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
