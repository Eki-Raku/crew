package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
)

// Presence records an archive flag without modifying the legacy rows.
const mvpArchiveSchema = `
CREATE TABLE IF NOT EXISTS mvp_archived_projects (
	project_id TEXT PRIMARY KEY NOT NULL REFERENCES mvp_projects(project_id)
);
CREATE TABLE IF NOT EXISTS mvp_archived_positions (
	position_id TEXT PRIMARY KEY NOT NULL REFERENCES positions(id)
);`

func mvpCheckProjectName(ctx context.Context, tx *sql.Tx, id, name string) error {
	if name == "" {
		return invalid("请输入项目名称。")
	}
	var duplicate bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM mvp_projects m JOIN projects p ON p.id=m.project_id
		WHERE p.id<>? AND p.name=?)`, id, name).Scan(&duplicate)
	if err == nil && duplicate {
		return reject("conflict", "已有同名项目。")
	}
	return err
}

func mvpUpdateProject(ctx context.Context, tx *sql.Tx, p mvpProject, a mvpArgs, fields map[string]json.RawMessage) error {
	name, rename := fields["name"]
	directory, relocate := fields["directory"]
	if !rename && !relocate {
		return invalid("请提供项目名称或工作目录。")
	}
	if string(name) == "null" || string(directory) == "null" {
		return invalid("项目名称和工作目录必须是字符串。")
	}
	if rename {
		a.Name = strings.TrimSpace(a.Name)
		if a.Name == "" || a.Name != p.Name {
			if err := mvpCheckProjectName(ctx, tx, p.ID, a.Name); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE projects SET name=? WHERE id=?", a.Name, p.ID); err != nil {
				return err
			}
		}
	}
	if !relocate {
		return nil
	}
	dir, err := mvpDirectory(a.Directory)
	if err != nil || dir == p.Directory {
		return err
	}
	if err := mvpRequireIdle(ctx, tx, p.ID, "", "项目仍有执行进行中或等待对账，暂不能更改工作目录。"); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE mvp_projects SET directory=? WHERE project_id=?", dir, p.ID); err != nil {
		return err
	}
	roots, _ := json.Marshal([]string{dir})
	_, err = tx.ExecContext(ctx, "UPDATE projects SET roots=? WHERE id=?", string(roots), p.ID)
	return err
}

func mvpRequireIdle(ctx context.Context, tx *sql.Tx, project, employee, message string) error {
	var busy bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM executions WHERE project_id=?
		AND (?='' OR employee_id=?) AND state NOT IN ('exited','failed','stopped'))`,
		project, employee, employee).Scan(&busy)
	if err == nil && busy {
		return reject("conflict", message)
	}
	return err
}

func mvpArchiveProject(ctx context.Context, tx *sql.Tx, project string, archived *bool) error {
	if archived == nil {
		return invalid("请选择归档或恢复项目。")
	}
	if err := mvpRequireIdle(ctx, tx, project, "", "项目仍有执行进行中或等待对账，暂不能归档或恢复。"); err != nil {
		return err
	}
	if *archived {
		_, err := tx.ExecContext(ctx, "INSERT INTO mvp_archived_projects VALUES(?) ON CONFLICT DO NOTHING", project)
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM mvp_archived_projects WHERE project_id=?", project)
	return err
}

func mvpPositionByID(ctx context.Context, tx *sql.Tx, project, position string) (string, bool, error) {
	var name string
	var archived bool
	err := tx.QueryRowContext(ctx, `SELECT p.name,a.position_id IS NOT NULL FROM positions p
		LEFT JOIN mvp_archived_positions a ON a.position_id=p.id WHERE p.project_id=? AND p.id=?`,
		project, position).Scan(&name, &archived)
	return name, archived, noRows(err, "position")
}

func mvpCheckPositionName(ctx context.Context, tx *sql.Tx, project, position, name string) error {
	if name == "" {
		return invalid("请输入岗位名称。")
	}
	var duplicate bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM positions WHERE project_id=? AND id<>? AND name=?)",
		project, position, name).Scan(&duplicate)
	if err == nil && duplicate {
		return reject("conflict", "此项目已有同名岗位。")
	}
	return err
}

func mvpUpdatePosition(ctx context.Context, tx *sql.Tx, a mvpArgs, fields map[string]json.RawMessage) error {
	_, rename := fields["name"]
	group, err := requestedGroup(fields["default_group"], defaultGroupError)
	if err != nil {
		return err
	}
	prompt, err := requestedPositionPrompt(fields["prompt"])
	if err != nil {
		return err
	}
	if !rename && prompt == nil && group == "" {
		return invalid("请提供岗位名称、岗位提示词或默认分组。")
	}
	old, _, err := mvpPositionByID(ctx, tx, a.Project, a.Position)
	if err != nil {
		return err
	}
	name := old
	if rename {
		name = strings.TrimSpace(a.Name)
		if name == "" || name != old {
			if err := mvpCheckPositionName(ctx, tx, a.Project, a.Position, name); err != nil {
				return err
			}
		}
	}
	if name == old && prompt == nil && group == "" {
		return nil
	}
	_, err = tx.ExecContext(ctx, `UPDATE positions SET name=?,prompt=coalesce(?,prompt),
		default_group=coalesce(nullif(?,''),default_group) WHERE id=?`, name, prompt, group, a.Position)
	return err
}

func mvpArchivePosition(ctx context.Context, tx *sql.Tx, a mvpArgs) error {
	if a.Archived == nil {
		return invalid("请选择归档或恢复岗位。")
	}
	if _, _, err := mvpPositionByID(ctx, tx, a.Project, a.Position); err != nil {
		return err
	}
	if *a.Archived {
		var enabled int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM employees WHERE position_id=? AND NOT archived",
			a.Position).Scan(&enabled); err != nil {
			return err
		}
		if enabled != 0 {
			return reject("conflict", fmt.Sprintf("此岗位仍有 %d 名启用员工，请先移岗或停用。", enabled))
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO mvp_archived_positions VALUES(?) ON CONFLICT DO NOTHING", a.Position)
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM mvp_archived_positions WHERE position_id=?", a.Position)
	return err
}
