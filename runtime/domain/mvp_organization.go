package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
)

// Presence records an archive flag without modifying the legacy rows.
const mvpArchiveSchema = `
CREATE TABLE IF NOT EXISTS mvp_archived_projects (
	project_id TEXT PRIMARY KEY NOT NULL REFERENCES mvp_projects(project_id)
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
