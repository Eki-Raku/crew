package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

func mvpValidateFields(op string, fields map[string]json.RawMessage) error {
	allowed, validate := map[string][]string{
		"workspace.read": {"include_archived"}, "master.overview.read": {},
		"project.create": {"name", "directory"}, "project.update": {"project_id", "name", "directory"},
		"project.archive": {"project_id", "archived"}, "project.read": {"project_id", "include_archived"},
		"position.create": {"name", "prompt", "group"}, "position.update": {"position_id", "name", "prompt", "group"},
		"position.archive": {"position_id", "archived"},
		"employee.save":    {"employee_id", "position_id", "name", "channel_id", "model", "effort", "instructions", "enabled"},
		"team.create":      {"name", "description", "roles"}, "team.update": {"team_id", "name", "description", "roles"},
		"team.archive": {"team_id", "archived"}, "team.member.set": {"team_id", "employee_id"}, "team.member.remove": {"team_id", "employee_id"},
		"channel.add": {"app_id"}, "channel.enable": {"channel_id", "enabled"},
		"task.create":   {"project_id", "title", "objective", "acceptance", "employee_id"},
		"task.dispatch": {"project_id", "task_id", "employee_id"},
		"case.create":   {"project_id", "title", "brief", "team_id", "employee_id", "manager_id", "employee_ids"},
		"case.roster":   {"project_id", "case_id", "employee_ids"}, "case.read": {"project_id", "case_id"},
		"case.message": {"project_id", "case_id", "text", "action"}, "case.dispatch": {"project_id", "case_id", "version"},
	}[op]
	if !validate {
		return nil
	}
	if err := mvpCheckFields(fields, allowed...); err != nil {
		return err
	}
	// Preserve operation-specific validation for nullable flags and prompts.
	for _, key := range []string{"roles", "description", "model", "effort", "instructions", "employee_ids", "employee_id", "team_id"} {
		if string(fields[key]) == "null" {
			return invalid("请求参数格式无效。")
		}
	}
	if op == "employee.save" && string(fields["enabled"]) == "null" {
		return invalid("员工启用状态必须是布尔值。")
	}
	return nil
}

func mvpCreatePosition(ctx context.Context, tx *sql.Tx, id, name string, fields map[string]json.RawMessage) error {
	group, err := requestedGroup(fields["group"], positionGroupError)
	if err != nil {
		return err
	}
	if group == "" {
		return invalid(positionGroupError)
	}
	prompt, err := requestedPositionPrompt(fields["prompt"])
	if err != nil {
		return err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return invalid("请输入岗位名称。")
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO positions(id,level,name,prompt,grp) VALUES(?,'global',?,coalesce(?,''),?)", id, name, prompt, group)
	return err
}

func mvpPosition(ctx context.Context, tx *sql.Tx, id string) (name, group string, archived bool, err error) {
	err = tx.QueryRowContext(ctx, "SELECT name,grp,archived FROM positions WHERE id=? AND level='global'", id).Scan(&name, &group, &archived)
	return name, group, archived, noRows(err, "position")
}

func mvpUpdatePosition(ctx context.Context, tx *sql.Tx, a mvpArgs, fields map[string]json.RawMessage) error {
	name, oldGroup, _, err := mvpPosition(ctx, tx, a.Position)
	if err != nil {
		return err
	}
	group, err := requestedGroup(fields["group"], positionGroupError)
	if err != nil {
		return err
	}
	prompt, err := requestedPositionPrompt(fields["prompt"])
	if err != nil {
		return err
	}
	if _, rename := fields["name"]; rename {
		name = strings.TrimSpace(a.Name)
		if name == "" {
			return invalid("请输入岗位名称。")
		}
	} else if group == "" && prompt == nil {
		return invalid("请提供岗位名称、提示词或分组。")
	}
	if group != "" && group != oldGroup {
		err = mvpRequireNoOpenTeamCase(ctx, tx, "", "", a.Position, "岗位员工仍在未完成的团队任务中，暂不能更改分组。")
		if err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, "UPDATE positions SET name=?,prompt=coalesce(?,prompt),grp=coalesce(nullif(?,''),grp) WHERE id=?",
		name, prompt, group, a.Position)
	return err
}

func mvpArchivePosition(ctx context.Context, tx *sql.Tx, a mvpArgs) error {
	if a.Archived == nil {
		return invalid("请选择归档或恢复岗位。")
	}
	if _, _, _, err := mvpPosition(ctx, tx, a.Position); err != nil {
		return err
	}
	if *a.Archived {
		var enabled bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM employees WHERE position_id=? AND NOT archived)", a.Position).Scan(&enabled); err != nil {
			return err
		}
		if enabled {
			return reject("conflict", "此岗位仍有启用员工，请先移岗或停用。")
		}
	}
	_, err := tx.ExecContext(ctx, "UPDATE positions SET archived=? WHERE id=?", *a.Archived, a.Position)
	return err
}

// Only explicitly connected MVP subscriptions belong to the global directory.
const mvpGlobalChannel = `c.kind='subscription' AND c.app_id IN ('codex','antigravity')
	AND c.credential_ref='os-profile:'||c.app_id||'-default'
	AND NOT EXISTS(SELECT 1 FROM mvp_projects mp WHERE c.id=mp.project_id||':'||c.app_id)`

func mvpAddChannel(ctx context.Context, tx *sql.Tx, app string) error {
	if app != "codex" && app != "antigravity" {
		return invalid("请选择 Codex 或 Antigravity 订阅渠道。")
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO channels AS c (id,app_id,kind,credential_ref,enabled,models,verified_at)
		VALUES(?,?,'subscription',?,1,'null','')
		ON CONFLICT(id) DO UPDATE SET enabled=1 WHERE c.app_id=excluded.app_id AND `+mvpGlobalChannel,
		app, app, "os-profile:"+app+"-default")
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return reject("conflict", "此渠道编号已被其他渠道占用。")
	}
	return err
}

func mvpEnableChannel(ctx context.Context, tx *sql.Tx, a mvpArgs) error {
	if a.Enabled == nil {
		return invalid("请选择启用或停用渠道。")
	}
	result, err := tx.ExecContext(ctx, "UPDATE channels AS c SET enabled=? WHERE id=? AND "+mvpGlobalChannel, *a.Enabled, a.Channel)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return reject("not_found", "找不到所选订阅渠道。")
	}
	return err
}

func mvpSaveEmployee(ctx context.Context, tx *sql.Tx, id string, a mvpArgs, key string) error {
	name := strings.TrimSpace(a.Name)
	if name == "" || a.Position == "" || a.Channel == "" {
		return invalid("请输入员工名称并选择岗位与渠道。")
	}
	if strings.HasPrefix(strings.TrimSpace(a.Model), "-") || strings.HasPrefix(strings.TrimSpace(a.Effort), "-") {
		return invalid("模型或推理强度格式无效。")
	}
	_, newGroup, archivedPosition, err := mvpPosition(ctx, tx, a.Position)
	if err != nil {
		return err
	}
	if archivedPosition {
		return reject("conflict", "所选岗位已归档，请恢复岗位或选择其他岗位。")
	}
	var provider string
	var channelEnabled bool
	err = tx.QueryRowContext(ctx, "SELECT c.app_id,c.enabled FROM channels c WHERE c.id=? AND "+mvpGlobalChannel, a.Channel).Scan(&provider, &channelEnabled)
	if err != nil {
		return noRows(err, "channel")
	}
	c := config{Revision: 1, Model: a.Model, Harness: provider, ChannelID: a.Channel, Duty: a.Duty, Effort: a.Effort}
	var archived bool
	var previousChannel string
	if a.Employee != "" {
		var oldGroup string
		var priorRevision int
		err = tx.QueryRowContext(ctx, `SELECT json_extract(e.config,'$.revision'),p.grp,e.channel_id,e.archived
			FROM employees e JOIN positions p ON p.id=e.position_id WHERE e.id=? AND p.level='global'`, id).
			Scan(&priorRevision, &oldGroup, &previousChannel, &archived)
		if err != nil {
			return noRows(err, "employee")
		}
		c.Revision = priorRevision + 1
		if newGroup != oldGroup {
			if err := mvpRequireNoOpenTeamCase(ctx, tx, "", id, "", "员工仍在未完成的团队任务中，暂不能改到其他分组的岗位。"); err != nil {
				return err
			}
		}
	}
	if a.Enabled != nil {
		archived = !*a.Enabled
	}
	if !channelEnabled && (!archived || a.Channel != previousChannel) {
		return reject("channel_disabled", "所选订阅渠道已停用，请先启用或选择其他渠道。")
	}
	if archived {
		var busy bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM executions WHERE employee_id=? AND state NOT IN ('exited','failed','stopped'))", id).Scan(&busy); err != nil {
			return err
		}
		if busy {
			return reject("conflict", "员工仍有执行进行中或等待对账，暂不能停用。")
		}
	}
	body, _ := json.Marshal(c)
	if a.Employee == "" {
		origin, _ := json.Marshal(source{"user", key})
		_, err = tx.ExecContext(ctx, `INSERT INTO employees(id,name,position_id,channel_id,config,hiring_source,archived)
			VALUES(?,?,?,?,?,?,?)`, id, name, a.Position, a.Channel, string(body), string(origin), archived)
	} else {
		_, err = tx.ExecContext(ctx, "UPDATE employees SET name=?,position_id=?,channel_id=?,config=?,archived=? WHERE id=?",
			name, a.Position, a.Channel, string(body), archived, id)
	}
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO config_history VALUES(?,?,?)", id, c.Revision, string(body))
	return err
}

type mvpTeamRoleArgs struct {
	Position string `json:"position_id"`
}

func (r *mvpTeamRoleArgs) UnmarshalJSON(raw []byte) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	if err := mvpCheckFields(fields, "position_id"); err != nil {
		return err
	}
	return json.Unmarshal(fields["position_id"], &r.Position)
}

func mvpReplaceTeamRoles(ctx context.Context, tx *sql.Tx, team string, roles []mvpTeamRoleArgs) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM team_roles WHERE team_id=?", team); err != nil {
		return err
	}
	seen := make(map[string]bool, len(roles))
	for _, role := range roles {
		if role.Position == "" || seen[role.Position] {
			return invalid("团队岗位必须存在且每个岗位只能出现一次。")
		}
		seen[role.Position] = true
		_, _, archived, err := mvpPosition(ctx, tx, role.Position)
		if err != nil {
			return err
		}
		if archived {
			return reject("conflict", "已归档岗位不能加入团队模板。")
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO team_roles VALUES(?,?)", team, role.Position); err != nil {
			return err
		}
	}
	return nil
}

func mvpCreateTeam(ctx context.Context, tx *sql.Tx, id string, a mvpArgs) error {
	name := strings.TrimSpace(a.Name)
	if name == "" {
		return invalid("请输入团队名称。")
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO teams(id,name,description) VALUES(?,?,?)", id, name, a.Description); err != nil {
		return err
	}
	return mvpReplaceTeamRoles(ctx, tx, id, a.Roles)
}

func mvpUpdateTeam(ctx context.Context, tx *sql.Tx, a mvpArgs, fields map[string]json.RawMessage) error {
	var name, description string
	if err := tx.QueryRowContext(ctx, "SELECT name,description FROM teams WHERE id=?", a.Team).Scan(&name, &description); err != nil {
		return noRows(err, "team")
	}
	if _, rename := fields["name"]; rename {
		name = strings.TrimSpace(a.Name)
		if name == "" {
			return invalid("请输入团队名称。")
		}
	}
	if _, describe := fields["description"]; describe {
		description = a.Description
	}
	if len(fields) == 1 {
		return invalid("请提供团队名称、描述或岗位列表。")
	}
	if _, err := tx.ExecContext(ctx, "UPDATE teams SET name=?,description=? WHERE id=?", name, description, a.Team); err != nil {
		return err
	}
	if fields["roles"] != nil {
		return mvpReplaceTeamRoles(ctx, tx, a.Team, a.Roles)
	}
	return nil
}

func mvpTeamArchived(ctx context.Context, tx *sql.Tx, team string) (bool, error) {
	var archived bool
	err := tx.QueryRowContext(ctx, "SELECT archived FROM teams WHERE id=?", team).Scan(&archived)
	return archived, noRows(err, "team")
}

func mvpArchiveTeam(ctx context.Context, tx *sql.Tx, a mvpArgs) error {
	if a.Archived == nil {
		return invalid("请选择归档或恢复团队。")
	}
	if _, err := mvpTeamArchived(ctx, tx, a.Team); err != nil {
		return err
	}
	if *a.Archived {
		if err := mvpRequireNoOpenTeamCase(ctx, tx, a.Team, "", "", "团队仍有未完成的团队任务。"); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, "UPDATE teams SET archived=? WHERE id=?", *a.Archived, a.Team)
	return err
}

func mvpSetTeamMember(ctx context.Context, tx *sql.Tx, a mvpArgs, remove bool) error {
	archived, err := mvpTeamArchived(ctx, tx, a.Team)
	if err != nil {
		return err
	}
	var employee bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM employees e JOIN positions p ON p.id=e.position_id
		WHERE e.id=? AND p.level='global')`, a.Employee).Scan(&employee); err != nil {
		return err
	}
	if !employee {
		return reject("not_found", "找不到所选员工。")
	}
	if remove {
		if err := mvpRequireNoOpenTeamCase(ctx, tx, a.Team, a.Employee, "", "员工仍负责该团队未完成的任务，暂不能移除。"); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM team_members WHERE team_id=? AND employee_id=?", a.Team, a.Employee)
		return err
	}
	if archived {
		return reject("conflict", "团队已归档，请先恢复团队。")
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO team_members VALUES(?,?) ON CONFLICT DO NOTHING", a.Team, a.Employee)
	return err
}

func mvpCheckEmployee(ctx context.Context, tx *sql.Tx, employee, team, group string) error {
	var enabled, member bool
	var actualGroup string
	err := tx.QueryRowContext(ctx, `SELECT NOT e.archived AND NOT p.archived,p.grp,
		EXISTS(SELECT 1 FROM team_members WHERE team_id=? AND employee_id=e.id)
		FROM employees e JOIN positions p ON p.id=e.position_id WHERE e.id=? AND p.level='global'`, team, employee).
		Scan(&enabled, &actualGroup, &member)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if team != "" && (!member || actualGroup != group) {
		if group == managementGroup {
			return invalid("经理必须是所选团队的管理组成员。")
		}
		return invalid("执行员工必须是所选团队的执行组成员。")
	}
	if !enabled {
		return invalid("请选择可用的员工。")
	}
	return nil
}

func mvpRequireNoOpenTeamCase(ctx context.Context, tx *sql.Tx, team, employee, position, message string) error {
	rows, err := records(ctx, tx, `SELECT c.project_id,c.id FROM mvp_cases c
		WHERE c.team_id IS NOT NULL AND (?1='' OR c.team_id=?1)
		AND ((?2='' AND ?3='') OR EXISTS(
			SELECT 1 FROM employees e WHERE (?2='' OR e.id=?2) AND (?3='' OR e.position_id=?3)
			AND (e.id=c.manager_id OR e.id IN (SELECT value FROM json_each(c.roster))
				OR e.id IN (SELECT json_extract(value,'$.employee_id') FROM json_each(c.plan,'$.assignments')))))`,
		func(row *sql.Rows) (object, error) {
			var project, id string
			err := row.Scan(&project, &id)
			return object{"project": project, "id": id}, err
		}, team, employee, position)
	if err != nil {
		return err
	}
	for _, item := range rows {
		project := item["project"].(string)
		c, err := mvpCaseByID(ctx, tx, project, item["id"].(string))
		if err != nil {
			return err
		}
		if c.Plan == nil {
			return reject("conflict", message)
		}
		state, err := mvpCaseWorkState(ctx, tx, project, c)
		if err != nil {
			return err
		}
		if state != "done" {
			return reject("conflict", message)
		}
	}
	return nil
}
