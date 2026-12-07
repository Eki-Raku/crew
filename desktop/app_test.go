package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestDesktopManagementChatPreservesJSON(t *testing.T) {
	root := t.TempDir()
	t.Setenv("CREW_DESKTOP_DATA_DIR", root)
	dir := filepath.Join(root, "management", "manager")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	stored := []byte(`[
		{"run":"run-1","user":"hi","state":"delivered",
		 "config":{"model":"model","channel_id":"channel","harness":"codex","duty_prompt":"coordinate"}},
		{"run":"run-2","user":"continue","reply":"done","session":"session-id",
		 "state":"delivered","handoff_from":"prior-session","handoff_run":"run-1","detail":"detail",
		 "config":{"model":"model","channel_id":"channel","harness":"codex","duty_prompt":"coordinate"},
		 "channel_revision":2,"binding":"provider-scope"}
	]`)
	if err := os.WriteFile(filepath.Join(dir, "turns.json"), stored, 0600); err != nil {
		t.Fatal(err)
	}
	d := new(Desktop)
	turns, err := d.ManagementChat("manager")
	if err != nil {
		t.Fatal(err)
	}
	actual, err := json.Marshal(turns)
	if err != nil {
		t.Fatal(err)
	}
	var expected bytes.Buffer
	if err := json.Compact(&expected, stored); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(actual, expected.Bytes()) {
		t.Fatalf("want %s\ngot  %s", expected.Bytes(), actual)
	}
	if empty, err := d.ManagementChat("new-manager"); err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("want an empty chat array, got %#v, %v", empty, err)
	}
}
