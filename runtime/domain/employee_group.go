package domain

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

const (
	managementGroup    = "management"
	executionGroup     = "execution"
	positionGroupError = "岗位分组必须是管理组或执行组。"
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
