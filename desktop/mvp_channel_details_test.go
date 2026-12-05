package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"crew.local/runtime/discovery"
	"crew.local/runtime/domain"
)

func TestMVPModelCatalogSelectsOnlyTheRequestedVendorDescription(t *testing.T) {
	path := filepath.Join(t.TempDir(), "models_cache.json")
	body := []byte(`{"fetched_at":"2026-12-04T10:45:30Z","models":[{"slug":"first","description":"Vendor description"},{"slug":"second","description":"Different model"}]}`)
	if err := os.WriteFile(path, body, 0600); err != nil {
		t.Fatal(err)
	}
	got := codexCachedModel(path, "first")
	if got.Status != "known" || got.Text != "Vendor description" || got.SampledAt != "2026-12-04T10:45:30Z" {
		t.Fatalf("unexpected model: %+v", got)
	}
	if got := codexCachedModel(path, "absent"); got.Status != "unknown" || got.Text != "" || got.Source != "" {
		t.Fatalf("unverified model: %+v", got)
	}
}

func TestMVPQuotaRequiresNativeUsageAndRetainsItsSeparateWindows(t *testing.T) {
	payload := `{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.8,"reset_time":"2026-12-07T00:00:00Z"},{"name":"Five Hour Limit Remaining","window":"five_hour","remaining_fraction":0}]},{"name":"Claude and GPT models","buckets":[{"window":"weekly","remaining_fraction":1.3}]}]}}}`
	at := time.Now().UTC()
	got, problem := parseMVPQuota([]byte(payload), at)
	if problem != nil || got.Status != "sampled" || got.SampledAt == nil || *got.SampledAt != at || len(got.Windows) != 2 ||
		got.Windows[0].Group != "Gemini Models" || got.Windows[0].Remaining != 0.8 || got.Windows[1].Remaining != 0 {
		t.Fatalf("unexpected native quota: %+v", got)
	}
	for _, malformed := range []string{
		`{"status":"SUCCESS","num_turns":1,"command":{"name":"usage"}}`,
		`{"status":"SUCCESS","command":{"name":"usage"}}`,
		`{"status":"SUCCESS","num_turns":0,"command":{"name":"models"}}`,
	} {
		if got, problem := parseMVPQuota([]byte(malformed), at); got.Status != "unknown" || problem == nil || problem.Code != "quota_invalid_reply" {
			t.Fatalf("unexpected quota result: %+v, %+v", got, problem)
		}
	}
	empty := []byte(`{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[]}}}`)
	if got, problem := parseMVPQuota(empty, at); got.Status != "unknown" || problem == nil || problem.Code != "quota_unavailable" {
		t.Fatalf("empty quota was not reported as unavailable: %+v, %+v", got, problem)
	}
}

func TestMVPAntigravityModelDescriptionRequiresDocumentedFamily(t *testing.T) {
	got := antigravityDocumentedModel("gemini-4-hydrogen-high")
	if got.Status != "known" || got.Text == "" || got.SourceURL == "" || got.SampledAt != "2026-12-04" {
		t.Fatalf("expected vendor description: %+v", got)
	}
	if unknown := antigravityDocumentedModel("gemini-4-hydrogen-unknown"); unknown.Status != "unknown" || unknown.Text != "" {
		t.Fatalf("unverified alias must not get a description: %+v", unknown)
	}
}

func TestMVPQuotaRefreshExposesFailureAndPassiveReadsStayUnknown(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a POSIX executable for the local CLI")
	}
	t.Setenv("CREW_DESKTOP_DATA_DIR", t.TempDir())
	cli := filepath.Join(t.TempDir(), "agy")
	log := filepath.Join(t.TempDir(), "usage")
	t.Setenv("CREW_QUOTA_TEST_CALLS", log)
	d := &Desktop{ctx: context.Background(), paths: map[string]string{"antigravity": cli}}
	t.Cleanup(func() { d.shutdown(d.ctx) })
	var created struct {
		Project string `json:"project_id"`
	}
	reply := callMVPMetadata(t, d, "project.create", map[string]any{"name": "额度回归", "directory": t.TempDir()})
	if !reply.OK || json.Unmarshal(reply.Data, &created) != nil {
		t.Fatalf("could not create project: %+v", reply)
	}
	data := map[string]any{"project_id": created.Project, "channel_id": "antigravity"}
	reply = callMVPMetadata(t, d, "channel.refresh", data)
	if reply.OK || reply.Error == nil || reply.Error.Code != "quota_cli_unavailable" {
		t.Fatalf("missing CLI was not reported: %+v", reply)
	}
	const script = `#!/bin/sh
[ "$*" = 'usage --json' ] || exit 21
printf 'usage\n' >> "$CREW_QUOTA_TEST_CALLS"
printf 'malformed native reply'
`
	if err := os.WriteFile(cli, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	reply = callMVPMetadata(t, d, "channel.refresh", data)
	if reply.OK || reply.Error == nil || reply.Error.Code != "quota_invalid_reply" {
		t.Fatalf("active refresh did not report invalid native reply: %+v", reply)
	}
	data["model"] = "gemini-4-hydrogen-high"
	reply = callMVPMetadata(t, d, "channel.inspect", data)
	var inspected struct{ Quota mvpQuotaInfo }
	if !reply.OK || json.Unmarshal(reply.Data, &inspected) != nil || inspected.Quota.Status != "unknown" || len(inspected.Quota.Windows) != 0 {
		t.Fatalf("passive model read did not preserve unknown quota: %+v", reply)
	}
	if project := callMVPMetadata(t, d, "project.read", data); !project.OK {
		t.Fatalf("passive project read failed: %+v", project)
	}
	if calls, err := os.ReadFile(log); err != nil || string(calls) != "usage\n" {
		t.Fatalf("unexpected CLI calls: %q (%v)", calls, err)
	}
	data["refresh"] = true
	reply = callMVPMetadata(t, d, "channel.inspect", data)
	if reply.OK || reply.Error == nil || reply.Error.Code != "quota_invalid_reply" {
		t.Fatalf("active model read did not report invalid native reply: %+v", reply)
	}
}

type mvpMetadataReply struct {
	OK    bool
	Data  json.RawMessage
	Error *domain.MVPProblem
}

func callMVPMetadata(t *testing.T, d *Desktop, op string, data map[string]any) mvpMetadataReply {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"op": op, "request_id": "native-metadata-" + op, "data": data})
	if err != nil {
		t.Fatal(err)
	}
	response, err := d.CallMVP(string(raw))
	if err != nil {
		t.Fatalf("method %s failed: %v", op, err)
	}
	var reply mvpMetadataReply
	if err := json.Unmarshal([]byte(response), &reply); err != nil {
		t.Fatal(err)
	}
	return reply
}

func TestLiveMVPNativeMetadata(t *testing.T) {
	if os.Getenv("CREW_MVP_METADATA_LIVE") != "1" {
		t.Skip("opt-in read of Codex model cache and Antigravity quota, zero model turns")
	}
	t.Setenv("CREW_DESKTOP_DATA_DIR", t.TempDir())
	d := &Desktop{ctx: context.Background()}
	t.Cleanup(func() { d.shutdown(d.ctx) })
	call := func(op string, data map[string]any, out any) {
		t.Helper()
		v := callMVPMetadata(t, d, op, data)
		if !v.OK {
			t.Fatalf("method %s rejected: %+v", op, v.Error)
		}
		if err := json.Unmarshal(v.Data, out); err != nil {
			t.Fatal(err)
		}
	}
	var created struct {
		Project string `json:"project_id"`
	}
	directory := os.Getenv("CREW_MVP_METADATA_PROJECT_DIR")
	if directory == "" {
		directory = t.TempDir()
	}
	call("project.create", map[string]any{"name": "CLI 文档与额度", "directory": directory}, &created)
	var metadata struct {
		Model mvpModelInfo
		Quota mvpQuotaInfo
	}
	call("channel.inspect", map[string]any{"project_id": created.Project, "channel_id": "codex", "model": "gpt-6.2-sol"}, &metadata)
	if metadata.Model.Status != "known" || metadata.Model.SampledAt == "" {
		t.Fatal("Codex vendor description not available")
	}
	program, err := discovery.LocalExecutable("antigravity", "")
	if err != nil {
		t.Fatal(err)
	}
	d.paths = map[string]string{"antigravity": program}
	var refreshed struct {
		Channels []struct {
			ID    string
			Quota mvpQuotaInfo
		}
	}
	begin := time.Now()
	call("channel.refresh", map[string]any{"project_id": created.Project, "channel_id": "antigravity"}, &refreshed)
	elapsed := time.Since(begin)
	call("channel.inspect", map[string]any{"project_id": created.Project, "channel_id": "antigravity",
		"model": "gemini-4-hydrogen-high"}, &metadata)
	if metadata.Quota.Status != "sampled" || len(metadata.Quota.Windows) == 0 || metadata.Quota.Group != "Gemini Models" {
		t.Fatal("native Gemini quota not available")
	}
	var pool mvpQuotaInfo
	for _, ch := range refreshed.Channels {
		if ch.ID == "antigravity" {
			pool = ch.Quota
		}
	}
	if pool.Status != "sampled" || pool.SampledAt == nil || !pool.SampledAt.Equal(*metadata.Quota.SampledAt) {
		t.Fatal("refresh did not return cached native window data on the channel")
	}
	windows := make([]string, 0, len(metadata.Quota.Windows))
	for _, window := range metadata.Quota.Windows {
		windows = append(windows, window.Name)
		t.Logf("Gemini %s remaining_fraction=%.6f", window.Name, window.Remaining)
	}
	t.Logf("channel.refresh elapsed=%s CLI=%s; channel.inspect reused sampled_at=%s windows=%s",
		elapsed.Round(time.Millisecond), program, metadata.Quota.SampledAt.Format(time.RFC3339Nano), strings.Join(windows, ","))
}
