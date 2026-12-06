package execution

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"

	q "crew.local/runtime/internal/quotareading"
	"crew.local/runtime/quota"
	"strings"
	"sync"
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
	timeout := 15 * time.Second
	if r.upstream() == "antigravity" {
		timeout = 45 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if err := verifyInstallation(ctx, &r); err != nil {
		return "unknown", err
	}
	if r.upstream() == "antigravity" {
		data, err := readAntigravityUsage(ctx, r.Executable)
		defer clear(data)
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

var agyProbeKeychain = struct {
	sync.Mutex
	retry time.Time
}{}

// The execution check continues to use its exact verified installation.
func readAntigravityUsage(ctx context.Context, program string) ([]byte, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, failure("home_unavailable")
	}
	agyProbeKeychain.Lock()
	now := time.Now()
	coolingDown := now.Before(agyProbeKeychain.retry)
	raw, _, code := quota.CLIHomeCredentials(home).ReadAntigravityUsage(ctx, QuotaCommandRunner{}, program, now, coolingDown)
	if code == quota.KeychainDenied && !coolingDown {
		agyProbeKeychain.retry = now.Add(6 * time.Hour)
	}
	agyProbeKeychain.Unlock()
	if code != "" {
		return nil, failure(code)
	}
	return raw, nil
}

func agyQuota(data []byte, model string) string {
	switch {
	case strings.HasPrefix(model, "gemini-"):
		return q.AntigravityPermission(data, q.AgyGeminiGroup)
	case strings.HasPrefix(model, "claude-") || strings.HasPrefix(model, "gpt-"):
		return q.AntigravityPermission(data, q.AgyThirdPartyGroup)
	default:
		return "unknown"
	}
}
