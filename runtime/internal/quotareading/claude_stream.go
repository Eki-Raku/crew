package quotareading

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ClaudeStream parses the undocumented Claude Code 2.1.x stream-json protocol.
// The Slice 8 fixtures cover the supported shapes. Bad samples are ignored
// independently of native run state, and only a bound session can supply data.
func ClaudeStream(raw []byte, native string) (windows []Window, rateEvent bool) {
	const maxDepth = 5
	seen := map[[2]string]bool{}
	add := func(name string, raw json.RawMessage) {
		w, ok := claudeWindow(name, raw)
		key := [2]string{w.ID, w.Group}
		if ok && !seen[key] {
			seen[key] = true
			windows = append(windows, w)
		}
	}
	var walk func(json.RawMessage, bool, bool, int)
	walk = func(raw json.RawMessage, tagged, bound bool, depth int) {
		var obj map[string]json.RawMessage
		if depth == 0 || json.Unmarshal(raw, &obj) != nil || obj == nil {
			return
		}
		kind := claudeField(obj, "type")
		subtype := claudeField(obj, "subtype")
		event := claudeField(obj, "event")
		tagged = tagged || kind == "rate_limit_event" || subtype == "rate_limit_event" || event == "rate_limit_event"
		info := obj["rate_limit_info"]
		if len(info) == 0 {
			info = obj["rateLimitInfo"]
		}
		if kind == "event" || kind == "system" && subtype != "init" && subtype != "api_retry" || depth < maxDepth && kind == "" {
			tagged = tagged || len(info) != 0 || len(obj["unifiedWindows"]) != 0 || len(obj["unified_windows"]) != 0
		}
		rateEvent = rateEvent || tagged
		session := claudeField(obj, "session_id", "sessionId")
		hasSession := claudePresent(obj["session_id"]) || claudePresent(obj["sessionId"])
		bound = bound && (!hasSession || session == native) &&
			!claudePresent(obj["parent_tool_use_id"]) && !claudePresent(obj["parentToolUseId"])
		if tagged && bound {
			for _, field := range []string{"unifiedWindows", "unified_windows", "windows"} {
				var named map[string]json.RawMessage
				if json.Unmarshal(obj[field], &named) == nil {
					names := make([]string, 0, len(named))
					for name := range named {
						names = append(names, name)
					}
					sort.Strings(names)
					for _, name := range names {
						add(name, named[name])
					}
				}
			}
			for _, name := range []string{"five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_fable"} {
				add(name, obj[name])
			}
			add(claudeField(obj, "window", "rate_limit_type", "rateLimitType", "window_type", "windowType"), raw)
		}
		if tagged {
			walk(info, true, bound, depth-1)
		}
		for _, field := range []string{"system", "event", "data"} {
			walk(obj[field], tagged, bound, depth-1)
		}
	}
	walk(raw, false, native != "", maxDepth)
	return windows, rateEvent
}

func claudePresent(raw json.RawMessage) bool {
	return len(raw) != 0 && string(raw) != "null"
}

func claudeField(obj map[string]json.RawMessage, keys ...string) string {
	for _, key := range keys {
		var value string
		if json.Unmarshal(obj[key], &value) == nil && value != "" {
			return value
		}
	}
	return ""
}

var claudeWindowLabel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 _.()-]{0,63}$`)

func claudeWindow(name string, raw json.RawMessage) (Window, bool) {
	var w struct {
		Used          *float64        `json:"utilization"`
		Seconds       int64           `json:"duration_seconds"`
		LimitSeconds  int64           `json:"limit_window_seconds"`
		WindowSeconds int64           `json:"window_seconds"`
		SecondsCamel  int64           `json:"durationSeconds"`
		WindowSpan    int64           `json:"window_duration_seconds"`
		SpanCamel     int64           `json:"windowDurationSeconds"`
		Minutes       int64           `json:"duration_minutes"`
		WindowMinutes int64           `json:"window_minutes"`
		MinutesCamel  int64           `json:"durationMinutes"`
		WindowMins    int64           `json:"window_duration_minutes"`
		MinsCamel     int64           `json:"windowDurationMins"`
		Reset         json.RawMessage `json:"resets_at"`
		ResetAlt      json.RawMessage `json:"reset_at"`
		ResetCamel    json.RawMessage `json:"resetsAt"`
	}
	if json.Unmarshal(raw, &w) != nil || !Fraction(w.Used, 100) {
		return Window{}, false
	}
	seconds := max(w.Seconds, w.LimitSeconds, w.WindowSeconds, w.SecondsCamel, w.WindowSpan, w.SpanCamel)
	minutes := max(w.Minutes, w.WindowMinutes, w.MinutesCamel, w.WindowMins, w.MinsCamel)
	if seconds <= 0 && minutes > 0 && minutes <= 9223372036854775807/60 {
		seconds = minutes * 60
	}
	name = strings.TrimSpace(name)
	id := strings.ToLower(name)
	if id == "" || id == "primary" || id == "secondary" {
		id = NamedDuration(id, seconds)
	} else {
		id = NamedDuration(id, 0)
	}
	label, group := id, ""
	switch id {
	case "five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_fable":
	default:
		id, label = "other", name
		if name == "" && seconds <= 0 {
			return Window{}, false
		}
		if label == "" {
			label = strconv.FormatFloat(float64(seconds)/60, 'f', -1, 64) + "m"
		}
		lower := strings.ToLower(label)
		if !claudeWindowLabel.MatchString(label) || strings.HasPrefix(lower, "sk-") ||
			strings.HasPrefix(lower, "sk_") || strings.HasPrefix(lower, "eyj") {
			digest := sha256.Sum256([]byte(label))
			label = fmt.Sprintf("window-%x", digest[:8])
		}
		group = label
	}
	scale := 1.0
	if *w.Used > 1 {
		scale = 100
	}
	var reset *time.Time
	for _, value := range []json.RawMessage{w.Reset, w.ResetAlt, w.ResetCamel} {
		if reset = claudeReset(value); reset != nil {
			break
		}
	}
	window := Used(id, group, *w.Used, scale, reset)
	window.Label = label
	return window, true
}

func claudeReset(raw json.RawMessage) *time.Time {
	var stamp string
	if json.Unmarshal(raw, &stamp) == nil && stamp != "" {
		if reset := ResetText(stamp); reset != nil {
			return reset
		}
	} else {
		stamp = string(raw)
	}
	epoch, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil {
		return nil
	}
	if epoch >= 253402300800 {
		if ResetUnix(epoch/1000) != nil {
			t := time.UnixMilli(epoch).UTC()
			return &t
		}
		return nil
	}
	return ResetUnix(epoch)
}
