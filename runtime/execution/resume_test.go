package execution

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestResumeRequiresOwnedConversationAndSerialInput(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "first")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	r := Request{Run: "first", ChatID: "chat", Workspace: t.TempDir(), Prompt: "first", Harness: "codex", RunnerID: "runner", ChannelID: "channel", ProviderScope: "scope"}
	r.ProviderRef = "codex-provider:original"
	r.Managed = &ManagedRun{Project: "project", Employee: "employee", Session: "logical"}
	b, _ := json.Marshal(r)
	if err := publish(filepath.Join(dir, "request.json"), b); err != nil {
		t.Fatal(err)
	}
	if err := publish(filepath.Join(dir, "events.jsonl"), []byte("{\"source\":\"codex.exec.json\",\"type\":\"thread.started\",\"id\":\"native1\"}\n")); err != nil {
		t.Fatal(err)
	}
	if err := publish(filepath.Join(dir, "delivery.txt"), []byte("first")); err != nil {
		t.Fatal(err)
	}
	r.Run = "second"
	r.ResumeSession = "native1"
	r.Managed.Previous = "first"
	release, err := claimResume(root, r)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = claimResume(root, r); err == nil || err.Error() != "native_session_busy" {
		t.Fatal(err)
	}
	release()
	for name, change := range map[string]func(*Request){
		"new channel":        func(q *Request) { q.ChannelID = "channel-b" },
		"new provider":       func(q *Request) { q.ProviderRef = "codex-provider:other" },
		"different employee": func(q *Request) { q.Managed.Employee = "employee-b" },
		"different session":  func(q *Request) { q.Managed.Session = "logical-b" },
		"unmanaged caller":   func(q *Request) { q.Managed = nil },
	} {
		t.Run(name, func(t *testing.T) {
			q := r
			m := *r.Managed
			q.Managed = &m
			change(&q)
			if _, err := claimResume(root, q); err == nil || err.Error() != "resume_binding_unverified" {
				t.Fatal(err)
			}
		})
	}
	r.ChatID = "other"
	if _, err = claimResume(root, r); err == nil || err.Error() != "resume_binding_unverified" {
		t.Fatal(err)
	}
	r.ChatID = "chat"
	r.ProviderScope = "elsewhere"
	if _, err = claimResume(root, r); err == nil {
		t.Fatal("wrong native scope")
	}
	r.Harness = "unsupported"
	if _, err = claimResume(root, r); err == nil || err.Error() != "resume_unsupported" {
		t.Fatal(err)
	}
}
