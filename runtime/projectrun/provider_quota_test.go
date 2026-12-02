//go:build linux || darwin

package projectrun

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestInstalledProviderQuotaReplacements(t *testing.T) {
	if os.Getenv("CREW_VERIFY_LOCAL_PROVIDERS") != "1" {
		t.Skip("requires installed Codex and curl 8.3+")
	}
	for _, kind := range []string{"api", "relay"} {
		t.Run(kind, func(t *testing.T) { testProjectRun(t, false, "quota_provider_"+kind, false) })
	}
}
func providerQuotaFixture(t *testing.T, kind string) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", home)
	for _, k := range []string{"HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"} {
		t.Setenv(k, "http://127.0.0.1:1")
	}
	t.Setenv("NO_PROXY", "127.0.0.1")
	t.Setenv("CREW_TEST_PROVIDER", "invalid-local-"+kind)
	var receivedHandoff atomic.Bool
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer invalid-local-"+kind {
			w.WriteHeader(401)
			return
		}
		if r.URL.Path == "/v1/models" {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"data":[{"id":"fixture-model"}]}`)
			return
		}
		if r.URL.Path != "/v1/responses" {
			http.NotFound(w, r)
			return
		}
		var request struct {
			Model string
			Input []struct{ Content []struct{ Text string } }
		}
		if json.NewDecoder(r.Body).Decode(&request) != nil || request.Model != "fixture-model" {
			http.Error(w, "wrong model", 400)
			return
		}
		for _, input := range request.Input {
			for _, content := range input.Content {
				if strings.Contains(content.Text, `"from_execution_id":"run-work"`) {
					receivedHandoff.Store(true)
				}
			}
		}
		w.Header().Set("content-type", "text/event-stream")
		for _, window := range []string{"primary", "secondary"} {
			w.Header().Set("x-codex-"+window+"-used-percent", "10")
			w.Header().Set("x-codex-"+window+"-window-minutes", "5")
			w.Header().Set("x-codex-"+window+"-reset-at", fmt.Sprint(time.Now().Add(5*time.Minute).Unix()))
		}
		w.Header().Set("x-codex-credits-has-credits", "true")
		w.Header().Set("x-codex-credits-unlimited", "false")
		w.Header().Set("x-codex-credits-balance", "5")
		msg := map[string]any{"id": "msg_fixture", "type": "message", "role": "assistant", "status": "completed", "content": []any{map[string]string{"type": "output_text", "text": "PROJECT_RUN_OK"}}}
		for _, e := range []any{map[string]any{"type": "response.created", "response": map[string]string{"id": "resp_fixture", "status": "in_progress"}}, map[string]any{"type": "response.output_item.done", "output_index": 0, "item": msg}, map[string]any{"type": "response.completed", "response": map[string]any{"id": "resp_fixture", "status": "completed", "output": []any{msg}}}} {
			b, _ := json.Marshal(e)
			fmt.Fprintf(w, "data: %s\n\n", b)
		}
	}))
	t.Cleanup(func() {
		service.Close()
		if !t.Failed() && !receivedHandoff.Load() {
			t.Error("named provider never received the original execution handoff packet")
		}
	})
	cfg := fmt.Sprintf("[model_providers.%s]\nname=%q\nbase_url=%q\nenv_key=\"CREW_TEST_PROVIDER\"\nwire_api=\"responses\"\nrequest_max_retries=0\nstream_max_retries=0\n", kind, kind, service.URL+"/v1")
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	program, err := exec.LookPath("codex")
	if err != nil {
		t.Fatal(err)
	}
	return program
}
