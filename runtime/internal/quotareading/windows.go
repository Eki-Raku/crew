// Package quotareading normalizes display-only vendor quota windows.
package quotareading

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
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
	Primary      json.RawMessage `json:"primary"`
	Secondary    json.RawMessage `json:"secondary"`
	PrimaryWeb   json.RawMessage `json:"primary_window"`
	SecondaryWeb json.RawMessage `json:"secondary_window"`
	LimitID      string          `json:"limit_id"`
	LimitIDApp   string          `json:"limitId"`
}

var codexLabel = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9 ._()/+-]{0,95}$`)

// Codex normalizes subscription web, app-server and rollout rate limits.
// Each named bucket has its own windows, even when durations coincide.
func Codex(raw []byte) []Window {
	var envelope map[string]json.RawMessage
	if json.Unmarshal(raw, &envelope) != nil {
		return nil
	}
	var out []Window
	seen := map[[2]string]bool{}
	appendBucket := func(raw json.RawMessage, name string) {
		var bucket codexWindows
		if json.Unmarshal(raw, &bucket) != nil {
			return
		}
		if name == "" {
			name = firstNonempty(bucket.LimitID, bucket.LimitIDApp)
		}
		if name == "codex" {
			name = ""
		}
		if name != "" && !codexLabel.MatchString(name) {
			digest := sha256.Sum256([]byte(name))
			name = fmt.Sprintf("limit-%x", digest[:8])
		}
		for _, item := range []json.RawMessage{bucket.PrimaryWeb, bucket.SecondaryWeb, bucket.Primary, bucket.Secondary} {
			window, ok := decodeCodexWindow(item, name)
			key := [2]string{window.ID, window.Group}
			if ok && !seen[key] {
				seen[key] = true
				out = append(out, window)
			}
		}
	}
	appendBucket(raw, "")
	appendBucket(envelope["rate_limit"], "")
	appendBucket(envelope["rateLimits"], "")

	var additional []json.RawMessage
	_ = json.Unmarshal(envelope["additional_rate_limits"], &additional)
	for _, raw := range additional {
		var bucket struct {
			ID      string          `json:"limit_id"`
			Feature string          `json:"metered_feature"`
			Name    string          `json:"limit_name"`
			Rate    json.RawMessage `json:"rate_limit"`
		}
		if json.Unmarshal(raw, &bucket) == nil {
			appendBucket(bucket.Rate, firstNonempty(bucket.ID, bucket.Feature, bucket.Name))
		}
	}
	var named map[string]json.RawMessage
	_ = json.Unmarshal(envelope["rateLimitsByLimitId"], &named)
	// Web responses can also carry separate named *_rate_limit objects.
	top := make([]string, 0, len(envelope))
	for name := range envelope {
		if _, ok := strings.CutSuffix(name, "_rate_limit"); ok {
			top = append(top, name)
		}
	}
	sort.Strings(top)
	for _, name := range top {
		appendBucket(envelope[name], strings.TrimSuffix(name, "_rate_limit"))
	}
	names := make([]string, 0, len(named))
	for name := range named {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		appendBucket(named[name], name)
	}
	return out
}

func firstNonempty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

func decodeCodexWindow(raw json.RawMessage, name string) (Window, bool) {
	var w codexWindow
	if json.Unmarshal(raw, &w) != nil {
		return Window{}, false
	}
	used := w.Used
	if used == nil {
		used = w.UsedApp
	}
	seconds := w.Seconds
	if seconds == 0 {
		minutes := w.Minutes
		if minutes == 0 {
			minutes = w.MinutesApp
		}
		if minutes > 0 && minutes <= 9007199254740991/60 {
			seconds = minutes * 60
		}
	}
	if !Fraction(used, 100) || seconds <= 0 {
		return Window{}, false
	}
	reset := w.ResetWeb
	if reset == 0 {
		reset = max(w.ResetRollout, w.ResetApp)
	}
	id, label, group := DurationID(seconds), name, name
	switch id {
	case "five_hour", "seven_day":
		if label == "" {
			label = id
		}
	default:
		id = "other"
		label = strconv.FormatFloat(float64(seconds)/60, 'f', -1, 64) + "m"
		group = label
		if name != "" {
			group = name + " / " + label
		}
	}
	window := Used(id, group, *used, 100, ResetUnix(reset))
	window.Label = label
	return window, true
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
	At         time.Time
	Window     Window
	AccountRef string
}
