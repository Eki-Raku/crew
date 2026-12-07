package mvp

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/quota"
)

var updateQuotaGolden = flag.Bool("update-quota-golden", false, "regenerate the quota fixtures")

func quotaTestProject(t *testing.T, store *domain.Store) string {
	t.Helper()
	data, _ := json.Marshal(map[string]string{"name": "额度测试项目", "directory": t.TempDir()})
	r, err := store.CallMVP(t.Context(), domain.MVPRequest{Op: "project.create", ID: "quota-fixture-project", Data: data}, nil)
	if err != nil || !r.OK {
		t.Fatalf("project: %+v %v", r, err)
	}
	return r.Data.(map[string]any)["project_id"].(string)
}

func noQuotaCLI(string) (string, error) { return "", os.ErrNotExist }

func TestDesktopQuotaStatusGolden(t *testing.T) {
	store, err := domain.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	project := quotaTestProject(t, store)
	physical := project + ":codex"
	targets, err := store.QuotaTargets(t.Context(), noQuotaCLI)
	if err != nil {
		t.Fatal(err)
	}
	var target domain.QuotaTarget
	for _, candidate := range targets {
		if candidate.ChannelID == physical {
			target = candidate
		}
	}
	at := time.Date(2026, 7, 2, 0, 0, 0, 0, time.UTC)
	success := domain.QuotaDisplayBatch(physical, "web", "", "", at, nil)
	success.Readings = []json.RawMessage{json.RawMessage(`{"channel_id":"` + physical + `","quota_group_id":null,"measure":"quota","value":1,
		"unit":"fraction","scope":"remaining","estimated":false,"status":"available","sampled_at":"2026-07-02T00:00:00Z",
		"meter":{"source":"web","window":{"id":"five_hour","label":"five_hour"}}}`)}
	if err := store.RecordManualDisplay(t.Context(), target.ManualDisplayTarget, success, noQuotaCLI); err != nil {
		t.Fatal(err)
	}
	batch := domain.QuotaDisplayBatch(physical, "web", "", "tos_blocked", at.Add(time.Minute), nil)
	if err := store.RecordManualDisplay(t.Context(), target.ManualDisplayTarget, batch, noQuotaCLI); err != nil {
		t.Fatal(err)
	}
	d := &Service{ctx: t.Context(), org: organization{store: store}}
	d.org.quota.Store(quota.Start(t.Context(), quota.Options{Store: store, Resolve: noQuotaCLI, Ticks: make(chan time.Time)}))
	defer d.Shutdown(t.Context())
	req := domain.MVPRequest{Op: "quota.status.read", Data: json.RawMessage(`{"project_id":"` + project + `","channel_id":"` + physical + `"}`)}
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	out, err := d.CallMVP(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	assertQuotaGolden(t, "quota-status.response.json", raw, out)
	settings := `{"op":"quota.settings.update","data":{"project_id":"` + project + `","channel_id":"` + physical + `","web_read_enabled":true}}`
	if reply, err := d.CallMVP(settings); err != nil || !bytes.Contains([]byte(reply), []byte(`"web_read_enabled":true`)) {
		t.Fatalf("re-enable %s %v", reply, err)
	}
}

func assertQuotaGolden(t *testing.T, name string, request json.RawMessage, response string) {
	t.Helper()
	type fixture struct {
		Request  json.RawMessage `json:"request"`
		Response json.RawMessage `json:"response"`
	}
	got, err := json.MarshalIndent(fixture{request, json.RawMessage(response)}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(got, '\n')
	path := filepath.Join("..", "..", "..", "contracts", "testdata", "mvp-monitor", name)
	if *updateQuotaGolden {
		if err := os.WriteFile(path, got, 0644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("quota fixture mismatch (%v)\n%s", err, got)
	}
}

func TestDesktopQuotaHistoryGolden(t *testing.T) {
	store, err := domain.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	project := quotaTestProject(t, store)
	physical := project + ":codex"
	targets, err := store.QuotaTargets(t.Context(), noQuotaCLI)
	if err != nil {
		t.Fatal(err)
	}
	var target domain.QuotaTarget
	for _, candidate := range targets {
		if candidate.ChannelID == physical {
			target = candidate
		}
	}
	at := time.Date(2026, 7, 2, 0, 0, 0, 0, time.UTC)
	record := func(stamp time.Time, windows ...string) {
		t.Helper()
		batch := domain.QuotaDisplayBatch(physical, "web", "", "", stamp, nil)
		for _, window := range windows {
			sample := `{"channel_id":"` + physical + `","quota_group_id":null,"measure":"quota","value":0.75,
				"unit":"fraction","scope":"remaining","estimated":false,"status":"available","sampled_at":"` + batch.AttemptedAt + `",
				"meter":{"source":"web","window":{"id":"` + window + `","label":"` + window + `"}}}`
			batch.Readings = append(batch.Readings, json.RawMessage(sample))
		}
		if err := store.RecordManualDisplay(t.Context(), target.ManualDisplayTarget, batch, noQuotaCLI); err != nil {
			t.Fatal(err)
		}
	}
	record(at, "seven_day", "five_hour")
	record(at.Add(time.Minute), "five_hour")
	record(at.Add(2*time.Minute), "five_hour")
	d := &Service{ctx: t.Context(), org: organization{store: store}}
	call := func(project, channel, from, to string) (json.RawMessage, string) {
		t.Helper()
		data, err := json.Marshal(map[string]string{"project_id": project, "channel_id": channel, "from": from, "to": to})
		if err != nil {
			t.Fatal(err)
		}
		req, err := json.Marshal(domain.MVPRequest{Op: domain.MVPQuotaHistoryOp, Data: data})
		if err != nil {
			t.Fatal(err)
		}
		out, err := d.CallMVP(string(req))
		if err != nil {
			t.Fatal(err)
		}
		return req, out
	}
	req, out := call(project, physical, "2026-07-02T08:00:00+08:00", "2026-07-02T08:02:00+08:00")
	assertQuotaGolden(t, "quota-history.response.json", req, out)

	if err := store.CompactQuotaDisplay(t.Context(), at.Add(91*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	_, out = call(project, physical, "2026-07-02T00:00:00Z", "2026-07-02T00:02:00Z")
	var compacted struct {
		Data struct{ Readings []domain.QuotaReading }
	}
	if err := json.Unmarshal([]byte(out), &compacted); err != nil || len(compacted.Data.Readings) != 1 ||
		compacted.Data.Readings[0].Window != "seven_day" {
		t.Fatalf("compacted history: %s (%v)", out, err)
	}
	for _, test := range []struct{ name, project, channel, from, to, want string }{
		{"empty", project, project + ":antigravity", "2026-07-02T00:00:00Z", "2026-08-02T00:00:00Z", `"readings":[]`},
		{"project missing", "missing-project", physical, "2026-07-02T00:00:00Z", "2026-07-03T00:00:00Z", `"code":"not_found"`},
		{"slug", project, "codex", "2026-07-02T00:00:00Z", "2026-07-03T00:00:00Z", `"code":"not_found"`},
		{"missing offset", project, physical, "2026-07-02T00:00:00", "2026-07-03T00:00:00Z", `"code":"invalid_request"`},
		{"invalid offset", project, physical, "2026-07-02T00:00:00+00:60", "2026-07-03T00:00:00Z", `"code":"invalid_request"`},
		{"same instant", project, physical, "2026-07-02T08:00:00+08:00", "2026-07-02T00:00:00Z", `"code":"invalid_request"`},
		{"31 days plus fractional second", project, physical, "2026-07-02T00:00:00Z", "2026-08-02T00:00:00.0000000001Z", `"code":"invalid_request"`},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, out := call(test.project, test.channel, test.from, test.to)
			if !bytes.Contains([]byte(out), []byte(test.want)) {
				t.Fatalf("history: %s", out)
			}
		})
	}
}

type desktopQuotaCredentials struct{}

func (desktopQuotaCredentials) Read(context.Context, string) (quota.Credentials, error) {
	return quota.Credentials{AccessToken: "offline-fake-access"}, nil
}

type desktopQuotaTransport struct {
	start, stopped chan struct{}
}

func (t desktopQuotaTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	close(t.start)
	<-req.Context().Done()
	close(t.stopped)
	return nil, req.Context().Err()
}

func TestDesktopQuotaLifecycle(t *testing.T) {
	store, err := domain.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	project := quotaTestProject(t, store)
	reason := "user"
	if err := store.SetChannelCollectorSettings(t.Context(), project+":antigravity", domain.ChannelCollectorSettings{DisabledReason: &reason}); err != nil {
		t.Fatal(err)
	}
	d := &Service{ctx: t.Context(), org: organization{store: store}}
	fakeHTTP := desktopQuotaTransport{start: make(chan struct{}), stopped: make(chan struct{})}
	web := quota.NewFetcher(desktopQuotaCredentials{}, quota.Endpoints{Codex: "https://fixture.invalid"}, &http.Client{Transport: fakeHTTP}, "fixture")
	home := t.TempDir()
	if err := os.Mkdir(filepath.Join(home, ".codex"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".codex", "auth.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	d.org.quota.Store(quota.Start(t.Context(), quota.Options{Store: store, Resolve: noQuotaCLI, Web: web, Ticks: make(chan time.Time),
		Fallback: quota.Fallbacks{Local: quota.CLICredentials{Home: home, NoKeychain: true}}}))
	defer d.Shutdown(t.Context())
	select {
	case <-fakeHTTP.start:
	case <-time.After(time.Second):
		t.Fatal("startup collector did not begin a request")
	}
	d.Shutdown(t.Context())
	select {
	case <-fakeHTTP.stopped:
	default:
		t.Fatal("shutdown did not cancel the active request")
	}
	if d.org.quota.Load() != nil {
		t.Fatal("shutdown did not remove the collector")
	}
	if _, err := store.CollectionIntervalMinutes(t.Context()); err == nil {
		t.Fatal("shutdown did not close the store")
	}
}

func TestDesktopAntigravityQuotaStatusGolden(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	store, err := domain.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := quotaTestProject(t, store)
	physical := project + ":antigravity"
	cli := filepath.Join(t.TempDir(), "fake-agy")
	if err := os.WriteFile(cli, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	resolve := func(app string) (string, error) {
		if app == "antigravity" {
			return cli, nil
		}
		return "", os.ErrNotExist
	}
	home := t.TempDir()
	start := time.Date(2026, 7, 2, 0, 0, 0, 0, time.UTC)
	var elapsed atomic.Int64
	runs := 0
	runner := inspectorQuotaRunner(func(_ context.Context, _ quota.Command) ([]byte, error) {
		runs++
		if runs > 1 {
			return nil, context.DeadlineExceeded
		}
		return []byte(`{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[
			{"id":"gemini-5h","remaining_fraction":0.73,"reset_time":"2026-07-02T05:00:00Z"},
			{"id":"3p-weekly","remaining_fraction":0.47}
		]}]}}}`), nil
	})
	d := &Service{ctx: t.Context(), org: organization{store: store}}
	d.org.quota.Store(quota.Start(t.Context(), quota.Options{Store: store, Resolve: resolve, Now: func() time.Time { return start.Add(time.Duration(elapsed.Load())) },
		Ticks: make(chan time.Time), Fallback: quota.Fallbacks{Local: quota.CLICredentials{Home: home}, Commands: runner}}))
	defer d.Shutdown(t.Context())
	collector := d.org.quota.Load()
	if _, err := collector.Refresh(t.Context(), project, physical); err != nil {
		t.Fatal(err)
	}
	elapsed.Store(int64(time.Minute))
	status, err := collector.Refresh(t.Context(), project, physical)
	if err != nil || runs != 2 || len(status.Readings) != 2 || len(status.State) != 1 {
		t.Fatalf("last-good after failure: %+v (%v)", status, err)
	}
	req := domain.MVPRequest{Op: "quota.status.read", Data: json.RawMessage(`{"project_id":"` + project + `","channel_id":"` + physical + `"}`)}
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	out, err := d.CallMVP(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	// The route digest and event ID contain the fixture executable path.
	// Normalize those opaque values for a portable golden.
	var envelope struct {
		OK   bool               `json:"ok"`
		Data domain.QuotaStatus `json:"data"`
	}
	if err := json.Unmarshal([]byte(out), &envelope); err != nil || len(envelope.Data.State) != 1 {
		t.Fatalf("quota response: %s (%v)", out, err)
	}
	envelope.Data.State[0].BindingIdentity = "fixture-binding"
	event := "fixture-event"
	envelope.Data.State[0].LastSuccessEventID = &event
	normalized, err := json.Marshal(envelope)
	if err != nil {
		t.Fatal(err)
	}
	assertQuotaGolden(t, "quota-status.antigravity.response.json", raw, string(normalized))
}

func TestDesktopMachineQuotaGoldens(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	store, err := domain.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	d := &Service{ctx: t.Context(), org: organization{store: store}}
	defer d.Shutdown(t.Context())
	home := t.TempDir()
	if err := os.Mkdir(filepath.Join(home, ".claude"), 0700); err != nil {
		t.Fatal(err)
	}
	program := filepath.Join(home, "fixture-codex")
	if err := os.WriteFile(program, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	resolve := func(app string) (string, error) {
		if app == "codex" {
			return program, nil
		}
		return noQuotaCLI(app)
	}
	target := domain.NewMachineQuotaTarget("claude", "")
	at := time.Date(2026, 7, 2, 0, 0, 0, 0, time.UTC)
	batch := domain.QuotaDisplayBatch("claude", "web", "", "", at, nil)
	batch.Readings = []json.RawMessage{json.RawMessage(`{"channel_id":"claude","quota_group_id":null,"measure":"quota","value":0.75,
		"unit":"fraction","scope":"remaining","estimated":false,"status":"available","sampled_at":"2026-07-02T00:00:00Z",
		"meter":{"source":"web","window":{"id":"five_hour","label":"Five hours"}}}`)}
	if err := store.RecordManualDisplay(t.Context(), target.ManualDisplayTarget, batch, nil); err != nil {
		t.Fatal(err)
	}
	d.org.quota.Store(quota.Start(t.Context(), quota.Options{Store: store, Resolve: resolve, Ticks: make(chan time.Time),
		Fallback: quota.Fallbacks{Local: quota.CLICredentials{Home: home, NoKeychain: true}}}))
	call := func(raw string) string {
		t.Helper()
		out, err := d.CallMVP(raw)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	for _, tc := range []struct {
		name, request string
	}{
		{"quota-machine.response.json", `{"op":"quota.machine.read"}`},
		{"quota-history.machine.response.json", `{"op":"quota.history.read","data":{"channel_id":"claude","from":"2026-07-02T00:00:00Z","to":"2026-07-02T00:05:00Z"}}`},
	} {
		assertQuotaGolden(t, tc.name, json.RawMessage(tc.request), call(tc.request))
	}
	if out := call(`{"op":"quota.machine.read","data":{"project_id":"fixture"}}`); !bytes.Contains([]byte(out), []byte(`"code":"invalid_request"`)) {
		t.Fatalf("machine read accepted project arguments: %s", out)
	}
	if out := call(`{"op":"quota.settings.update","data":{"channel_id":"claude","web_read_enabled":false}}`); !bytes.Contains([]byte(out), []byte(`"disabled_reason":"user"`)) {
		t.Fatalf("machine settings were not updated: %s", out)
	}
	if out := call(`{"op":"quota.refresh","data":{"channel_id":"claude"}}`); !bytes.Contains([]byte(out), []byte(`"remaining_fraction":0.75`)) {
		t.Fatalf("disabled machine refresh lost the last sample: %s", out)
	}
}
