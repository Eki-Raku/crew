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
	release, err := claimResume(root, r)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = claimResume(root, r); err == nil || err.Error() != "native_session_busy" {
		t.Fatal(err)
	}
	release()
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
