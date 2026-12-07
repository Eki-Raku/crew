package mvp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/quota"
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

func TestMVPQuotaRetainsSeparateAntigravityWindows(t *testing.T) {
	at := time.Now().UTC()
	status := domain.QuotaStatus{Readings: []domain.QuotaReading{
		{Window: "agy_gemini_weekly", Group: "Gemini Models", Label: "Weekly", Remaining: 0.8, Source: "agy-usage", SampledAt: at.Format(time.RFC3339Nano)},
		{Window: "agy_third_party_five_hour", Group: "Claude and GPT models", Label: "Five Hours", Remaining: 0, Source: "agy-usage", SampledAt: at.Format(time.RFC3339Nano)},
	}}
	got := mvpCollectedQuota(status, "", at)
	if got.Status != "sampled" || got.Source != "agy-usage" || got.SampledAt == nil || !got.SampledAt.Equal(at) || len(got.Windows) != 2 {
		t.Fatalf("unexpected project quota: %+v", got)
	}
	native := mvpCollectedQuota(status, "gemini-4-hydrogen-high", at)
	if len(native.Windows) != 1 || native.Windows[0].Remaining != 0.8 {
		t.Fatalf("unexpected model quota: %+v", native)
	}
}

type inspectorQuotaRunner func(context.Context, quota.Command) ([]byte, error)

func (f inspectorQuotaRunner) Run(ctx context.Context, cmd quota.Command) ([]byte, error) {
	return f(ctx, cmd)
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
	t.Setenv("CREW_DESKTOP_DATA_DIR", t.TempDir())
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	cli := filepath.Join(t.TempDir(), "fake-agy")
	if err := os.WriteFile(cli, []byte("fixture executable"), 0700); err != nil {
		t.Fatal(err)
	}
	// The collector canonicalizes the discovered binary (as CC Switch does);
	// on macOS the temp dir sits behind the /var -> /private/var symlink.
	cli, err := filepath.EvalSymlinks(cli)
	if err != nil {
		t.Fatal(err)
	}
	d := &Service{ctx: context.Background()}
	t.Cleanup(func() { d.Shutdown(d.ctx) })
	var created struct {
		Project string `json:"project_id"`
	}
	reply := callMVPMetadata(t, d, "project.create", map[string]any{"name": "额度回归", "directory": t.TempDir()})
	if !reply.OK || json.Unmarshal(reply.Data, &created) != nil {
		t.Fatalf("could not create project: %+v", reply)
	}
	data := map[string]any{"project_id": created.Project, "channel_id": "antigravity"}
	store, err := d.domainStore()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Add(-time.Minute)
	var runs int
	runner := inspectorQuotaRunner(func(_ context.Context, cmd quota.Command) ([]byte, error) {
		if cmd.Program != cli || strings.Join(cmd.Args, " ") != "--print /usage --output-format json" {
			t.Error("unexpected quota command")
		}
		runs++
		return []byte("malformed native reply"), nil
	})
	resolve := func(app string) (string, error) {
		if app == "antigravity" {
			return cli, nil
		}
		return "", os.ErrNotExist
	}
	d.org.quota.Store(quota.Start(t.Context(), quota.Options{Store: store, Resolve: resolve, Now: func() time.Time { return now },
		Ticks: make(chan time.Time), Fallback: quota.Fallbacks{Local: quota.CLICredentials{Home: t.TempDir()}, Commands: runner}}))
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
	if project := callMVPMetadata(t, d, "project.read", map[string]any{"project_id": created.Project}); !project.OK {
		t.Fatalf("passive project read failed: %+v", project)
	}
	if runs != 1 {
		t.Fatalf("unexpected CLI calls: %d", runs)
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

func callMVPMetadata(t *testing.T, d *Service, op string, data map[string]any) mvpMetadataReply {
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

func TestMVPNativeMetadataRefreshAndInspectShareSample(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	t.Setenv("CREW_DESKTOP_DATA_DIR", t.TempDir())
	codex := t.TempDir()
	t.Setenv("CODEX_HOME", codex)
	if err := os.WriteFile(filepath.Join(codex, "models_cache.json"), []byte(
		`{"fetched_at":"2026-12-04T10:45:30Z","models":[{"slug":"fixture-codex","description":"Fixture model"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	program := filepath.Join(t.TempDir(), "fake-agy")
	if err := os.WriteFile(program, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	d := &Service{ctx: context.Background()}
	t.Cleanup(func() { d.Shutdown(d.ctx) })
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
	call("project.create", map[string]any{"name": "CLI 文档与额度", "directory": t.TempDir()}, &created)
	store, err := d.domainStore()
	if err != nil {
		t.Fatal(err)
	}
	resolve := func(app string) (string, error) {
		if app == "antigravity" {
			return program, nil
		}
		return "", os.ErrNotExist
	}
	runner := inspectorQuotaRunner(func(context.Context, quota.Command) ([]byte, error) {
		return []byte(`{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[
			{"id":"gemini-5h","remaining_fraction":0.7},{"id":"3p-weekly","remaining_fraction":0.4}
		]}]}}}`), nil
	})
	d.org.quota.Store(quota.Start(d.ctx, quota.Options{Store: store, Resolve: resolve, Ticks: make(chan time.Time),
		Fallback: quota.Fallbacks{Local: quota.CLICredentials{Home: t.TempDir()}, Commands: runner}}))
	var metadata struct {
		Model mvpModelInfo
		Quota mvpQuotaInfo
	}
	call("channel.inspect", map[string]any{"project_id": created.Project, "channel_id": "codex", "model": "fixture-codex"}, &metadata)
	if metadata.Model.Status != "known" || metadata.Model.SampledAt == "" {
		t.Fatal("Codex vendor description not available")
	}
	var refreshed struct {
		Channels []struct {
			ID    string
			Quota mvpQuotaInfo
		}
	}
	call("channel.refresh", map[string]any{"project_id": created.Project, "channel_id": "antigravity"}, &refreshed)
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
	if len(pool.Windows) != 2 || len(metadata.Quota.Windows) != 1 || metadata.Quota.Source != "agy-usage" {
		t.Fatal("inspect or refresh did not select the expected native pools")
	}
}
