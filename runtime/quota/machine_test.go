package quota

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/domain"
)

func TestMachineQuotaDetection(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "")
	keychainCalls := 0
	for _, tc := range []struct {
		app, artifact string
	}{
		{"codex", ".codex/auth.json"},
		{"claude", ".claude"},
		{"antigravity", ".gemini/antigravity-cli"},
	} {
		t.Run(tc.app, func(t *testing.T) {
			home := t.TempDir()
			local := CLICredentials{Home: home, GOOS: "darwin", RunKeychain: func(context.Context, string, ...string) ([]byte, error) {
				keychainCalls++
				return nil, fakeKeychainExit(51)
			}}
			program := filepath.Join(home, "fixture-cli")
			if err := os.WriteFile(program, []byte("fixture"), 0700); err != nil {
				t.Fatal(err)
			}
			resolve := func(string) (string, error) { return program, nil }
			if path, detection := local.detectTool(tc.app, nil); path != "" || detection != undetected {
				t.Fatalf("empty profile detected: %q (%s)", path, detection)
			}
			if path, detection := local.detectTool(tc.app, resolve); path == "" || detection != "cli" {
				t.Fatalf("CLI-only profile not detected: %q (%s)", path, detection)
			}
			artifact := filepath.Join(home, tc.artifact)
			dir := artifact
			if tc.app == "codex" {
				dir = filepath.Dir(artifact)
			}
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			if tc.app == "codex" {
				if _, detection := local.detectTool(tc.app, nil); detection != undetected {
					t.Fatalf("Codex directory alone detected: %s", detection)
				}
				if err := os.WriteFile(artifact, []byte("invalid JSON is still a file"), 0000); err != nil {
					t.Fatal(err)
				}
			}
			if path, detection := local.detectTool(tc.app, nil); path != "" || detection != "credential_file" {
				t.Fatalf("artifact-only profile not detected: %q (%s)", path, detection)
			}
			if _, detection := local.detectTool(tc.app, resolve); detection != "cli" {
				t.Fatalf("CLI detection must have precedence: %s", detection)
			}
		})
	}
	if keychainCalls != 0 {
		t.Fatalf("detection called Keychain %d times", keychainCalls)
	}
}

func TestMachineCollectorProjectsShareOneReadPerTool(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	home := t.TempDir()
	programs := map[string]string{}
	executable := []byte("fixture executable")
	for _, app := range machineTools {
		programs[app] = filepath.Join(home, app)
		if err := os.WriteFile(programs[app], executable, 0700); err != nil {
			t.Fatal(err)
		}
	}
	resolve := func(app string) (string, error) { return programs[app], nil }
	store, err := domain.OpenWithVerifier(t.TempDir(), func(context.Context, domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		return domain.ChannelProbeResult{Connection: "verified", AuthMethod: "fixture", Models: []string{"fixture-sonnet"},
			Route: &domain.VerifiedRoute{ProviderScope: "fixture-profile", ExecutablePath: programs["claude"],
				ExecutableVersion: "fixture", Fingerprint: fmt.Sprintf("%x", sha256.Sum256(executable))}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	now := testAt
	var order []string
	web := fakeFetcher(fakeCredentials(), func(req *http.Request) (*http.Response, error) {
		if req.URL.Host == "claude.invalid" {
			order = append(order, "claude")
			return reply(200, claudeQuotaReply), nil
		}
		order = append(order, "codex")
		return reply(200, fixture(t, "cc-switch-4.0.47-codex.json")), nil
	})
	fallback := testFallback(t)
	fallback.Commands = commandFunc(func(_ context.Context, cmd Command) ([]byte, error) {
		order = append(order, "antigravity")
		return []byte(fixture(t, "agy-usage-v1.json")), nil
	})
	c := &Collector{ctx: t.Context(), channels: map[string]*schedule{}, opt: Options{
		Store: store, Resolve: resolve, Web: web, Fallback: fallback, Now: func() time.Time { return now },
		Report: func(code string) { t.Errorf("collector: %s", code) },
	}}
	c.background()
	machine, err := c.MachineStatus(t.Context())
	if err != nil || len(machine.Tools) != 3 || fmt.Sprint(order) != "[codex claude antigravity]" {
		t.Fatalf("collection without projects: %+v calls=%v (%v)", machine, order, err)
	}
	for _, tool := range machine.Tools {
		if !tool.Detected || tool.Detection != "cli" || len(tool.Readings) == 0 || len(tool.State) != 1 {
			t.Fatalf("missing machine data: %+v", tool)
		}
	}
	projectRequest, _ := json.Marshal(map[string]string{"name": "offline quota project", "directory": t.TempDir()})
	project, err := store.CallMVP(t.Context(), domain.MVPRequest{Op: "project.create", ID: "machine-quota-project", Data: projectRequest}, nil)
	if err != nil || !project.OK {
		t.Fatalf("fixture project: %+v (%v)", project, err)
	}
	projectID := project.Data.(map[string]any)["project_id"].(string)
	registerClaudeQuotaProject(t, store)
	now = now.Add(15 * time.Minute)
	c.background()
	if fmt.Sprint(order) != "[codex claude antigravity codex claude antigravity]" {
		t.Fatalf("project channels caused duplicate provider reads: %v", order)
	}
	for _, app := range machineTools {
		project, channel := projectID, projectID+":"+app
		if app == "claude" {
			project, channel = "fixture-project", "claude-fixture"
		}
		physical, err := c.Refresh(t.Context(), project, channel)
		if err != nil || len(physical.Readings) == 0 || physical.Readings[0].ChannelID != channel ||
			physical.Readings[0].SampledAt != now.Format(time.RFC3339Nano) {
			t.Fatalf("project receipt not synchronized: %s %+v (%v)", app, physical, err)
		}
		public, err := c.Refresh(t.Context(), "", app)
		if err != nil || len(public.Readings) != len(physical.Readings) || public.Readings[0].ChannelID != app {
			t.Fatalf("machine receipt not synchronized: %s %+v (%v)", app, public, err)
		}
	}
	if len(order) != 6 {
		t.Fatalf("manual refresh did not share the collection floor: %v", order)
	}
	now = now.Add(refreshFloor)
	if _, err := c.Refresh(t.Context(), "", "codex"); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Refresh(t.Context(), projectID, projectID+":codex"); err != nil || len(order) != 7 {
		t.Fatalf("manual floor expired independently by scope: %v (%v)", order, err)
	}
}

func TestMachineCollectorBackoffAndSwitch(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	home := t.TempDir()
	if err := os.Mkdir(filepath.Join(home, ".claude"), 0700); err != nil {
		t.Fatal(err)
	}
	store, err := domain.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	calls, code := 0, 429
	web := fakeFetcher(fakeCredentials(), func(*http.Request) (*http.Response, error) {
		calls++
		return reply(code, `{"error":"TOS_VIOLATION"}`), nil
	})
	now := testAt
	c := &Collector{ctx: t.Context(), channels: map[string]*schedule{}, opt: Options{
		Store: store, Web: web, Fallback: Fallbacks{Local: CLICredentials{Home: home}}, Now: func() time.Time { return now },
		Report: func(code string) { t.Errorf("collector: %s", code) },
	}}
	refresh := func(app string) domain.QuotaStatus {
		t.Helper()
		got, err := c.Refresh(t.Context(), "", app)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := refresh("codex"); calls != 0 || len(got.State) != 0 {
		t.Fatalf("undetected tool generated a receipt: %+v (calls %d)", got, calls)
	}
	expectError := func(got domain.QuotaStatus, count int, want string, enabled bool) {
		t.Helper()
		if calls != count || got.Settings.WebReadEnabled != enabled || len(got.Readings) != 0 ||
			len(got.State) != 1 || got.State[0].LastErrorCode == nil || *got.State[0].LastErrorCode != want {
			t.Fatalf("expected %s after %d calls: %+v (calls %d)", want, count, got, calls)
		}
	}
	expectError(refresh("claude"), 1, RateLimited, true)
	now = now.Add(refreshFloor)
	expectError(refresh("claude"), 1, RateLimited, true)
	now = now.Add(refreshFloor)
	code = 403
	c.background()
	expectError(refresh("claude"), 2, TOSBlocked, false)
	now = now.Add(15 * time.Minute)
	expectError(refresh("claude"), 2, TOSBlocked, false)

	reason := "user"
	if err := store.SetMachineCollectorSettings(t.Context(), "claude", domain.ChannelCollectorSettings{DisabledReason: &reason}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(15 * time.Minute)
	expectError(refresh("claude"), 2, Disabled, false)
	if err := store.SetMachineCollectorSettings(t.Context(), "claude", domain.ChannelCollectorSettings{WebReadEnabled: true}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(refreshFloor)
	expectError(refresh("claude"), 3, TOSBlocked, false)
}
