package domain

import (
	"database/sql"
	"encoding/json"
	"strings"
)

const (
	positionCoordination = "coordination"
	positionExecution    = "execution"
	positionDimensionErr = "岗位维度只能是 管理协调 或 控制执行。"
)

func defaultPositionDimension(name string, coordinator bool) string {
	if coordinator {
		return positionCoordination
	}
	name = strings.ToLower(strings.TrimSpace(name))
	for _, marker := range []string{"项目经理", "项目管理", "pmo", "协调", "调度", "总控", "主控", "项目主管"} {
		if strings.Contains(name, marker) {
			return positionCoordination
		}
	}
	return positionExecution
}

func requestedPositionDimension(raw json.RawMessage) (string, error) {
	if raw == nil {
		return "", nil
	}
	var dimension string
	if err := json.Unmarshal(raw, &dimension); err != nil ||
		(dimension != positionCoordination && dimension != positionExecution) {
		return "", invalid(positionDimensionErr)
	}
	return dimension, nil
}

func migratePositionDimensions(tx *sql.Tx) error {
	var exists bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('positions') WHERE name='dimension')`).Scan(&exists); err != nil || exists {
		return err
	}
	if _, err := tx.Exec(`ALTER TABLE positions ADD COLUMN dimension TEXT
		CHECK(dimension IS NULL OR (project_id IS NOT NULL AND dimension IN ('coordination','execution')))`); err != nil {
		return err
	}
	// Match the team view's existing manager marker as well as the legacy
	// project coordinator level. The workspace controller has no project.
	rows, err := tx.Query(`SELECT p.id,p.name,p.level='coordinator' OR EXISTS(
		SELECT 1 FROM mvp_cases c JOIN employees e ON e.id=c.manager_id
		WHERE c.project_id=p.project_id AND e.position_id=p.id)
		FROM positions p WHERE p.project_id IS NOT NULL`)
	if err != nil {
		return err
	}
	defer rows.Close()
	type backfill struct{ id, dimension string }
	var pending []backfill
	for rows.Next() {
		var id, name string
		var coordinator bool
		if err := rows.Scan(&id, &name, &coordinator); err != nil {
			return err
		}
		pending = append(pending, backfill{id, defaultPositionDimension(name, coordinator)})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, p := range pending {
		if _, err := tx.Exec("UPDATE positions SET dimension=? WHERE id=?", p.dimension, p.id); err != nil {
			return err
		}
	}
	return nil
}
