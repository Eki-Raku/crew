package execution

import (
	"crew.local/runtime/domain"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestClaudeResultRequiresNativeSuccess(t *testing.T) {
	ws := t.TempDir()
	stream := nativeStream{provider: "claude", workspace: ws}
	init, _ := json.Marshal(map[string]string{"type": "system", "subtype": "init", "session_id": "sample", "cwd": ws})
	if _, _, err := stream.read(init); err != nil {
		t.Fatal(err)
	}
	read := func(line string) {
		t.Helper()
		if _, _, err := stream.read([]byte(line)); err != nil {
			t.Fatal(err)
		}
	}
	read(`{"type":"assistant","session_id":"sample","error":"model_not_found"}`)
	if _, _, err := stream.read([]byte(`{"type":"result","subtype":"success","is_error":true,"session_id":"sample","result":"error"}`)); err == nil {
		t.Fatal("false success")
	}
	if stream.complete || stream.problem != "model_not_found" {
		t.Fatal(stream)
	}
	read(`{"type":"result","subtype":"success","is_error":false,"session_id":"sample","result":"yes"}`)
	if !stream.complete || stream.answer != "yes" || stream.problem != "" {
		t.Fatal(stream)
	}
	if _, _, err := stream.read([]byte(`{"type":"result","session_id":"different"}`)); err == nil {
		t.Fatal("mismatched session")
	}
}

func TestRoutineReceipts(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		calls.Add(1)
		var input map[string]string
		if err := json.NewDecoder(req.Body).Decode(&input); err != nil || input["run_id"] != "r" || input["task_id"] != "t" || input["routine_id"] != "routine" || input["instruction"] != "task" || req.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("missing routing or auth")
		}
		if req.URL.Path == "/rejected" {
			w.WriteHeader(401)
			return
		}
		w.WriteHeader(200)
	}))
	defer srv.Close()
	r := Request{Task: "t", Run: "r", Prompt: "task", RoutineID: "routine"}
	var kind, identity string
	emit := func(_, k, id string, _ int) error { kind, identity = k, id; return nil }
	if err := submitRoutine(r, srv.URL, "fixture", srv.Client(), emit); err != nil || kind != "accepted" || identity != r.RoutineID {
		t.Fatal(err, kind, identity)
	}
	if err := submitRoutine(r, srv.URL+"/rejected", "fixture", srv.Client(), emit); err == nil || err.Error() != "routine_rejected" {
		t.Fatal(err)
	}
	srv.Close()
	if err := submitRoutine(r, srv.URL, "fixture", srv.Client(), emit); err != nil || kind != "acceptance_unknown" || calls.Load() != 2 {
		t.Fatal(err, kind, calls.Load())
	}
}

func TestGrokMissingConfigAndNoReplay(t *testing.T) {
	root, ws := t.TempDir(), t.TempDir()
	r := Request{Task: "t", Run: "r", Prompt: "task", Workspace: ws, Harness: "grokbot", RoutineID: "test"}
	dir := filepath.Join(root, r.Run)
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(r)
	if err := publish(filepath.Join(dir, "request.json"), b); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CREW_GROKBOT_ROUTINE_ID", "")
	if err := Host(root, "r"); err == nil || err.Error() != "routine_not_configured" {
		t.Fatal(err)
	}
	if err := Host(root, "r"); err == nil {
		t.Fatal("host replay")
	}
	snap, err := Observe(root, "r", nil)
	if err != nil || snap.Failure.Code != "routine_not_configured" || snap.Artifact != "" || snap.Session != "" {
		t.Fatal(snap, err)
	}
}
func TestChannelBindingAndCredentialIsolation(t *testing.T) {
	r := Request{Harness: "claude", ChannelID: "native"}
	c := Channel{ID: "native", Enabled: true, AppID: "claude", ProviderScope: "profile-a", Executable: filepath.Join(t.TempDir(), "中文 CLI")}
	bound, err := r.BindChannel(c)
	if err != nil || bound.Executable != c.Executable || bound.ProviderScope != c.ProviderScope {
		t.Fatal(bound, err)
	}
	c.ID = "other"
	if _, err = r.BindChannel(c); err == nil {
		t.Fatal("wrong channel")
	}
	t.Setenv("CREW_GROKBOT_ROUTINE_KEY", "fixture")
	cmd, _ := localCommand(bound, bound.Executable, "")
	for _, v := range cmd.Env {
		if strings.HasPrefix(v, "CREW_GROKBOT_ROUTINE_KEY=") {
			t.Fatal("credential inherited")
		}
	}
}

func TestHostedAcceptanceCannotBecomeLocalDelivery(t *testing.T) {
	var posts atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { posts.Add(1); w.WriteHeader(200) }))
	defer srv.Close()
	root := t.TempDir()
	dir := filepath.Join(root, "one")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	req := Request{Task: "task", Run: "one", Harness: "grokbot", RoutineID: "routine", Prompt: "fixture", Workspace: t.TempDir()}
	b, _ := json.Marshal(req)
	if err := publish(filepath.Join(dir, "request.json"), b); err != nil {
		t.Fatal(err)
	}
	trigger := func(r Request, emit func(string, string, string, int) error) error {
		return submitRoutine(r, srv.URL, "fixture", srv.Client(), emit)
	}
	if err := host(root, "one", trigger); err != nil {
		t.Fatal(err)
	}
	if err := host(root, "one", trigger); err == nil {
		t.Fatal("duplicate host accepted")
	}
	if err := publish(filepath.Join(dir, "delivery.txt"), []byte("unverified")); err != nil {
		t.Fatal(err)
	}
	snap, err := Observe(root, "one", nil)
	if err != nil || snap.State != "accepted" || snap.Session != "" || snap.Artifact != "" || posts.Load() != 1 {
		t.Fatal(snap, posts.Load(), err)
	}
}

// These modes deliver duties once, through their actual argv or finite stdin.
func TestLaunchOnlyDutyMatchesLocalInvocation(t *testing.T) {
	for _, h := range []string{"codex", "antigravity", "claude"} {
		for _, resume := range []string{"", "previous-native-id"} {
			r := Request{Harness: h, DutyPrompt: "bound-duty", Prompt: "local task", ResumeSession: resume}
			cmd, mode := localCommand(r, "fixture", "out")
			if mode != domain.DutyPromptAtLaunch {
				t.Fatal(h, resume, mode)
			}
			args := strings.Join(cmd.Args, " ")
			switch h {
			case "codex":
				b, err := io.ReadAll(cmd.Stdin)
				if err != nil || cmd.Args[1] != "exec" || !strings.Contains(string(b), "bound-duty") {
					t.Fatal(h, args, err)
				}
			case "antigravity":
				if cmd.Stdin != nil || !strings.Contains(args, "--print=Task input:") || !strings.Contains(args, "bound-duty") {
					t.Fatal(h, args)
				}
			case "claude":
				if !strings.Contains(args, "--print") || !strings.Contains(args, "--append-system-prompt bound-duty") {
					t.Fatal(h, args)
				}
			}
		}
	}
}
