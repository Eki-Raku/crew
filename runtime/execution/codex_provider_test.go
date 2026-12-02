package execution

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"crew.local/runtime/domain"
)

// This opt-in fixture uses an installed Codex and two loopback-only providers.
// Its temporary Codex home and tokens belong solely to this test.
func TestInstalledCodexUsesVerifiedProvider(t *testing.T) {
	if os.Getenv("CREW_VERIFY_LOCAL_PROVIDERS") != "1" {
		t.Skip("requires installed Codex and curl 8.3+")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	worker := filepath.Join(t.TempDir(), "crew-runtime")
	build := exec.Command("go", "build", "-o", worker, "../cmd/crew-runtime")
	if raw, err := build.CombinedOutput(); err != nil {
		t.Fatal(string(raw), err)
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", home)
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"} {
		t.Setenv(key, "http://127.0.0.1:1")
	}
	t.Setenv("NO_PROXY", "127.0.0.1")
	program, err := exec.LookPath("codex")
	if err != nil {
		t.Fatal(err)
	}
	var calls [2]atomic.Int32
	var config strings.Builder
	for i, name := range []string{"direct", "gateway"} {
		model := "fixture-" + name
		env := "CREW_FIXTURE_" + strings.ToUpper(name)
		dummy := "invalid-outside-fixture-" + name
		t.Setenv(env, dummy)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer "+dummy {
				w.WriteHeader(401)
				return
			}
			switch r.URL.Path {
			case "/v1/models":
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprintf(w, `{"data":[{"id":%q}]}`, model)
			case "/v1/responses":
				var req struct{ Model string }
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Model != model {
					http.Error(w, "wrong model", 400)
					return
				}
				calls[i].Add(1)
				w.Header().Set("Content-Type", "text/event-stream")
				w.Header().Set("x-codex-credits-has-credits", "true")
				w.Header().Set("x-codex-credits-unlimited", "false")
				w.Header().Set("x-codex-credits-balance", "100")
				w.Header().Set("x-codex-primary-used-percent", "15")
				w.Header().Set("x-codex-primary-reset-at", fmt.Sprint(time.Now().Add(5*time.Minute).Unix()))
				w.Header().Set("x-codex-primary-window-minutes", "5")
				w.Header().Set("x-codex-secondary-used-percent", "7")
				w.Header().Set("x-codex-secondary-reset-at", fmt.Sprint(time.Now().Add(10*time.Minute).Unix()))
				w.Header().Set("x-codex-secondary-window-minutes", "10")
				msg := map[string]any{"type": "message", "role": "assistant", "id": "msg_fixture", "status": "completed", "content": []any{map[string]any{"type": "output_text", "text": "provider verified"}}}
				for _, e := range []any{map[string]any{"type": "response.created", "response": map[string]string{"id": "resp_fixture", "status": "in_progress"}}, map[string]any{"type": "response.output_item.done", "output_index": 0, "item": msg}, map[string]any{"type": "response.completed", "response": map[string]any{"id": "resp_fixture", "status": "completed", "output": []any{msg}}}} {
					b, _ := json.Marshal(e)
					fmt.Fprintf(w, "data: %s\n\n", b)
				}
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()
		fmt.Fprintf(&config, "[model_providers.%s]\nname=%q\nbase_url=%q\nenv_key=%q\nwire_api=\"responses\"\nrequest_max_retries=0\nstream_max_retries=0\n", name, name, srv.URL+"/v1", env)
	}
	configPath := filepath.Join(home, "config.toml")
	if err := os.WriteFile(configPath, []byte(config.String()), 0600); err != nil {
		t.Fatal(err)
	}
	store, err := domain.OpenWithVerifier(t.TempDir(), func(ctx context.Context, req domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		p, err := ProbeChannel(ctx, Channel{ID: req.ChannelID, AppID: req.AppID, Kind: req.Kind, CredentialRef: req.CredentialRef, Executable: program})
		if err != nil {
			return domain.ChannelProbeResult{}, err
		}
		i := p.Installation
		return domain.ChannelProbeResult{Connection: p.Connection, AuthMethod: p.AuthMethod, Models: p.Models, QuotaGroupID: p.QuotaGroupID, Route: &domain.VerifiedRoute{ProviderScope: i.ProviderScope, ExecutablePath: i.Path, ExecutableVersion: i.Version, Fingerprint: i.Fingerprint}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	root := t.TempDir()
	var prior string
	for i, name := range []string{"direct", "gateway"} {
		kind := []string{"api", "relay"}[i]
		c := Channel{ID: name, AppID: "codex", Kind: kind, CredentialRef: providerPrefix + name, Enabled: true, Executable: program}
		wire, _ := json.Marshal(map[string]any{"version": "crew.v1", "kind": "request", "op": "channel.connect", "request_id": "connect-" + name, "data": map[string]any{"channel_id": c.ID, "app_id": c.AppID, "kind": c.Kind, "credential_ref": c.CredentialRef, "enabled": true}})
		out, err := store.Call(ctx, wire)
		if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), err)
		}
		b, err := store.ChannelBinding(ctx, name)
		if err != nil {
			t.Fatal(err)
		}
		if b.QuotaGroupID != "" || !slices.Equal(b.Models, []string{"fixture-" + name}) || b.ProviderScope == prior {
			t.Fatal("unexpected persisted binding")
		}
		prior = b.ProviderScope
		ws := t.TempDir()
		r, err := ApplyBinding(Request{Run: "run-" + name, Task: "task", Workspace: ws, Harness: "codex", ChannelID: name, Model: b.Models[0], Prompt: "Reply to this fixture."}, b)
		if err != nil {
			t.Fatal(err)
		}
		if err := Start(root, worker, r); err != nil {
			t.Fatal(err)
		}
		var snap Snapshot
		for {
			snap, err = Observe(root, r.Run, nil)
			if err != nil {
				t.Fatal(err)
			}
			if snap.State == "delivered" {
				break
			}
			if snap.State == "failed" || ctx.Err() != nil {
				t.Fatal(snap.State, snap.FailureCode, ctx.Err())
			}
			time.Sleep(30 * time.Millisecond)
		}
		if snap.Session == "" || snap.Request.ProviderRef != c.CredentialRef {
			t.Fatal("native result lost its binding")
		}
		obs, err := ObserveQuota(ctx, snap)
		if err != nil || obs.Status != "available" || obs.Model != b.Models[0] || obs.SampledAt.IsZero() || !obs.ValidUntil.After(obs.SampledAt) || b.QuotaGroupID != "" {
			t.Fatal("native quota sample", obs, err)
		}
		again, err := ObserveQuota(ctx, snap)
		if err != nil || again != obs {
			t.Fatal("replay changed quota sample", again, err)
		}

		failed := snap
		failed.State = "failed"
		if inconclusive, err := ObserveQuota(ctx, failed); err != nil || inconclusive.Status != "unknown" || inconclusive.SampledAt != obs.SampledAt {
			t.Fatal("failed execution retained available quota", inconclusive, err)
		}
		for _, change := range []func(*Snapshot){
			func(s *Snapshot) { s.Request.Model = "different-model" },
			func(s *Snapshot) { s.Request.ResumeSession = s.Session },
			func(s *Snapshot) { s.Request.Workspace = root },
		} {
			different := snap
			change(&different)
			if evidence, err := ObserveQuota(ctx, different); err != nil || evidence.Status != "unknown" {
				t.Fatal("unrelated receipt accepted", evidence, err)
			}
		}
		body, err := os.ReadFile(snap.Artifact)
		if err != nil || strings.TrimSpace(string(body)) != "provider verified" || calls[i].Load() != 1 {
			t.Fatal(string(body), err, calls[i].Load())
		}
		changed := strings.Replace(config.String(), "env_key="+strconv.Quote("CREW_FIXTURE_"+strings.ToUpper(name)), "env_key="+strconv.Quote("CREW_FIXTURE_OTHER"), 1)
		if err := os.WriteFile(configPath, []byte(changed), 0600); err != nil {
			t.Fatal(err)
		}
		if err := verifyInstallation(ctx, &r); err == nil {
			t.Fatal("changed provider route retained its verified scope")
		}
		if err := os.WriteFile(configPath, []byte(config.String()), 0600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("CREW_FIXTURE_"+strings.ToUpper(name), "rejected-by-fixture")
		if bad, err := ProbeChannel(ctx, c); err == nil || bad.Connection == "verified" {
			t.Fatal("invalid account verified")
		}
		if _, err := ApplyBinding(Request{Harness: "codex", ChannelID: name, Model: "another"}, b); err == nil {
			t.Fatal("unverified model accepted")
		}
	}
}

func TestVerifiedSubscriptionPinsItsOwnProvider(t *testing.T) {
	r := Request{Harness: "codex", ChannelRevision: 3, Model: "catalog-model"}
	for _, session := range []string{"", "existing-session"} {
		r.ResumeSession = session
		cmd, _ := localCommand(r, "codex", "fixture.txt")
		if !slices.Contains(cmd.Args, `model_provider="openai"`) {
			t.Fatal(cmd.Args)
		}
	}
}
