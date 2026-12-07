package mvp

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"crew.local/desktop/internal/localstate"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

func TestReopenedManagementRejectsUnverifiedProgram(t *testing.T) {
	root := t.TempDir()
	t.Setenv("CREW_DESKTOP_DATA_DIR", root)
	dir := t.TempDir()
	path := filepath.Join(dir, "codex")
	if err := os.WriteFile(path, []byte("identity fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	live := os.Getenv("CREW_TEST_NATIVE_CHANNEL") == "1"
	if live {
		var err error
		path, err = exec.LookPath("codex")
		if err != nil {
			t.Fatal(err)
		}
	}
	originalPath := os.Getenv("PATH")
	t.Setenv("PATH", filepath.Dir(path)+string(os.PathListSeparator)+originalPath)
	first := &Service{ctx: context.Background()}
	if !live {
		mock := func(ctx context.Context, req domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
			digest := fmt.Sprintf("%x", sha256.Sum256([]byte("identity fixture")))
			scope, err := execution.NativeProfileScope(req.AppID, path, digest)
			if err != nil {
				return domain.ChannelProbeResult{}, err
			}
			return domain.ChannelProbeResult{Connection: "verified", AuthMethod: "fixture", Models: []string{"model"}, Route: &domain.VerifiedRoute{ExecutablePath: path, ProviderScope: scope, Fingerprint: digest, ExecutableVersion: "fixture"}}, nil
		}
		var err error
		first.org.store, err = domain.OpenWithVerifier(filepath.Join(root, "organization"), mock)
		if err != nil {
			t.Fatal(err)
		}
	}
	call := func(op, data string) {
		t.Helper()
		resp, err := first.CallOrganization(fmt.Sprintf(`{"version":"crew.v1","kind":"request","request_id":"%s","op":"%s","data":%s}`, op, op, data))
		var a struct{ OK bool }
		if err != nil || json.Unmarshal([]byte(resp), &a) != nil || !a.OK {
			t.Fatalf("%s: %s %v", op, resp, err)
		}
	}
	call("channel.connect", `{"channel_id":"channel","app_id":"codex","kind":"subscription","credential_ref":"os-profile:codex-default","enabled":true}`)
	ws, err := first.workspace()
	if err != nil || len(ws.Channels) != 1 || len(ws.Channels[0].Models) == 0 {
		t.Fatal("missing verified catalog", err)
	}
	model := ws.Channels[0].Models[0]
	call("controller.create", fmt.Sprintf(`{"employee_id":"employee","position_id":"controller","name":"Manager","config":{"revision":1,"model":%q,"harness":"codex","channel_id":"channel","duty_prompt":"coordinate"},"confirmation":{"kind":"user","ref":"test"}}`, model))
	first.Shutdown(context.Background())
	reopened := &Service{ctx: context.Background()}
	defer reopened.Shutdown(context.Background())
	old, err := reopened.boundRoute("channel", "codex", model)
	if err != nil {
		t.Fatal(err)
	}
	alt := filepath.Join(t.TempDir(), "codex")
	if err = os.Symlink(path, alt); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", filepath.Dir(alt)+string(os.PathListSeparator)+originalPath)
	folder, _ := chatFolder("employee")
	for _, history := range []bool{false, true} {
		if history {
			cfg := employeeConfig{Model: model, Channel: "channel", Harness: "codex", Duty: "coordinate"}
			if err = localstate.WriteJSON(filepath.Join(folder, "turns.json"), []ChatTurn{{Run: "earlier", State: "delivered", Session: "native-session", Config: cfg, Binding: old.ProviderScope}}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err = reopened.SendManagement("employee", "hello", false); !errors.Is(err, verifyAgain) {
			t.Fatalf("history=%v got %v", history, err)
		}
		turns, err := loadChat(folder)
		if err != nil || (!history && len(turns) != 0) || (history && len(turns) != 1) {
			t.Fatalf("unexpected dispatch history=%v", history)
		}
	}
	t.Setenv("PATH", filepath.Dir(path)+string(os.PathListSeparator)+originalPath)
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	if _, err = reopened.boundRoute("channel", "codex", model); !errors.Is(err, verifyAgain) {
		t.Fatalf("profile change: %v", err)
	}
}

func TestClaudeDesktopProfileRoute(t *testing.T) {
	// Discovery only asks for --version. Use Git as a cross-platform local stand-in.
	program, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(t.TempDir(), "missing")
	d := Service{ctx: context.Background()}
	d.applications.SetPath("claude", program)
	d.applications.SetPath("codex", missing)
	d.applications.SetPath("antigravity", missing)
	for kind, ref := range map[string]string{"subscription": "os-profile:claude-default", "relay": "claude-profile:relay", "api": "claude-profile:api"} {
		id := "team-" + kind
		ch, err := d.route(id, "claude", kind, ref)
		if err != nil || ch.ID != id || ch.AppID != "claude" || ch.Kind != kind || ch.CredentialRef != ref || ch.Executable != program {
			t.Fatalf("%s: %+v, %v", kind, ch, err)
		}
	}
}
