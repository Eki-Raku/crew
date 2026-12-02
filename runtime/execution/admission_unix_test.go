//go:build darwin || linux

package execution

import (
	"bytes"
	"context"
	"crew.local/runtime/domain"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestManagedHostUsesSQLiteAuthority(t *testing.T) {
	ctx := context.Background()
	machine := t.TempDir()
	base := t.TempDir()
	t.Setenv("CODEX_HOME", base)
	binary := filepath.Join(t.TempDir(), "fixture-codex")
	if err := os.WriteFile(binary, []byte("#!/bin/sh\nif [ \"$1\" = --version ]; then echo fixture-v1; exit; fi\nwhile [ \"$1\" != -o ]; do shift; done\necho finished > \"$2\"\ncase \"$PWD\" in */independent) echo '{\"type\":\"thread.started\",\"thread_id\":\"native-second\"}';; *) echo '{\"type\":\"thread.started\",\"thread_id\":\"native\"}';; esac\necho '{\"type\":\"turn.completed\"}'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	proof, err := installation(ctx, "codex", binary, "profile")
	if err != nil {
		t.Fatal(err)
	}
	store, err := domain.OpenWithVerifier(machine, func(context.Context, domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
		return domain.ChannelProbeResult{Connection: "verified", AuthMethod: "fixture", Models: []string{"fixture-model", "fixture-model-alt"}, Route: &domain.VerifiedRoute{ProviderScope: proof.ProviderScope, ExecutablePath: binary, ExecutableVersion: proof.Version, Fingerprint: proof.Fingerprint}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	invoke := func(id, op string, data any) {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"version": "crew.v1", "kind": "request", "request_id": id, "op": op, "data": data})
		out, err := store.Call(ctx, b)
		if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), err)
		}
	}
	trace, err := os.ReadFile("../../contracts/examples/onboarding.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range bytes.Split(trace, []byte("\n")) {
		var msg struct {
			Kind, Op string
			ID       string `json:"request_id"`
			Data     json.RawMessage
		}
		_ = json.Unmarshal(line, &msg)
		if msg.Kind != "request" {
			continue
		}
		switch msg.ID {
		case "connect-main", "make-controller", "create-daily", "hire-coordinator":
			invoke(msg.ID, msg.Op, msg.Data)
		case "hire-developer":
			var d map[string]any
			if err := json.Unmarshal(msg.Data, &d); err != nil {
				t.Fatal(err)
			}
			c := d["config"].(map[string]any)
			c["channel_id"] = "channel-local"
			c["harness"] = "codex"
			c["model"] = "fixture-model"
			invoke(msg.ID, msg.Op, d)
		}
	}
	root := t.TempDir()
	if err := AttachControl(root, machine); err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	r := Request{Harness: "codex", Model: "fixture-model", DutyPrompt: "Verify the documented task.", ChannelRevision: 1, Fingerprint: proof.Fingerprint, ExecutableVersion: proof.Version, Managed: &ManagedRun{Project: "project-daily", Employee: "employee-coordinator", Session: "logical"}, Run: "first", ChatID: "chat", Workspace: workspace, RunnerID: "runner", ChannelID: "channel-local", ProviderScope: proof.ProviderScope, Executable: binary, Prompt: "fixture"}
	launch := func(r Request) error {
		dir := filepath.Join(root, r.Run)
		if err := os.Mkdir(dir, 0700); err != nil {
			return err
		}
		b, _ := json.Marshal(r)
		if err := publish(filepath.Join(dir, "request.json"), b); err != nil {
			return err
		}
		return Host(root, r.Run)
	}
	if err := launch(r); err != nil {
		t.Fatal(err)
	}
	t.Run("profile changed without channel revalidation", func(t *testing.T) {
		t.Setenv("CODEX_HOME", t.TempDir())
		changed := r
		changed.Run = "profile-changed"
		if err := launch(changed); err == nil {
			t.Fatal("host launched with another native profile")
		}
		snap, err := Observe(root, changed.Run, nil)
		if err != nil || snap.FailureCode != "channel_reverification_required" {
			t.Fatal(snap.FailureCode, err)
		}
	})
	op := func(id, name string, epoch int) {
		invoke(id, name, map[string]any{"project_id": "project-daily", "session_id": "logical", "expected_epoch": epoch})
	}
	op("take", "session.takeover", 1)
	owner, err := store.SessionOwner(ctx, "project-daily", "logical")
	if err != nil || owner.Owner != "human" {
		t.Fatal(owner, err)
	}
	later := r
	later.Run = "blocked"
	later.ResumeSession = "native"
	later.Managed = &ManagedRun{Project: "project-daily", Employee: "employee-coordinator", Session: "logical", Previous: "first", Epoch: 2}
	if err := launch(later); err == nil {
		t.Fatal("human-owned continuation launched")
	}
	other := r
	other.Run = "other"
	other.Workspace = filepath.Join(t.TempDir(), "independent")
	if err := os.Mkdir(other.Workspace, 0700); err != nil {
		t.Fatal(err)
	}
	other.Managed = &ManagedRun{Project: "project-daily", Employee: "employee-dev", Session: "independent-session"}
	if err := launch(other); err != nil {
		t.Fatalf("independent authorized employee: %v", err)
	}
	op("hand", "session.handback", 2)
	history := filepath.Join(base, "sessions", "2026", "01", "02")
	if err := os.MkdirAll(history, 0700); err != nil {
		t.Fatal(err)
	}
	meta, _ := json.Marshal(map[string]any{"type": "session_meta", "payload": map[string]string{"id": "native", "cwd": workspace}})
	log := append(meta, []byte("\n"+`{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"finished"}}`+"\n")...)
	if err := os.WriteFile(filepath.Join(history, "rollout-1-native.jsonl"), log, 0600); err != nil {
		t.Fatal(err)
	}
	if err := Handback(ctx, root, "first", "hand", "fact-1", 3); err != nil {
		t.Fatal(err)
	}
	if err := Handback(ctx, root, "first", "hand", "fact-1", 3); err != nil {
		t.Fatal(err)
	}
	owner, err = store.SessionOwner(ctx, "project-daily", "logical")
	if err != nil || owner.Owner != "automation" || owner.Epoch != 4 {
		t.Fatal(owner, err)
	}
	invoke("disable", "channel.enable", map[string]any{"channel_id": "channel-local", "enabled": false})
	r.Run = "disabled"
	if err := launch(r); err == nil {
		t.Fatal("disabled dispatch started")
	}
	invoke("enable", "channel.enable", map[string]any{"channel_id": "channel-local", "enabled": true})
	invoke("archive", "employee.archive", map[string]any{"employee_id": "employee-coordinator", "archived": true})
	r.Run = "archived"
	if err := launch(r); err == nil {
		t.Fatal("archived employee started")
	}

}
