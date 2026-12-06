package quotareading

import (
	"encoding/json"
	"math"
	"sort"
)

const (
	AgyGeminiGroup     = "Gemini Models"
	AgyThirdPartyGroup = "Claude and GPT models"
)

type agyTier struct {
	bucket, id, label, group string
}

// Known bucket IDs and order follow CC Switch (MIT), subscription_agy.rs.
var agyTiers = []agyTier{
	{"gemini-5h", "agy_gemini_five_hour", "Five Hours", AgyGeminiGroup},
	{"gemini-weekly", "agy_gemini_weekly", "Weekly", AgyGeminiGroup},
	{"gemini-argon-wtu-weekly", "agy_gemini_argon_weekly", "Argon Weekly", AgyGeminiGroup},
	{"3p-5h", "agy_third_party_five_hour", "Five Hours", AgyThirdPartyGroup},
	{"3p-weekly", "agy_third_party_weekly", "Weekly", AgyThirdPartyGroup},
}

func IsAntigravityWindow(id string) bool {
	for _, tier := range agyTiers {
		if tier.id == id {
			return true
		}
	}
	return false
}

type agyBucket struct {
	ID        string   `json:"id"`
	Remaining *float64 `json:"remaining_fraction"`
	Reset     string   `json:"reset_time"`
}

type agyGroup struct {
	Name    string
	Buckets []agyBucket
}

func agyGroups(raw []byte) []agyGroup {
	var reply struct {
		Status  string
		Command struct {
			Data struct{ Groups []agyGroup }
		}
	}
	if json.Unmarshal(raw, &reply) != nil || reply.Status != "SUCCESS" {
		return nil
	}
	return reply.Command.Data.Groups
}

func Antigravity(raw []byte) []Window {
	type ranked struct {
		order  int
		window Window
	}
	var readings []ranked
	for _, group := range agyGroups(raw) {
		for _, bucket := range group.Buckets {
			if bucket.Remaining == nil {
				continue
			}
			for i, tier := range agyTiers {
				if bucket.ID == tier.bucket {
					readings = append(readings, ranked{i, Window{
						ID: tier.id, Label: tier.label, Group: tier.group,
						Remaining: math.Max(0, math.Min(1, *bucket.Remaining)), Reset: ResetText(bucket.Reset),
					}})
					break
				}
			}
		}
	}
	sort.SliceStable(readings, func(i, j int) bool { return readings[i].order < readings[j].order })
	windows := make([]Window, 0, len(readings))
	seen := map[string]bool{}
	for _, reading := range readings {
		if !seen[reading.window.ID] {
			windows = append(windows, reading.window)
			seen[reading.window.ID] = true
		}
	}
	return windows
}

// AntigravityPermission reads unmodified fractions for the installed route.
// Display clamping never turns a malformed reply into permission to continue.
func AntigravityPermission(raw []byte, group string) string {
	for _, g := range agyGroups(raw) {
		if g.Name != group || len(g.Buckets) == 0 {
			continue
		}
		known := true
		for _, b := range g.Buckets {
			if !Fraction(b.Remaining, 1) {
				known = false
				continue
			}
			if *b.Remaining == 0 {
				return "exhausted"
			}
		}
		if known {
			return "available"
		}
	}
	return "unknown"
}
