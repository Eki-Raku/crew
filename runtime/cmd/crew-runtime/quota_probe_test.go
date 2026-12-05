package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"crew.local/runtime/quota"
)

type probeCredentialFunc func(context.Context, string) (quota.Credentials, error)

func (f probeCredentialFunc) Read(ctx context.Context, app string) (quota.Credentials, error) {
	return f(ctx, app)
}

type probeRoundTripFunc func(*http.Request) (*http.Response, error)

func (f probeRoundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

type probeCommandFunc func(context.Context, string, ...string) ([]byte, error)

func (f probeCommandFunc) Run(ctx context.Context, program string, args ...string) ([]byte, error) {
	return f(ctx, program, args...)
}

type probeRateLimitsFunc func(context.Context, string) (json.RawMessage, string, error)

func (f probeRateLimitsFunc) ReadRateLimits(ctx context.Context, program string) (json.RawMessage, string, error) {
	return f(ctx, program)
}

func probeFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	snapshot := map[string]string{}
	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			snapshot[path] = "directory"
			return nil
		}
		data, err := os.ReadFile(path)
		if err == nil {
			snapshot[path] = string(data)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return snapshot
}

func TestQuotaProbeCommandReportRedactsAndDoesNotWrite(t *testing.T) {
	const token, email, account = "fakeTokenPrivate98765", "probe-secret@example.invalid", "fixtureAccountPrivate"
	home, ambient := t.TempDir(), t.TempDir()
	t.Setenv("HOME", ambient)
	t.Setenv("ANTIGRAVITY_HOME", "")
	dir := filepath.Join(home, ".gemini", "antigravity-cli")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "antigravity-oauth-token"), []byte(`{"refresh_token":"`+token+`","email":"`+email+`"}`), 0600); err != nil {
		t.Fatal(err)
	}
	before, ambientBefore := probeFiles(t, home), probeFiles(t, ambient)
	at := time.Date(2000, 1, 2, 0, 0, 0, 0, time.UTC)
	var credentialReads, webCalls, resolves []string
	options := func(local quota.CLICredentials) quota.ProbeOptions {
		t.Helper()
		if local.Home != home {
			t.Fatalf("probe home = %q, want %q", local.Home, home)
		}
		credentials := probeCredentialFunc(func(ctx context.Context, app string) (quota.Credentials, error) {
			credentialReads = append(credentialReads, app)
			if app == "antigravity" {
				return local.Read(ctx, app)
			}
			return quota.Credentials{AccessToken: token, AccountID: account, ExpiresAt: at.Add(time.Hour)}, nil
		})
		client := &http.Client{Transport: probeRoundTripFunc(func(req *http.Request) (*http.Response, error) {
			app := req.URL.Hostname()
			webCalls = append(webCalls, app)
			deadline, ok := req.Context().Deadline()
			if !ok || time.Until(deadline) <= 0 || time.Until(deadline) > 15*time.Second {
				t.Fatal("missing request deadline")
			}
			if req.UserAgent() != "Crew/fixture" || req.Header.Get("Authorization") != "Bearer "+token {
				t.Fatal("unexpected probe headers")
			}
			var status int
			var raw string
			switch app {
			case "codex.invalid":
				status, raw = 200, `{"account_id":"`+account+`","email":"`+email+`","ignored":"`+token+`",
					"rate_limit":{"primary_window":{"used_percent":12.25,"limit_window_seconds":18000,"reset_at":1782968400},
					"secondary_window":{"used_percent":0,"limit_window_seconds":604800}}}`
			case "claude.invalid":
				status, raw = 401, `{"error":"`+token+` `+email+`"}`
			default:
				t.Fatalf("unexpected web call: %s", app)
			}
			return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(raw)),
				Header: http.Header{"X-Private": {token, email}}}, nil
		})}
		web := quota.NewFetcher(credentials, quota.Endpoints{
			Codex: "https://codex.invalid", Claude: "https://claude.invalid", GoogleOAuth: "https://oauth.invalid",
		}, client, "fixture")
		fallback := probeCommandFunc(func(_ context.Context, program string, args ...string) ([]byte, error) {
			if program != "/fixture/agy" || !slices.Equal(args, []string{"usage", "--json"}) {
				t.Fatal("unexpected Antigravity fallback")
			}
			return []byte(`{"status":"SUCCESS","num_turns":0,"account":"` + email + `","command":{"name":"usage","data":{
				"groups":[{"name":"Gemini Models","buckets":[{"name":"Weekly","window":"7d","remaining_fraction":0.75},
				{"name":"` + token + `","window":"` + account + `","remaining_fraction":0}]}]}}}`), nil
		})
		return quota.ProbeOptions{
			Web: web, Now: func() time.Time { return at }, Fallback: quota.Fallbacks{Commands: fallback},
			Resolve: func(app string) (string, error) {
				resolves = append(resolves, app)
				return "/fixture/agy", nil
			},
		}
	}

	stderr, err := os.CreateTemp(t.TempDir(), "stderr")
	if err != nil {
		t.Fatal(err)
	}
	defer stderr.Close()
	previous := os.Stderr
	defer func() { os.Stderr = previous }()
	os.Stderr = stderr
	var stdout bytes.Buffer
	if err := quotaProbeCommand(t.Context(), []string{"--home", home}, &stdout, options); err != nil {
		t.Fatal(err)
	}
	os.Stderr = previous
	stderrBytes, err := os.ReadFile(stderr.Name())
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{token, email, account, home, "X-Private", "Authorization"} {
		if strings.Contains(stdout.String(), secret) || bytes.Contains(stderrBytes, []byte(secret)) {
			t.Fatal("probe leaked private data")
		}
	}
	if len(stderrBytes) != 0 {
		t.Fatal("probe emitted unexpected stderr")
	}
	want := `{"channels":[{"channel":"codex","web":{"code":"ok","http_status":200},"fallback":{},"windows":[
		{"window":"five_hour","label":"five_hour","remaining_pct":87.8,"reset_time":"2026-07-02T05:00:00Z","source":"web"},
		{"window":"seven_day","label":"seven_day","remaining_pct":100.0,"reset_time":null,"source":"web"}]},
		{"channel":"claude","web":{"code":"auth_expired","http_status":401},"fallback":{},"windows":[]},
		{"channel":"antigravity","web":{"code":"credential_incomplete"},"fallback":{"source":"agy-usage","code":"ok"},"windows":[
		{"window":"seven_day","label":"Weekly","remaining_pct":75.0,"reset_time":null,"source":"agy-usage"},
		{"window":"window_2","label":"window_2","remaining_pct":0.0,"reset_time":null,"source":"agy-usage"}]}]}`
	var compact bytes.Buffer
	if err := json.Compact(&compact, []byte(want)); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(bytes.TrimSpace(stdout.Bytes()), compact.Bytes()) {
		t.Fatalf("unexpected report: %s", stdout.Bytes())
	}
	if !slices.Equal(credentialReads, []string{"codex", "claude", "antigravity"}) ||
		!slices.Equal(webCalls, []string{"codex.invalid", "claude.invalid"}) || !slices.Equal(resolves, []string{"antigravity"}) {
		t.Fatalf("unexpected calls: credentials %v, web %v, fallback %v", credentialReads, webCalls, resolves)
	}
	if !reflect.DeepEqual(before, probeFiles(t, home)) || !reflect.DeepEqual(ambientBefore, probeFiles(t, ambient)) {
		t.Fatal("probe changed the selected or ambient home")
	}
}

func TestQuotaProbeCommandFallbackFailureAndArguments(t *testing.T) {
	const private = "fixture-fallback-secret@example.invalid"
	var out bytes.Buffer
	var called int
	opts := func(quota.CLICredentials) quota.ProbeOptions {
		return quota.ProbeOptions{
			Fallback: quota.Fallbacks{Codex: probeRateLimitsFunc(func(_ context.Context, program string) (json.RawMessage, string, error) {
				called++
				if program != "/fixture/codex" {
					t.Fatal("unexpected Codex executable")
				}
				return nil, private, errors.New(private)
			})},
			Resolve: func(string) (string, error) { return "/fixture/codex", nil },
		}
	}
	if err := quotaProbeCommand(t.Context(), []string{"--home", t.TempDir(), "--channels", "codex,codex"}, &out, opts); err != nil {
		t.Fatal(err)
	}
	if called != 1 || out.String() != "{\"channels\":[{\"channel\":\"codex\",\"web\":{\"code\":\"not_signed_in\"},\"fallback\":{\"source\":\"app-server\",\"code\":\"request_failed\"},\"windows\":[]}]}\n" {
		t.Fatal("unexpected fallback result")
	}
	out.Reset()
	if err := quotaProbeCommand(t.Context(), []string{"--home", t.TempDir(), "--channels", private}, &out, opts); err == nil ||
		err.Error() != "invalid_arguments" || out.Len() != 0 || called != 1 {
		t.Fatal("invalid arguments were not rejected with a safe code")
	}
}

type probeKeychainDenial struct{}

func (probeKeychainDenial) ExitCode() int { return 51 }
func (probeKeychainDenial) Error() string { return "fixture-probe-private-stderr" }

func TestQuotaProbeKeychainSwitchesAndRedaction(t *testing.T) {
	const (
		keyToken  = "fixture-probe-keychain-token"
		fileToken = "fixture-probe-file-token"
	)
	for _, tc := range []struct {
		name, env, code string
		flag            bool
		calls           int
	}{
		{name: "denied", code: quota.KeychainDenied, calls: 1},
		{name: "flag off", code: "ok", flag: true},
		{name: "environment off", env: "off", code: "ok"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("CREW_QUOTA_KEYCHAIN", tc.env)
			home := t.TempDir()
			t.Setenv("CLAUDE_CONFIG_DIR", home)
			if err := os.WriteFile(filepath.Join(home, ".credentials.json"),
				[]byte(`{"claudeAiOauth":{"accessToken":"`+fileToken+`"}}`), 0600); err != nil {
				t.Fatal(err)
			}
			args := []string{"--home", home, "--channels", "claude"}
			if tc.flag {
				args = append(args, "--no-keychain")
			}
			var calls int
			opts := func(creds quota.CLICredentials) quota.ProbeOptions {
				creds.GOOS = "darwin"
				creds.RunKeychain = func(context.Context, string, ...string) ([]byte, error) {
					calls++
					return []byte(`{"claudeAiOauth":{"accessToken":"` + keyToken + `"}}`), probeKeychainDenial{}
				}
				client := &http.Client{Transport: probeRoundTripFunc(func(req *http.Request) (*http.Response, error) {
					if req.Header.Get("Authorization") != "Bearer "+fileToken {
						t.Error("probe did not use the file credential")
					}
					return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"five_hour":{"utilization":20}}`))}, nil
				})}
				return quota.ProbeOptions{Web: quota.NewFetcher(creds, quota.Endpoints{}, client, "fixture")}
			}
			var out bytes.Buffer
			err := quotaProbeCommand(t.Context(), args, &out, opts)
			for _, secret := range []string{keyToken, fileToken, (probeKeychainDenial{}).Error()} {
				if strings.Contains(out.String(), secret) || err != nil && strings.Contains(err.Error(), secret) {
					t.Fatal("probe leaked credential output")
				}
			}
			var report quota.ProbeReport
			if err != nil || json.Unmarshal(out.Bytes(), &report) != nil || len(report.Channels) != 1 ||
				report.Channels[0].Web.Code != tc.code || len(report.Channels[0].Windows) != 1 || calls != tc.calls {
				t.Fatal("unexpected probe result or Keychain call count", err, calls)
			}
		})
	}
}
