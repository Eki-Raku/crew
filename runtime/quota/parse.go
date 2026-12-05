package quota

import (
	"encoding/json"
	"regexp"
	"sort"
	"strconv"
	"strings"

	q "crew.local/runtime/internal/quotareading"
)

// Claude subscription window shapes adapted from CC Switch (MIT),
// src-tauri/src/services/subscription.rs and services/claude_account/usage.rs.
func claudeWindows(raw []byte) []q.Window {
	var object map[string]json.RawMessage
	if json.Unmarshal(raw, &object) != nil {
		return nil
	}
	type utilization struct {
		Used  *float64 `json:"utilization"`
		Reset string   `json:"resets_at"`
	}
	readings := map[string]q.Window{}
	for _, id := range []string{"five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_fable"} {
		var w utilization
		if json.Unmarshal(object[id], &w) == nil && q.Fraction(w.Used, 100) {
			readings[id] = q.Used(id, "", *w.Used, 100, q.ResetText(w.Reset))
		}
	}
	var limits []struct {
		Kind, Group string
		Used        *float64 `json:"percent"`
		Reset       string   `json:"resets_at"`
		Scope       struct {
			Surface *json.RawMessage
			Model   struct {
				DisplayName string `json:"display_name"`
			}
		}
	}
	_ = json.Unmarshal(object["limits"], &limits)
	scoped := map[string]bool{}
	for _, limit := range limits {
		if limit.Kind != "weekly_scoped" || limit.Group != "weekly" || limit.Scope.Surface != nil || !q.Fraction(limit.Used, 100) {
			continue
		}
		model := strings.ToLower(strings.TrimSpace(limit.Scope.Model.DisplayName))
		switch model {
		case "opus", "sonnet", "fable":
			id := "seven_day_" + model
			if !scoped[id] {
				readings[id] = q.Used(id, "", *limit.Used, 100, q.ResetText(limit.Reset))
				scoped[id] = true
			}
		}
	}
	out := make([]q.Window, 0, len(readings))
	for _, w := range readings {
		out = append(out, w)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

type agyBucket struct {
	Name, ModelID string
	Window        json.RawMessage
	Remaining     *float64 `json:"remainingFraction"`
	RemainingCLI  *float64 `json:"remaining_fraction"`
	Reset         string   `json:"resetTime"`
	ResetCLI      string   `json:"reset_time"`
	WindowMinutes int64    `json:"windowMinutes"`
	Disabled      bool
}

type agyGroup struct {
	ID, Name, DisplayName string
	Disabled              bool
	Buckets               []agyBucket
}

var displayName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9 ._()/-]{0,95}$`)

// Code Assist project response shapes are adapted from CC Switch (MIT),
// services/subscription.rs. Crew uses Antigravity's grouped summary endpoint.
func codeAssistProject(raw json.RawMessage) string {
	var id string
	if json.Unmarshal(raw, &id) == nil {
		return id
	}
	var object struct{ ID, ProjectID string }
	if json.Unmarshal(raw, &object) == nil {
		if object.ID != "" {
			return object.ID
		}
		return object.ProjectID
	}
	return ""
}

func agyWindows(groups []agyGroup) []q.Window {
	var out []q.Window
	seen := map[[2]string]bool{}
	for _, group := range groups {
		if group.Disabled {
			continue
		}
		name := first(group.Name, group.DisplayName, group.ID)
		if !displayName.MatchString(name) {
			continue
		}
		for _, bucket := range group.Buckets {
			remaining, reset := bucket.Remaining, bucket.Reset
			if remaining == nil {
				remaining = bucket.RemainingCLI
			}
			if reset == "" {
				reset = bucket.ResetCLI
			}
			if bucket.Disabled || !q.Fraction(remaining, 1) {
				continue
			}
			id := agyWindowID(bucket)
			key := [2]string{name, id}
			if !displayName.MatchString(id) || seen[key] {
				continue
			}
			seen[key] = true
			w := q.Remaining(id, name, *remaining, q.ResetText(reset))
			if displayName.MatchString(bucket.Name) {
				w.Label = bucket.Name
			}
			out = append(out, w)
		}
	}
	return out
}

func agyWindowID(b agyBucket) string {
	var name string
	var duration struct{ DurationMinutes, Minutes, DurationSeconds int64 }
	seconds := int64(0)
	switch {
	case json.Unmarshal(b.Window, &name) == nil && name != "":
		if minutes, err := strconv.ParseInt(name, 10, 32); err == nil && minutes > 0 {
			seconds = minutes * 60
		}
	case json.Unmarshal(b.Window, &duration) == nil && len(b.Window) > 0:
		minutes := max(duration.DurationMinutes, duration.Minutes)
		if minutes > 0 && minutes <= 525600 {
			seconds = minutes * 60
		}
		if duration.DurationSeconds > 0 {
			seconds = duration.DurationSeconds
		}
	default:
		var minutes int64
		if json.Unmarshal(b.Window, &minutes) == nil && minutes > 0 && minutes <= 525600 {
			seconds = minutes * 60
		}
	}
	if b.WindowMinutes > 0 && b.WindowMinutes <= 525600 {
		seconds = b.WindowMinutes * 60
	}
	if name == "" {
		name = b.Name
		if name == "" {
			name = b.ModelID
		}
	}
	return q.NamedDuration(name, seconds)
}
