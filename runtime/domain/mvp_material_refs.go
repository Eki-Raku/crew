package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

const mvpMaterialRefsSchema = `
CREATE TABLE IF NOT EXISTS mvp_task_material_sets(
 project_id TEXT NOT NULL,task_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 PRIMARY KEY(project_id,task_id),
 FOREIGN KEY(project_id,task_id) REFERENCES mvp_tasks(project_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS mvp_task_material_refs(
 project_id TEXT NOT NULL,task_id TEXT NOT NULL,ordinal INTEGER NOT NULL,
 material_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 PRIMARY KEY(project_id,task_id,material_id),UNIQUE(project_id,task_id,ordinal),
 FOREIGN KEY(project_id,task_id) REFERENCES mvp_task_material_sets(project_id,task_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mvp_task_material_lookup ON mvp_task_material_refs(project_id,material_id,revision,task_id);
CREATE TABLE IF NOT EXISTS mvp_execution_material_refs(
 project_id TEXT NOT NULL,task_id TEXT NOT NULL,execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
 material_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 PRIMARY KEY(execution_id,material_id),
 FOREIGN KEY(project_id,task_id) REFERENCES mvp_tasks(project_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mvp_execution_material_lookup ON mvp_execution_material_refs(project_id,material_id,revision,task_id);
`

const (
	mvpTaskMaxMaterials     = 8
	mvpTaskMaxMaterialBytes = 64 * 1024
)

type mvpMaterialPin struct {
	MaterialID string `json:"material_id"`
	Revision   int    `json:"revision"`
}

type mvpFrozenMaterial struct {
	mvpMaterialPin
	Title    string `json:"title"`
	Markdown string `json:"markdown"`
	Digest   string `json:"digest"`
}

type mvpTaskMaterialSnapshot struct {
	Revision   int                 `json:"revision"`
	References []mvpFrozenMaterial `json:"references"`
}

type mvpMaterialReferenceView struct {
	mvpFrozenMaterial
	CurrentRevision int  `json:"current_revision"`
	Archived        bool `json:"archived"`
}

func mvpReferenceOperation(ctx context.Context, tx *sql.Tx, p mvpProject, op string, raw json.RawMessage) (any, error) {
	switch op {
	case "task.materials.set":
		var a struct {
			Project    string           `json:"project_id"`
			Task       string           `json:"task_id"`
			Expected   int              `json:"expected_revision"`
			References []mvpMaterialPin `json:"references"`
		}
		if err := decode(raw, &a); err != nil {
			return nil, err
		}
		if err := mvpRequireMaterialTask(ctx, tx, p.ID, a.Task); err != nil {
			return nil, err
		}
		return mvpSetTaskMaterials(ctx, tx, p.ID, a.Task, a.Expected, a.References)
	case "task.materials.read":
		var a struct {
			Project string `json:"project_id"`
			Task    string `json:"task_id"`
			Run     string `json:"execution_id,omitempty"`
		}
		if err := decode(raw, &a); err != nil {
			return nil, err
		}
		if err := mvpRequireMaterialTask(ctx, tx, p.ID, a.Task); err != nil {
			return nil, err
		}
		return mvpReadTaskMaterials(ctx, tx, p.ID, a.Task, a.Run)
	case "material.references":
		var a struct {
			Project  string          `json:"project_id"`
			Material string          `json:"material_id"`
			Revision json.RawMessage `json:"revision,omitempty"`
			Limit    int             `json:"limit,omitempty"`
			Offset   int             `json:"offset,omitempty"`
		}
		a.Limit = 50
		if err := decode(raw, &a); err != nil {
			return nil, err
		}
		var version int
		if a.Revision != nil && (json.Unmarshal(a.Revision, &version) != nil || version < 1) {
			return nil, invalid("资料版本必须是正整数。")
		}
		return mvpFindMaterialReferences(ctx, tx, p.ID, a.Material, version, a.Limit, a.Offset)
	default:
		return nil, invalid("未知的任务资料操作。")
	}
}

// Private manager-turn tasks must not become user-editable reference targets.
func mvpRequireMaterialTask(ctx context.Context, tx *sql.Tx, project, task string) error {
	var id string
	err := tx.QueryRowContext(ctx, `SELECT t.id FROM mvp_tasks t WHERE t.project_id=? AND t.id=?
		AND t.bound_employee_id IS NOT NULL AND `+mvpPublicTask, project, task).Scan(&id)
	return noRows(err, "task")
}

func mvpTaskMaterialPins(ctx context.Context, tx *sql.Tx, project, task string) (int, []mvpMaterialPin, error) {
	var revision int
	err := tx.QueryRowContext(ctx, `SELECT revision FROM mvp_task_material_sets WHERE project_id=? AND task_id=?`, project, task).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil, nil
	}
	if err != nil {
		return 0, nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT material_id,revision FROM mvp_task_material_refs WHERE project_id=? AND task_id=? ORDER BY ordinal`, project, task)
	if err != nil {
		return 0, nil, err
	}
	defer rows.Close()
	var pins []mvpMaterialPin
	for rows.Next() {
		var pin mvpMaterialPin
		if err := rows.Scan(&pin.MaterialID, &pin.Revision); err != nil {
			return 0, nil, err
		}
		pins = append(pins, pin)
	}
	return revision, pins, rows.Err()
}

func mvpResolveMaterialPins(ctx context.Context, tx *sql.Tx, project string, pins []mvpMaterialPin) ([]mvpFrozenMaterial, error) {
	if len(pins) > mvpTaskMaxMaterials {
		return nil, invalid("每个任务最多引用 8 份资料。")
	}
	items := make([]mvpFrozenMaterial, 0, len(pins))
	seen := make(map[string]bool, len(pins))
	total := 0
	for _, pin := range pins {
		if pin.MaterialID == "" || pin.Revision <= 0 || seen[pin.MaterialID] {
			return nil, invalid("任务资料须使用不同的资料主键及有效版本。")
		}
		seen[pin.MaterialID] = true
		version, err := mvpMaterialVersion(ctx, tx, project, pin.MaterialID, pin.Revision)
		if err != nil {
			return nil, err
		}
		total += len(version.Markdown)
		if total > mvpTaskMaxMaterialBytes {
			return nil, invalid("任务引用的资料正文合计不能超过 64 KiB。")
		}
		items = append(items, mvpFrozenMaterial{mvpMaterialPin: pin, Title: version.Title, Markdown: version.Markdown, Digest: version.Digest})
	}
	return items, nil
}

func mvpSetTaskMaterials(ctx context.Context, tx *sql.Tx, project, task string, expected int, pins []mvpMaterialPin) (any, error) {
	if expected < 0 {
		return nil, invalid("任务资料引用集版本无效。")
	}
	revision, old, err := mvpTaskMaterialPins(ctx, tx, project, task)
	if err != nil {
		return nil, err
	}
	if expected != revision {
		return nil, reject("conflict", "任务引用的资料已调整，请刷新后再保存。")
	}
	if _, err = mvpResolveMaterialPins(ctx, tx, project, pins); err != nil {
		return nil, err
	}
	previous := make(map[mvpMaterialPin]bool, len(old))
	for _, pin := range old {
		previous[pin] = true
	}
	for _, pin := range pins {
		if previous[pin] {
			continue
		}
		_, archived, err := mvpMaterialHead(ctx, tx, project, pin.MaterialID)
		if err != nil {
			return nil, err
		}
		if archived {
			return nil, reject("conflict", "已归档资料只能保留原有引用。")
		}
	}
	// All writers share an immediate SQLite transaction; the conditional update
	// also explicitly fences the expected set revision at the write boundary.
	result, err := tx.ExecContext(ctx, `INSERT INTO mvp_task_material_sets(project_id,task_id,revision) VALUES(?,?,?)
		ON CONFLICT(project_id,task_id) DO UPDATE SET revision=excluded.revision WHERE mvp_task_material_sets.revision=?`, project, task, expected+1, expected)
	if err != nil {
		return nil, err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return nil, err
	}
	if n != 1 {
		return nil, reject("conflict", "任务引用的资料已调整，请刷新后再保存。")
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM mvp_task_material_refs WHERE project_id=? AND task_id=?", project, task); err != nil {
		return nil, err
	}
	for i, pin := range pins {
		if _, err = tx.ExecContext(ctx, "INSERT INTO mvp_task_material_refs(project_id,task_id,ordinal,material_id,revision) VALUES(?,?,?,?,?)", project, task, i, pin.MaterialID, pin.Revision); err != nil {
			return nil, err
		}
	}
	return object{"project_id": project, "task_id": task, "revision": expected + 1}, nil
}

func mvpReadTaskMaterials(ctx context.Context, tx *sql.Tx, project, task, run string) (any, error) {
	var snapshot mvpTaskMaterialSnapshot
	var memory []mvpPublishedMemory
	if run == "" {
		revision, pins, err := mvpTaskMaterialPins(ctx, tx, project, task)
		if err != nil {
			return nil, err
		}
		snapshot.Revision = revision
		snapshot.References, err = mvpResolveMaterialPins(ctx, tx, project, pins)
		if err != nil {
			return nil, err
		}
	} else {
		var raw, frozenMemory []byte
		if err := tx.QueryRowContext(ctx, `SELECT coalesce(json_extract(intent,'$.MVPTaskMaterials'),'{}'),
			coalesce(json_extract(intent,'$.project_memory'),'[]') FROM executions
			WHERE project_id=? AND task_id=? AND id=?`, project, task, run).Scan(&raw, &frozenMemory); err != nil {
			return nil, noRows(err, "execution")
		}
		if err := json.Unmarshal(raw, &snapshot); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(frozenMemory, &memory); err != nil {
			return nil, err
		}
	}
	items := make([]mvpMaterialReferenceView, 0, len(snapshot.References))
	for _, v := range snapshot.References {
		current, archived, err := mvpMaterialHead(ctx, tx, project, v.MaterialID)
		if err != nil {
			return nil, err
		}
		items = append(items, mvpMaterialReferenceView{mvpFrozenMaterial: v, CurrentRevision: current, Archived: archived})
	}
	out := object{"project_id": project, "task_id": task, "revision": snapshot.Revision, "references": items}
	if run != "" {
		out["execution_id"] = run
		out["project_memory"] = memory
	}
	return out, nil
}

func mvpFindMaterialReferences(ctx context.Context, tx *sql.Tx, project, material string, version, limit, offset int) (any, error) {
	if limit < 1 || limit > 100 || offset < 0 {
		return nil, invalid("资料反查的分页范围无效。")
	}
	current, archived, err := mvpMaterialHead(ctx, tx, project, material)
	if err != nil {
		return nil, err
	}
	if version > current {
		return nil, noRows(sql.ErrNoRows, "material revision")
	}
	rows, err := tx.QueryContext(ctx, `SELECT r.kind,r.task_id,t.title,r.revision,r.execution_id FROM (
		SELECT 'current' kind,project_id,task_id,revision,'' execution_id FROM mvp_task_material_refs
		WHERE project_id=?1 AND material_id=?2 AND (?3=0 OR revision=?3)
		UNION ALL
		SELECT 'execution',project_id,task_id,revision,execution_id FROM mvp_execution_material_refs
		WHERE project_id=?1 AND material_id=?2 AND (?3=0 OR revision=?3)
	) r JOIN mvp_tasks t ON t.project_id=r.project_id AND t.id=r.task_id
	ORDER BY r.kind,r.task_id,r.execution_id LIMIT ?4 OFFSET ?5`, project, material, version, limit+1, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []object{}
	out := object{"project_id": project, "material_id": material, "current_revision": current, "archived": archived}
	for rows.Next() {
		var kind, task, title, run string
		var revision int
		if err := rows.Scan(&kind, &task, &title, &revision, &run); err != nil {
			return nil, err
		}
		if len(items) == limit {
			out["next_offset"] = offset + limit
			break
		}
		item := object{"kind": kind, "task_id": task, "task_title": title, "revision": revision}
		if run != "" {
			item["execution_id"] = run
		}
		items = append(items, item)
	}
	out["references"] = items
	return out, rows.Err()
}

// Freeze exactly the pins of this task, regardless of its current employee.
func mvpFreezeTaskMaterials(ctx context.Context, tx *sql.Tx, d *DispatchIntent) error {
	revision, pins, err := mvpTaskMaterialPins(ctx, tx, d.ProjectID, d.TaskID)
	if err != nil || revision == 0 {
		return err
	}
	items, err := mvpResolveMaterialPins(ctx, tx, d.ProjectID, pins)
	if err != nil {
		return err
	}
	d.MVPTaskMaterials = &mvpTaskMaterialSnapshot{Revision: revision, References: items}
	if len(items) > 0 {
		var prompt strings.Builder
		prompt.WriteString("\n\n本次任务引用的项目资料（固定版本原文）：")
		for _, v := range items {
			fmt.Fprintf(&prompt, "\n\n%s · %s · 第 %d 版\n%s", v.Title, v.MaterialID, v.Revision, v.Markdown)
		}
		d.Instructions += prompt.String()
	}
	return nil
}
