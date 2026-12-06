package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// These projections retain unassigned task drafts independently of the older
// task table, whose owner is required once a plan is activated.
const mvpSchema = `CREATE TABLE IF NOT EXISTS mvp_projects (
	project_id TEXT PRIMARY KEY REFERENCES projects(id), directory TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS mvp_tasks (
	project_id TEXT NOT NULL REFERENCES mvp_projects(project_id), id TEXT NOT NULL,
	title TEXT NOT NULL, objective TEXT NOT NULL, acceptance TEXT NOT NULL,
	PRIMARY KEY(project_id,id)
);
CREATE TABLE IF NOT EXISTS mvp_reviews (
	project_id TEXT NOT NULL, task_id TEXT NOT NULL, execution_id TEXT PRIMARY KEY REFERENCES executions(id),
	outcome TEXT NOT NULL CHECK(outcome IN ('accepted','returned')), note TEXT NOT NULL,
	FOREIGN KEY(project_id,task_id) REFERENCES mvp_tasks(project_id,id)
);`

type MVPRequest struct {
	Op   string          `json:"op"`
	ID   string          `json:"request_id,omitempty"`
	Data json.RawMessage `json:"data"`
}

type MVPProblem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type MVPReply struct {
	OK    bool        `json:"ok"`
	Data  any         `json:"data,omitempty"`
	Error *MVPProblem `json:"error,omitempty"`
}

func MVPFailure(code, message string) MVPReply {
	return MVPReply{Error: &MVPProblem{Code: code, Message: message}}
}

type mvpArgs struct {
	Project         string   `json:"project_id"`
	Directory       string   `json:"directory"`
	Position        string   `json:"position_id"`
	Employee        string   `json:"employee_id"`
	Channel         string   `json:"channel_id"`
	Task            string   `json:"task_id"`
	Run             string   `json:"execution_id"`
	Artifact        string   `json:"artifact_id"`
	Version         string   `json:"version"`
	Name            string   `json:"name"`
	Model           string   `json:"model"`
	Effort          string   `json:"effort"`
	Duty            string   `json:"instructions"`
	Group           string   `json:"-"`
	Enabled         *bool    `json:"enabled"`
	Archived        *bool    `json:"archived"`
	IncludeArchived bool     `json:"include_archived"`
	Title           string   `json:"title"`
	Objective       string   `json:"objective"`
	Acceptance      []string `json:"acceptance"`
	Outcome         string   `json:"outcome"`
	Note            string   `json:"note"`
}

// MVPExecutable resolves only the selected CLI. It must not check login, query
// a model catalog or send a prompt.
type MVPExecutable func(provider string) (string, error)

func mvpReply(err error) (MVPReply, error) {
	var problem *failure
	if errors.As(err, &problem) {
		code := problem.Code
		message := problem.Detail
		switch code {
		case "revision_conflict", "reconcile_required", "idempotency_conflict":
			code, message = "conflict", "记录已变化或仍在执行，请刷新后查看当前状态。"
		case "not_found":
			message = "找不到所选项目或记录。"
		case "employee_busy":
			code, message = "employee_unavailable", "所选员工已有执行正在进行或等待对账。"
		}
		return MVPFailure(code, message), nil
	}
	var constraint interface{ Code() int }
	if errors.As(err, &constraint) && constraint.Code()&255 == 19 {
		return MVPFailure("conflict", "此目录或记录已经存在。"), nil
	}
	return MVPReply{}, err
}

func mvpCheckFields(fields map[string]json.RawMessage, allowed ...string) error {
	for name := range fields {
		if !slices.Contains(allowed, name) {
			return invalid("请求包含不支持的字段。")
		}
	}
	return nil
}

func (s *Store) CallMVP(ctx context.Context, req MVPRequest, resolve MVPExecutable) (MVPReply, error) {
	var fields map[string]json.RawMessage
	var a mvpArgs
	var caseArgs mvpCaseArgs
	if json.Unmarshal(req.Data, &fields) != nil || fields == nil {
		return MVPFailure("invalid_request", "请求参数必须是 JSON 对象。"), nil
	}
	if strings.HasPrefix(req.Op, "case.") {
		if json.Unmarshal(req.Data, &caseArgs) != nil || json.Unmarshal(fields["project_id"], &a.Project) != nil {
			return MVPFailure("invalid_request", "任务书操作参数格式无效。"), nil
		}
	} else if json.Unmarshal(req.Data, &a) != nil {
		return MVPFailure("invalid_request", "工作台操作参数格式无效。"), nil
	}
	if (req.Op == "workspace.read" || req.Op == "project.read") && string(fields["include_archived"]) == "null" {
		return MVPFailure("invalid_request", "工作台操作参数格式无效。"), nil
	}
	read := req.Op == "workspace.read" || req.Op == "project.read" || req.Op == "case.read" ||
		req.Op == mvpTaskEventsOp || req.Op == mvpEmployeesOp || req.Op == mvpUsageHistoryOp || req.Op == MVPQuotaHistoryOp
	if !read && (strings.TrimSpace(req.ID) == "" || len(req.ID) > 128) {
		return MVPFailure("invalid_request", "保存操作需要有效的请求编号。"), nil
	}
	var normalized any
	dec := json.NewDecoder(bytes.NewReader(req.Data))
	dec.UseNumber()
	if err := dec.Decode(&normalized); err != nil {
		return MVPFailure("invalid_request", "请求参数格式无效。"), nil
	}
	canonical, err := json.Marshal([]any{req.Op, normalized})
	if err != nil {
		return MVPReply{}, err
	}
	key := "mvp:" + req.ID
	digest := sha256.Sum256(canonical)
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: read})
	if err != nil {
		return MVPReply{}, err
	}
	defer tx.Rollback()
	if !read {
		raw, err := lookupReceipt(ctx, tx, key, digest[:])
		if err != nil {
			return mvpReply(err)
		}
		switch req.Op {
		case "position.create":
			err = mvpCheckFields(fields, "project_id", "name", "prompt", "default_group")
		case "position.update":
			err = mvpCheckFields(fields, "project_id", "position_id", "name", "prompt", "default_group")
		case "employee.save":
			if err = mvpCheckFields(fields, "project_id", "employee_id", "position_id", "group", "name", "channel_id", "model", "effort", "instructions", "enabled"); err == nil {
				a.Group, err = requestedGroup(fields["group"], employeeGroupError)
				if err == nil && a.Group == "" {
					err = invalid("请选择所属分组。")
				}
			}
		}
		if err != nil {
			return mvpReply(err)
		}
		if raw != nil {
			var saved MVPReply
			err := json.Unmarshal(raw, &saved)
			return saved, err
		}
	}
	var data any
	id := orgMVPID(req.Op, req.ID)
	switch req.Op {
	case "workspace.read":
		data, err = mvpWorkspace(ctx, tx, a.IncludeArchived)
	case "project.read":
		data, err = mvpReadProject(ctx, tx, a.Project, a.IncludeArchived)
	case mvpTaskEventsOp:
		data, err = s.mvpReadTaskEvents(ctx, tx, req.Data, fields)
	case mvpEmployeesOp:
		data, err = s.mvpReadEmployees(ctx, tx, req.Data, fields)
	case mvpUsageHistoryOp:
		data, err = mvpReadUsageHistory(ctx, tx, req.Data)
	case MVPQuotaHistoryOp:
		data, err = mvpReadQuotaHistory(ctx, tx, req.Data)
	case "case.read":
		var view mvpCase
		view, err = mvpReadCase(ctx, tx, a.Project, caseArgs.Case)
		if err == nil {
			targets := make(map[string]mvpTimeTarget)
			for i := range view.Turns {
				addMVPTimeTarget(targets, view.Turns[i].ID, &view.Turns[i].Execution)
			}
			err = mvpAttachExecutionTimes(ctx, tx, a.Project, targets)
		}
		data = view
	case "project.create":
		data = object{"project_id": id}
		err = s.mvpCreateProject(ctx, tx, id, a)
	default:
		p, lookupErr := mvpProjectByID(ctx, tx, a.Project)
		if lookupErr != nil {
			return mvpReply(lookupErr)
		}
		switch req.Op {
		case "task.dispatch", "case.message", "case.dispatch":
			if p.Archived {
				return MVPFailure("conflict", "项目已归档，请恢复项目后再启动执行。"), nil
			}
		}
		switch req.Op {
		case "project.update":
			data = object{"project_id": p.ID}
			err = mvpUpdateProject(ctx, tx, p, a, fields)
		case "project.archive":
			data = object{"project_id": p.ID, "archived": a.Archived}
			err = mvpArchiveProject(ctx, tx, p.ID, a.Archived)
		case "position.create":
			data = object{"position_id": id}
			err = mvpCreatePosition(ctx, tx, a.Project, id, a.Name, fields)
		case "position.update":
			data = object{"position_id": a.Position}
			err = mvpUpdatePosition(ctx, tx, a, fields)
		case "position.archive":
			data = object{"position_id": a.Position, "archived": a.Archived}
			err = mvpArchivePosition(ctx, tx, a)
		case "employee.save":
			if a.Employee != "" {
				id = a.Employee
			}
			data = object{"employee_id": id}
			err = mvpSaveEmployee(ctx, tx, id, a, key)
		case "channel.enable":
			data = object{"channel_id": a.Channel}
			err = mvpEnableChannel(ctx, tx, a)
		case "task.create":
			data = object{"task_id": id}
			err = mvpCreateTask(ctx, tx, id, a)
		case "task.dispatch":
			data = object{"execution_id": id}
			if err = mvpManualDispatchAllowed(ctx, tx, p.ID, a.Task); err == nil {
				err = s.mvpDispatch(ctx, tx, p, id, key, a, resolve)
			}
		case "task.review":
			data = object{"task_id": a.Task}
			err = s.mvpReview(ctx, tx, key, a)
		case "case.create":
			data = object{"case_id": id}
			err = mvpCreateCase(ctx, tx, p.ID, id, caseArgs)
		case "case.roster":
			data = object{"case_id": caseArgs.Case}
			err = mvpUpdateRoster(ctx, tx, p.ID, caseArgs)
		case "case.message":
			run := "mvp-run-" + hash([]byte(req.ID))
			data = object{"case_id": caseArgs.Case, "execution_id": run}
			err = s.mvpMessage(ctx, tx, p, key, run, caseArgs, resolve)
		case "case.dispatch":
			var assignments []MVPAssignmentReceipt
			assignments, err = s.mvpDispatchCase(ctx, tx, p, key, caseArgs, resolve)
			data = object{"case_id": caseArgs.Case, "assignments": assignments}
		default:
			err = invalid("未知的工作台操作。")
		}
	}
	if err != nil {
		return mvpReply(err)
	}
	out := MVPReply{OK: true, Data: data}
	if !read {
		raw, err := json.Marshal(out)
		if err != nil {
			return MVPReply{}, err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO receipts VALUES(?,?,?)", key, digest[:], raw); err != nil {
			return MVPReply{}, err
		}
	}
	return out, tx.Commit()
}

func mvpManualDispatchAllowed(ctx context.Context, tx *sql.Tx, project, task string) error {
	var pending, manager bool
	err := tx.QueryRowContext(ctx, `SELECT
		EXISTS(SELECT 1 FROM mvp_case_assignments WHERE project_id=? AND task_id=?
			AND NOT EXISTS(SELECT 1 FROM executions WHERE project_id=? AND task_id=?)),
		EXISTS(SELECT 1 FROM mvp_case_turns WHERE project_id=? AND task_id=?)`,
		project, task, project, task, project, task).Scan(&pending, &manager)
	if err != nil {
		return err
	}
	if pending {
		return reject("conflict", "请从项目经理的派单方案启动该分工。")
	}
	if manager {
		return reject("conflict", "请从项目经理沟通入口继续该轮对话。")
	}
	return nil
}

func orgMVPID(op, id string) string {
	prefix, _, _ := strings.Cut(op, ".")
	if op == "task.dispatch" {
		prefix = "run"
	}
	return "mvp-" + prefix + "-" + hash([]byte(id))
}

func mvpChannel(project, provider string) string { return project + ":" + provider }

func mvpProvider(id string) (string, error) {
	switch id {
	case "codex", "antigravity":
		return id, nil
	default:
		return "", invalid("请选择 Codex 或 Antigravity 订阅渠道。")
	}
}

func mvpDirectory(path string) (string, error) {
	unavailable := reject("directory_unavailable", "工作目录不可访问，请检查目录是否仍在原位置以及访问权限。")
	if !filepath.IsAbs(path) {
		return "", unavailable
	}
	dir, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", unavailable
	}
	f, err := os.Open(dir)
	if err != nil {
		return "", unavailable
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.IsDir() {
		return "", unavailable
	}
	return dir, nil
}

func checkMVPDirectory(saved string) error {
	current, err := mvpDirectory(saved)
	if err != nil {
		return err
	}
	if current != saved {
		return reject("directory_unavailable", "工作目录已被重定向。")
	}
	return nil
}

// MVPProjectDirectory accepts only an opaque registered project ID. Verify the
// saved canonical location again before handing it off to a desktop application.
func (s *Store) MVPProjectDirectory(ctx context.Context, project string) (string, error) {
	var saved string
	err := s.db.QueryRowContext(ctx, "SELECT directory FROM mvp_projects WHERE project_id=?", project).Scan(&saved)
	if errors.Is(err, sql.ErrNoRows) {
		return "", errors.New("找不到已登记的工作目录")
	}
	if err != nil {
		return "", err
	}
	if err := checkMVPDirectory(saved); err != nil {
		return "", err
	}
	return saved, nil
}

func (s *Store) mvpCreateProject(ctx context.Context, tx *sql.Tx, id string, a mvpArgs) error {
	name := strings.TrimSpace(a.Name)
	if err := mvpCheckProjectName(ctx, tx, id, name); err != nil {
		return err
	}
	dir, err := mvpDirectory(a.Directory)
	if err != nil {
		return err
	}
	// Keep Crew materials in its machine store, even for a project inside a
	// Git worktree. The exact chosen directory is the upstream working directory.
	root := filepath.Join(s.dir, "projects", hash([]byte(id)))
	if err = s.prepareMaterials(root, id, "mvp"); err != nil {
		return err
	}
	roots, _ := json.Marshal([]string{dir})
	src, _ := json.Marshal(source{"user", "desktop"})
	if _, err = tx.ExecContext(ctx, "INSERT INTO projects VALUES(?,?,?,?,?,?,?)", id, "project", name, "fixed", string(roots), materialRoot(root), string(src)); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO mvp_projects VALUES(?,?)", id, dir); err != nil {
		return err
	}
	for _, provider := range []string{"codex", "antigravity"} {
		if _, err = tx.ExecContext(ctx, `INSERT INTO channels(id,app_id,kind,credential_ref,enabled,models,verified_at)
			VALUES(?,?,'subscription',?,1,'null','')`, mvpChannel(id, provider), provider, "os-profile:"+provider+"-default"); err != nil {
			return err
		}
	}
	return nil
}

func mvpCreatePosition(ctx context.Context, tx *sql.Tx, project, id, name string, fields map[string]json.RawMessage) error {
	group, err := requestedGroup(fields["default_group"], defaultGroupError)
	if err != nil {
		return err
	}
	prompt, err := requestedPositionPrompt(fields["prompt"])
	if err != nil {
		return err
	}
	name = strings.TrimSpace(name)
	if err := mvpCheckPositionName(ctx, tx, project, id, name); err != nil {
		return err
	}
	if group == "" {
		group = executionGroup
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO positions(id,project_id,parent_id,level,name,prompt,default_group)
		VALUES(?,?,NULL,'executor',?,coalesce(?,''),?)`, id, project, name, prompt, group)
	return err
}

func mvpSaveEmployee(ctx context.Context, tx *sql.Tx, id string, a mvpArgs, key string) error {
	name := strings.TrimSpace(a.Name)
	provider, err := mvpProvider(a.Channel)
	if err != nil {
		return err
	}
	if name == "" || a.Position == "" {
		return invalid("请输入员工名称并选择岗位。")
	}
	if strings.HasPrefix(strings.TrimSpace(a.Model), "-") || strings.HasPrefix(strings.TrimSpace(a.Effort), "-") {
		return invalid("模型或推理强度格式无效。")
	}
	_, positionArchived, err := mvpPositionByID(ctx, tx, a.Project, a.Position)
	if err != nil {
		return err
	}
	channel := mvpChannel(a.Project, provider)
	var channelEnabled bool
	if err = tx.QueryRowContext(ctx, "SELECT enabled FROM channels WHERE id=? AND app_id=?", channel, provider).Scan(&channelEnabled); err != nil {
		return noRows(err, "channel")
	}
	c := config{Revision: 1, Model: a.Model, Harness: provider, ChannelID: channel, Duty: a.Duty, Effort: a.Effort}
	archived := a.Enabled != nil && !*a.Enabled
	var oldPosition, oldChannel, oldName string
	var wasArchived bool
	if a.Employee != "" {
		var previous int
		if err = tx.QueryRowContext(ctx, `SELECT json_extract(e.config,'$.revision'),e.position_id,e.channel_id,e.name,e.archived
			FROM employees e JOIN positions p ON p.id=e.position_id WHERE e.id=? AND p.project_id=?`,
			id, a.Project).Scan(&previous, &oldPosition, &oldChannel, &oldName, &wasArchived); err != nil {
			return noRows(err, "employee")
		}
		c.Revision = previous + 1
	}
	if positionArchived && (!archived || a.Position != oldPosition) {
		return reject("conflict", "所选岗位已归档，请恢复岗位或选择其他岗位。")
	}
	if !channelEnabled && (!archived || channel != oldChannel) {
		return reject("channel_disabled", "所选订阅渠道已停用，请先启用或选择其他渠道。")
	}
	if archived && a.Employee != "" && !wasArchived {
		if err = mvpRequireIdle(ctx, tx, a.Project, id, "员工仍有执行进行中或等待对账，暂不能停用。"); err != nil {
			return err
		}
	}
	if !archived && (name != oldName || wasArchived) {
		var duplicate bool
		err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM employees e JOIN positions p ON p.id=e.position_id
			WHERE p.project_id=? AND e.id<>? AND e.name=? AND NOT e.archived)`, a.Project, id, name).Scan(&duplicate)
		if err != nil {
			return err
		}
		if duplicate {
			return reject("conflict", "此项目已有同名的启用员工。")
		}
	}
	body, _ := json.Marshal(c)
	if a.Employee == "" {
		origin, _ := json.Marshal(source{"user", key})
		_, err = tx.ExecContext(ctx, `INSERT INTO employees(id,name,position_id,grp,channel_id,config,hiring_source,archived)
			VALUES(?,?,?,?,?,?,?,?)`, id, name, a.Position, a.Group, channel, string(body), string(origin), archived)
	} else {
		_, err = tx.ExecContext(ctx, "UPDATE employees SET name=?,position_id=?,grp=?,channel_id=?,config=?,archived=? WHERE id=?",
			name, a.Position, a.Group, channel, string(body), archived, id)
	}
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO config_history VALUES(?,?,?)", id, c.Revision, string(body))
	return err
}

func mvpEnableChannel(ctx context.Context, tx *sql.Tx, a mvpArgs) error {
	if _, err := mvpProvider(a.Channel); err != nil {
		return err
	}
	if a.Enabled == nil {
		return invalid("请选择启用或停用渠道。")
	}
	_, err := tx.ExecContext(ctx, "UPDATE channels SET enabled=? WHERE id=?", *a.Enabled, mvpChannel(a.Project, a.Channel))
	return err
}

func mvpCreateTask(ctx context.Context, tx *sql.Tx, id string, a mvpArgs) error {
	title, goal := strings.TrimSpace(a.Title), strings.TrimSpace(a.Objective)
	if title == "" || goal == "" || len(a.Acceptance) == 0 {
		return invalid("请输入任务名称、固定目标和至少一条验收条件。")
	}
	for i, condition := range a.Acceptance {
		a.Acceptance[i] = strings.TrimSpace(condition)
		if a.Acceptance[i] == "" {
			return invalid("验收条件不能为空。")
		}
	}
	rules, _ := json.Marshal(a.Acceptance)
	_, err := tx.ExecContext(ctx, "INSERT INTO mvp_tasks VALUES(?,?,?,?,?)", a.Project, id, title, goal, string(rules))
	return err
}

func mvpEmployeeConfig(ctx context.Context, tx *sql.Tx, project, employee string) (config, error) {
	var c config
	var body []byte
	var archived, enabled bool
	err := tx.QueryRowContext(ctx, `SELECT e.config,e.archived,c.enabled FROM employees e
		JOIN positions p ON p.id=e.position_id JOIN channels c ON c.id=e.channel_id
		WHERE e.id=? AND p.project_id=?`, employee, project).Scan(&body, &archived, &enabled)
	switch {
	case errors.Is(err, sql.ErrNoRows) || archived:
		return c, reject("employee_unavailable", "所选员工不可用。")
	case err != nil:
		return c, err
	case !enabled:
		return c, reject("channel_disabled", "所选员工的订阅渠道已停用。")
	}
	err = json.Unmarshal(body, &c)
	return c, err
}

func mvpLocalBinding(c config, resolve MVPExecutable) (ChannelBinding, error) {
	var b ChannelBinding
	if _, err := mvpProvider(c.Harness); err != nil {
		return b, err
	}
	if resolve == nil {
		return b, errors.New("missing desktop CLI resolver")
	}
	path, err := resolve(c.Harness)
	if err == nil {
		path, err = filepath.EvalSymlinks(path)
	}
	if err == nil && filepath.IsAbs(path) {
		_, err = exec.LookPath(path)
	} else if err == nil {
		err = errors.New("relative CLI")
	}
	if err != nil {
		label := "Codex"
		if c.Harness == "antigravity" {
			label = "Antigravity"
		}
		return b, reject("cli_unavailable", "未找到可执行的 "+label+" CLI。")
	}
	ref := "os-profile:" + c.Harness + "-default"
	return ChannelBinding{ChannelID: c.ChannelID, AppID: c.Harness, Kind: "subscription",
		CredentialRef: ref, ProviderScope: ref, ExecutablePath: path, LocalSubscription: true}, nil
}

func mvpPlan(ctx context.Context, tx *sql.Tx, s *Store, p mvpProject, draft mvpTask, employee, key string) (task, error) {
	ref := versionRef{draft.ID, 1}
	g := objective{draft.ID, 1, "fixed", draft.Objective, []string{}, draft.Acceptance,
		source{"user", key}, time.Now().UTC().Format(time.RFC3339Nano)}
	raw, _ := json.Marshal(object{"project_id": p.ID, "expected_revision": 0, "objective": g})
	if _, err := s.recordGoal(ctx, tx, request{ID: key, Op: "goal.record", Data: raw}); err != nil {
		return task{}, err
	}
	instructions := draft.Objective + "\n\n验收条件：\n- " + strings.Join(draft.Acceptance, "\n- ") +
		"\n\n在最终回复中给出完整交付物。"
	t := task{ID: draft.ID, Project: p.ID, Objective: ref, Employee: employee, State: "queued",
		Workspace: workspace{ID: p.ID, Root: p.Directory}, Instructions: instructions,
		Acceptance: draft.Acceptance, Inputs: []artifact{}, Steps: []step{
			{ID: "work", Revision: 1, Kind: "work", State: "pending", Depends: []string{}, Evidence: []evidence{}},
			{ID: "acceptance", Revision: 1, Kind: "acceptance", State: "pending", Depends: []string{"work"}, Evidence: []evidence{}},
		}}
	raw, _ = json.Marshal(object{"project_id": p.ID, "task": t})
	_, err := s.planTask(ctx, tx, request{ID: key, Op: "task.plan", Data: raw})
	return t, err
}

func (s *Store) mvpDispatch(ctx context.Context, tx *sql.Tx, p mvpProject, id, key string, a mvpArgs, resolve MVPExecutable) error {
	draft, err := mvpTaskByID(ctx, tx, p.ID, a.Task)
	if err != nil {
		return err
	}
	c, err := mvpEmployeeConfig(ctx, tx, p.ID, a.Employee)
	if err != nil {
		return err
	}
	if err = checkMVPDirectory(p.Directory); err != nil {
		return err
	}
	b, err := mvpLocalBinding(c, resolve)
	if err != nil {
		return err
	}
	t, err := taskByID(ctx, tx, p.ID, draft.ID)
	var f *failure
	if errors.As(err, &f) && f.Code == "not_found" {
		t, err = mvpPlan(ctx, tx, s, p, draft, a.Employee, key)
	}
	if err != nil {
		return err
	}
	work := findStep(&t, "work")
	if work == nil || t.State == "completed" || (work.State != "pending" && work.State != "failed") {
		return conflict("Task is awaiting review, finished or already executing.")
	}
	var previous *string
	old, err := fetchJSON[execution](ctx, tx, "SELECT body FROM executions WHERE project_id=? AND task_id=? ORDER BY rowid DESC LIMIT 1", p.ID, t.ID)
	if err == nil {
		if !terminal(old.State) {
			return conflict("The previous execution is still active.")
		}
		h, err := makeHandoff(ctx, tx, t, old, a.Employee)
		if err != nil {
			return err
		}
		if err = persistHandoff(ctx, tx, p.ID, eventKey("mvp-handoff", key), h); err != nil {
			return err
		}
		previous = &old.ID
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	// New attempts use the current project directory. Earlier execution
	// intents keep the workspace in which they were reserved.
	if t.Workspace.Root != p.Directory {
		t.Workspace.Root = p.Directory
		if err = saveTask(ctx, tx, t); err != nil {
			return err
		}
	}
	r := request{ID: key, Op: "mvp.task.dispatch"}
	r.Data, _ = json.Marshal(dispatchArgs{p.ID, id, t.ID, versionRef{work.ID, work.Revision}, a.Employee, c.Revision, t.Objective, previous})
	_, err = s.reserveWithBinding(ctx, tx, r, "", &b)
	return err
}

func (s *Store) mvpReview(ctx context.Context, tx *sql.Tx, key string, a mvpArgs) error {
	t, err := taskByID(ctx, tx, a.Project, a.Task)
	if err != nil {
		return err
	}
	if strings.TrimSpace(a.Outcome) != a.Outcome || (a.Outcome != "accepted" && a.Outcome != "returned") {
		return invalid("请选择签收或退回。")
	}
	note := strings.TrimSpace(a.Note)
	if a.Outcome == "returned" && note == "" {
		return invalid("请填写退回原因。")
	}
	work, review := findStep(&t, "work"), findStep(&t, "acceptance")
	if t.State != "awaiting_acceptance" || work == nil || review == nil || review.State != "pending" ||
		work.State != "succeeded" || work.Execution == nil || *work.Execution != a.Run || work.Output == nil || work.Output.Version != a.Version {
		return conflict("The candidate changed or already has a decision.")
	}
	e, err := runByID(ctx, tx, a.Project, a.Run)
	if err != nil {
		return err
	}
	if e.Task != t.ID || e.State != "exited" || e.Session == nil {
		return conflict("Candidate has no completed native execution.")
	}
	var current artifact
	err = tx.QueryRowContext(ctx, "SELECT locator,version FROM artifacts WHERE project_id=? AND execution_id=? AND artifact_id=?",
		a.Project, a.Run, a.Artifact).Scan(&current.Locator, &current.Version)
	if err != nil {
		return noRows(err, "artifact")
	}
	if current != *work.Output {
		return conflict("Candidate artifact is no longer current.")
	}
	proof := evidence{ID: eventKey("mvp-proof", key), Source: source{"user", "desktop"}, Artifact: current,
		Outcome: "passed", Summary: note, CheckedAt: time.Now().UTC().Format(time.RFC3339Nano)}
	if a.Outcome == "returned" {
		proof.Outcome = "failed"
	} else if proof.Summary == "" {
		proof.Summary = "用户签收此版本。"
	}
	if err = registerEvidence(ctx, tx, t.Project, []evidence{proof}); err != nil {
		return err
	}
	signed := *review
	signed.Execution, signed.Input, signed.Evidence = &a.Run, &current, []evidence{proof}
	event := eventKey("mvp-review", key)
	if a.Outcome == "returned" {
		signed.State = "failed"
		err = persistRework(ctx, tx, t, signed, Fact{ProjectID: t.Project, EventID: event, SourceKind: "user", SourceRef: "desktop"}, a.Run)
	} else {
		signed.State = "succeeded"
		*review, t.State = signed, "completed"
		if err = saveTask(ctx, tx, t); err != nil {
			return err
		}
		sign := signoff{Project: t.Project, Objective: t.Objective, Source: proof.Source, Items: []acceptedItem{}}
		for _, condition := range t.Acceptance {
			sign.Items = append(sign.Items, acceptedItem{condition, t.ID, versionRef{review.ID, review.Revision}, a.Run, current, proof.ID})
		}
		raw, _ := json.Marshal(sign)
		_, err = s.acceptGoal(ctx, tx, request{ID: key, Op: "goal.accept", Data: raw})
	}
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO mvp_reviews VALUES(?,?,?,?,?)", a.Project, a.Task, a.Run, a.Outcome, note); err != nil {
		return err
	}
	return appendLocal(ctx, tx, t.Project, event, "task.reviewed", "user", "desktop",
		object{"task_id": t.ID, "objective": t.Objective, "step": signed, "outcome": a.Outcome})
}

// MVPArtifact checks the historical owner of an artifact before preview.
func (s *Store) MVPArtifact(ctx context.Context, project, task, run, id string) (ArtifactBinding, bool, error) {
	b := ArtifactBinding{ProjectID: project, ExecutionID: run, ArtifactID: id}
	err := s.db.QueryRowContext(ctx, `SELECT a.locator,a.version FROM artifacts a JOIN executions e ON e.id=a.execution_id
		JOIN mvp_tasks t ON t.project_id=e.project_id AND t.id=e.task_id
		WHERE a.project_id=? AND a.execution_id=? AND a.artifact_id=? AND t.id=?`,
		project, run, id, task).Scan(&b.Locator, &b.Version)
	if errors.Is(err, sql.ErrNoRows) {
		return b, false, nil
	}
	return b, err == nil, err
}

func (s *Store) MVPExecutionActive(ctx context.Context, project, run string) (bool, error) {
	var state string
	err := s.db.QueryRowContext(ctx, "SELECT state FROM executions WHERE project_id=? AND id=?", project, run).Scan(&state)
	return err == nil && !terminal(state), noRows(err, "execution")
}

func (s *Store) MVPUnsettledExecutions(ctx context.Context, project string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT e.id FROM executions e
		JOIN mvp_tasks d ON d.project_id=e.project_id AND d.id=e.task_id
		JOIN tasks t ON t.project_id=e.project_id AND t.id=e.task_id
		LEFT JOIN mvp_case_turns turn ON turn.execution_id=e.id
		WHERE e.project_id=? AND (e.state NOT IN ('exited','failed','stopped','unknown')
		OR (e.state='exited' AND (
			(turn.execution_id IS NOT NULL AND turn.result IS NULL)
			OR EXISTS (SELECT 1 FROM json_each(t.body,'$.steps') step
				WHERE json_extract(step.value,'$.execution_id')=e.id AND json_extract(step.value,'$.state')='claimed')
		))) ORDER BY e.rowid`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *Store) MVPRepeatedRejectedProduct(ctx context.Context, in DispatchIntent, version string) (bool, error) {
	var repeated bool
	// Recovery can replay a delivered run after that same output was returned.
	// Only rejections of executions older than the candidate count as repeats.
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM tasks t
		JOIN executions current ON current.project_id=t.project_id AND current.task_id=t.id AND current.id=?
		CROSS JOIN json_each(t.body,'$.rework_history') r
		JOIN executions rejected ON rejected.project_id=t.project_id AND rejected.task_id=t.id
			AND rejected.id=json_extract(r.value,'$.work_step.execution_id') AND rejected.rowid<current.rowid
		WHERE t.project_id=? AND t.id=? AND json_extract(r.value,'$.work_step.id')=?
		AND json_extract(r.value,'$.work_step.output.version')=?
		AND json_extract(r.value,'$.objective.revision')=json_extract(t.body,'$.objective.revision'))`,
		in.ExecutionID, in.ProjectID, in.TaskID, in.StepID, version).Scan(&repeated)
	return repeated, err
}

func (s *Store) FailMVPBeforeStage(ctx context.Context, project, run string) error {
	return s.transaction(ctx, func(tx *sql.Tx) error {
		e, err := runByID(ctx, tx, project, run)
		if err != nil {
			return err
		}
		if !e.LocalSubscription || e.State != "reserved" || e.Runner != nil {
			return nil
		}
		t, err := taskByID(ctx, tx, project, e.Task)
		if err != nil {
			return err
		}
		st := findStep(&t, e.Step.ID)
		if st == nil || st.Execution == nil || *st.Execution != run {
			return conflict("Task reservation changed.")
		}
		confirmed := time.Now().UTC()
		e.State, t.State, st.State = "failed", "blocked", "failed"
		if err := saveRun(ctx, tx, e); err != nil {
			return err
		}
		if err := saveTask(ctx, tx, t); err != nil {
			return err
		}
		data, err := json.Marshal(object{"execution_id": run, "state": "failed", "detail": "failed upstream_launch_failed", "evidence": []evidence{}})
		if err != nil {
			return err
		}
		return appendFact(ctx, tx, "execution.state", Fact{ProjectID: project, EventID: eventKey("mvp-stage-failed", run),
			SourceKind: "runner", SourceRef: "local-project-runner", OccurredAt: &confirmed, TimeBasis: "host_confirmed", Data: data})
	})
}
