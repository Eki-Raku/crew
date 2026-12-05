// Package quotareading normalizes display-only vendor quota windows.
package quotareading

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"time"
)

type Window struct {
	ID, Label, Group string
	Remaining        float64
	Reset            *time.Time
}

func DurationID(seconds int64) string {
	switch seconds {
	case 18000:
		return "five_hour"
	case 604800:
		return "seven_day"
	case 2592000:
		return "30_day"
	default:
		return strconv.FormatInt(seconds, 10) + "s"
	}
}

func Fraction(value *float64, scale float64) bool {
	return value != nil && !math.IsNaN(*value) && !math.IsInf(*value, 0) && *value >= 0 && *value <= scale
}

func ResetUnix(sec int64) *time.Time {
	if sec <= 0 || sec >= 253402300800 {
		return nil
	}
	t := time.Unix(sec, 0).UTC()
	return &t
}

func ResetText(raw string) *time.Time {
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil || t.Year() < 1970 || t.Unix() <= 0 {
		return nil
	}
	t = t.UTC()
	return &t
}

func Used(id, group string, used, scale float64, reset *time.Time) Window {
	w := Remaining(id, group, 1-used/scale, reset)
	if used != 0 {
		w.Reset = reset
	}
	return w
}

func Remaining(id, group string, remaining float64, reset *time.Time) Window {
	// Providers can report a moving placeholder reset before a window starts.
	if remaining == 1 {
		reset = nil
	}
	return Window{ID: id, Label: id, Group: group, Remaining: remaining, Reset: reset}
}

type codexWindow struct {
	Used         *float64 `json:"used_percent"`
	UsedApp      *float64 `json:"usedPercent"`
	Seconds      int64    `json:"limit_window_seconds"`
	Minutes      int64    `json:"window_minutes"`
	MinutesApp   int64    `json:"windowDurationMins"`
	ResetWeb     int64    `json:"reset_at"`
	ResetRollout int64    `json:"resets_at"`
	ResetApp     int64    `json:"resetsAt"`
}
type codexWindows struct {
	Primary, Secondary *codexWindow
	PrimaryWeb         *codexWindow `json:"primary_window"`
	SecondaryWeb       *codexWindow `json:"secondary_window"`
}

// Codex window fields and duration classification adapted from CC Switch
// (MIT), src-tauri/src/services/subscription.rs. CLI variants use minutes.
func Codex(raw []byte) []Window {
	var reply codexWindows
	if json.Unmarshal(raw, &reply) != nil {
		return nil
	}
	var out []Window
	seen := map[string]bool{}
	for _, w := range []*codexWindow{reply.PrimaryWeb, reply.SecondaryWeb, reply.Primary, reply.Secondary} {
		if w == nil {
			continue
		}
		used, seconds, reset := w.Used, w.Seconds, w.ResetWeb
		if used == nil {
			used = w.UsedApp
		}
		if seconds == 0 && w.Minutes > 0 && w.Minutes <= 525600 {
			seconds = w.Minutes * 60
		}
		if seconds == 0 && w.MinutesApp > 0 && w.MinutesApp <= 525600 {
			seconds = w.MinutesApp * 60
		}
		if reset == 0 {
			reset = max(w.ResetRollout, w.ResetApp)
		}
		if !Fraction(used, 100) || seconds <= 0 {
			continue
		}
		id := DurationID(seconds)
		if !seen[id] {
			seen[id] = true
			out = append(out, Used(id, "", *used, 100, ResetUnix(reset)))
		}
	}
	return out
}

func ClaudeStream(raw []byte, native string) []Window {
	type usage struct {
		Used  *float64 `json:"utilization"`
		Reset int64    `json:"resetsAt"`
	}
	var event struct {
		Type    string
		Session string           `json:"session_id"`
		Parent  *string          `json:"parent_tool_use_id"`
		Windows map[string]usage `json:"unifiedWindows"`
		Info    struct {
			Windows map[string]usage `json:"unifiedWindows"`
		} `json:"rate_limit_info"`
	}
	if json.Unmarshal(raw, &event) != nil || event.Type != "rate_limit_event" ||
		event.Parent != nil || native == "" || event.Session != "" && event.Session != native {
		return nil
	}
	windows := event.Info.Windows
	if windows == nil {
		windows = event.Windows
	}
	var out []Window
	for _, id := range []string{"five_hour", "seven_day"} {
		if w, ok := windows[id]; ok && Fraction(w.Used, 1) {
			out = append(out, Used(id, "", *w.Used, 1, ResetUnix(w.Reset)))
		}
	}
	return out
}

func NamedDuration(name string, seconds int64) string {
	if seconds > 0 {
		return DurationID(seconds)
	}
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "5h", "5 hours", "5 hour", "5-hour", "five_hour", "five_hours", "5_hour", "window_5_hour", "300", "300m", "18000s":
		return "five_hour"
	case "7d", "7 days", "7 day", "7-day", "weekly", "seven_day", "seven_days", "7_day", "window_7_day", "10080", "10080m", "604800s":
		return "seven_day"
	default:
		return name
	}
}

type TimedWindow struct {
	At     time.Time
	Window Window
}
