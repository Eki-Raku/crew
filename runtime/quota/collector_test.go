package quota

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"crew.local/runtime/domain"
)

type memoryStore struct {
	target      domain.QuotaTarget
	records     []domain.DisplaySampleBatch
	compactions []time.Time
	interval    int
	busy        bool
}

func (s *memoryStore) QuotaTargets(context.Context, domain.MVPExecutable) ([]domain.QuotaTarget, error) {
	return []domain.QuotaTarget{s.target}, nil
}
func (s *memoryStore) QuotaProgramBusy(context.Context, string) (bool, error) { return s.busy, nil }
func (s *memoryStore) RecordManualDisplay(_ context.Context, _ domain.ManualDisplayTarget, b domain.DisplaySampleBatch, _ domain.MVPExecutable) error {
	s.records = append(s.records, b)
	if b.ErrorCode == TOSBlocked {
		s.target.Settings.WebReadEnabled = false
		s.target.Settings.DisabledReason = &b.ErrorCode
	}
	return nil
}
func (s *memoryStore) RecordQuotaMirror(ctx context.Context, target domain.ManualDisplayTarget, batch domain.DisplaySampleBatch, resolve domain.MVPExecutable) error {
	return s.RecordManualDisplay(ctx, target, batch, resolve)
}
func (s *memoryStore) ReadQuotaStatus(context.Context, domain.QuotaTarget) (domain.QuotaStatus, error) {
	return domain.QuotaStatus{Settings: s.target.Settings}, nil
}
func (s *memoryStore) MachineCollectorSettings(context.Context, string) (domain.ChannelCollectorSettings, error) {
	return s.target.Settings, nil
}
func (s *memoryStore) CollectionIntervalMinutes(context.Context) (int, error) { return s.interval, nil }
func (s *memoryStore) CompactQuotaDisplay(_ context.Context, at time.Time) error {
	s.compactions = append(s.compactions, at)
	return nil
}

func newMemoryStore(app string) *memoryStore {
	return &memoryStore{interval: 15, target: domain.QuotaTarget{Enabled: true, Settings: domain.ChannelCollectorSettings{WebReadEnabled: true},
		ManualDisplayTarget: domain.ManualDisplayTarget{ProjectID: "p", ChannelID: "c", Scope: domain.CollectorScope,
			Route: domain.DisplaySampleRoute{AppID: app, ExecutablePath: "fake-cli"}}}}
}

func TestBackoffEachVendorAndStatus(t *testing.T) {
	for _, app := range vendors {
		t.Run(app, func(t *testing.T) {
			for _, status := range []int{401, 403, 429} {
				t.Run(http.StatusText(status), func(t *testing.T) {
					synctest.Test(t, func(t *testing.T) {
						store := newMemoryStore(app)
						ticks := make(chan time.Time, 1)
						calls := 0
						f := fakeFetcher(fakeCredentials(), func(req *http.Request) (*http.Response, error) {
							calls++
							return reply(status, `{"message":"temporary failure"}`), nil
						})
						c := Start(t.Context(), Options{Store: store, Web: f, Ticks: ticks})
						defer func() { <-c.Stop() }()
						expect := func(n int) {
							t.Helper()
							synctest.Wait()
							if calls != n {
								t.Fatalf("requests %d want %d at %v", calls, n, time.Now())
							}
						}
						expect(1)
						delays := []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute, time.Hour, 2 * time.Hour, 2 * time.Hour}
						for i, delay := range delays {
							time.Sleep(delay - time.Nanosecond)
							ticks <- time.Now()
							expect(i + 1)
							time.Sleep(time.Nanosecond)
							ticks <- time.Now()
							expect(i + 2)
						}
						want := AuthExpired
						if status == 429 {
							want = RateLimited
						}
						for _, b := range store.records {
							if b.ErrorCode != want || len(b.Readings) != 0 {
								t.Fatalf("bad attempt %+v", b)
							}
						}
					})
				})
			}
		})
	}
}

type commandFunc func(context.Context, Command) ([]byte, error)

func (f commandFunc) Run(ctx context.Context, cmd Command) ([]byte, error) {
	return f(ctx, cmd)
}

type appServerFunc func(context.Context, string) (json.RawMessage, string, error)

func (f appServerFunc) ReadRateLimits(ctx context.Context, program string) (json.RawMessage, string, error) {
	return f(ctx, program)
}

func testFallback(t *testing.T) Fallbacks {
	return Fallbacks{
		Codex: appServerFunc(func(_ context.Context, cmd string) (json.RawMessage, string, error) {
			if cmd != "fake-cli" {
				t.Error("wrong selected CLI")
			}
			return json.RawMessage(`{"secondary":{"usedPercent":20,"windowDurationMins":300,"resetsAt":1782968400}}`), "fixture-account", nil
		}),
		Local: CLICredentials{Home: t.TempDir(), NoKeychain: true},
		Commands: commandFunc(func(_ context.Context, cmd Command) ([]byte, error) {
			if cmd.Program != "fake-cli" || !slices.Equal(cmd.Args, []string{"--print", "/usage", "--output-format", "json"}) {
				t.Error("wrong native command")
			}
			return []byte(fixture(t, "agy-usage-v1.json")), nil
		}),
	}
}

func TestTOSDisablesUntilExplicitEnable(t *testing.T) {
	for _, app := range vendors {
		t.Run(app, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				store := newMemoryStore(app)
				ticks := make(chan time.Time, 1)
				web := 0
				f := fakeFetcher(fakeCredentials(), func(req *http.Request) (*http.Response, error) {
					web++
					return reply(403, `{"error":"TOS_VIOLATION"}`), nil
				})
				c := Start(t.Context(), Options{Store: store, Web: f, Fallback: testFallback(t), Ticks: ticks})
				defer func() { <-c.Stop() }()
				synctest.Wait()
				if store.target.Settings.WebReadEnabled || store.records[0].ErrorCode != TOSBlocked {
					t.Fatal("switch remained on")
				}
				if app != "claude" && (len(store.records) != 2 || len(store.records[1].Readings) != 1) {
					t.Fatal("fallback was not sampled")
				}
				time.Sleep(15 * time.Minute)
				if _, err := c.Refresh(t.Context(), "p", "c"); err != nil {
					t.Fatal(err)
				}
				if web != 1 {
					t.Fatal("disabled web was retried")
				}
				store.target.Settings = domain.ChannelCollectorSettings{WebReadEnabled: true}
				time.Sleep(30 * time.Second)
				if _, err := c.Refresh(t.Context(), "p", "c"); err != nil {
					t.Fatal(err)
				}
				if web != 2 {
					t.Fatal("explicit re-enable did not resume web reads")
				}
			})
		})
	}
}

func TestExpiredAccessFollowsVendorPolicy(t *testing.T) {
	for _, app := range vendors {
		t.Run(app, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				store := newMemoryStore(app)
				requests := 0
				f := fakeFetcher(credentialFunc(func(context.Context, string) (Credentials, error) {
					return Credentials{AccessToken: "fixture-expired", ExpiresAt: time.Now().Add(-time.Second)}, nil
				}), func(*http.Request) (*http.Response, error) {
					requests++
					return reply(401, "{}"), nil
				})
				c := Start(t.Context(), Options{Store: store, Web: f, Fallback: testFallback(t), Ticks: make(chan time.Time)})
				defer func() { <-c.Stop() }()
				synctest.Wait()
				if store.records[0].ErrorCode != AuthExpired || len(store.records[0].Readings) != 0 {
					t.Fatal("missing expired receipt")
				}
				switch app {
				case "codex":
					if requests != 0 || len(store.records) != 2 || store.records[1].Source != "app-server" {
						t.Fatal("Codex did not use only the native fallback")
					}
				case "claude":
					if requests != 1 || len(store.records) != 1 {
						t.Fatal("Claude did not try the local token exactly once")
					}
				}
			})
		})
	}
}

func TestAntigravitySwitchAndTransientBackoff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		store := newMemoryStore("antigravity")
		ticks := make(chan time.Time, 1)
		var runs int
		f := fakeFetcher(fakeCredentials(), func(*http.Request) (*http.Response, error) {
			t.Error("Antigravity reached HTTP transport")
			return nil, errors.New("unexpected HTTP request")
		})
		fallback := testFallback(t)
		fallback.Commands = commandFunc(func(_ context.Context, cmd Command) ([]byte, error) {
			runs++
			if runs == 2 {
				return nil, context.DeadlineExceeded
			}
			return []byte(fixture(t, "agy-usage-v1.json")), nil
		})
		c := Start(t.Context(), Options{Store: store, Web: f, Fallback: fallback, Ticks: ticks})
		defer func() { <-c.Stop() }()
		synctest.Wait()
		if runs != 1 || len(store.records) != 1 || store.records[0].Source != agySource || len(store.records[0].Readings) != 5 {
			t.Fatal("unexpected Antigravity initial receipt")
		}
		time.Sleep(30 * time.Second)
		if _, err := c.Refresh(t.Context(), "p", "c"); err != nil {
			t.Fatal(err)
		}
		if len(store.records) != 2 || store.records[1].ErrorCode != RequestFailed || len(store.records[1].Readings) != 0 {
			t.Fatal("failed attempt produced a sample")
		}
		time.Sleep(30 * time.Second)
		if _, err := c.Refresh(t.Context(), "p", "c"); err != nil || runs != 2 {
			t.Fatal("manual refresh bypassed backoff")
		}
		store.target.Settings.WebReadEnabled = false
		time.Sleep(15 * time.Minute)
		ticks <- time.Now()
		synctest.Wait()
		if runs != 2 || store.records[len(store.records)-1].ErrorCode != Disabled {
			t.Fatal("disabled Antigravity launched the CLI")
		}
	})
}

func TestClaudeKeychainDenialKeepsFileFallbackDuringCooldown(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "")
	synctest.Test(t, func(t *testing.T) {
		store := newMemoryStore("claude")
		store.interval = 5
		ticks := make(chan time.Time, 1)
		var keychainCalls, webCalls int
		f := fakeFetcher(CLICredentials{
			GOOS: "darwin",
			RunKeychain: func(context.Context, string, ...string) ([]byte, error) {
				keychainCalls++
				return fakeClaudeJSON(fakeKeychainToken, testAt), fakeKeychainExit(51)
			},
			readFile: func(string, string) (Credentials, error) {
				return Credentials{AccessToken: "fixture-file-token"}, nil
			},
		}, func(*http.Request) (*http.Response, error) {
			webCalls++
			return reply(200, claudeQuotaReply), nil
		})
		c := Start(t.Context(), Options{Store: store, Web: f, Ticks: ticks})
		defer func() { <-c.Stop() }()
		synctest.Wait()
		if keychainCalls != 1 || webCalls != 1 || len(store.records) != 1 ||
			store.records[0].ErrorCode != KeychainDenied || len(store.records[0].Readings) != 1 {
			t.Fatal("denial or file quota was not recorded")
		}
		time.Sleep(5 * time.Minute)
		ticks <- time.Now()
		synctest.Wait()
		if keychainCalls != 1 || webCalls != 2 {
			t.Fatal("cooldown did not skip only Keychain")
		}
		time.Sleep(5*time.Hour + 55*time.Minute - time.Nanosecond)
		ticks <- time.Now()
		synctest.Wait()
		if keychainCalls != 1 || webCalls != 3 {
			t.Fatal("early Keychain retry")
		}
		time.Sleep(5 * time.Minute)
		ticks <- time.Now()
		synctest.Wait()
		if keychainCalls != 2 || webCalls != 4 {
			t.Fatal("Keychain did not retry after cooldown")
		}
	})
}

func registerClaudeQuotaProject(t *testing.T, store *domain.Store) {
	t.Helper()
	call := func(op, data string) {
		t.Helper()
		raw := fmt.Appendf(nil, `{"version":"crew.v1","kind":"request","request_id":%q,"op":%q,"data":%s}`, op, op, data)
		response, err := store.Call(t.Context(), raw)
		if err != nil || !bytes.Contains(response, []byte(`"ok":true`)) {
			t.Fatalf("fixture %s: %s (%v)", op, response, err)
		}
	}
	call("channel.connect", `{"channel_id":"claude-fixture","app_id":"claude","kind":"subscription","credential_ref":"os-profile:claude-default",
		"enabled":true,"candidate_scope":"fixture","model_value":"sonnet"}`)
	call("controller.create", `{"employee_id":"controller","position_id":"pos-system","name":"Controller",
		"config":{"revision":1,"model":"fixture-sonnet","harness":"claude","channel_id":"claude-fixture","duty_prompt":"Monitor quota"},
		"confirmation":{"kind":"user","ref":"fixture"}}`)
	call("project.create", `{"project_id":"fixture-project","kind":"daily","name":"Fixture project","work_mode":"development","roots":[],
		"positions":[{"id":"fixture-lead","project_id":"fixture-project","parent_id":"pos-system","level":"coordinator","name":"Lead"}],
		"confirmation":{"kind":"user","ref":"fixture"}}`)
	call("employee.hire", `{"project_id":"fixture-project","employee_id":"fixture-employee","name":"Fixture employee","position_id":"fixture-lead","group":"execution",
		"config":{"revision":1,"model":"fixture-sonnet","harness":"claude","channel_id":"claude-fixture","duty_prompt":"Observe quota"},
		"confirmation":{"kind":"user","ref":"fixture"}}`)
}

func TestClaudeKeychainDenialPersistsWithoutSecrets(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "")
	const fileToken = "fixture-fallback-file-secret"
	machine := t.TempDir()
	cli := filepath.Join(t.TempDir(), "fake-claude")
	program := []byte("offline fixture")
	if err := os.WriteFile(cli, program, 0700); err != nil {
		t.Fatal(err)
	}
	store, err := domain.OpenWithVerifier(machine, func(context.Context, domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		return domain.ChannelProbeResult{Connection: "verified", AuthMethod: "fixture", Models: []string{"fixture-sonnet"},
			Route: &domain.VerifiedRoute{ProviderScope: "fixture-profile", ExecutablePath: cli, ExecutableVersion: "fixture",
				Fingerprint: fmt.Sprintf("%x", sha256.Sum256(program))}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	registerClaudeQuotaProject(t, store)

	var calls atomic.Int64
	credentials := CLICredentials{
		GOOS: "darwin",
		RunKeychain: func(context.Context, string, ...string) ([]byte, error) {
			calls.Add(1)
			return fakeClaudeJSON(fakeKeychainToken, testAt), fakeKeychainExit(51)
		},
		readFile: func(string, string) (Credentials, error) {
			return Credentials{AccessToken: fileToken}, nil
		},
	}
	var logs bytes.Buffer
	sample := func(at time.Time) domain.QuotaStatus {
		t.Helper()
		web := fakeFetcher(credentials, func(req *http.Request) (*http.Response, error) {
			if req.Header.Get("Authorization") != "Bearer "+fileToken {
				t.Error("unexpected file credential")
			}
			return reply(200, `{"five_hour":{"utilization":25},"account_id":"`+fileToken+`"}`), nil
		})
		resolve := func(app string) (string, error) {
			if app == "claude" {
				return cli, nil
			}
			return "", os.ErrNotExist
		}
		c := &Collector{ctx: t.Context(), channels: make(map[string]*schedule), opt: Options{
			Store: store, Resolve: resolve, Web: web, Now: func() time.Time { return at },
			Report: func(code string) { logs.WriteString(code) },
		}}
		machine, err := c.Refresh(t.Context(), "", "claude")
		c.wg.Wait()
		if err != nil || len(machine.State) != 1 || len(machine.Readings) != 1 ||
			machine.State[0].LastSuccessAt == nil || machine.Readings[0].ChannelID != "claude" {
			t.Fatalf("machine file fallback missing: %+v (%v)", machine, err)
		}
		got, err := c.Status(t.Context(), "fixture-project", "claude-fixture")
		if err != nil || len(got.State) != 1 || len(got.Readings) != 1 {
			t.Fatalf("one source with file readings expected: %+v (%v)", got, err)
		}
		return got
	}
	got := sample(testAt)
	if got.State[0].LastErrorCode == nil || *got.State[0].LastErrorCode != KeychainDenied ||
		got.State[0].LastSuccessAt == nil || calls.Load() != 1 {
		t.Fatal("missing persisted Keychain denial or file success")
	}
	if denied, err := store.LastQuotaKeychainDenial(t.Context(), "antigravity"); err != nil || !denied.IsZero() {
		t.Fatalf("Claude denial changed Antigravity cooldown: %v (%v)", denied, err)
	}
	sample(testAt.Add(time.Hour))
	sample(testAt.Add(6*time.Hour - time.Nanosecond))
	if calls.Load() != 1 {
		t.Fatal("fresh collector did not honor the persisted cooldown")
	}
	sample(testAt.Add(6 * time.Hour))
	if calls.Load() != 2 {
		t.Fatal("persisted cooldown was extended by file reads")
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	status, _ := json.Marshal(got)
	for _, secret := range []string{fakeKeychainToken, fakeStderrToken, fileToken} {
		if bytes.Contains(status, []byte(secret)) || strings.Contains(logs.String(), secret) {
			t.Fatal("credential leaked into status or logs")
		}
	}
	files, err := filepath.Glob(filepath.Join(machine, "crew-v1", "control.sqlite3*"))
	if err != nil || len(files) == 0 {
		t.Fatal("fixture database is missing")
	}
	for _, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, secret := range []string{fakeKeychainToken, fakeStderrToken, fileToken} {
			if bytes.Contains(data, []byte(secret)) {
				t.Fatal("credential leaked into SQLite")
			}
		}
	}
}

func TestCollectorFloorSingleFlightSwitchAndCompaction(t *testing.T) {
	raw := fixture(t, "cc-switch-4.0.47-codex.json")
	synctest.Test(t, func(t *testing.T) {
		store := newMemoryStore("codex")
		ticks := make(chan time.Time, 1)
		var calls int
		unblock := make(chan struct{})
		f := fakeFetcher(fakeCredentials(), func(*http.Request) (*http.Response, error) {
			calls++
			if calls == 1 {
				<-unblock
			}
			return reply(200, raw), nil
		})
		c := Start(t.Context(), Options{Store: store, Web: f, Fallback: testFallback(t), Ticks: ticks})
		defer func() { <-c.Stop() }()
		synctest.Wait()
		if len(store.compactions) != 1 {
			t.Fatal("no startup compaction")
		}
		results := make(chan error, 2)
		for range 2 {
			go func() { _, err := c.Refresh(t.Context(), "p", "c"); results <- err }()
		}
		synctest.Wait()
		if calls != 1 || len(results) != 0 {
			t.Fatal("manual refresh did not join active flight")
		}
		close(unblock)
		for range 2 {
			if err := <-results; err != nil {
				t.Fatal(err)
			}
		}
		synctest.Wait()
		time.Sleep(30*time.Second - time.Nanosecond)
		if _, err := c.Refresh(t.Context(), "p", "c"); err != nil || calls != 1 {
			t.Fatalf("floor missed, calls=%d err=%v", calls, err)
		}
		time.Sleep(time.Nanosecond)
		if _, err := c.Refresh(t.Context(), "p", "c"); err != nil || calls != 2 {
			t.Fatalf("floor boundary missed, calls=%d err=%v", calls, err)
		}
		store.target.Settings.WebReadEnabled = false
		time.Sleep(30 * time.Second)
		if _, err := c.Refresh(t.Context(), "p", "c"); err != nil || calls != 2 {
			t.Fatalf("web switch missed, calls=%d err=%v", calls, err)
		}
		if n := len(store.records); n != 4 || store.records[2].ErrorCode != Disabled || store.records[3].Source != "app-server" {
			t.Fatalf("%+v", store.records)
		}
		store.busy = true
		time.Sleep(30 * time.Second)
		if _, err := c.Refresh(t.Context(), "p", "c"); err != nil || len(store.records) != 5 {
			t.Fatal("fallback ran while CLI was busy")
		}
		time.Sleep(24 * time.Hour)
		ticks <- time.Now()
		synctest.Wait()
		if len(store.compactions) != 2 {
			t.Fatal("no daily compaction")
		}
	})
}

func TestBackgroundUsesConfiguredInterval(t *testing.T) {
	raw := fixture(t, "cc-switch-4.0.47-codex.json")
	synctest.Test(t, func(t *testing.T) {
		store := newMemoryStore("codex")
		store.interval = 5
		ticks := make(chan time.Time, 1)
		f := fakeFetcher(fakeCredentials(), func(*http.Request) (*http.Response, error) { return reply(200, raw), nil })
		c := Start(t.Context(), Options{Store: store, Web: f, Ticks: ticks})
		defer func() { <-c.Stop() }()
		synctest.Wait()
		time.Sleep(5*time.Minute - time.Nanosecond)
		ticks <- time.Now()
		synctest.Wait()
		if len(store.records) != 1 {
			t.Fatal("early poll")
		}
		time.Sleep(time.Nanosecond)
		ticks <- time.Now()
		synctest.Wait()
		if len(store.records) != 2 {
			t.Fatal("interval ignored")
		}
	})
}

func TestQuotaCredentialRedactionInStore(t *testing.T) {
	machine := t.TempDir()
	store, err := domain.Open(machine)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	raw, _ := json.Marshal(map[string]string{"name": "offline quota fixture", "directory": t.TempDir()})
	created, err := store.CallMVP(t.Context(), domain.MVPRequest{Op: "project.create", ID: "redaction-fixture", Data: raw}, nil)
	if err != nil || !created.OK {
		t.Fatalf("fixture project: %+v %v", created, err)
	}
	project := created.Data.(map[string]any)["project_id"].(string)
	reason := "user"
	if err := store.SetChannelCollectorSettings(t.Context(), project+":antigravity", domain.ChannelCollectorSettings{DisabledReason: &reason}); err != nil {
		t.Fatal(err)
	}
	const secret = "fixture-fake-secret-never-stored-191"
	creds := credentialFunc(func(context.Context, string) (Credentials, error) {
		return Credentials{AccessToken: secret, AccountID: "fixture-account"}, nil
	})
	var forbidden atomic.Bool
	f := fakeFetcher(creds, func(req *http.Request) (*http.Response, error) {
		if req.Header.Get("Authorization") != "Bearer "+secret {
			t.Error("fixture credential not used")
		}
		if forbidden.Load() {
			return reply(403, `{"error":"TOS_VIOLATION","Authorization":"Bearer `+secret+`","token":"`+secret+`"}`), nil
		}
		return reply(200, `{"account_id":"fixture-account","ignored_token":"`+secret+`","rate_limit":{"primary_window":{"limit_window_seconds":18000,"used_percent":20}}}`), nil
	})
	var elapsed atomic.Int64
	var logs bytes.Buffer
	home := t.TempDir()
	if err := os.Mkdir(filepath.Join(home, ".codex"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".codex", "auth.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	c := Start(t.Context(), Options{Store: store, Web: f, Ticks: make(chan time.Time),
		Fallback: Fallbacks{Local: CLICredentials{Home: home, NoKeychain: true}},
		Resolve:  func(string) (string, error) { return "", os.ErrNotExist },
		Now:      func() time.Time { return testAt.Add(time.Duration(elapsed.Load())) },
		Report:   func(code string) { logs.WriteString(code) },
	})
	defer func() { <-c.Stop() }()
	got, err := c.Refresh(t.Context(), project, project+":codex")
	if err != nil || len(got.Readings) != 1 || got.Readings[0].AccountRef != accountRef("fixture-account") {
		t.Fatalf("successful result %+v: %v", got, err)
	}
	forbidden.Store(true)
	elapsed.Store(int64(time.Minute))
	got, err = c.Refresh(t.Context(), project, project+":codex")
	if err != nil || got.Settings.WebReadEnabled || len(got.State) != 1 || *got.State[0].LastErrorCode != TOSBlocked || len(got.Readings) != 1 {
		t.Fatalf("blocked result %+v: %v", got, err)
	}
	if strings.Contains(fmt.Sprint(err), secret) {
		t.Fatal("secret leaked to error")
	}
	<-c.Stop()
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	files, err := os.ReadDir(filepath.Join(machine, "crew-v1"))
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		if !strings.HasPrefix(file.Name(), "control.sqlite3") {
			continue
		}
		body, err := os.ReadFile(filepath.Join(machine, "crew-v1", file.Name()))
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(body, []byte(secret)) {
			t.Fatal("secret leaked to SQLite")
		}
	}
	encoded, _ := json.Marshal(got)
	if bytes.Contains(encoded, []byte(secret)) || strings.Contains(logs.String(), secret) {
		t.Fatal("secret leaked to status or logs")
	}
}

func TestCodexAppServerWeeklyFallbackDefersWhileBusy(t *testing.T) {
	for _, webEnabled := range []bool{false, true} {
		t.Run(fmt.Sprint(webEnabled), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				store := newMemoryStore("codex")
				store.target.Settings.WebReadEnabled = webEnabled
				store.busy = true
				calls := 0
				web := fakeFetcher(fakeCredentials(), func(*http.Request) (*http.Response, error) {
					return reply(500, "{}"), nil
				})
				fake := appServerFunc(func(_ context.Context, program string) (json.RawMessage, string, error) {
					calls++
					if program != "fake-cli" {
						t.Fatalf("program %s", program)
					}
					return json.RawMessage(`{"rateLimits":{"primary":{"usedPercent":0,"windowDurationMins":10080,"resetsAt":1783555200}}}`), "fixture@example.invalid", nil
				})
				c := Start(t.Context(), Options{Store: store, Web: web, Fallback: Fallbacks{Codex: fake}, Ticks: make(chan time.Time)})
				defer func() { <-c.Stop() }()
				synctest.Wait()
				if calls != 0 {
					t.Fatal("fallback entered a busy CLI")
				}
				store.busy = false
				time.Sleep(refreshFloor)
				if _, err := c.Refresh(t.Context(), "p", "c"); err != nil {
					t.Fatal(err)
				}
				batch := store.records[len(store.records)-1]
				if calls != 1 || batch.Source != "app-server" || len(batch.Readings) != 1 ||
					batch.AccountRef != accountRef("fixture@example.invalid") ||
					!bytes.Contains(batch.Readings[0], []byte(`"id":"seven_day"`)) ||
					bytes.Contains(batch.Readings[0], []byte("reset_time")) {
					t.Fatalf("calls %d, fallback %+v", calls, batch)
				}
			})
		})
	}
}
