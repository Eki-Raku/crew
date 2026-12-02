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
	"syscall"
	"testing"
	"time"
)

const stopPairCLI = `#!/bin/sh
if [ "$1" = --version ]; then echo fixture-1; exit; fi
if [ "$1" = app-server ]; then exit 1; fi
while [ "$1" != -o ]; do shift; done
run=$(basename "$(dirname "$2")")
if [ "$run" = run-work ]; then
  touch starting-a
  while [ ! -f bind-a ]; do sleep 0.02; done
fi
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
		_, err := os.Stat(filepath.Join(workspace, "starting-a"))
		b, _ := execution.Observe(root, "run-b", nil)
		return err == nil && b.Session != ""
	})
	stop := json.RawMessage(`{"version":"crew.v1","kind":"request","request_id":"stop-a","op":"execution.stop","data":{"project_id":"project-daily","execution_id":"run-work"}}`)
	// Pause between the durable request and delivery to the host so the first
	// native binding deterministically arrives after the user requested stop.
	out, err := s.Call(ctx, stop)
	if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
		t.Fatal(string(out), err)
	}
	if err := os.WriteFile(filepath.Join(workspace, "bind-a"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	wait(func() bool {
		a, _ := execution.Observe(root, "run-work", nil)
		return a.Session == "native-run-work"
	})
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
	wait(func() bool {
		var v struct {
			Tasks []struct {
				ID    string
				Steps []struct{ Kind, State string }
			}
		}
		if err := projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": project}, &v); err != nil {
			t.Fatal(err)
		}
		for _, task := range v.Tasks {
			if task.ID == "task-b" {
				for _, step := range task.Steps {
					if step.Kind == "work" && step.State == "succeeded" {
						return true
					}
				}
			}
		}
		return false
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
	if counts["stop_requested"] != 1 || counts["stopped"] != 1 || counts["failed"] != 0 {
		t.Fatal(counts)
	}
	snap, err := execution.Observe(root, "run-work", nil)
	if err != nil || snap.Stop == nil || snap.State != "stopped" {
		t.Fatal(snap.State, err)
	}
	for _, run := range []string{"run-work", "run-b"} {
		snap, err := execution.Observe(root, run, nil)
		if err != nil {
			t.Fatal(err)
		}
		hostPID := 0
		for _, e := range snap.Events {
			if e.Source == "host" && e.Type == "started" {
				hostPID = e.PID
			}
		}
		if hostPID <= 0 {
			t.Fatal("missing host PID", run)
		}
		wait(func() bool { return syscall.Kill(hostPID, 0) == syscall.ESRCH })
	}

}

func TestStopDuringAdmissionWritesBeforeLaunchReceipt(t *testing.T) {
	testProjectRun(t, false, "stop_prelaunch", false)
}
