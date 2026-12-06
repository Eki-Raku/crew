package domain

import (
	"context"
	"database/sql"
)

// Version 17 records when a task book was created and last changed, so the
// project task list and Home can show real times instead of "unknown".
// Rows written before v17 keep empty times and are reported as null.
func upgradeCaseTimesV17(tx *sql.Tx) error {
	var present bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_table_info('mvp_cases') WHERE name='updated_at')").Scan(&present); err != nil || present {
		return err
	}
	_, err := tx.Exec(`ALTER TABLE mvp_cases ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
		ALTER TABLE mvp_cases ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`)
	return err
}

// mvpTouchCase records a change to the task book at the current instant.
func mvpTouchCase(ctx context.Context, tx *sql.Tx, project, id string) error {
	_, err := tx.ExecContext(ctx, "UPDATE mvp_cases SET updated_at=? WHERE project_id=? AND id=?", utcNow(), project, id)
	return err
}

func mvpCaseTime(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}
