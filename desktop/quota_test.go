package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/quota"
)

var updateQuotaGolden = flag.Bool("update-quota-golden", false, "regenerate the quota status fixture")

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
	d := &Desktop{ctx: t.Context(), org: organization{store: store}}
	d.startQuota(t.Context(), quota.Options{Store: store, Resolve: noQuotaCLI, Ticks: make(chan time.Time)})
	defer d.shutdown(t.Context())
	req := domain.MVPRequest{Op: "quota.status.read", Data: json.RawMessage(`{"project_id":"` + project + `","channel_id":"` + physical + `"}`)}
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	out, err := d.CallMVP(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	type fixture struct {
		Request  json.RawMessage `json:"request"`
		Response json.RawMessage `json:"response"`
	}
	got, err := json.MarshalIndent(fixture{raw, json.RawMessage(out)}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(got, '\n')
	path := filepath.Join("..", "contracts", "testdata", "mvp-monitor", "quota-status.response.json")
	if *updateQuotaGolden {
		if err := os.WriteFile(path, got, 0644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("quota fixture mismatch (%v)\n%s", err, got)
	}
	settings := `{"op":"quota.settings.update","data":{"project_id":"` + project + `","channel_id":"` + physical + `","web_read_enabled":true}}`
	if reply, err := d.CallMVP(settings); err != nil || !bytes.Contains([]byte(reply), []byte(`"web_read_enabled":true`)) {
		t.Fatalf("re-enable %s %v", reply, err)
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
	d := &Desktop{ctx: t.Context(), org: organization{store: store}}
	fakeHTTP := desktopQuotaTransport{start: make(chan struct{}), stopped: make(chan struct{})}
	web := quota.NewFetcher(desktopQuotaCredentials{}, quota.Endpoints{Codex: "https://fixture.invalid"}, &http.Client{Transport: fakeHTTP}, "fixture")
	d.startQuota(t.Context(), quota.Options{Store: store, Resolve: noQuotaCLI, Web: web, Ticks: make(chan time.Time)})
	defer d.shutdown(t.Context())
	select {
	case <-fakeHTTP.start:
	case <-time.After(time.Second):
		t.Fatal("startup collector did not begin a request")
	}
	d.shutdown(t.Context())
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
