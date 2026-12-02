//go:build linux || darwin

package projectrun

import (
	"bytes"
	"context"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/internal/projectdata"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

const stopPairCLI = `#!/bin/sh
if [ "$1" = --version ]; then echo fixture-1; exit; fi
if [ "$1" = app-server ]; then exit 1; fi
while [ "$1" != -o ]; do shift; done
run=$(basename "$(dirname "$2")")
printf '{"type":"thread.started","thread_id":"native-%s"}\n' "$run"
while [ ! -f go-b ] || [ "$run" = run-work ]; do sleep 0.1; done
printf OTHER_FINISHED > "$2"
printf '%s\n' '{"type":"turn.completed"}'
`

func TestProjectStopOnlyAddressesOneLiveTask(t *testing.T) {
	testProjectRun(t, false, "stop_pair", false)
}
func exerciseStopPair(t *testing.T, ctx context.Context, s *domain.Store, machine, worker, workspace string, a json.RawMessage) {
	t.Helper()
	project := "project-daily"
	var m map[string]any
	json.Unmarshal(a, &m)
	m["request_id"] = "dispatch-b"
	d := m["data"].(map[string]any)
	d["execution_id"] = "run-b"
	d["employee_id"] = "employee-dev"
	d["task_id"] = "task-b"
	b, _ := json.Marshal(m)
	for _, req := range []json.RawMessage{a, b} {
		out, err := Dispatch(ctx, s, machine, worker, req)
		if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), err)
		}
	}
	root := rootFor(machine, project)
	limit := time.Now().Add(12 * time.Second)
	wait := func(f func() bool) {
		t.Helper()
		for !f() {
			if time.Now().After(limit) {
				t.Fatal("timed out waiting for two-run receipt")
			}
			time.Sleep(30 * time.Millisecond)
		}
	}
	wait(func() bool {
		a, _ := execution.Observe(root, "run-work", nil)
		b, _ := execution.Observe(root, "run-b", nil)
		return a.Session != "" && b.Session != ""
	})
	stop := json.RawMessage(`{"version":"crew.v1","kind":"request","request_id":"stop-a","op":"execution.stop","data":{"project_id":"project-daily","execution_id":"run-work"}}`)
	for i := 0; i < 2; i++ {
		out, err := Stop(ctx, s, machine, stop)
		if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
			t.Fatal(string(out), err)
		}
	}
	wait(func() bool {
		v, err := projectdata.View(ctx, s, project)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range v.Executions {
			if e.ID == "run-work" && e.State == "stopped" {
				return true
			}
		}
		return false
	})
	other, err := execution.Observe(root, "run-b", nil)
	if err != nil || other.Stop != nil || other.State == "stopped" {
		t.Fatal(other.State, err)
	}
	if err = os.WriteFile(filepath.Join(workspace, "go-b"), []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	wait(func() bool {
		x, err := ReadArtifact(ctx, s, project, "run-b", "reply")
		return err == nil && string(x) == "OTHER_FINISHED"
	})
	var v struct {
		Events []struct {
			Event string
			Data  struct {
				Run   string `json:"execution_id"`
				State string
			}
		}
	}
	if err := projectdata.Read(ctx, s, "events.read", map[string]any{"project_id": project, "after_seq": 0, "limit": 100}, &v); err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	for _, e := range v.Events {
		if e.Event == "execution.state" && e.Data.Run == "run-work" {
			counts[e.Data.State]++
		}
	}
	if counts["stop_requested"] != 1 || counts["stopped"] != 1 {
		t.Fatal(counts)
	}
	snap, err := execution.Observe(root, "run-work", nil)
	if err != nil || snap.Stop == nil || snap.State != "stopped" {
		t.Fatal(snap.State, err)
	}
}
