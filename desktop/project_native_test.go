package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

// The fixture implements only the read-only RPCs used for reopening a
// subscription. It fails if the probe changes cwd, refreshes auth, or sends work.
const codexResumeProbeFixture = `#!/bin/sh
[ "$#" = 5 ] && [ "$1" = app-server ] && [ "$2" = --listen ] && [ "$3" = stdio:// ] &&
[ "$4" = -c ] && [ "$5" = 'model_provider="openai"' ] || exit 1
[ "$PWD" = "$CREW_FIXTURE_CODEX_CWD" ] || exit 1
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{"userAgent":"fixture"}}';;
    *'"method":"initialized"'*) ;;
    *'"method":"modelProvider/list"'*)
      if [ "$CREW_FIXTURE_CODEX_AUTH" = override ]; then
        echo '{"id":2,"result":{"defaultProviderId":"openai","data":[{"id":"openai","settings":{"type":"openai"},"baseUrl":"https://gateway.invalid/v1"}]}}'
      else
        echo '{"id":2,"result":{"defaultProviderId":"openai","data":[{"id":"openai","settings":{"type":"openai"},"baseUrl":null}]}}'
      fi;;
    *'"method":"account/read"'*'"refreshToken":false'*)
      case "$CREW_FIXTURE_CODEX_AUTH" in
        chatgpt) echo '{"id":3,"result":{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}}';;
        api) echo '{"id":3,"result":{"account":{"type":"apiKey"},"requiresOpenaiAuth":true}}';;
        *) echo '{"id":3,"result":{"account":null,"requiresOpenaiAuth":true}}';;
      esac;;
    *) exit 1;;
  esac
done
`

func TestProjectNativeSessionOpensExactBoundThread(t *testing.T) {
	t.Run("codex", func(t *testing.T) { verifyProjectNativeSession(t, "codex") })
	t.Run("claude", func(t *testing.T) { verifyProjectNativeSession(t, "claude") })
}

func verifyProjectNativeSession(t *testing.T, harness string) {
	const project, employee, runner = "project-daily", "employee-dev", "local-project-runner"
	const run, session, thread = "run-work", "crew-session", "019b8175-9011-71b3-b8af-dec3211ce000"
	type obj = map[string]any
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CODEX_HOME", "")
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	d := Desktop{ctx: context.Background()}
	d.org.root = t.TempDir()
	executable := filepath.Join(home, "cli-fixture")
	program := []byte("local stand-in")
	if harness == "codex" {
		program = []byte(codexResumeProbeFixture)
	}
	if err := os.WriteFile(executable, program, 0700); err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(program))
	scope, err := execution.NativeProfileScope(harness, executable, digest)
	if err != nil {
		t.Fatal(err)
	}
	d.org.store, err = domain.OpenWithVerifier(d.org.root, func(_ context.Context, q domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		auth, models := "fixture", []string{"fixture-model", "fixture-model-alt"}
		if q.AppID == "claude" {
			auth, models = "native_gateway", []string{"fixture-editor"}
		}
		return domain.ChannelProbeResult{Connection: "verified", AuthMethod: auth, Models: models, Route: &domain.VerifiedRoute{ProviderScope: scope, ExecutablePath: executable, ExecutableVersion: "fixture", Fingerprint: digest}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := d.org.store
	t.Cleanup(func() { _ = s.Close() })
	call := func(raw []byte) []byte {
		t.Helper()
		reply, err := s.Call(d.ctx, raw)
		var envelope struct{ OK bool }
		if err != nil || json.Unmarshal(reply, &envelope) != nil || !envelope.OK {
			t.Fatalf("organization fixture: %s %v", reply, err)
		}
		return reply
	}
	send := func(id, op string, data obj) []byte {
		t.Helper()
		raw, err := json.Marshal(obj{"version": "crew.v1", "kind": "request", "request_id": id, "op": op, "data": data})
		if err != nil {
			t.Fatal(err)
		}
		return call(raw)
	}
	fixture := func(name string) []obj {
		t.Helper()
		b, err := os.ReadFile(filepath.Join("..", "contracts", "examples", name+".jsonl"))
		if err != nil {
			t.Fatal(err)
		}
		var requests []obj
		for _, line := range bytes.Split(bytes.TrimSpace(b), []byte("\n")) {
			var v obj
			if err := json.Unmarshal(line, &v); err != nil {
				t.Fatal(err)
			}
			if v["kind"] == "request" {
				requests = append(requests, v)
			}
		}
		return requests
	}
	for _, r := range fixture("onboarding") {
		id := r["request_id"].(string)
		a := r["data"].(map[string]any)
		switch id {
		case "connect-main":
			a["credential_ref"] = "os-profile:codex-default"
		case "connect-extra":
			if harness != "claude" {
				continue
			}
		case "hire-developer":
			if harness == "claude" {
				break
			}
			config := a["config"].(map[string]any)
			config["model"], config["harness"], config["channel_id"] = "fixture-model", "codex", "channel-local"
		case "make-controller", "create-daily", "hire-coordinator":
		default:
			continue
		}
		send(id, r["op"].(string), a)
	}
	workspace := t.TempDir()
	for _, r := range fixture("fixed") {
		id := r["request_id"].(string)
		a := r["data"].(map[string]any)
		a["project_id"] = project
		switch id {
		case "plan":
			task := a["task"].(map[string]any)
			task["project_id"] = project
			task["workspace"] = obj{"id": "workspace-doc", "root": workspace, "branch": nil, "target_branch": nil}
			task["steps"] = task["steps"].([]any)[:2]
		case "record-goal", "start-work":
		default:
			continue
		}
		send(id, r["op"].(string), a)
	}
	intent, err := s.ExecutionIntent(d.ctx, project, run)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ClaimExecution(d.ctx, project, run, runner); err != nil {
		t.Fatal(err)
	}
	if err := s.WithExecutionAdmission(d.ctx, project, run, runner, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := s.BindSession(d.ctx, domain.SessionBinding{ProjectID: project, EmployeeID: employee, ExecutionID: run, SessionID: session, RunnerID: runner, Harness: harness, ProviderScope: scope, NativeID: thread, UpstreamRef: "pid:1"}); err != nil {
		t.Fatal(err)
	}

	write := func(path string, v any) {
		t.Helper()
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, append(b, '\n'), 0600); err != nil {
			t.Fatal(err)
		}
	}
	root := filepath.Join(d.org.root, "crew-v1", "project-runs", fmt.Sprintf("%x", sha256.Sum256([]byte(project))), run)
	request, err := execution.ApplyBinding(execution.Request{Run: run, Harness: harness, Workspace: intent.WorkspaceRoot, ChannelID: intent.ChannelID, Task: intent.TaskID, RunnerID: runner, Managed: &execution.ManagedRun{Intent: true, Project: project, Employee: employee, Session: session}}, intent.Binding)
	if err != nil {
		t.Fatal(err)
	}
	request.Model = intent.Model
	write(filepath.Join(root, "request.json"), request)
	read := func() []byte { return send("native-read", "project.read", obj{"project_id": project}) }
	before := read()
	if harness == "claude" {
		events := []execution.Event{{Source: "claude.binding", Type: "session.bound", ID: thread}, {Source: "host", Type: "delivered"}}
		var lines []byte
		for _, event := range events {
			line, err := json.Marshal(event)
			if err != nil {
				t.Fatal(err)
			}
			lines = append(append(lines, line...), '\n')
		}
		if err := os.WriteFile(filepath.Join(root, "events.jsonl"), lines, 0600); err != nil {
			t.Fatal(err)
		}
		write(filepath.Join(root, "delivery.txt"), "fixture result")
		write(filepath.Join(home, "projects", "fixture", thread+".jsonl"), obj{"cwd": intent.WorkspaceRoot, "sessionId": thread})
		var opened []domain.SessionBinding
		open := func(_ context.Context, root string, binding domain.SessionBinding) error {
			if root != d.org.root {
				t.Fatal("organization changed", root)
			}
			opened = append(opened, binding)
			return nil
		}
		if err := d.openProjectNativeSession(project, employee, run, session, false, "linux", nil, open); err == nil || len(opened) != 0 {
			t.Fatal("opened without user confirming the original window is closed", err)
		}
		for _, platform := range []string{"linux", "darwin"} {
			if err := d.openProjectNativeSession(project, employee, run, session, true, platform, nil, open); err != nil {
				t.Fatal(platform, err)
			}
		}
		if err := d.openProjectNativeSession(project, employee, run, session, true, "windows", nil, open); !errors.Is(err, nativeUnsupported) {
			t.Fatal(err)
		}
		if len(opened) != 2 || opened[0] != opened[1] || opened[0].EmployeeID != employee ||
			opened[0].ExecutionID != run || opened[0].NativeID != thread || !bytes.Equal(before, read()) {
			t.Fatal("binding or project changed", opened)
		}
		return
	}

	write(filepath.Join(root, "events.jsonl"), execution.Event{Source: "codex.exec.json", Type: "thread.started", ID: thread})
	history := filepath.Join(home, ".codex", "sessions", "2026", "12", "02", "rollout-fixture-"+thread+".jsonl")
	meta := obj{"id": thread, "cwd": intent.WorkspaceRoot, "model_provider": "openai"}
	write(history, obj{"type": "session_meta", "payload": meta})

	var opened []string
	open := func(_ context.Context, id string) error { opened = append(opened, id); return nil }
	for _, test := range []struct {
		platform, project, employee, run, session string
		want                                      error
	}{
		{"darwin", project, "employee-coordinator", run, session, nativeUnbound},
		{"darwin", "other-project", employee, run, session, nativeUnbound},
		{"darwin", project, employee, "other-run", session, nativeUnbound},
		{"darwin", project, employee, run, "other-session", nativeUnbound},
		{"windows", project, employee, run, session, nativeUnsupported},
		{"darwin", project, employee, run, session, nil},
		{"darwin", project, employee, run, session, nil},
	} {
		if err := d.openProjectNativeSession(test.project, test.employee, test.run, test.session, false, test.platform, open, nil); !errors.Is(err, test.want) {
			t.Fatalf("%+v: %v", test, err)
		}
	}
	var linuxOpened []domain.SessionBinding
	openTerminal := func(_ context.Context, root string, b domain.SessionBinding) error {
		if root != d.org.root {
			t.Fatal("organization changed", root)
		}
		linuxOpened = append(linuxOpened, b)
		return nil
	}
	reopen := func(employee, run, session string, confirmClosed bool) error {
		return d.openProjectNativeSession(project, employee, run, session, confirmClosed, "linux", open, openTerminal)
	}
	if err := reopen(employee, run, session, true); err == nil {
		t.Fatal("running Codex execution could be reopened")
	}
	eventLog := filepath.Join(root, "events.jsonl")
	f, err := os.OpenFile(eventLog, os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		t.Fatal(err)
	}
	err = json.NewEncoder(f).Encode(execution.Event{Source: "host", Type: "delivered"})
	if closeErr := f.Close(); err != nil || closeErr != nil {
		t.Fatal(err, closeErr)
	}
	write(filepath.Join(root, "delivery.txt"), "fixture result")
	if err := reopen(employee, run, session, false); err == nil || len(linuxOpened) != 0 {
		t.Fatal("Codex opened without user confirming the original window is closed", err)
	}
	if err := reopen("employee-coordinator", run, session, true); !errors.Is(err, nativeUnbound) {
		t.Fatal("wrong employee was not rejected", err)
	}
	if runtime.GOOS != "windows" {
		t.Setenv("CREW_FIXTURE_CODEX_CWD", realWorkspace(t, intent.WorkspaceRoot))
		for _, auth := range []string{"api", "unknown", "override"} {
			t.Setenv("CREW_FIXTURE_CODEX_AUTH", auth)
			if err := reopen(employee, run, session, true); err == nil || len(linuxOpened) != 0 {
				t.Fatal("non-subscription route opened a terminal", auth, err)
			}
		}
		t.Setenv("CREW_FIXTURE_CODEX_AUTH", "chatgpt")
		if err := reopen(employee, run, session, true); err != nil {
			t.Fatal("failed to open closed Codex session with confirmed subscription", err)
		}
		if len(linuxOpened) != 1 || linuxOpened[0].NativeID != thread || linuxOpened[0].EmployeeID != employee {
			t.Fatal("wrong Linux session", linuxOpened)
		}
	}

	meta["cwd"] = t.TempDir()
	write(history, obj{"type": "session_meta", "payload": meta})
	if err := d.openProjectNativeSession(project, employee, run, session, false, "darwin", open, nil); !errors.Is(err, nativeHistoryUnavailable) {
		t.Fatal(err)
	}
	if err := reopen(employee, run, session, true); !errors.Is(err, nativeHistoryUnavailable) {
		t.Fatal("Linux accepted wrong history directory", err)
	}
	if !slices.Equal(opened, []string{thread, thread}) || !bytes.Equal(before, read()) {
		t.Fatalf("targets %v, project or ownership changed", opened)
	}
}

func TestClaudeWindowUsesBoundResume(t *testing.T) {
	const id = "019b8175-9011-71b3-b8af-dec3211ce000"
	root, home, cwd := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	r := execution.Request{Executable: filepath.Join(root, "Claude fixture"), Workspace: cwd, Prompt: "must not be sent"}
	s := execution.Snapshot{Request: r, State: "upstream_started", Session: id}
	if checkClaudeHistory(id, s) == nil {
		t.Fatal("running process accepted")
	}
	s.State = "delivered"
	s.Events = []execution.Event{{Source: "host", Type: "delivered"}}
	if checkClaudeHistory(id, s) == nil {
		t.Fatal("unverified transcript accepted")
	}
	p := filepath.Join(home, "projects", "fixture", id+".jsonl")
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	row, _ := json.Marshal(map[string]string{"sessionId": id, "cwd": cwd})
	if err := os.WriteFile(p, append(row, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if err := checkClaudeHistory(id, s); err != nil {
		t.Fatal(err)
	}
	s.Request.Workspace = t.TempDir()
	if checkClaudeHistory(id, s) == nil {
		t.Fatal("session opened for a different workspace")
	}
	cmd := interactiveResume(r, "--resume", id)
	if !slices.Equal(cmd.Args, []string{r.Executable, "--resume", id}) || cmd.Dir != cwd || cmd.Stdin != os.Stdin {
		t.Fatal(cmd.Args, cmd.Dir)
	}

}

func TestCodexResumeCommandKeepsHistoryAndOmitsPrompt(t *testing.T) {
	if os.PathSeparator != '/' {
		t.Skip("Linux resume command requires Unix executable permissions")
	}
	const id = "019b8175-9011-71b3-b8af-dec3211ce000"
	home, cwd := t.TempDir(), t.TempDir()
	t.Setenv("CODEX_HOME", home)
	program := filepath.Join(home, "fixture codex")
	data := []byte(codexResumeProbeFixture)
	t.Setenv("CREW_FIXTURE_CODEX_CWD", realWorkspace(t, cwd))
	t.Setenv("CREW_FIXTURE_CODEX_AUTH", "chatgpt")
	if err := os.WriteFile(program, data, 0700); err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	scope, err := execution.NativeProfileScope("codex", program, digest)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "sessions", "2026", "12", "02", "rollout-test-"+id+".jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	line, _ := json.Marshal(map[string]any{"type": "session_meta", "payload": map[string]string{"id": id, "cwd": cwd, "model_provider": "openai", "source": "exec"}})
	if err := os.WriteFile(path, append(line, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	b := domain.SessionBinding{Harness: "codex", NativeID: id}
	r := execution.Request{Executable: program, Workspace: cwd, Prompt: "do not submit this", ProviderScope: scope, Fingerprint: digest}
	snap := execution.Snapshot{Request: r, State: "delivered", Events: []execution.Event{{Source: "host", Type: "delivered"}}}
	cmd, err := nativeResumeCommand(context.Background(), b, snap)
	want := []string{program, "resume", "-c", `model_provider="openai"`, "-c", `openai_base_url=""`, "--disable", "hooks", "--disable", "goals", id}
	if err != nil || !slices.Equal(cmd.Args, want) || cmd.Dir != cwd || cmd.Stdin != os.Stdin {
		t.Fatal(cmd, err)
	}
	for _, auth := range []string{"api", "unknown", "override"} {
		t.Setenv("CREW_FIXTURE_CODEX_AUTH", auth)
		if cmd, err := nativeResumeCommand(context.Background(), b, snap); err == nil || cmd != nil {
			t.Fatal("terminal helper accepted changed auth or route", auth, err)
		}
	}
	t.Setenv("CREW_FIXTURE_CODEX_AUTH", "chatgpt")
	snap.Request.ProviderRef = "codex-provider:relay"
	if _, err := nativeResumeCommand(context.Background(), b, snap); err == nil {
		t.Fatal("named provider could be opened")
	}
	snap.Request = r
	if err := os.WriteFile(program, []byte("replaced executable"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := nativeResumeCommand(context.Background(), b, snap); err == nil {
		t.Fatal("changed executable could be opened")
	}
}

func realWorkspace(t *testing.T, workspace string) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(workspace)
	if err != nil {
		t.Fatal(err)
	}
	return dir
}
