//go:build !windows

package execution

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestClaudeFixtureDeliversOnce(t *testing.T) {
	root := t.TempDir()
	workspace := filepath.Join(root, "路径 with space")
	if err := os.Mkdir(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	executable := filepath.Join(root, "模拟 cli")
	init, _ := json.Marshal(map[string]string{"type": "system", "subtype": "init", "session_id": "fixture", "cwd": workspace})
	script := "#!/bin/sh\ncat >/dev/null\ncat <<'EVENTS'\n" + string(init) + "\n" + `{"type":"result","session_id":"fixture","is_error":false,"subtype":"success","result":"fixture result"}` + "\nEVENTS\n"
	if err := os.WriteFile(executable, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	r := Request{Task: "t", Run: "r", Workspace: workspace, Prompt: "fixture", Executable: executable, Harness: "claude"}
	dir := filepath.Join(root, "r")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(r)
	if err := publish(filepath.Join(dir, "request.json"), b); err != nil {
		t.Fatal(err)
	}
	if err := Host(root, "r"); err != nil {
		t.Fatal(err)
	}
	if err := Host(root, "r"); err == nil {
		t.Fatal("duplicate host")
	}
	snap, err := Observe(root, "r", nil)
	if err != nil || snap.State != "delivered" || snap.Session != "fixture" {
		t.Fatal(snap, err)
	}
	body, err := os.ReadFile(snap.Artifact)
	if err != nil || string(body) != "fixture result" {
		t.Fatal(string(body), err)
	}
}
