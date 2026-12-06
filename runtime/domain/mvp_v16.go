package domain

import (
	"database/sql"
	"fmt"
)

const mvpTeamSchema = `
CREATE UNIQUE INDEX IF NOT EXISTS mvp_position_active_name ON positions(name)
	WHERE level='global' AND NOT archived;
CREATE TABLE IF NOT EXISTS teams (
	id TEXT PRIMARY KEY NOT NULL,
	name TEXT NOT NULL,
	description TEXT NOT NULL,
	archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
);
CREATE UNIQUE INDEX IF NOT EXISTS mvp_team_active_name ON teams(name) WHERE NOT archived;
CREATE TABLE IF NOT EXISTS team_roles (
	team_id TEXT NOT NULL REFERENCES teams(id),
	position_id TEXT NOT NULL REFERENCES positions(id),
	PRIMARY KEY(team_id,position_id)
);
CREATE TABLE IF NOT EXISTS team_members (
	team_id TEXT NOT NULL REFERENCES teams(id),
	employee_id TEXT NOT NULL REFERENCES employees(id),
	PRIMARY KEY(team_id,employee_id)
);
CREATE INDEX IF NOT EXISTS mvp_members_by_employee ON team_members(employee_id,team_id);
`

// The event journal and project/channel identities also back the monitoring
// history. Keep those rows and their keys intact while retiring work state.
const resetV15Work = `
DELETE FROM mvp_claims;
DELETE FROM mvp_reviews;
DELETE FROM mvp_case_turns;
DELETE FROM mvp_case_assignments;
DELETE FROM mvp_cases;
DELETE FROM mvp_tasks;
DELETE FROM quota_exits;
DELETE FROM artifacts;
DELETE FROM run_updates;
DELETE FROM update_attempts;
DELETE FROM owner_commands;
DELETE FROM session_owners;
DELETE FROM observations;
DELETE FROM executions;
DELETE FROM tasks;
DELETE FROM config_history;
DELETE FROM work_conflicts;
DELETE FROM work_heads WHERE kind IN ('objective','loop');
DELETE FROM project_materials WHERE kind IN ('objective','loop','plan','signoff','handoff','artifact','evidence');
DELETE FROM employees;
DELETE FROM mvp_archived_positions;
DELETE FROM positions;
DELETE FROM receipts
	WHERE (request_id GLOB 'mvp:*' AND (
		json_type(response,'$.data.position_id') IS NOT NULL OR
		json_type(response,'$.data.employee_id') IS NOT NULL OR
		json_type(response,'$.data.case_id') IS NOT NULL OR
		json_type(response,'$.data.task_id') IS NOT NULL OR
		json_type(response,'$.data.execution_id') IS NOT NULL))
	OR json_extract(response,'$.op') IN (
		'controller.create','employee.hire','employee.configure','employee.archive',
		'goal.record','goal.accept','loop.record','task.plan','execution.dispatch','execution.stop',
		'execution.handoff','execution.reconcile','session.takeover','session.handback');
`

func upgradeOrganizationV16(tx *sql.Tx, version int) error {
	var upgraded bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_table_info('mvp_cases') WHERE name='team_id')").Scan(&upgraded); err != nil || upgraded {
		return err
	}
	if version == 15 {
		if _, err := tx.Exec(resetV15Work); err != nil {
			return err
		}
	}
	// Bring historical controller/project rows forward for the versioned v1
	// bridge. Their scope and tree fields are never used by the MVP pool.
	var hasPrompt, hasDefault, hasDimension, hasEmployeeGroup, hasPositionArchive bool
	if err := tx.QueryRow(`SELECT
		EXISTS(SELECT 1 FROM pragma_table_info('positions') WHERE name='prompt'),
		EXISTS(SELECT 1 FROM pragma_table_info('positions') WHERE name='default_group'),
		EXISTS(SELECT 1 FROM pragma_table_info('positions') WHERE name='dimension'),
		EXISTS(SELECT 1 FROM pragma_table_info('employees') WHERE name='grp'),
		EXISTS(SELECT 1 FROM sqlite_schema WHERE name='mvp_archived_positions')`).
		Scan(&hasPrompt, &hasDefault, &hasDimension, &hasEmployeeGroup, &hasPositionArchive); err != nil {
		return err
	}
	if !hasPrompt {
		if _, err := tx.Exec("ALTER TABLE positions ADD COLUMN prompt TEXT NOT NULL DEFAULT '' CHECK(length(prompt)<=8000)"); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`ALTER TABLE positions ADD COLUMN grp TEXT NOT NULL DEFAULT 'execution'
		CHECK(grp IN ('management','execution') AND (level<>'global' OR (project_id IS NULL AND parent_id IS NULL)));
		ALTER TABLE positions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1));
		UPDATE positions SET grp='management' WHERE level IN ('controller','coordinator');`); err != nil {
		return err
	}
	for _, change := range []struct {
		present bool
		sql     string
	}{
		{hasDefault, "UPDATE positions SET grp=default_group WHERE default_group IS NOT NULL; ALTER TABLE positions DROP COLUMN default_group"},
		{hasDimension, "UPDATE positions SET grp='management' WHERE dimension='coordination'; ALTER TABLE positions DROP COLUMN dimension"},
		{hasEmployeeGroup, "ALTER TABLE employees DROP COLUMN grp"},
		{hasPositionArchive, "UPDATE positions SET archived=1 WHERE id IN (SELECT position_id FROM mvp_archived_positions); DROP TABLE mvp_archived_positions"},
	} {
		if change.present {
			if _, err := tx.Exec(change.sql); err != nil {
				return err
			}
		}
	}
	for _, statement := range []string{
		mvpArchiveSchema,
		mvpTeamSchema,
		"ALTER TABLE mvp_cases ADD COLUMN team_id TEXT REFERENCES teams(id)",
		"ALTER TABLE mvp_tasks ADD COLUMN bound_employee_id TEXT REFERENCES employees(id)",
		"CREATE INDEX mvp_cases_by_team ON mvp_cases(team_id,project_id,id)",
	} {
		if _, err := tx.Exec(statement); err != nil {
			return err
		}
	}
	return seedMVPOrganization(tx)
}

func seedMVPOrganization(tx *sql.Tx) error {
	var exists bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM positions WHERE level='global')").Scan(&exists); err != nil || exists {
		return err
	}
	const team = "mvp-team-agile"
	if _, err := tx.Exec("INSERT INTO teams(id,name,description) VALUES(?,?,?)", team, "敏捷软件开发团队",
		"围绕产品目标，以短迭代共同完成设计、开发、验证和交付。"); err != nil {
		return err
	}
	for _, p := range []struct{ slug, name, group, prompt string }{
		{"po", "产品负责人", managementGroup, "维护产品目标和待办列表，按用户价值与依赖明确优先级。把需求写成团队可验证的验收条件，并组织验收、记录结论。将产品取舍同步给项目经理和执行成员，遇到超出授权的范围变更先征求用户决定。"},
		{"scrum", "项目经理（Scrum Master）", managementGroup, "将任务拆成可交付、可验收的分工，排出依赖并派给团队内的执行成员。跟踪进度和阻塞，促成跨岗位协作并向用户同步风险。组织签收和复盘，涉及产品优先级或范围调整时与产品负责人对齐。"},
		{"architect", "架构师", executionGroup, "梳理系统边界、接口和关键依赖，交付可落地的设计与取舍记录。验证高风险假设，明确兼容性、迁移和验证要求。与前后端及测试成员核对接口，向管理组反馈超出授权的架构决策。"},
		{"frontend", "前端开发", executionGroup, "按用户流程和现有设计规范实现界面与交互。交付可运行的改动，并验证关键视口、可访问性和错误状态。与后端核对数据契约，向测试成员说明覆盖路径和已知限制。"},
		{"backend", "后端开发", executionGroup, "按确认的接口与数据边界实现服务逻辑，处理校验、失败和重复请求。交付可运行的改动、必要的迁移及验证结果。与前端核对契约，向测试和运维成员说明数据影响及验证条件。"},
		{"tester", "测试工程师", executionGroup, "把验收条件转成可复现的测试场景，覆盖关键流程和回归风险。报告实际结果、失败证据和未覆盖范围。与开发成员核对复现条件和修复结果，把验收风险交给管理组。"},
		{"devops", "运维工程师（DevOps）", executionGroup, "维护构建、发布与运行环境，按授权核对配置和部署依赖。交付发布验证、监测结果及可执行的回退说明。与开发和测试成员确认版本及环境，需改变生产状态时交管理组确认授权。"},
	} {
		id := "mvp-position-agile-" + p.slug
		if _, err := tx.Exec("INSERT INTO positions(id,level,name,prompt,grp) VALUES(?,'global',?,?,?)", id, p.name, p.prompt, p.group); err != nil {
			return fmt.Errorf("seed position %s: %w", p.slug, err)
		}
		if _, err := tx.Exec("INSERT INTO team_roles VALUES(?,?)", team, id); err != nil {
			return err
		}
	}
	return nil
}
