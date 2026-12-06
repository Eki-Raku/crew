package domain

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
)

type object = map[string]any

// Incoming records are closed objects. Go's default decoder accepts absent fields,
// case-insensitive field names and null scalars, all of which change command meaning.
func decode(raw json.RawMessage, dst any) error {
	if err := checkShape(raw, reflect.TypeOf(dst).Elem()); err != nil {
		return invalid(err.Error())
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return invalid(err.Error())
	}
	return nil
}

func checkShape(raw json.RawMessage, t reflect.Type) error {
	if t.Kind() == reflect.Pointer {
		if string(raw) == "null" {
			return nil
		}
		return checkShape(raw, t.Elem())
	}
	if string(raw) == "null" {
		return fmt.Errorf("unexpected null for %s", t)
	}
	if t == reflect.TypeOf(json.RawMessage{}) {
		return nil
	}
	switch t.Kind() {
	case reflect.Struct:
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			return err
		}
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			name, option, _ := strings.Cut(f.Tag.Get("json"), ",")
			value, ok := fields[name]
			if !ok && option == "omitempty" {
				continue
			}
			if !ok {
				return fmt.Errorf("missing field %s", name)
			}
			if err := checkShape(value, f.Type); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			delete(fields, name)
		}
		if len(fields) > 0 {
			return fmt.Errorf("unexpected field in %s", t)
		}
	case reflect.Slice:
		var items []json.RawMessage
		if err := json.Unmarshal(raw, &items); err != nil {
			return err
		}
		for _, item := range items {
			if err := checkShape(item, t.Elem()); err != nil {
				return err
			}
		}
	case reflect.String:
		var value string
		if err := json.Unmarshal(raw, &value); err != nil {
			return err
		}
		if value == "" {
			return fmt.Errorf("empty string")
		}
	}
	return nil
}

type settings struct {
	Quota  string `json:"quota_policy"`
	Upload bool   `json:"allow_project_git_upload"`
}

type config struct {
	Revision  int    `json:"revision"`
	Model     string `json:"model"`
	Harness   string `json:"harness"`
	ChannelID string `json:"channel_id"`
	Duty      string `json:"duty_prompt"`
	Effort    string `json:"effort,omitempty"`
}

type source struct {
	Kind string `json:"kind"`
	Ref  string `json:"ref"`
}

type channelArgs struct {
	ID             string `json:"channel_id"`
	App            string `json:"app_id"`
	Kind           string `json:"kind"`
	Ref            string `json:"credential_ref"`
	Enabled        bool   `json:"enabled"`
	CandidateScope string `json:"candidate_scope,omitempty"`
	ModelValue     string `json:"model_value,omitempty"`
}

func channelInput(raw json.RawMessage) (channelArgs, error) {
	var a channelArgs
	if err := decode(raw, &a); err != nil {
		return a, err
	}
	if !slices.Contains([]string{"codex", "antigravity", "claude", "grokbot"}, a.App) ||
		!slices.Contains([]string{"subscription", "relay", "api"}, a.Kind) {
		return a, invalid("Unknown application or channel kind.")
	}
	return a, a.validateSelection()
}

func (a channelArgs) validateSelection() error {
	if a.App == "claude" {
		if a.Kind != "subscription" && a.Ref != "claude-profile:"+a.Kind {
			return invalid("Claude API and relay require the matching native profile reference.")
		}
		if a.Kind == "subscription" && strings.HasPrefix(a.Ref, "claude-profile:") {
			return invalid("Choose the matching native Claude channel kind.")
		}
		if a.CandidateScope == "" && a.ModelValue == "" {
			return reject("unavailable", "candidate_selection_required")
		}
		if strings.TrimSpace(a.CandidateScope) == "" || strings.TrimSpace(a.ModelValue) == "" {
			return invalid("Claude model verification requires both candidate_scope and model_value.")
		}
	} else if a.CandidateScope != "" || a.ModelValue != "" {
		return invalid("Model selection is only supported for a Claude channel.")
	}
	return nil
}

type employeeArgs struct {
	ProjectID    string `json:"project_id,omitempty"`
	ID           string `json:"employee_id"`
	PositionID   string `json:"position_id"`
	Name         string `json:"name"`
	Config       config `json:"config"`
	Confirmation source `json:"confirmation"`
	Group        string `json:"group,omitempty"`
}

type positionArgs struct {
	ID           string          `json:"id"`
	ProjectID    string          `json:"project_id"`
	ParentID     string          `json:"parent_id"`
	Level        string          `json:"level"`
	Name         string          `json:"name"`
	Prompt       string          `json:"prompt,omitempty"`
	DefaultGroup json.RawMessage `json:"default_group,omitempty"`
}
type projectArgs struct {
	ID           string         `json:"project_id"`
	Kind         string         `json:"kind"`
	Name         string         `json:"name"`
	Mode         string         `json:"work_mode"`
	Roots        []string       `json:"roots"`
	Positions    []positionArgs `json:"positions"`
	Confirmation source         `json:"confirmation"`
}
