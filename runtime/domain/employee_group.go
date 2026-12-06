package domain

import (
	"database/sql"
	"encoding/json"
	"strings"
	"unicode/utf8"
)

const (
	managementGroup    = "management"
	executionGroup     = "execution"
	defaultGroupError  = "默认分组只能是 管理组 或 执行组。"
	employeeGroupError = "所属分组只能是 管理组 或 执行组。"
)

func validEmployeeGroup(group string) bool {
	return group == managementGroup || group == executionGroup
}

func requestedGroup(raw json.RawMessage, message string) (string, error) {
	if raw == nil {
		return "", nil
	}
	var group string
	if err := json.Unmarshal(raw, &group); err != nil || !validEmployeeGroup(group) {
		return "", invalid(message)
	}
	return group, nil
}

func requestedPositionPrompt(raw json.RawMessage) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	var value *string
	if err := json.Unmarshal(raw, &value); err != nil || value == nil {
		return nil, invalid("岗位提示词必须是文本。")
	}
	prompt, err := cleanPositionPrompt(*value)
	return &prompt, err
}

func cleanPositionPrompt(value string) (string, error) {
	prompt := strings.TrimSpace(value)
	if utf8.RuneCountInString(prompt) > 8000 {
		return "", invalid("岗位提示词最多 8000 个字符。")
	}
	return prompt, nil
}

// EffectiveDuty joins the position prompt and the employee's own work instructions.
func EffectiveDuty(prompt, instructions string) string {
	if prompt == "" {
		return instructions
	}
	if instructions == "" {
		return prompt
	}
	return prompt + "\n\n" + instructions
}

func migrateEmployeeGroups(tx *sql.Tx) error {
	var migrated bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('positions') WHERE name='default_group')`).Scan(&migrated); err != nil || migrated {
		return err
	}
	if _, err := tx.Exec(`ALTER TABLE positions ADD COLUMN prompt TEXT NOT NULL DEFAULT '' CHECK(length(prompt)<=8000);
		ALTER TABLE positions ADD COLUMN default_group TEXT DEFAULT 'execution'
			CHECK((project_id IS NULL OR default_group IS NOT NULL) AND (default_group IS NULL OR default_group IN ('management','execution')));
		ALTER TABLE employees ADD COLUMN grp TEXT NOT NULL DEFAULT 'execution' CHECK(grp IN ('management','execution'));`); err != nil {
		return err
	}
	var hasDimension bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('positions') WHERE name='dimension')`).Scan(&hasDimension); err != nil {
		return err
	}
	if hasDimension {
		if _, err := tx.Exec(`UPDATE positions SET default_group='management' WHERE project_id IS NOT NULL AND dimension='coordination';
			UPDATE employees SET grp='management' WHERE position_id IN (SELECT id FROM positions WHERE default_group='management');
			ALTER TABLE positions DROP COLUMN dimension;`); err != nil {
			return err
		}
	}
	_, err := tx.Exec(`UPDATE positions SET default_group=NULL WHERE project_id IS NULL;
		UPDATE employees SET grp='management' WHERE position_id IN (SELECT id FROM positions WHERE project_id IS NULL);`)
	return err
}
