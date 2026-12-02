//go:build darwin || linux

package execution

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestStopOwnedLiveChildAndPreserveOtherHost(t *testing.T) {
	root := t.TempDir()
	for _, run := range []string{"one", "two"} {
		dir := filepath.Join(root, run)
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		program := filepath.Join(dir, "fixture")
		script := "#!/bin/sh\nprintf '%s\\n' '{\"type\":\"thread.started\",\"thread_id\":\"" + run + "\"}'\n"
		if run == "one" {
			script += "exec sleep 30\n"
		} else {
			script += "while [ \"$1\" != -o ]; do shift; done\necho ok > \"$2\"\necho '{\"type\":\"turn.completed\"}'\n"
		}
		if err := os.WriteFile(program, []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
		r := Request{Task: "t", Run: run, Workspace: root, Executable: program, Prompt: "fixture"}
		b, _ := json.Marshal(r)
		if err := publish(filepath.Join(dir, "request.json"), b); err != nil {
			t.Fatal(err)
		}
	}
	done := make(chan error, 1)
	go func() { done <- Host(root, "one") }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		s, err := Observe(root, "one", nil)
		if err != nil {
			t.Fatal(err)
		}
		if s.Session == "one" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no session")
		}
		time.Sleep(10 * time.Millisecond)
	}
	r := StopRequest{"command1", "one"}
	if err := Stop(root, r); err != nil {
		t.Fatal(err)
	}
	if err := Stop(root, r); err != nil {
		t.Fatal(err)
	}
	if err := Host(root, "two"); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("stop not confirmed")
	}
	s, err := Observe(root, "one", nil)
	if err != nil || s.State != "stopped" || s.Artifact != "" {
		t.Fatal(s, err)
	}
	s, err = Observe(root, "two", nil)
	if err != nil || s.State != "delivered" {
		t.Fatal(s, err)
	}
}
