package quota

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"

	q "crew.local/runtime/internal/quotareading"
)

// Claude response shapes and tier order follow CC Switch (MIT), subscription.rs.
var claudeTiers = []string{"five_hour", "seven_day", "seven_day_fable", "seven_day_opus", "seven_day_sonnet"}

type ClaudeExtraUsage struct {
	IsEnabled    bool     `json:"is_enabled"`
	MonthlyLimit *float64 `json:"monthly_limit,omitempty"`
	UsedCredits  *float64 `json:"used_credits,omitempty"`
	Utilization  *float64 `json:"utilization,omitempty"`
	Currency     string   `json:"currency,omitempty"`
}

var quotaLabel = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9 ._()-]{0,63}$`)
var currencyCode = regexp.MustCompile(`^[A-Z]{3}$`)

func parseClaudeQuota(raw []byte, secrets ...string) ([]q.Window, *ClaudeExtraUsage) {
	var object map[string]json.RawMessage
	if json.Unmarshal(raw, &object) != nil {
		return nil, nil
	}
	windows := map[string]q.Window{}
	var unknown []string
	for key, raw := range object {
		if key == "extra_usage" || key == "limits" || containsSecret(key, secrets...) {
			continue
		}
		var window struct {
			Used  *float64 `json:"utilization"`
			Reset string   `json:"resets_at"`
		}
		if json.Unmarshal(raw, &window) != nil || window.Used == nil || *window.Used < 0 {
			continue
		}
		remaining, reset := 1-math.Min(100, *window.Used)/100, q.ResetText(window.Reset)
		w := q.Remaining(key, "", remaining, reset)
		if !isClaudeTier(key) {
			label := key
			if !quotaLabel.MatchString(label) || looksLikeToken(label) {
				digest := sha256.Sum256([]byte(label))
				label = fmt.Sprintf("window-%x", digest[:8])
			}
			unknown = append(unknown, key)
			w = q.Remaining("other", label, remaining, reset)
			w.Label = label
		}
		windows[key] = w
	}
	var limits []json.RawMessage
	_ = json.Unmarshal(object["limits"], &limits)
	scoped := map[string]bool{}
	for _, raw := range limits {
		var limit struct {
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
		if json.Unmarshal(raw, &limit) != nil || limit.Kind != "weekly_scoped" || limit.Group != "weekly" ||
			limit.Scope.Surface != nil || limit.Used == nil || *limit.Used < 0 {
			continue
		}
		model := strings.ToLower(strings.TrimSpace(limit.Scope.Model.DisplayName))
		switch model {
		case "opus", "sonnet", "fable":
			id := "seven_day_" + model
			if !scoped[id] {
				windows[id] = q.Remaining(id, "", 1-math.Min(100, *limit.Used)/100, q.ResetText(limit.Reset))
				scoped[id] = true
			}
		}
	}
	sort.Strings(unknown)
	out := make([]q.Window, 0, len(windows))
	for _, id := range claudeTiers {
		if w, ok := windows[id]; ok {
			out = append(out, w)
		}
	}
	for _, id := range unknown {
		out = append(out, windows[id])
	}
	var extra *ClaudeExtraUsage
	if json.Unmarshal(object["extra_usage"], &extra) != nil {
		extra = nil
	}
	if extra != nil && (!currencyCode.MatchString(extra.Currency) || containsSecret(extra.Currency, secrets...)) {
		extra.Currency = ""
	}
	return out, extra
}

func isClaudeTier(key string) bool {
	for _, id := range claudeTiers {
		if id == key {
			return true
		}
	}
	return false
}

func looksLikeToken(s string) bool {
	lower := strings.ToLower(s)
	return strings.HasPrefix(lower, "sk-") || strings.HasPrefix(lower, "sk_") || strings.HasPrefix(lower, "eyj")
}

func claudeDisplayWindows(r readResult) []q.Window {
	if extra := r.ExtraUsage; extra != nil && extra.IsEnabled && extra.Utilization != nil && *extra.Utilization >= 0 {
		return append(r.Windows, q.Used("extra_usage", "", math.Min(*extra.Utilization, 100), 100, nil))
	}
	return r.Windows
}
