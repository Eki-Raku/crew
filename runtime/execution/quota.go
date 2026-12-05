package execution

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"
)

// ordinaryUsageAllowed is an account-validated permission from account/rateLimits/read.
// A percentage, a scheduled reset or an HTTP 429 alone cannot confirm recovery.
type codexLimits struct {
	AccountID            string
	OrdinaryUsageAllowed *bool
	RateLimits           struct {
		LimitID              string
		PlanType             string
		RateLimitReachedType string
	}
}

func (q codexLimits) group() string {
	if q.AccountID == "" || q.RateLimits.LimitID == "" {
		return ""
	}
	return fmt.Sprintf("codex-%x", sha256.Sum256([]byte(q.AccountID+"\x00"+q.RateLimits.LimitID)))
}
func (q codexLimits) status() string {
	if q.OrdinaryUsageAllowed != nil {
		if *q.OrdinaryUsageAllowed {
			return "available"
		}
		return "exhausted"
	}
	switch q.RateLimits.RateLimitReachedType {
	case "rate_limit_reached", "workspace_owner_credits_depleted", "workspace_member_credits_depleted", "workspace_owner_usage_limit_reached", "workspace_member_usage_limit_reached":
		return "exhausted"
	}
	return "unknown"
}

// QuotaStatus performs a read-only check using the exact verified route of the run.
func QuotaStatus(ctx context.Context, r Request) (string, error) {
	if r.ProviderRef != "" {
		return "unknown", failure("native_quota_receipt_required")
	}
	if r.upstream() != "codex" && r.upstream() != "antigravity" {
		return "unknown", nil
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := verifyInstallation(ctx, &r); err != nil {
		return "unknown", err
	}
	if r.upstream() == "antigravity" {
		data, err := probeCommand(ctx, r.Executable, "usage", "--json").Output()
		if err != nil {
			return "unknown", err
		}
		return agyQuota(data, r.Model), nil
	}
	p, err := codexAccount(ctx, r.Executable, false)
	if err != nil {
		return "unknown", err
	}
	if strings.HasPrefix(r.QuotaGroupID, "codex-") && p.QuotaGroupID != r.QuotaGroupID {
		return "unknown", failure("quota_pool_unverified")
	}
	if p.Connection != "verified" || p.Quota == "" {
		return "unknown", nil
	}
	return p.Quota, nil
}
func quotaDenial(raw json.RawMessage) bool {
	var e struct {
		Code           string
		CodexErrorInfo string
		Message        string
	}
	if json.Unmarshal(raw, &e) != nil {
		return false
	}
	switch e.Code {
	case "usage_limit_reached", "insufficient_quota", "credits_depleted", "RESOURCE_EXHAUSTED":
		return true
	}
	if e.CodexErrorInfo == "usageLimitExceeded" {
		return true
	}
	// exec --json can expose only ThreadError.message. Confirm these hints with
	// the account service before classifying the terminal process outcome.
	msg := strings.ToLower(e.Message)
	return strings.HasPrefix(msg, "you've hit your usage limit") || strings.HasPrefix(msg, "you have hit your usage limit")
}

// ReadAntigravityUsage is the native account usage command. It sends no prompt
// and uses the same environment filtering as other local channel probes.
func ReadAntigravityUsage(ctx context.Context, program, directory string) ([]byte, error) {
	if program == "" {
		return nil, failure("executable_unavailable")
	}
	cmd := probeCommand(ctx, program, "usage", "--json")
	cmd.Dir = directory
	return cmd.Output()
}

// The usage response names its model pools. Never transfer a Gemini reading to
// a third-party model, or use a reset timestamp as proof of recovered capacity.
func agyQuota(data []byte, model string) string {
	var group string
	switch {
	case strings.HasPrefix(model, "gemini-"):
		group = "Gemini Models"
	case strings.HasPrefix(model, "claude-") || strings.HasPrefix(model, "gpt-"):
		group = "Claude and GPT models"
	default:
		return "unknown"
	}
	var reply struct {
		Status  string
		Command struct {
			Name string
			Data struct {
				Groups []struct {
					Name    string
					Buckets []struct {
						Remaining *float64 `json:"remaining_fraction"`
					}
				}
			}
		}
	}
	if json.Unmarshal(data, &reply) != nil || reply.Status != "SUCCESS" || reply.Command.Name != "usage" {
		return "unknown"
	}
	for _, g := range reply.Command.Data.Groups {
		if g.Name == group && len(g.Buckets) > 0 {
			known := true
			for _, b := range g.Buckets {
				if b.Remaining == nil || math.IsNaN(*b.Remaining) || *b.Remaining < 0 || *b.Remaining > 1 {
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
	}
	return "unknown"
}
