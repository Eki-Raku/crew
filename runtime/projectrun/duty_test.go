//go:build linux || darwin

package projectrun

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/internal/projectdata"
)

func TestSingleTurnDutyAppliesOnNextExecution(t *testing.T) {
	testProjectRun(t, false, "duty_change", false)
}
func exerciseDutyChange(t *testing.T, ctx context.Context, s *domain.Store, machine, worker, ws string, dispatch json.RawMessage) {
	t.Helper()
	const project = "project-daily"
	root := rootFor(machine, project)
	wait := func(f func() bool) {
		t.Helper()
		for until := time.Now().Add(10 * time.Second); !f(); time.Sleep(30 * time.Millisecond) {
			if time.Now().After(until) {
				t.Fatal("execution did not reach expected state")
			}
		}
	}
	wait(func() bool { snap, _ := execution.Observe(root, "run-work", nil); return snap.Session != "" })
	const newDuty = "Use the updated local cafe instructions."
	cmd := map[string]any{"version": "crew.v1", "kind": "request", "request_id": "change-duty", "op": "employee.configure", "data": map[string]any{"employee_id": "employee-coordinator", "expected_revision": 1, "config": map[string]any{"revision": 2, "model": "fixture-model", "harness": "codex", "channel_id": "channel-local", "duty_prompt": newDuty}}}
	req, _ := json.Marshal(cmd)
	out, err := s.Call(ctx, req)
	if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
		t.Fatal(string(out), err)
	}
	var view struct {
		Updates []struct {
			Data struct {
				Run           string `json:"execution_id"`
				Field, Status string
			}
		} `json:"execution_updates"`
	}
	if err := projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": project}, &view); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(filepath.Join(root, "run-work", "received-prompt"))
	if err := os.WriteFile(filepath.Join(ws, "finish-current"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	wait(func() bool {
		v, e := projectdata.View(ctx, s, project)
		return e == nil && len(v.Executions) == 1 && v.Executions[0].State == "exited"
	})
	if len(view.Updates) != 1 || view.Updates[0].Data.Run != "run-work" || view.Updates[0].Data.Status != "next_execution" || view.Updates[0].Data.Field != "duty_prompt" {
		t.Fatal(view)
	}
	if bytes.Contains(before, []byte(newDuty)) || !bytes.Contains(before, []byte("Return only the requested marker.")) {
		t.Fatal("original native input changed")
	}
	wait(func() bool {
		var v struct{ Tasks []acceptanceTask }
		return projectdata.Read(ctx, s, "project.read", map[string]string{"project_id": project}, &v) == nil && len(v.Tasks) == 1 && v.Tasks[0].Steps[0].State == "succeeded"
	})
	var d map[string]any
	json.Unmarshal(dispatch, &d)
	d["request_id"] = "dispatch-next-duty"
	args := d["data"].(map[string]any)
	args["execution_id"] = "next-duty"
	args["step"] = map[string]any{"id": "step-acceptance", "revision": 1}
	args["config_revision"] = 2
	req, _ = json.Marshal(d)
	out, err = Dispatch(ctx, s, machine, worker, req)
	if err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
		t.Fatal(string(out), err)
	}
	wait(func() bool { _, e := ReadArtifact(ctx, s, project, "next-duty", "reply"); return e == nil })
	after, e := os.ReadFile(filepath.Join(root, "next-duty", "received-prompt"))
	if e != nil || !bytes.Contains(after, []byte(newDuty)) {
		t.Fatal("new execution did not receive new duties", e)
	}
}
