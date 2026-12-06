package quota

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestClaudeKeychainAccountThenService(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "")
	t.Setenv("USER", "fixture-user")
	for _, tc := range []struct {
		name, raw   string
		exit, calls int
	}{
		{"current account", `{"claudeAiOauth":{"accessToken":"fixture"}}`, 0, 1},
		{"expired current account", `{"claudeAiOauth":{"accessToken":"fixture","expiresAt":1}}`, 0, 1},
		{"missing item", "", 44, 2},
		{"MCP only", `{"mcpOAuth":{}}`, 0, 2},
		{"missing access token", `{"claudeAiOauth":{}}`, 0, 2},
		{"bad JSON", "bad JSON", 0, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			local := CLICredentials{GOOS: "darwin", Home: t.TempDir(), RunKeychain: func(_ context.Context, program string, args ...string) ([]byte, error) {
				want := []string{"find-generic-password", "-s", "Claude Code-credentials"}
				if calls == 0 {
					want = append(want, "-a", "fixture-user")
				}
				if program != "/usr/bin/security" || !slices.Equal(args, append(want, "-w")) {
					t.Fatal("incorrect lookup order or arguments")
				}
				calls++
				if calls == 1 {
					if tc.exit != 0 {
						return nil, fakeKeychainExit(tc.exit)
					}
					return []byte(tc.raw), nil
				}
				return []byte(`{"claude.ai_oauth":{"accessToken":"fixture"}}`), nil
			}, readFile: func(string, string) (Credentials, error) {
				t.Fatal("successful Keychain lookup reached file")
				return Credentials{}, nil
			}}
			got, err := local.Read(t.Context(), "claude")
			if err != nil || got.AccessToken == "" || calls != tc.calls {
				t.Fatalf("lookup calls %d, error %v", calls, err)
			}
		})
	}
}

func TestClaudeFileCredentialStatusesAndOverrides(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	home, override := t.TempDir(), t.TempDir()
	path := filepath.Join(override, ".credentials.json")
	local := CLICredentials{Home: home, ClaudeHome: override}
	if _, err := local.Read(t.Context(), "claude"); err != credentialError(NotSignedIn) {
		t.Fatalf("missing credential: %v", err)
	}
	for _, tc := range []struct {
		raw, code  string
		httpStatus int
		fallback   bool
	}{
		{`{"claudeAiOauth":{"accessToken":"fixture","expiresAt":1}}`, AuthExpired, 401, true},
		{`{"claudeAiOauth":{"accessToken":"fixture","expiresAt":1700000000000,"refreshToken":"fixture-refresh"}}`, CredentialIncomplete, 401, true},
		{`{"claudeAiOauth":{"accessToken":"fixture","expiresAt":"2025-01-01T00:00:00","refreshToken":"fixture-refresh","refreshTokenExpiresAt":"2099-01-01T00:00:00Z"}}`, CredentialIncomplete, 401, true},
		{`{"claudeAiOauth":{"accessToken":"fixture","expiresAt":"2025-01-01T00:00:00Z","refreshToken":"fixture-refresh","refreshTokenExpiresAt":1}}`, AuthExpired, 401, true},
		{`{"claude.ai_oauth":{"accessToken":"fixture","expiresAt":"2099-01-01T00:00:00Z"}}`, "", 200, false},
		{`{"claudeAiOauth":{"accessToken":"fixture","expiresAt":1}}`, "", 200, false},
		{`{"claudeAiOauth":{"accessToken":"fixture","expiresAt":1}}`, RequestFailed, 500, false},
		{`{"claudeAiOauth":{"accessToken":"fixture","expiresAt":1}}`, TOSBlocked, 403, false},
		{`{"mcpOAuth":{}}`, CredentialIncomplete, 0, false},
		{`{"claudeAiOauth":null,"claude.ai_oauth":{"accessToken":"fixture"}}`, CredentialIncomplete, 0, false},
		{`{"claudeAiOauth":{"accessToken":42}}`, ParseFailed, 0, false},
		{`{"claudeAiOauth":`, ParseFailed, 0, false},
	} {
		if err := os.WriteFile(path, []byte(tc.raw), 0600); err != nil {
			t.Fatal(err)
		}
		calls := 0
		f := fakeFetcher(local, func(*http.Request) (*http.Response, error) {
			calls++
			if tc.httpStatus == 403 {
				return reply(403, `{"error":"TOS_VIOLATION"}`), nil
			}
			return reply(tc.httpStatus, claudeQuotaReply), nil
		})
		got := f.read(t.Context(), "claude", testAt)
		if got.Code != tc.code || got.needsClaudeCLI != tc.fallback || (calls == 1) != (tc.httpStatus != 0) {
			t.Fatalf("unexpected credential result: %s (refresh %v, requests %d), want %s", got.Code, got.needsClaudeCLI, calls, tc.code)
		}
	}
	if local.claudeProfile() != "" {
		t.Fatal("overridden config must not fall back to the default profile")
	}
}

func TestClaudePortTierOrderScopedRowsAndExtraUsage(t *testing.T) {
	w, extra := parseClaudeQuota([]byte(fixture(t, "cc-switch-claude-scoped.json")), "redact-this-key")
	var ids []string
	for _, window := range w {
		ids = append(ids, window.ID)
	}
	want := []string{"five_hour", "seven_day", "seven_day_fable", "seven_day_opus", "seven_day_sonnet", "other"}
	if !slices.Equal(ids, want) || w[2].Remaining != 1 || w[2].Reset != nil || w[3].Remaining != .94 ||
		w[4].Remaining != .95 || w[5].Label != "other_window" || w[0].Reset == nil {
		t.Fatalf("unexpected tiers: %+v", w)
	}
	if extra == nil || !extra.IsEnabled || extra.UsedCredits == nil || *extra.UsedCredits != 9 ||
		extra.MonthlyLimit == nil || *extra.MonthlyLimit != 100 || extra.Utilization == nil || *extra.Utilization != 9 || extra.Currency != "USD" {
		t.Fatal("missing overage amounts")
	}
	for _, limits := range []string{"null", "[]", "{}"} {
		w, _ := parseClaudeQuota(fmt.Appendf(nil, `{"five_hour":{"utilization":12},"limits":%s}`, limits))
		if len(w) != 1 || w[0].ID != "five_hour" {
			t.Fatal("invented a missing Fable tier")
		}
	}
}

func writeClaudeCache(t *testing.T, path string, fetched time.Time, owner, cached string) {
	t.Helper()
	raw := fmt.Appendf(nil, `{"oauthAccount":{"accountUuid":%q},"cachedUsageUtilization":{"accountUuid":%q,
		"fetchedAtMs":%d,"utilization":{"five_hour":{"utilization":13,"resets_at":null}}}}`, owner, cached, fetched.UnixMilli())
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestClaudeRefreshUsesOwnCacheAtOriginalSampleTime(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	t.Setenv("ANTHROPIC_API_KEY", "fixture-excluded")
	t.Setenv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
	home := t.TempDir()
	path := filepath.Join(home, ".claude.json")
	at := testAt
	writeClaudeCache(t, path, at.Add(-24*time.Hour), "fixture-account", "fixture-account")
	runs := 0
	f := Fallbacks{Local: CLICredentials{Home: home}, Commands: commandFunc(func(ctx context.Context, cmd Command) ([]byte, error) {
		runs++
		if deadline, ok := ctx.Deadline(); !ok || time.Until(deadline) > claudeUsageTimeout || time.Until(deadline) < 44*time.Second {
			t.Fatal("wrong hard timeout")
		}
		if !slices.Equal(cmd.Args, []string{"-p", "/usage", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"}) ||
			cmd.Capture || !filepath.IsAbs(cmd.Dir) || !slices.Contains(cmd.Env, "HOME="+home) ||
			strings.Contains(strings.Join(cmd.Env, "\n"), "ANTHROPIC_API_KEY") || strings.Contains(strings.Join(cmd.Env, "\n"), "NONESSENTIAL_TRAFFIC") {
			t.Fatal("unsafe Claude usage command shape")
		}
		writeClaudeCache(t, path, at.Add(-time.Second), "fixture-account", "fixture-account")
		return []byte("fixture-discarded"), errors.New("fixture-discarded")
	})}
	last := map[string]time.Time{}
	now := func() time.Time { return at }
	src, result := f.claudeUsage(t.Context(), "fixture", accountRef("fixture-account"), now, last)
	if src != claudeUsageSource || len(result.Windows) != 1 || result.Windows[0].Remaining != .87 || !result.SampledAt.Equal(at.Add(-time.Second)) || runs != 1 {
		t.Fatal("fresh native cache was not used")
	}
	at = at.Add(time.Minute)
	f.claudeUsage(t.Context(), "fixture", accountRef("fixture-account"), now, last)
	if runs != 1 {
		t.Fatal("10-minute CLI run floor ignored")
	}
	for _, tc := range []struct {
		age     time.Duration
		account string
		good    bool
	}{
		{claudeCacheMaxAge, "fixture-account", true},
		{claudeCacheMaxAge + time.Millisecond, "fixture-account", false},
		{time.Second, "other-account", false},
		{-time.Second, "fixture-account", false},
	} {
		writeClaudeCache(t, path, at.Add(-tc.age), "fixture-account", tc.account)
		cache := claudeCache(path, accountRef("fixture-account"), at)
		if (len(cache.Windows) > 0) != tc.good {
			t.Fatal("unexpected cache age or account behavior")
		}
	}
	writeClaudeCache(t, path, at, "other-account", "other-account")
	if source, _ := f.claudeUsage(t.Context(), "fixture", accountRef("fixture-account"), now, last); source != "" || runs != 1 {
		t.Fatal("mismatched profile ran the CLI")
	}
	if got := claudeCache(filepath.Join(home, "missing.json"), "", at); got.AccountRef != "" {
		t.Fatal("missing profile matched an account")
	}
}

func TestClaudeExpiredTokenTransportErrorIsTransient(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := fakeFetcher(credentialFunc(func(context.Context, string) (Credentials, error) {
			return Credentials{AccessToken: "fixture", ExpiresAt: time.Now().Add(-time.Hour)}, nil
		}), func(req *http.Request) (*http.Response, error) {
			<-req.Context().Done()
			return nil, req.Context().Err()
		})
		r := f.read(t.Context(), "claude", time.Now())
		if r.Code != RequestFailed || !r.Transient || r.needsClaudeCLI {
			t.Fatal("temporary failure was misclassified as expired")
		}
	})
}

func TestClaudeLegacyCachePath(t *testing.T) {
	home := t.TempDir()
	local := CLICredentials{Home: home}
	path := filepath.Join(home, ".claude", ".config.json")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	doc, _ := json.Marshal(map[string]any{"oauthAccount": map[string]string{"accountUuid": "fixture"}})
	if err := os.WriteFile(path, doc, 0600); err != nil {
		t.Fatal(err)
	}
	if local.claudeProfile() != path {
		t.Fatal("nonempty legacy profile not used")
	}
}

func TestClaudeCollectorRecordsCliCacheAtNativeTime(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	home := t.TempDir()
	path := filepath.Join(home, ".claude.json")
	now := testAt
	writeClaudeCache(t, path, now.Add(-time.Hour), "fixture-account", "fixture-account")
	store := newMemoryStore("claude")
	fetcher := fakeFetcher(fakeCredentials(), func(*http.Request) (*http.Response, error) {
		return reply(401, "{}"), nil
	})
	fallback := Fallbacks{Local: CLICredentials{Home: home}, Commands: commandFunc(func(_ context.Context, cmd Command) ([]byte, error) {
		if cmd.Program != "fake-cli" {
			t.Error("fallback used the wrong CLI")
		}
		writeClaudeCache(t, path, now.Add(-time.Second), "fixture-account", "fixture-account")
		return nil, nil
	})}
	c := Start(t.Context(), Options{Store: store, Web: fetcher, Fallback: fallback, Now: func() time.Time { return now },
		Ticks: make(chan time.Time)})
	defer func() { <-c.Stop() }()
	if _, err := c.Refresh(t.Context(), "p", "c"); err != nil {
		t.Fatal(err)
	}
	if len(store.records) != 2 || store.records[0].ErrorCode != AuthExpired || len(store.records[0].Readings) != 0 {
		t.Fatal("missing direct authentication failure")
	}
	batch := store.records[1]
	if batch.Source != "claude-usage" || batch.AttemptedAt != now.Format(time.RFC3339Nano) ||
		batch.ID != now.Add(-time.Second).Format(time.RFC3339Nano) || len(batch.Readings) != 1 ||
		!strings.Contains(string(batch.Readings[0]), now.Add(-time.Second).Format(time.RFC3339Nano)) {
		t.Fatal("collector lost the native cache timestamp")
	}
}
