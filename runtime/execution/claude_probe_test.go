package execution

import (
	"context"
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

	"crew.local/runtime/domain"
)

// This opt-in integration uses installed Claude Code. The credential, home,
// server, native conversation and public organization database are all fixtures.
func TestInstalledClaudeChannelAndContinuation(t *testing.T) {
	if os.Getenv("CREW_VERIFY_LOCAL_CLAUDE") != "1" {
		t.Skip("requires installed Claude Code")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 75*time.Second)
	defer cancel()
	program, err := exec.LookPath("claude")
	if err != nil {
		t.Fatal(err)
	}
	worker := filepath.Join(t.TempDir(), "crew-runtime")
	build := exec.Command("go", "build", "-o", worker, "../cmd/crew-runtime")
	if b, err := build.CombinedOutput(); err != nil {
		t.Fatal(string(b), err)
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	t.Setenv("CLAUDE_CODE_OAUTH_TOKEN", "invalid-outside-local-fixture")
	for _, k := range []string{"HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"} {
		t.Setenv(k, "http://127.0.0.1:1")
	}
	t.Setenv("NO_PROXY", "127.0.0.1")
	t.Setenv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
	t.Setenv("CLAUDE_CODE_MAX_RETRIES", "0")
	var model string
	var status, count, history atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/messages" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer invalid-outside-local-fixture" {
			w.WriteHeader(401)
			return
		}
		var data struct {
			Model    string
			Messages json.RawMessage
			Stream   bool
		}
		if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
			http.Error(w, "invalid fixture request", 400)
			return
		}
		count.Add(1)
		if n := int(status.Load()); n == 429 || n == 404 {
			category := "rate_limit_error"
			if n == 404 {
				category = "not_found_error"
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(n)
			fmt.Fprintf(w, `{"type":"error","error":{"type":%q,"message":%q}}`, category, category)
			return
		}
		output := "OK"
		messages := string(data.Messages)
		if strings.Contains(messages, "crew-actual-first") {
			output = "native-first-value"
		}
		if strings.Contains(messages, "crew-actual-second") {
			output = "second-without-history"
			if strings.Contains(messages, "native-first-value") {
				output = "same-native-history"
				history.Add(1)
			}
		}
		served := data.Model
		if status.Load() == 409 {
			served = "other-model"
		}
		msg := map[string]any{"type": "message", "role": "assistant", "id": "msg_fixture", "model": served, "content": []any{}, "stop_reason": nil, "usage": map[string]int{"input_tokens": 10, "output_tokens": 2}}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, event := range []map[string]any{{"type": "message_start", "message": msg}, {"type": "content_block_start", "index": 0, "content_block": map[string]string{"type": "text", "text": ""}}, {"type": "content_block_delta", "index": 0, "delta": map[string]string{"type": "text_delta", "text": output}}, {"type": "content_block_stop", "index": 0}, {"type": "message_delta", "delta": map[string]any{"stop_reason": "end_turn", "stop_sequence": nil}, "usage": map[string]int{"output_tokens": 2}}, {"type": "message_stop"}} {
			b, _ := json.Marshal(event)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event["type"], b)
		}
	}))
	defer srv.Close()
	t.Setenv("ANTHROPIC_BASE_URL", srv.URL)
	channel := Channel{ID: "claude-local", AppID: "claude", Kind: "subscription", CredentialRef: "os-profile:claude-default", Enabled: true, Executable: program}
	// A locally redirected endpoint is not a proven production subscription.
	if probe, e := ProbeChannel(ctx, channel); e == nil || e.Error() != "model_selection_required" || probe.Connection == "verified" {
		t.Fatal(probe, e)
	}
	if cat, e := ClaudeCandidates(ctx, channel); e == nil || e.Error() != "native_source_unknown" || cat.CandidateScope != "" || count.Load() != 0 {
		t.Fatal(cat, e, count.Load())
	}
	d, err := discoverClaude(ctx, channel, srv.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	var choice ClaudeModelCandidate
	for _, m := range d.catalog.Candidates {
		if m.Value == "opus" {
			choice = m
			break
		}
	}
	if choice.Value == "" || count.Load() != 0 {
		t.Fatal(d.catalog, count.Load())
	}
	model = choice.ResolvedModel
	verify := func() (ChannelProbe, error) {
		return verifyClaudeSelection(ctx, channel, d.catalog.CandidateScope, choice.Value, srv.URL)
	}
	if _, e := verifyClaudeSelection(ctx, channel, "stale", choice.Value, srv.URL); e == nil || count.Load() != 0 {
		t.Fatal(e, count.Load())
	}
	store, err := domain.OpenWithVerifier(t.TempDir(), func(ctx context.Context, req domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		selected := Channel{ID: req.ChannelID, AppID: req.AppID, Kind: req.Kind, CredentialRef: req.CredentialRef, Executable: program}
		probe, err := verifyClaudeSelection(ctx, selected, req.CandidateScope, req.ModelValue, srv.URL)
		if err != nil {
			return domain.ChannelProbeResult{}, err
		}
		i := probe.Installation
		return domain.ChannelProbeResult{Connection: probe.Connection, AuthMethod: probe.AuthMethod, Models: probe.Models, ModelEvidenceScope: probe.ModelEvidenceScope, Route: &domain.VerifiedRoute{ProviderScope: i.ProviderScope, ExecutablePath: i.Path, ExecutableVersion: i.Version, Fingerprint: i.Fingerprint}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	wire, _ := json.Marshal(map[string]any{"version": "crew.v1", "kind": "request", "op": "channel.connect", "request_id": "connect-local", "data": map[string]any{"channel_id": channel.ID, "app_id": channel.AppID, "kind": channel.Kind, "credential_ref": channel.CredentialRef, "enabled": true, "candidate_scope": d.catalog.CandidateScope, "model_value": choice.Value}})
	out, err := store.Call(ctx, wire)
	if err != nil || !strings.Contains(string(out), `"ok":true`) {
		t.Fatal(string(out), err)
	}
	binding, err := store.ChannelBinding(ctx, channel.ID)
	if err != nil || len(binding.Models) != 1 || binding.Models[0] != model {
		t.Fatal(binding.Models, err)
	}
	root, ws := t.TempDir(), t.TempDir()
	turn := func(run, prompt, resume string) Snapshot {
		t.Helper()
		req, err := ApplyBinding(Request{Run: run, Prompt: prompt, ChatID: "managed-chat", Workspace: ws, RunnerID: "runner", Harness: "claude", Model: model, ChannelID: channel.ID, ResumeSession: resume}, binding)
		if err != nil {
			t.Fatal(err)
		}
		if err = Start(root, worker, req); err != nil {
			t.Fatal(err)
		}
		for ctx.Err() == nil {
			snap, err := Observe(root, run, nil)
			if err != nil {
				t.Fatal(err)
			}
			if snap.State == "failed" || snap.State == "delivered" {
				return snap
			}
			time.Sleep(40 * time.Millisecond)
		}
		t.Fatal(ctx.Err())
		return Snapshot{}
	}
	a := turn("first", "crew-actual-first", "")
	if a.State != "delivered" || a.Session == "" {
		t.Fatal(a.State, a.FailureCode)
	}
	b := turn("second", "crew-actual-second", a.Session)
	if b.State != "delivered" || b.Session != a.Session || history.Load() != 1 {
		t.Fatal(b.State, b.FailureCode, b.Session, history.Load())
	}
	body, err := os.ReadFile(b.Artifact)
	if err != nil || string(body) != "same-native-history" {
		t.Fatal(string(body), err)
	}
	for _, tc := range []struct {
		status int32
		reason string
	}{{429, "rate_limited"}, {404, "model_not_found"}} {
		status.Store(tc.status)
		before := count.Load()
		probe, err := verify()
		if err == nil || err.Error() != tc.reason || probe.Connection == "verified" || len(probe.Models) != 0 {
			t.Fatal(probe, err)
		}
		if tc.status == 429 && count.Load() != before+1 {
			t.Fatal("repeated limited request")
		}
	}
	status.Store(409)
	if p, e := verify(); e == nil || e.Error() != "channel_model_unverified" || p.Connection == "verified" {
		t.Fatal(p, e)
	}
	mismatch := turn("wrong-model", "crew-check-model", "")
	if mismatch.State != "failed" || mismatch.FailureCode != "channel_model_unverified" {
		t.Fatal(mismatch.State, mismatch.FailureCode)
	}
}

func TestClaudeLoginMethodMatchesNativeSource(t *testing.T) {
	const email = "fixture@example.invalid"
	for _, tc := range []struct {
		method, email string
		account       claudeAccount
		ok            bool
	}{
		{"claude.ai", email, claudeAccount{Email: email}, true},
		{"claude.ai", email, claudeAccount{Email: "another@example.invalid"}, false},
		{"claude.ai", "", claudeAccount{}, false},
		{"claude.ai", email, claudeAccount{Email: email, TokenSource: "CLAUDE_CODE_OAUTH_TOKEN"}, false},
		{"oauth_token", "", claudeAccount{TokenSource: "CLAUDE_CODE_OAUTH_TOKEN"}, true},
		{"oauth_token", "", claudeAccount{}, false},
	} {
		if claudeLoginMatches(tc.method, tc.email, tc.account) != tc.ok {
			t.Fatal(tc.method, tc.ok)
		}
	}
}

func TestClaudeLocalAndNestedMessagesCannotProveSelectedModel(t *testing.T) {
	ws := t.TempDir()
	stream := nativeStream{provider: "claude", workspace: ws}
	init, _ := json.Marshal(map[string]any{"type": "system", "subtype": "init", "cwd": ws, "session_id": "sample", "model": "selected"})
	for _, event := range []string{string(init),
		`{"type":"assistant","session_id":"sample","message":{"model":"<synthetic>","content":[{"type":"text","text":"local"}]}}`,
		`{"type":"assistant","session_id":"sample","parent_tool_use_id":"nested","message":{"model":"selected","content":[{"type":"text","text":"local"}]}}`,
		`{"type":"result","session_id":"sample","subtype":"success","is_error":false,"result":"local","num_turns":0,"modelUsage":{"selected":{"provider":"firstParty","inputTokens":10,"outputTokens":2}}}`,
	} {
		if _, _, err := stream.read([]byte(event)); err != nil {
			t.Fatal(err)
		}
	}
	if stream.actualModel != "<synthetic>" || stream.serviceTurn || claudeModelID.MatchString(stream.actualModel) {
		t.Fatal("accepted synthetic or nested model evidence")
	}
}
