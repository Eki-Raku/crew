package projectrun

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

func TestDisplayReceiptReplaysAfterDesktopCloses(t *testing.T) {
	base := t.TempDir()
	program := filepath.Join(base, "fixture-cli")
	if err := os.WriteFile(program, []byte("offline program fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	f := &mvpFixture{t: t, ctx: context.Background(), machine: filepath.Join(base, "machine"),
		space: t.TempDir(), program: map[string]string{"codex": program, "antigravity": program}}
	f.s = f.open()
	t.Cleanup(func() { f.s.Close() })
	f.declare()

	root := rootFor(f.machine, f.project)
	if err := execution.AttachControl(root, f.machine); err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC()
	for _, state := range []string{"delivered", "failed"} {
		t.Run(state, func(t *testing.T) {
			task := mvpID(f.op("task.create", state, mvpObject{"title": state, "employee_id": f.alpha, "objective": "Check recovered receipt",
				"acceptance": []string{"Check the source"}}, ""), "task_id")
			raw, err := json.Marshal(mvpObject{"project_id": f.project, "task_id": task, "employee_id": f.alpha})
			if err != nil {
				t.Fatal(err)
			}
			reply, err := f.s.CallMVP(f.ctx, domain.MVPRequest{Op: "task.dispatch", ID: "display-" + state, Data: raw},
				func(string) (string, error) { return program, nil })
			if err != nil || !reply.OK {
				t.Fatalf("reserve: %+v (%v)", reply, err)
			}
			run := reply.Data.(map[string]any)["execution_id"].(string)
			in, err := f.s.ExecutionIntent(f.ctx, f.project, run)
			if err != nil {
				t.Fatal(err)
			}
			const runner = "local-project-runner"
			session, native := "session-"+state, "native-"+state
			if _, err := f.s.ClaimExecution(f.ctx, f.project, run, runner); err != nil {
				t.Fatal(err)
			}
			if err := f.s.WithExecutionAdmission(f.ctx, f.project, run, runner, func() error { return nil }); err != nil {
				t.Fatal(err)
			}
			if err := f.s.BindSession(f.ctx, domain.SessionBinding{ProjectID: f.project, ExecutionID: run,
				EmployeeID: in.EmployeeID, SessionID: session, RunnerID: runner, Harness: in.Harness,
				ProviderScope: in.Binding.ProviderScope, NativeID: native, UpstreamRef: "fixture-upstream"}); err != nil {
				t.Fatal(err)
			}
			request, err := execution.ApplyBinding(execution.Request{Run: run, ChannelID: in.ChannelID, Harness: in.Harness,
				Model: in.Model, RunnerID: runner, Managed: &execution.ManagedRun{Project: f.project, Employee: in.EmployeeID,
					Session: session, Intent: true}}, in.Binding)
			if err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(root, run)
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			write := func(name string, body []byte) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(dir, name), body, 0600); err != nil {
					t.Fatal(err)
				}
			}
			requestJSON, err := json.Marshal(request)
			if err != nil {
				t.Fatal(err)
			}
			write("request.json", requestJSON)
			var journal bytes.Buffer
			encoder := json.NewEncoder(&journal)
			for _, event := range []execution.Event{
				{Time: at, Type: "thread.started", Source: "codex.exec.json", ID: native},
				{Time: at, Type: state, Source: "host"},
			} {
				if err := encoder.Encode(event); err != nil {
					t.Fatal(err)
				}
			}
			write("events.jsonl", journal.Bytes())
			if state == "delivered" {
				write("delivery.txt", []byte("A completed fixture report"))
			}
			if err := f.s.Close(); err != nil {
				t.Fatal(err)
			}
			stamp := at.Format(time.RFC3339Nano)
			sample := json.RawMessage(fmt.Sprintf(`{"channel_id":%q,"quota_group_id":null,"measure":"tokens",
				"value":12,"unit":"tokens","scope":"delta","estimated":false,"sampled_at":%q,
				"status":"available","meter":{"source":"rollout","model":"fixture-alpha"}}`, in.ChannelID, stamp))
			batch := domain.DisplaySampleBatch{ID: "receipt-" + state, Source: "rollout", AttemptedAt: stamp,
				Readings: []json.RawMessage{sample}}
			for range 2 {
				if err := execution.PersistDisplayBatch(root, run, native, batch); err != nil {
					t.Fatal(err)
				}
			}
			bad := batch
			bad.AttemptedAt = at.Add(-time.Second).Format(time.RFC3339Nano)
			if err := execution.PersistDisplayBatch(root, run, native, bad); err == nil {
				t.Fatal("durable host receipt was changed on replay")
			}
			// Finishing the separate host imports the receipt even with no desktop store.
			if err := Finish(f.ctx, root, run); err != nil {
				t.Fatal(err)
			}
			f.s = f.open()
			for range 2 {
				if err := Sync(f.ctx, f.s, root, run); err != nil {
					t.Fatal(err)
				}
			}
			history, err := f.s.ReadResourceHistory(f.ctx, f.project, stamp, at.Add(time.Second).Format(time.RFC3339Nano), 10000)
			if err != nil {
				t.Fatal(err)
			}
			want := []byte(`"execution_id":"` + run + `"`)
			count := 0
			for _, body := range history {
				if bytes.Contains(body, want) {
					count++
				}
			}
			if count != 1 {
				t.Fatalf("expected one persisted execution receipt after replay, got %d: %s", count, history)
			}
		})
	}
}
