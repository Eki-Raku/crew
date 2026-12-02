package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/execution"
)

func TestDesktopRestoresMostRecentDispatch(t *testing.T) {
	root := t.TempDir()
	t.Setenv("CREW_DESKTOP_DATA_DIR", root)
	const latest = "run-002"
	for _, id := range []string{latest, "run-001"} {
		dir := filepath.Join(root, "runs", id)
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		req, _ := json.Marshal(execution.Request{Run: id, Task: "task-" + id, Workspace: dir, Prompt: "test"})
		event, _ := json.Marshal(execution.Event{Time: time.Now().UTC(), Source: "codex.exec.json", Type: "thread.started", ID: "sample-session"})
		for name, body := range map[string][]byte{"request.json": req, "events.jsonl": append(event, '\n'), "delivery.txt": []byte("sample delivery")} {
			if err := os.WriteFile(filepath.Join(dir, name), body, 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	initial, err := new(Desktop).CurrentTask()
	if err != nil || initial.Snapshot.Request.Run != latest {
		t.Fatalf("initial %v %v", initial, err)
	}
	reopened := new(Desktop)
	for i := 0; i < 2; i++ {
		view, err := reopened.CurrentTask()
		if err != nil {
			t.Fatal(err)
		}
		snap := view.Snapshot
		if snap.Request.Run != latest || snap.Session != "sample-session" || view.Preview != "sample delivery" || len(snap.Gaps) != 1 || !snap.Gaps[0].From.Equal(initial.Snapshot.ObservedAt) {
			t.Fatalf("wrong restored task: %+v", view)
		}
	}
}
