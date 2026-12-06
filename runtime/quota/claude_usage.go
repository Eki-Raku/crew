package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	claudeUsageInterval = 10 * time.Minute
	claudeUsageTimeout  = 45 * time.Second
	claudeCacheMaxAge   = claudeUsageInterval + claudeUsageTimeout
	claudeUsageSource   = "claude-usage"
)

func (f CLICredentials) claudeProfile() string {
	if f.ClaudeHome != "" || !filepath.IsAbs(f.Home) {
		return ""
	}
	legacy := filepath.Join(f.Home, ".claude", ".config.json")
	if info, err := os.Stat(legacy); err == nil && info.Mode().IsRegular() && info.Size() > 0 {
		return legacy
	}
	return filepath.Join(f.Home, ".claude.json")
}

func claudeCache(path, expected string, now time.Time) readResult {
	raw := readQuotaJSON(path)
	defer clear(raw)
	var profile struct {
		OAuthAccount           struct{ AccountUUID, OrganizationUUID string }
		CachedUsageUtilization struct {
			AccountUUID string
			FetchedAtMs float64
			Utilization json.RawMessage
		}
	}
	defer func() { clear(profile.CachedUsageUtilization.Utilization) }()
	if json.Unmarshal(raw, &profile) != nil {
		return readResult{}
	}
	account := strings.TrimSpace(profile.OAuthAccount.AccountUUID)
	ref := accountRef(account)
	if ref == "" || expected != "" && expected != ref {
		return readResult{}
	}
	cache := profile.CachedUsageUtilization
	out := readResult{AccountRef: ref}
	if cache.AccountUUID != account || cache.FetchedAtMs <= 0 || cache.FetchedAtMs > float64(now.UnixMilli()) ||
		float64(now.UnixMilli())-cache.FetchedAtMs > float64(claudeCacheMaxAge.Milliseconds()) ||
		!bytes.HasPrefix(bytes.TrimSpace(cache.Utilization), []byte("{")) {
		return out
	}
	out.SampledAt = time.UnixMilli(int64(cache.FetchedAtMs))
	out.Windows, out.ExtraUsage = parseClaudeQuota(cache.Utilization)
	return out
}

func (f Fallbacks) claudeUsage(ctx context.Context, program, expected string, now func() time.Time, last map[string]time.Time) (string, readResult) {
	path := f.Local.claudeProfile()
	if path == "" {
		return "", readResult{}
	}
	at := now()
	cache := claudeCache(path, expected, at)
	if cache.AccountRef == "" {
		return "", readResult{}
	}
	if f.Commands != nil && program != "" && (last[cache.AccountRef].IsZero() || at.Sub(last[cache.AccountRef]) >= claudeUsageInterval) {
		last[cache.AccountRef] = at
		refresh, cancel := context.WithTimeout(ctx, claudeUsageTimeout)
		raw, _ := f.Commands.Run(refresh, Command{Program: program, Dir: neutralDir(f.Local.Home),
			Args: []string{"-p", "/usage", "--output-format", "json", "--tools", "", "--strict-mcp-config",
				"--setting-sources", "", "--no-session-persistence"},
			Env: append(quotaEnv(f.Local.Home), "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1", "DISABLE_TELEMETRY=1",
				"DISABLE_ERROR_REPORTING=1", "DISABLE_AUTOUPDATER=1")})
		cancel()
		clear(raw)
		cache = claudeCache(path, cache.AccountRef, now())
	}
	if len(claudeDisplayWindows(cache)) > 0 {
		return claudeUsageSource, cache
	}
	return "", readResult{}
}
