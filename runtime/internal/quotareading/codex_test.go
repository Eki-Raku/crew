package quotareading

import (
	"reflect"
	"testing"
)

func TestCodexWindowsByDuration(t *testing.T) {
	type identity struct{ id, label, group string }
	five := identity{"five_hour", "five_hour", ""}
	week := identity{"seven_day", "seven_day", ""}
	for _, tc := range []struct {
		name, raw string
		want      []identity
		nullReset bool
	}{
		{"web reversed", `{"rate_limit":{"primary_window":{"used_percent":20,"limit_window_seconds":604800},"secondary_window":{"used_percent":10,"limit_window_seconds":18000}}}`, []identity{week, five}, false},
		{"app weekly primary", `{"rateLimits":{"primary":{"usedPercent":20,"windowDurationMins":10080}}}`, []identity{week}, false},
		{"rollout weekly secondary", `{"secondary":{"used_percent":20,"window_minutes":10080}}`, []identity{week}, false},
		{"web named limits", `{"rate_limit":{"primary_window":{"used_percent":20,"limit_window_seconds":18000}},"additional_rate_limits":[{"limit_name":"Code Review","rate_limit":{"primary_window":{"used_percent":40,"limit_window_seconds":604800}}},{"metered_feature":"extra","rate_limit":{"primary_window":{"used_percent":25,"limit_window_seconds":3600}}}]}`,
			[]identity{five, {"seven_day", "Code Review", "Code Review"}, {"other", "60m", "extra / 60m"}}, false},
		{"app named limits", `{"rateLimits":{"limitId":"codex","primary":{"usedPercent":20,"windowDurationMins":10080}},"rateLimitsByLimitId":{"codex":{"primary":{"usedPercent":20,"windowDurationMins":10080}},"fixture-model":{"secondary":{"usedPercent":40,"windowDurationMins":10080}},"extra":{"primary":{"usedPercent":25,"windowDurationMins":42}}}}`,
			[]identity{week, {"other", "42m", "extra / 42m"}, {"seven_day", "fixture-model", "fixture-model"}}, false},
		{"rollout unknown durations", `{"primary":{"used_percent":33,"window_minutes":43200},"secondary":{"used_percent":44,"window_minutes":120}}`,
			[]identity{{"other", "43200m", "43200m"}, {"other", "120m", "120m"}}, false},
		{"placeholder and malformed neighbor", `{"primary":{"used_percent":0,"window_minutes":10080,"resets_at":1783555200},"secondary":"malformed"}`, []identity{week}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []identity
			for _, w := range Codex([]byte(tc.raw)) {
				got = append(got, identity{w.ID, w.Label, w.Group})
				if tc.nullReset && w.Reset != nil {
					t.Fatalf("placeholder reset retained: %v", w.Reset)
				}
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("windows = %+v, want %+v", got, tc.want)
			}
		})
	}
}
